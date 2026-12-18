import type Database from 'better-sqlite3';
import { planActions, type TaskChange } from '../../shared/action-review.js';
import { shortId } from '../lib/slug.js';
import type { ActionItem } from '../lib/action-item-schema.js';
import { ActionFilterSchema, type ActionFilter, type ActionPage, resolveSpeakerLabels } from '../../shared/productivity.js';

/** An action item as produced by the extract stage after provenance
 *  matching: the model's { text, owner, due_date } plus the verbatim
 *  summary bullet it was matched to (null when nothing matched). */
export type ActionItemWithSource = ActionItem & { sourceQuote?: string | null };

export interface ActionItemRow {
  id: string; meetingId: string; text: string;
  ownerSpeakerId: string | null; ownerName: string | null;
  dueDate: string | null;
  sourceQuote: string | null;
  status: string; exportedTo: string[]; createdAt: string;
}

function row(r: Record<string, unknown>): ActionItemRow {
  return {
    id: r.id as string,
    meetingId: r.meeting_id as string,
    text: r.text as string,
    ownerSpeakerId: (r.owner_speaker_id as string) ?? null,
    ownerName: (r.owner_name as string) ?? null,
    dueDate: (r.due_date as string) ?? null,
    sourceQuote: (r.source_quote as string) ?? null,
    status: r.status as string,
    exportedTo: JSON.parse((r.exported_to as string) || '[]'),
    createdAt: r.created_at as string,
  };
}

export class ActionItemsRepo {
  private deleted = new Map<string,{snapshot:Record<string,unknown>;revision:number;expires:number}>();
  constructor(private readonly db: Database.Database) {}
  live(filter: ActionFilter, me: { id: string | null; name: string | null }, meetingIds?: string[]): ActionPage {
    const parsed = ActionFilterSchema.parse(filter);
    const conditions = ["a.status!='done'", 'm.deleted_at IS NULL'];
    const params: Record<string, string | number | null> = {};
    const owner = "COALESCE(sp.display_name,a.owner_name)";
    if(me.name && this.db.prepare("SELECT 1 FROM speakers WHERE trim(display_name)=@name COLLATE NOCASE LIMIT 1 OFFSET 1").get({name:me.name.trim()})){
      me={...me,name:null};
    }
    if (parsed.speakerId) {
      conditions.push(`(a.owner_speaker_id=@speakerId OR (a.owner_speaker_id IS NULL AND trim(a.owner_name) COLLATE NOCASE=(
        SELECT trim(display_name) FROM speakers GROUP BY trim(display_name) COLLATE NOCASE HAVING count(*)=1 AND min(id)=@speakerId
      )))`);
      params.speakerId = parsed.speakerId;
    } else if (parsed.unassigned) {
      conditions.push("a.owner_speaker_id IS NULL AND trim(coalesce(a.owner_name,''))=''");
    } else if (parsed.waiting) {
      // Assigned to someone else. Nulls must never make an unassigned item look delegated.
      conditions.push(`${owner} IS NOT NULL AND trim(${owner})<>'' AND
        ((a.owner_speaker_id IS NOT NULL AND a.owner_speaker_id IS NOT @me)
          OR (a.owner_speaker_id IS NULL AND ${owner} COLLATE NOCASE IS NOT @name))`);
      params.me = me.id; params.name = me.name;
    } else if (parsed.owner === 'mine') {
      conditions.push(`(a.owner_speaker_id=@me OR (a.owner_speaker_id IS NULL AND ${owner} COLLATE NOCASE=@name))`);
      params.me = me.id; params.name = me.name;
    } else if (parsed.owner !== 'all') { conditions.push(`${owner}=@owner COLLATE NOCASE`); params.owner = parsed.owner; }
    if (parsed.ungrouped) conditions.push('m.group_id IS NULL');
    else if (parsed.groupId) { conditions.push('m.group_id=@groupId'); params.groupId = parsed.groupId; }
    if (meetingIds) {
      conditions.push('m.id IN (SELECT value FROM json_each(@meetingIds))');
      params.meetingIds = JSON.stringify(meetingIds);
    }
    if (parsed.repeated) {
      // Count distinct meetings before applying due dates and paging. Never merge
      // records, and keep two different roster identities with the same name apart.
      const identity = (alias: string) => `coalesce('id:' || ${alias}.owner_speaker_id,
        'name:' || lower(trim(coalesce(${alias}.owner_name,''))))`;
      const scope = parsed.ungrouped ? 'AND other.group_id IS NULL' : parsed.groupId ? 'AND other.group_id=@groupId' : '';
      conditions.push(`(lower(trim(a.text)), ${identity('a')}) IN (
        SELECT lower(trim(t.text)), ${identity('t')} FROM action_items t JOIN meetings other ON other.id=t.meeting_id
        WHERE t.status!='done' AND other.deleted_at IS NULL ${scope}
        GROUP BY 1,2 HAVING count(DISTINCT t.meeting_id)>1)`);
    }
    if (parsed.due === 'undated') conditions.push('a.due_date IS NULL');
    else if (parsed.due === 'overdue') conditions.push("a.due_date < date('now','localtime')");
    else if (parsed.due === 'soon') conditions.push("a.due_date BETWEEN date('now','localtime') AND date('now','localtime','+7 days')");
    else if (parsed.due === 'today') conditions.push("a.due_date=date('now','localtime')");
    else if (parsed.due === 'reminders') conditions.push("a.reminder_date<=date('now','localtime')");
    const baseJoin = 'FROM action_items a JOIN meetings m ON m.id=a.meeting_id LEFT JOIN speakers sp ON sp.id=a.owner_speaker_id';
    const join = `${baseJoin} LEFT JOIN groups g ON g.id=m.group_id`;
    const where = conditions.join(' AND ');
    const total = (this.db.prepare(`SELECT COUNT(*) AS n ${baseJoin} WHERE ${where}`).get(params) as { n: number }).n;
    const rows = this.db.prepare(`SELECT a.id,a.meeting_id AS meetingId,m.title AS meetingTitle,a.text,
      ${owner} AS ownerName,a.owner_speaker_id AS ownerSpeakerId,a.source_quote AS sourceQuote,a.reminder_date AS reminderDate,a.due_date AS dueDate,g.name AS groupName,m.status='processing' AS processing
      ${join} WHERE ${where} ORDER BY a.due_date IS NULL,a.due_date,m.started_at DESC,a.id LIMIT 100 OFFSET @offset`).all({ ...params, offset: parsed.offset }) as (Omit<ActionPage['items'][number], 'processing'> & { processing: number })[];
    const owners = (this.db.prepare(`SELECT DISTINCT ${owner} AS name ${baseJoin} WHERE a.status!='done' AND m.deleted_at IS NULL AND ${owner} IS NOT NULL ORDER BY name COLLATE NOCASE`).all() as { name: string }[]).map(row => row.name);
    return { items: rows.map(row => ({ ...row, processing: !!row.processing })), total, owners, identified: !!(me.id || me.name) };
  }
  /** Notes-first: rewrite `SPEAKER_00`-style labels once voices are named,
   *  and link each owner to the roster speaker its (resolved) name now maps
   *  to, by the same rule as replaceForMeeting. An existing owner link is
   *  never overwritten. */
  resolveLabels(meetingId: string, names: Record<string, string>): void {
    const update = this.db.prepare('UPDATE action_items SET text=?,owner_name=?,source_quote=?,owner_speaker_id=? WHERE id=?');
    this.db.transaction(() => {
      const speakerByName = this.linkedSpeakersByName(meetingId);
      for (const item of this.listByMeeting(meetingId)) {
        const text = resolveSpeakerLabels(item.text, names), owner = item.ownerName ? resolveSpeakerLabels(item.ownerName, names) : null;
        const quote = item.sourceQuote ? resolveSpeakerLabels(item.sourceQuote, names) : null;
        const ownerSpeakerId = item.ownerSpeakerId ?? (owner ? (speakerByName.get(owner.trim().toLowerCase()) ?? null) : null);
        if (text !== item.text || owner !== item.ownerName || quote !== item.sourceQuote || ownerSpeakerId !== item.ownerSpeakerId) {
          update.run(text, owner, quote, ownerSpeakerId, item.id);
        }
      }
    })();
  }
  /** Roster speakers linked to this meeting, keyed by lower-cased display
   *  name. Never guess between two people with the same name. */
  private linkedSpeakersByName(meetingId: string): Map<string, string> {
    const linkedSpeakers = this.db.prepare(`
      SELECT sp.id, sp.display_name
      FROM meeting_speakers ms
      JOIN speakers sp ON sp.id = ms.roster_speaker_id
      WHERE ms.meeting_id = ?
    `).all(meetingId) as { id: string; display_name: string }[];
    const speakerByName = new Map<string, string>();
    for (const sp of linkedSpeakers) {
      const key = sp.display_name.trim().toLowerCase();
      if (!key) continue;
      const existing = speakerByName.get(key);
      speakerByName.set(key, existing === undefined || existing === sp.id ? sp.id : '');
    }
    for (const [key, id] of speakerByName) if (!id) speakerByName.delete(key);
    return speakerByName;
  }
  findById(id:string):ActionItemRow|null{const found=this.db.prepare('SELECT * FROM action_items WHERE id=?').get(id) as Record<string,unknown>|undefined;return found?row(found):null;}

  // Automatic runs may add new tasks. Only an explicit review can modify or
  // remove an existing task, including user-entered tasks with no source quote.
  replaceForMeeting(meetingId:string, items:readonly ActionItemWithSource[]):void {
    const plan=planActions(this.listByMeeting(meetingId), items);
    this.applyReview(meetingId,plan.filter(change=>change.kind==='add'));
  }

  applyReview(meetingId:string, changes:TaskChange[], publishSnapshot?:()=>void):void {
    const speakers=this.linkedSpeakersByName(meetingId);
    const insert=this.db.prepare(`INSERT INTO action_items
      (id, meeting_id, text, owner_speaker_id, owner_name, due_date, source_quote, status, exported_to, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'open', '[]', ?)`);
    const update=this.db.prepare(`UPDATE action_items SET text=?, owner_speaker_id=CASE WHEN owner_name IS ? THEN owner_speaker_id ELSE ? END,
      owner_name=?, due_date=?, source_quote=? WHERE id=? AND meeting_id=?`);
    const remove=this.db.prepare('DELETE FROM action_items WHERE id=? AND meeting_id=?');
    this.db.transaction(()=>{
      for(const {kind,previous,proposed:item} of changes){
        if(kind==='remove' && previous) remove.run(previous.id,meetingId);
        if(!item) continue;
        const owner=item.owner?.trim() || null;
        const speaker=owner?speakers.get(owner.toLowerCase())??null:null;
        if(kind==='add')insert.run(`ai_${shortId()}`,meetingId,item.text,speaker,owner,item.due_date,item.sourceQuote??null,new Date().toISOString());
        if(kind==='update' && previous)update.run(item.text,owner,speaker,owner,item.due_date,item.sourceQuote??null,previous.id,meetingId);
      }
      // A failed artifact rename must roll back the approved database mutations.
      publishSnapshot?.();
    })();
  }

  listByMeeting(meetingId: string): ActionItemRow[] {
    const rows = this.db.prepare('SELECT * FROM action_items WHERE meeting_id = ? ORDER BY created_at').all(meetingId) as Record<string, unknown>[];
    return rows.map(row);
  }

  countByMeeting(meetingId: string): number {
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM action_items WHERE meeting_id = ?').get(meetingId) as { n: number };
    return r.n;
  }

  listForMeetings(meetingIds: readonly string[]): Map<string, ActionItemRow[]> {
    const out = new Map<string, ActionItemRow[]>();
    if (meetingIds.length === 0) return out;
    const unique = [...new Set(meetingIds)];
    for (let i = 0; i < unique.length; i += 500) {
      const batch = unique.slice(i, i + 500);
      const placeholders = batch.map(() => '?').join(',');
      const rows = this.db.prepare(
        `SELECT * FROM action_items WHERE meeting_id IN (${placeholders}) ORDER BY created_at`,
      ).all(...batch) as Record<string, unknown>[];
      for (const r of rows) {
        const mapped = row(r);
        const list = out.get(mapped.meetingId);
        if (list) list.push(mapped);
        else out.set(mapped.meetingId, [mapped]);
      }
    }
    return out;
  }

  countsByMeeting(): Map<string, number> {
    const rows = this.db.prepare(
      'SELECT meeting_id, COUNT(*) AS n FROM action_items GROUP BY meeting_id',
    ).all() as { meeting_id: string; n: number }[];
    const out = new Map<string, number>();
    for (const r of rows) out.set(r.meeting_id, r.n);
    return out;
  }

  /** Scoped summary aggregation; bind at most 900 IDs per statement. */
  countsForMeetings(meetingIds: string[], previews?: Map<string, string>): Map<string, number> {
    const ids = [...new Set(meetingIds)];
    const out = new Map<string, number>();
    for (let i = 0; i < ids.length; i += 900) {
      const chunk = ids.slice(i, i + 900);
      const rows = this.db.prepare(`
        SELECT meeting_id, COUNT(*) AS n,
          MIN(CASE WHEN status='open' THEN substr(trim(text),1,160) END) AS preview
        FROM action_items
        WHERE meeting_id IN (${chunk.map(() => '?').join(',')}) GROUP BY meeting_id
      `).all(...chunk) as { meeting_id: string; n: number; preview: string | null }[];
      for (const r of rows) {
        out.set(r.meeting_id, r.n);
        if (r.preview) previews?.set(r.meeting_id, r.preview);
      }
    }
    return out;
  }

  deleteForMeeting(meetingId: string): void {
    this.db.prepare('DELETE FROM action_items WHERE meeting_id = ?').run(meetingId);
  }

  setStatus(id: string, status: string): void {
    this.db.prepare('UPDATE action_items SET status = ? WHERE id = ?').run(status, id);
  }

  markExported(id: string, target: string): void {
    const r = this.db.prepare('SELECT exported_to FROM action_items WHERE id = ?').get(id) as { exported_to: string } | undefined;
    if (!r) return;
    const list: string[] = JSON.parse(r.exported_to || '[]');
    if (!list.includes(target)) list.push(target);
    this.db.prepare('UPDATE action_items SET exported_to = ? WHERE id = ?').run(JSON.stringify(list), id);
  }

  /** User-edited single-field update for #44. text / ownerName / dueDate
   *  are each optional; passing undefined leaves the existing value
   *  untouched, passing null clears it (useful to remove a wrong owner). */
  update(id: string, patch: { ownerSpeakerId?: string; reminderDate?: string | null; text?: string; ownerName?: string | null; dueDate?: string | null }): ActionItemRow | null {
    const current = this.db.prepare('SELECT * FROM action_items WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!current) return null;
    const text = patch.text !== undefined ? patch.text : (current.text as string);
    const ownerName = patch.ownerName !== undefined ? patch.ownerName : ((current.owner_name as string | null) ?? null);
    const dueDate = patch.dueDate !== undefined ? patch.dueDate : ((current.due_date as string | null) ?? null);
    this.db.prepare('UPDATE action_items SET text = ?, owner_name = ?, owner_speaker_id = ?, due_date = ?, reminder_date = ? WHERE id = ?')
      .run(text, ownerName, patch.ownerSpeakerId ?? (patch.ownerName !== undefined && ownerName!==current.owner_name
        ? this.linkedSpeakersByName(current.meeting_id as string).get(ownerName?.trim().toLowerCase() ?? '') ?? null
        : current.owner_speaker_id), dueDate, patch.reminderDate === undefined ? current.reminder_date : patch.reminderDate, id);
    const updated = this.db.prepare('SELECT * FROM action_items WHERE id = ?').get(id) as Record<string, unknown>;
    return row(updated);
  }

  /** Hard-delete a single action item. Used by the row-level Delete
   *  action in the detail view (#44). Unlike meeting deletion, these
   *  don't have a trash path — an unwanted action item can just be
   *  re-added via create() if the user changes their mind. */
  delete(id: string): void {
    this.db.prepare('DELETE FROM action_items WHERE id = ?').run(id);
  }

  deleteWithUndo(id:string):string|null {
    for(const [token,entry] of this.deleted)if(entry.expires<Date.now())this.deleted.delete(token);
    const snapshot=this.db.prepare('SELECT * FROM action_items WHERE id=?').get(id) as Record<string,unknown>|undefined;
    if(!snapshot)return null;
    const token=`undo_${shortId()}`;
    this.db.transaction(()=>{
      this.delete(id);
      const meeting=this.db.prepare('SELECT action_revision FROM meetings WHERE id=?').get(snapshot.meeting_id) as {action_revision:number};
      this.deleted.set(token,{snapshot,revision:meeting.action_revision,expires:Date.now()+600000});
    })();
    return token;
  }
  undoDelete(token:string):boolean {
    const entry=this.deleted.get(token);if(!entry)return false;
    if(entry.expires<Date.now()){this.deleted.delete(token);return false;}
    return this.db.transaction(()=>{
      const meeting=this.db.prepare('SELECT action_revision,status,deleted_at FROM meetings WHERE id=?').get(entry.snapshot.meeting_id) as {action_revision:number;status:string;deleted_at:string|null}|undefined;
      if(!meeting||meeting.deleted_at||meeting.status==='processing'||meeting.action_revision!==entry.revision)return false;
      if(this.db.prepare('SELECT 1 FROM action_items WHERE id=?').get(entry.snapshot.id))return false;
      const fields=Object.keys(entry.snapshot); // trusted DB column names, never IPC input
      this.db.prepare(`INSERT INTO action_items (${fields.join(',')}) VALUES (${fields.map(()=>'?').join(',')})`).run(...fields.map(key=>entry.snapshot[key]));
      this.deleted.delete(token);return true;
    })();
  }

  /** Create a single action item. For the "Add item" button in the
   *  detail view's right rail — lets users add things Extract missed. */
  create(meetingId: string, patch: { ownerSpeakerId?: string; text: string; ownerName?: string | null; dueDate?: string | null }): ActionItemRow {
    const id = `ai_${shortId()}`;
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO action_items (id, meeting_id, text, owner_speaker_id, owner_name, due_date, status, exported_to, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'open', '[]', ?)
    `).run(id, meetingId, patch.text, patch.ownerSpeakerId ?? this.linkedSpeakersByName(meetingId).get(patch.ownerName?.trim().toLowerCase() ?? '') ?? null, patch.ownerName ?? null, patch.dueDate ?? null, now);
    const row_ = this.db.prepare('SELECT * FROM action_items WHERE id = ?').get(id) as Record<string, unknown>;
    return row(row_);
  }
}
