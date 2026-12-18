import type { MemoryTask, TaskRevision } from '../../shared/memory.js';
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type {
  Journal,
  JournalEdit,
  Bookmark,
  DecisionEvent,
  PrivateMatch,
} from '../../shared/journal.js';

export class JournalRepo {
  constructor(private readonly db: Database.Database) {}
  history(id: string) {
    return this.db
      .prepare(
        'SELECT source, text, status, at, version FROM decision_events WHERE meeting_id=? ORDER BY version DESC',
      )
      .all(id) as DecisionEvent[];
  }
  get(id: string): Journal {
    const meeting = this.db
      .prepare('SELECT audio_path FROM meetings WHERE id=? AND deleted_at IS NULL')
      .get(id) as { audio_path: string } | undefined;
    if (!meeting) throw new Error('Meeting unavailable');
    const marks = this.db
      .prepare(
        `SELECT id,seconds,kind,note FROM meeting_marks WHERE meeting_id=? OR (meeting_id IS NULL AND session_id IN
   (SELECT id FROM recording_sessions WHERE output_path=?)) ORDER BY seconds,id`,
      )
      .all(id, meeting.audio_path) as Bookmark[];
    return {
      marks,
      resolved: this.resolved(id),
      reviewed: !!this.db.prepare('SELECT 1 FROM reviewed_meetings WHERE meeting_id=?').get(id),
      history: this.history(id),
    };
  }
  change(id: string, edit: JournalEdit): Journal | null {
    return this.db.transaction(() => {
      if (edit.op === 'mark' && edit.live) {
        const session = this.db
          .prepare(
            "SELECT output_path FROM recording_sessions WHERE id=? AND status IN ('starting','recording','stopping')",
          )
          .get(id) as { output_path: string } | undefined;
        if (!session) throw new Error('Recording ended. Bookmark the saved meeting instead.');
        this.db
          .prepare(
            'INSERT INTO meeting_marks(id,meeting_id,session_id,seconds,kind,note) VALUES(?,(SELECT id FROM meetings WHERE audio_path=?),?,?,?,?)',
          )
          .run(randomUUID(), session.output_path, id, edit.seconds, edit.kind, edit.note);
        return null;
      }
      const meeting = this.db
        .prepare('SELECT status, audio_path FROM meetings WHERE id=? AND deleted_at IS NULL')
        .get(id) as { status: string; audio_path: string } | undefined;
      if (!meeting) throw new Error('Meeting unavailable');
      if (edit.op === 'mark')
        this.db
          .prepare('INSERT INTO meeting_marks(id,meeting_id,seconds,kind,note) VALUES(?,?,?,?,?)')
          .run(randomUUID(), id, edit.seconds, edit.kind, edit.note);
      if (edit.op === 'edit' || edit.op === 'remove') {
        this.db
          .prepare(
            'UPDATE meeting_marks SET meeting_id=? WHERE meeting_id IS NULL AND session_id IN (SELECT id FROM recording_sessions WHERE output_path=?)',
          )
          .run(id, meeting.audio_path);
        const result =
          edit.op === 'remove'
            ? this.db
                .prepare('DELETE FROM meeting_marks WHERE id=? AND meeting_id=?')
                .run(edit.id, id)
            : this.db
                .prepare('UPDATE meeting_marks SET kind=?,note=? WHERE id=? AND meeting_id=?')
                .run(edit.kind, edit.note, edit.id, id);
        if (!result.changes) throw new Error('That bookmark is no longer available');
      }
      if (edit.op === 'review') {
        if (edit.value && meeting.status !== 'done')
          throw new Error('Wait for processing to finish.');
        if (edit.value)
          this.db.prepare('INSERT OR IGNORE INTO reviewed_meetings(meeting_id) VALUES(?)').run(id);
        else this.invalidate(id);
      }
      if (edit.op === 'decision') {
        if (meeting.status !== 'done') throw new Error('Wait for processing to finish.');
        const latest = this.db
          .prepare('SELECT MAX(version) AS n FROM decision_events WHERE meeting_id=? AND source=?')
          .get(id, edit.source) as { n: number | null };
        if ((latest.n ?? 0) !== edit.version)
          throw new Error('This decision changed. Reopen the meeting to see the latest version.');
        this.db
          .prepare(
            'INSERT INTO decision_events(meeting_id,source,text,status,at,version) VALUES(?,?,?,?,?,?)',
          )
          .run(id, edit.source, edit.text, edit.status, new Date().toISOString(), edit.version + 1);
        this.invalidate(id);
      }
      if (edit.op === 'resolve') {
        if (edit.value)
          this.db
            .prepare('INSERT OR IGNORE INTO resolved_questions VALUES(?,?)')
            .run(id, edit.source);
        else
          this.db
            .prepare('DELETE FROM resolved_questions WHERE meeting_id=? AND source=?')
            .run(id, edit.source);
      }
      return this.get(id);
    })();
  }
  invalidate(id: string) {
    this.db.prepare('DELETE FROM reviewed_meetings WHERE meeting_id=?').run(id);
  }
  resolved(id: string) {
    return this.db
      .prepare('SELECT source FROM resolved_questions WHERE meeting_id=?')
      .pluck()
      .all(id) as string[];
  }
  seriesMeetings(series: string, before: string) {
    return this.db.prepare(`SELECT m.id,m.title,m.slug,coalesce(m.started_at,m.created_at) startedAt
      FROM meetings m JOIN meeting_calendar_events e ON e.meeting_id=m.id
      WHERE m.deleted_at IS NULL AND m.status='done' AND e.series_id=?
        AND julianday(coalesce(m.started_at,m.created_at)) < julianday(?)
      ORDER BY julianday(coalesce(m.started_at,m.created_at)) DESC,m.id LIMIT 5`)
      .all(series, before) as { id: string; title: string; slug: string; startedAt: string }[];
  }
  seriesGroup(series: string) {
    const candidates = this.db
      .prepare(
        `SELECT DISTINCT m.group_id FROM meetings m JOIN meeting_calendar_events e ON e.meeting_id=m.id
      WHERE m.deleted_at IS NULL AND e.series_id=? AND m.group_id IS NOT NULL LIMIT 2`,
      )
      .pluck()
      .all(series) as string[];
    return candidates.length === 1 ? candidates[0]! : null;
  }

  memory(groupId: string) {
    const tasks = this.db
      .prepare(
        `SELECT a.id,a.meeting_id meetingId,m.title meeting,coalesce(m.started_at,m.created_at) startedAt,
      a.text,a.owner_name owner,a.due_date deadline,a.status,
      (SELECT tc.previous_id FROM task_continuations tc JOIN action_items prev ON prev.id=tc.previous_id JOIN meetings pm ON pm.id=prev.meeting_id
        WHERE tc.current_id=a.id AND pm.deleted_at IS NULL AND pm.group_id=m.group_id) previous
      FROM action_items a JOIN meetings m ON a.meeting_id=m.id
      WHERE m.deleted_at IS NULL AND m.status='done' AND m.group_id=?
      ORDER BY startedAt DESC,m.id,a.created_at DESC LIMIT 250`,
      )
      .all(groupId) as Omit<MemoryTask, 'history'>[];
    const byId = new Map<string, TaskRevision[]>();
    const revisions = this.db
      .prepare(
        `SELECT task_id id,at,text,owner,deadline,status FROM task_revisions
      WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY seq DESC`,
      )
      .all(JSON.stringify(tasks.map((t) => t.id))) as (TaskRevision & { id: string })[];
    for (const { id, ...entry } of revisions) {
      const list = byId.get(id) ?? [];
      list.push(entry);
      byId.set(id, list);
    }
    return tasks.map((t) => ({ ...t, history: byId.get(t.id) ?? [] }));
  }

  continueTask(group: string, previous: string, current: string, undo: boolean) {
    this.db.transaction(() => {
      const tasks = this.memory(group);
      const a = tasks.find((t) => t.id === previous),
        b = tasks.find((t) => t.id === current);
      if (
        !a ||
        !b ||
        a.meetingId === b.meetingId ||
        Date.parse(a.startedAt) >= Date.parse(b.startedAt)
      )
        throw new Error('Meeting history changed. Reopen preparation.');
      if (undo) {
        if (b.previous !== a.id || a.status !== 'done')
          throw new Error('Link has already changed.');
        this.db.prepare('DELETE FROM task_continuations WHERE current_id=?').run(current);
        this.db.prepare("UPDATE action_items SET status='open' WHERE id=?").run(previous);
      } else {
        if (a.status !== 'open' || b.status !== 'open' || b.previous)
          throw new Error('This task is no longer available.');
        this.db
          .prepare('INSERT INTO task_continuations(current_id,previous_id) VALUES(?,?)')
          .run(current, previous);
        this.db.prepare("UPDATE action_items SET status='done' WHERE id=?").run(previous);
      }
    })();
  }

  reviewedIds(ids: string[]) {
    return new Set(
      this.db
        .prepare(
          'SELECT meeting_id FROM reviewed_meetings WHERE meeting_id IN (SELECT value FROM json_each(?))',
        )
        .pluck()
        .all(JSON.stringify(ids)) as string[],
    );
  }
  pending(group: string | null, speaker: string | null) {
    return this.db
      .prepare(
        `SELECT m.id,m.title,coalesce(m.started_at,'') startedAt FROM meetings m
      WHERE m.deleted_at IS NULL AND m.status='done'
      AND NOT EXISTS (SELECT 1 FROM reviewed_meetings r WHERE r.meeting_id=m.id)
      AND (@group IS NULL OR m.group_id=@group)
      AND (@speaker IS NULL OR EXISTS (SELECT 1 FROM meeting_speakers sp WHERE sp.meeting_id=m.id AND sp.roster_speaker_id=@speaker))
      ORDER BY coalesce(m.started_at,m.created_at) DESC,m.id`,
      )
      .all({ group, speaker }) as { id: string; title: string; startedAt: string }[];
  }
  recent(groupId: string | null, offset: number, speakerId: string | null = null) {
    return this.db
      .prepare(
        `SELECT m.id,m.slug,m.title,m.started_at startedAt,m.group_id groupId,g.name groupName,r.meeting_id AS reviewed
    FROM meetings m LEFT JOIN groups g ON m.group_id=g.id LEFT JOIN reviewed_meetings r ON m.id=r.meeting_id
    WHERE m.deleted_at IS NULL AND m.status='done' AND (? IS NULL OR m.group_id=?)
    AND (? IS NULL OR EXISTS (SELECT 1 FROM meeting_speakers sp
      WHERE sp.meeting_id=m.id AND sp.roster_speaker_id=?))
    ORDER BY coalesce(m.started_at,m.created_at) DESC,m.id LIMIT 25 OFFSET ?`,
      )
      .all(groupId, groupId, speakerId, speakerId, offset) as {
      id: string;
      slug: string;
      title: string;
      startedAt: string | null;
      groupId: string | null;
      groupName: string | null;
      reviewed: string | null;
    }[];
  }
  searchPrivate(query: string): PrivateMatch[] {
    if (!query.trim()) return [];
    return this.db
      .prepare(
        `SELECT id,title,substr(personal_notes,max(1,instr(lower(personal_notes),lower(@q))-48),160) snippet
     FROM meetings WHERE deleted_at IS NULL AND instr(lower(personal_notes),lower(@q))>0 ORDER BY started_at DESC LIMIT 40`,
      )
      .all({ q: query.trim() }) as PrivateMatch[];
  }
}
