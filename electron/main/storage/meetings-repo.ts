import type { DraftKind } from '../../shared/meeting-insights.js';
import { JournalRepo } from './journal-repo.js';
import type Database from 'better-sqlite3';
import { meetingInstant } from '../lib/meeting-instant.js';
import { FacetedMeetings } from '../search/facets.js';
import type { CalendarEventSnapshot } from '../calendar/service.js';

export interface MeetingRow {
  id: string; slug: string; title: string;
  groupId: string | null; groupName: string | null;
  startedAt: string | null; durationS: number | null;
  audioPath: string; status: string; pipelineStage: string;
  stageStartedAt: string | null;
  /** Set when `status === 'failed'`: the error string from the stage that
   *  threw (e.g. "speech engine: not ready ..."). NULL otherwise. Cleared on any
   *  transition back to a non-failed status. */
  errorMessage: string | null;
  skipSpeakerId: boolean;
  /** ISO timestamp of soft-delete. NULL = live. Rows with a non-null
   *  `deletedAt` are hidden from `listAll()` but still accessible via
   *  `findById()` so the undo-delete toast can restore them. */
  deletedAt: string | null;
  createdAt: string; updatedAt: string;
  titleExplicit?: boolean;
}

export interface MeetingInsert {
  id: string; slug: string; title: string;
  startedAt: string | null; durationS: number | null;
  audioPath: string; status: string; pipelineStage: string;
  groupId?: string | null;
  titleExplicit?: boolean;
}

export type MeetingListFilter = 'all' | 'pending' | 'processing' | 'done' | 'failed';
/** listIds also takes `unnamedVoices`: finished meetings with at least one
 *  voice not linked to the roster, i.e. unidentifiedCount > 0 (#252). It is
 *  an ID-snapshot filter for Needs attention, not a browse filter. */
export type MeetingIdsFilter = MeetingListFilter | 'unnamedVoices';
export type MeetingListSort = 'newest' | 'oldest' | 'longest' | 'title';

export interface MeetingListQuery {
  filter: MeetingListFilter;
  sort: MeetingListSort;
  /** undefined = all, null = ungrouped, string = one named group. */
  groupId?: string | null;
  cursor?: string;
  /** Positive integer; defaults to 50 and caps at 100. */
  pageSize?: number;
}

export interface MeetingPage { rows: MeetingRow[]; nextCursor: string | null; }
export interface MeetingCounts { all: number; pending: number; processing: number; done: number; failed: number; }

// Only these internal fragments can enter SQL. Values (including cursor values)
// are always bound parameters. Unknown statuses remain in the last bucket.
const STATUS_RANK_SQL = `CASE status WHEN 'pending' THEN 0 WHEN 'awaiting_user' THEN 1
  WHEN 'processing' THEN 2 WHEN 'failed' THEN 3 WHEN 'done' THEN 4 ELSE 9 END`;
const FILTER_SQL: Record<MeetingListFilter, string> = {
  all: '1', pending: "status = 'pending'", processing: "status IN ('awaiting_user', 'processing')",
  done: "status = 'done'", failed: "status = 'failed'",
};

type SortValue = string | number | null;
interface SortColumn {
  sql: string;
  field: string;
  direction: 'ASC' | 'DESC';
  type: 'string' | 'number';
  nullable?: boolean;
}
const NEWEST: SortColumn = { sql: 'started_at', field: 'started_at', direction: 'DESC', type: 'string', nullable: true };
const SORT_COLUMNS: Record<MeetingListSort, readonly SortColumn[]> = {
  newest: [NEWEST],
  oldest: [{ ...NEWEST, direction: 'ASC' }],
  longest: [{ sql: 'duration_s', field: 'duration_s', direction: 'DESC', type: 'number', nullable: true }, NEWEST],
  title: [{ sql: 'title COLLATE NOCASE', field: 'title', direction: 'ASC', type: 'string' }, NEWEST],
};
const RANK_COLUMN: SortColumn = { sql: STATUS_RANK_SQL, field: 'browse_status_rank', direction: 'ASC', type: 'number' };
const ID_COLUMN: SortColumn = { sql: 'id', field: 'id', direction: 'ASC', type: 'string' };

interface MeetingCursor {
  v: 1;
  scope?: string;
  statusRank: number;
  // The sort tag rejects reuse with a different sort; values contain every
  // ordered column before the immutable ID, including secondary recency.
  sortValue: { sort: MeetingListSort; values: SortValue[] };
  id: string;
}

function filterSql(filter: MeetingListFilter): string {
  if (!Object.hasOwn(FILTER_SQL, filter)) throw new Error('Invalid meeting filter');
  return FILTER_SQL[filter];
}

// Same rule as unidentifiedCount() in ipc/meeting-speakers.ts (a link with no
// roster speaker), answered from the (meeting_id, local_label) primary key.
const UNNAMED_VOICES_SQL = `status = 'done' AND EXISTS (SELECT 1 FROM meeting_speakers ms
  WHERE ms.meeting_id = meetings.id AND ms.roster_speaker_id IS NULL)`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scopeKey(groupId: string | null | undefined): string {
  return groupId === undefined ? 'all' : groupId === null ? 'ungrouped' : `group:${groupId}`;
}

function groupSql(groupId: string | null | undefined, params: Record<string, SortValue>): string {
  if (groupId === undefined) return '1';
  if (groupId === null) return 'group_id IS NULL';
  if (typeof groupId !== 'string' || !/^[0-9a-f-]{36}$/i.test(groupId)) throw new Error('Invalid group ID');
  params.groupId = groupId;
  return 'group_id = @groupId';
}

function decodeCursor(encoded: string, sort: MeetingListSort, scope: string): MeetingCursor {
  const invalid = () => new Error('Invalid meeting cursor');
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw invalid();
  const bytes = Buffer.from(encoded, 'base64url');
  if (bytes.toString('base64url') !== encoded) throw invalid();
  let cursor: unknown;
  try { cursor = JSON.parse(bytes.toString('utf8')); } catch { throw invalid(); }
  if (!isRecord(cursor) || cursor.v !== 1
    || ![0, 1, 2, 3, 4, 9].includes(cursor.statusRank as number)
    || typeof cursor.id !== 'string' || cursor.id.length === 0
    || (cursor.scope ?? 'all') !== scope
    || !isRecord(cursor.sortValue) || cursor.sortValue.sort !== sort
    || !Array.isArray(cursor.sortValue.values)) throw invalid();
  const values = cursor.sortValue.values;
  const columns = SORT_COLUMNS[sort];
  if (values.length !== columns.length || !columns.every((column, i) =>
    values[i] === null ? column.nullable : typeof values[i] === column.type
      && (column.type !== 'number' || Number.isFinite(values[i])))) throw invalid();
  return cursor as unknown as MeetingCursor;
}

/** Lexicographic continuation for mixed ASC/DESC columns. IS compares nulls
 *  safely (and honors NOCASE); a non-null cursor also admits the trailing null
 *  group. A null cursor only advances via later tie-break columns. */
function afterCursor(columns: readonly SortColumn[], values: SortValue[], params: Record<string, SortValue>): string {
  const equal: string[] = [];
  const after: string[] = [];
  columns.forEach((column, i) => {
    const value = values[i]!;
    const parameter = `cursor${i}`;
    params[parameter] = value;
    if (value !== null) {
      const comparison = `${column.sql} ${column.direction === 'ASC' ? '>' : '<'} @${parameter}`;
      const next = column.nullable ? `(${comparison} OR ${column.sql} IS NULL)` : comparison;
      after.push(`(${[...equal, next].join(' AND ')})`);
    }
    equal.push(`${column.sql} IS @${parameter}`);
  });
  return `(${after.join(' OR ')})`;
}

function rowToMeeting(r: Record<string, unknown>): MeetingRow {
  return {
    id: r.id as string,
    slug: r.slug as string,
    title: r.title as string,
    groupId: (r.group_id as string) ?? null,
    groupName: (r.group_name as string) ?? null,
    startedAt: (r.started_at as string | null)?.includes('T')
      ? meetingInstant(r.started_at as string, r.audio_path as string) : (r.started_at as string) ?? null,
    durationS: (r.duration_s as number) ?? null,
    audioPath: r.audio_path as string,
    status: r.status as string,
    pipelineStage: r.pipeline_stage as string,
    stageStartedAt: (r.stage_started_at as string) ?? null,
    errorMessage: (r.error_message as string) ?? null,
    skipSpeakerId: Boolean((r.skip_speaker_id as number | undefined) ?? 0),
    deletedAt: (r.deleted_at as string) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    titleExplicit: !!r.title_explicit,
  };
}

export class MeetingsRepo {
  facetedSearch(): FacetedMeetings { return new FacetedMeetings(this.db); }
  readonly journal: JournalRepo;
  constructor(private readonly db: Database.Database) {
    this.journal = new JournalRepo(db);
    db.function('mn_instant', (value, fallback, audioPath) => {
      const instant = Date.parse(meetingInstant(value as string, audioPath as string) ?? meetingInstant(fallback as string) ?? '');
      return Number.isFinite(instant) ? instant : null;
    });
  }

  insert(m: MeetingInsert): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO meetings (id, slug, title, started_at, duration_s, audio_path, status, pipeline_stage, group_id, title_explicit, created_at, updated_at)
      VALUES (@id, @slug, @title, @startedAt, @durationS, @audioPath, @status, @pipelineStage,
        (SELECT id FROM groups WHERE id = @groupId), @titleExplicit, @createdAt, @updatedAt)
    `).run({ ...m, startedAt: m.startedAt?.includes('T') ? meetingInstant(m.startedAt, m.audioPath) : m.startedAt,
      groupId: m.groupId ?? null, titleExplicit: m.titleExplicit ? 1 : 0, createdAt: now, updatedAt: now });
  }

  findByAudioPath(audioPath: string): MeetingRow | null {
    const row = this.db.prepare('SELECT * FROM meetings WHERE audio_path = ?').get(audioPath) as Record<string, unknown> | undefined;
    return row ? rowToMeeting(row) : null;
  }

  findById(id: string): (MeetingRow & { personalNotes: string }) | null {
    const row = this.db.prepare(`SELECT meetings.*, (SELECT name FROM groups WHERE id = meetings.group_id) AS group_name
      FROM meetings WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? { ...rowToMeeting(row), personalNotes: row.personal_notes as string } : null;
  }

  drafts(id:string) {
    const rows=this.db.prepare('SELECT kind,baseline,body FROM note_drafts WHERE meeting_id=? UNION ALL SELECT kind,baseline,body FROM followup_drafts WHERE meeting_id=?').all(id,id) as {kind:string;baseline:string;body:string}[];
    return Object.fromEntries(rows.map(row=>[row.kind,row]));
  }

  saveDraft(id:string,kind:DraftKind,draft:{baseline:string;body:string}|null) {
    const table = kind === 'summary' || kind === 'personal' ? 'note_drafts' : 'followup_drafts';
    if(!draft)return this.db.prepare(`DELETE FROM ${table} WHERE meeting_id=? AND kind=?`).run(id,kind).changes;
    return this.db.prepare(`INSERT INTO ${table}(meeting_id,kind,baseline,body)
      SELECT id,?,?,? FROM meetings WHERE id=? AND deleted_at IS NULL
      ON CONFLICT(meeting_id,kind) DO UPDATE SET body=excluded.body,baseline=excluded.baseline`)
      .run(kind,draft.baseline,draft.body,id).changes;
  }

  savePersonalNotes(id: string, expected: string, text: string): { saved: boolean; text: string } {
    const result = this.db.prepare(`UPDATE meetings SET personal_notes = ?
      WHERE id = ? AND deleted_at IS NULL AND personal_notes = ?`).run(text, id, expected);
    if (result.changes) return { saved: true, text };
    const current = this.findById(id);
    if (!current || current.deletedAt) throw new Error('Meeting no longer exists');
    return { saved: current.personalNotes === text, text: current.personalNotes };
  }

  listAll(): MeetingRow[] {
    // Soft-deleted rows are in the DB until the purge job runs — hide them
    // from all user-facing listings. findById() still returns them for the
    // undo-delete path.
    const rows = this.db.prepare(
      `SELECT meetings.*, (SELECT name FROM groups WHERE id = meetings.group_id) AS group_name
       FROM meetings WHERE deleted_at IS NULL ORDER BY COALESCE(started_at, created_at) DESC`,
    ).all() as Record<string, unknown>[];
    return rows.map(rowToMeeting);
  }

  /** Live browse rows, status bucket first and ID last. Null dates/durations
   *  always sink within a bucket; title and longest break ties by newest.
   *  Cursors describe values, not row lookups, so deleting the anchor is safe.
   *  This is not a snapshot: callers must restart after changing the query or
   *  refreshing sort/status values that may move rows across the cursor. */
  listPage(query: MeetingListQuery): MeetingPage {
    const filter = filterSql(query.filter);
    if (!Object.hasOwn(SORT_COLUMNS, query.sort)) throw new Error('Invalid meeting sort');
    const requestedSize = query.pageSize === undefined ? 50 : query.pageSize;
    if (!Number.isInteger(requestedSize) || requestedSize < 1) throw new Error('Invalid meeting page size');
    const pageSize = Math.min(requestedSize, 100);
    const selectedColumns = SORT_COLUMNS[query.sort];
    const columns = [RANK_COLUMN, ...selectedColumns, ID_COLUMN];
    const params: Record<string, SortValue> = { limit: pageSize + 1 };
    const group = groupSql(query.groupId, params);
    const scope = scopeKey(query.groupId);
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor, query.sort, scope);
    const continuation = cursor ? `AND ${afterCursor(columns,
      [cursor.statusRank, ...cursor.sortValue.values, cursor.id], params)}` : '';
    const order = columns.map((column) =>
      `${column.sql} ${column.direction}${column.nullable ? ' NULLS LAST' : ''}`).join(', ');
    const result = this.db.prepare(`
      SELECT meetings.*, (SELECT name FROM groups WHERE id = meetings.group_id) AS group_name,
        ${STATUS_RANK_SQL} AS browse_status_rank FROM meetings
      WHERE deleted_at IS NULL AND ${filter} AND ${group} ${continuation}
      ORDER BY ${order} LIMIT @limit
    `).all(params) as Record<string, unknown>[];
    const hasMore = result.length > pageSize;
    const rows = result.slice(0, pageSize);
    const last = rows[rows.length - 1];
    const next: MeetingCursor | null = hasMore && last ? {
      v: 1, ...(scope !== 'all' ? { scope } : {}), statusRank: last.browse_status_rank as number,
      sortValue: { sort: query.sort, values: selectedColumns.map((column) => last[column.field] as SortValue) },
      id: last.id as string,
    } : null;
    return { rows: rows.map(rowToMeeting), nextCursor: next ? Buffer.from(JSON.stringify(next)).toString('base64url') : null };
  }

  /** Global live totals, independent of the current browse page/filter. */
  counts(groupId?: string | null): MeetingCounts {
    const params: Record<string, SortValue> = {};
    const group = groupSql(groupId, params);
    return this.db.prepare(`
      SELECT COUNT(*) AS "all",
        COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending,
        COUNT(CASE WHEN status IN ('awaiting_user', 'processing') THEN 1 END) AS processing,
        COUNT(CASE WHEN status = 'done' THEN 1 END) AS done,
        COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed
      FROM meetings WHERE deleted_at IS NULL AND ${group}
    `).get(params) as MeetingCounts;
  }

  /** Exact live-ID snapshot for bulk selection, in deterministic ID order. */
  listIds(filter: MeetingIdsFilter, groupId?: string | null): string[] {
    const params: Record<string, SortValue> = {};
    const group = groupSql(groupId, params);
    const where = filter === 'unnamedVoices' ? UNNAMED_VOICES_SQL : filterSql(filter);
    const rows = this.db.prepare(`
      SELECT id FROM meetings WHERE deleted_at IS NULL AND ${where} AND ${group} ORDER BY id ASC
    `).all(params) as { id: string }[];
    return rows.map((row) => row.id);
  }

  /** Hydrate live rows in first-occurrence input order; omit missing/deleted
   *  IDs and duplicates. Each SQL statement binds at most 900 IDs. */
  findByIds(ids: string[]): MeetingRow[] {
    const uniqueIds = [...new Set(ids)];
    const found = new Map<string, MeetingRow>();
    for (let i = 0; i < uniqueIds.length; i += 900) {
      const chunk = uniqueIds.slice(i, i + 900);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = this.db.prepare(
        `SELECT meetings.*, (SELECT name FROM groups WHERE id = meetings.group_id) AS group_name
         FROM meetings WHERE deleted_at IS NULL AND id IN (${placeholders})`,
      ).all(...chunk) as Record<string, unknown>[];
      for (const row of rows) {
        const meeting = rowToMeeting(row);
        found.set(meeting.id, meeting);
      }
    }
    return uniqueIds.flatMap((id) => { const row = found.get(id); return row ? [row] : []; });
  }

  /** Returns meetings whose effective start time falls within
   *  [startIso, endIso]. Inclusive on both ends. Used by the weekly-
   *  summary view to gather meetings for one ISO week. Soft-deleted
   *  rows are excluded.
   *
   *  Effective start time is `COALESCE(started_at, created_at)` —
   *  the recording pipeline doesn't always set `started_at` (it's
   *  populated from audio metadata via ffprobe and from the
   *  `recording-YYYYMMDD-HHMMSS-...` filename when present, but
   *  legacy rows + some Audio Hijack imports leave it NULL). Falling
   *  back to `created_at` makes those rows visible in the weekly view
   *  rather than silently disappearing — created_at lands within a
   *  few minutes of the real start time in practice. */
  listInRange(startIso: string, endIso: string): MeetingRow[] {
    const rows = this.db.prepare(`
      SELECT * FROM meetings
      WHERE deleted_at IS NULL
        AND mn_instant(started_at, created_at, audio_path) >= ?
        AND mn_instant(started_at, created_at, audio_path) <= ?
      ORDER BY mn_instant(started_at, created_at, audio_path) ASC, id ASC
    `).all(Date.parse(startIso), Date.parse(endIso)) as Record<string, unknown>[];
    return rows.map(r => ({ ...rowToMeeting(r), startedAt: meetingInstant(r.started_at as string, r.audio_path as string) ?? meetingInstant(r.created_at as string) }));
  }

  findNonTerminal(): MeetingRow[] {
    const rows = this.db.prepare(
      "SELECT * FROM meetings WHERE pipeline_stage != 'done' AND deleted_at IS NULL",
    ).all() as Record<string, unknown>[];
    return rows.map(rowToMeeting);
  }

  /** Meetings to auto-resume on launch: in-progress, never failed. */
  findResumable(): MeetingRow[] {
    const rows = this.db.prepare(
      "SELECT * FROM meetings WHERE pipeline_stage != 'done' AND status = 'processing' AND deleted_at IS NULL",
    ).all() as Record<string, unknown>[];
    return rows.map(rowToMeeting);
  }

  /** Rows in the soft-delete limbo, optionally older than a given ISO
   *  timestamp. The main process's periodic purge passes a cutoff so it
   *  only hard-deletes entries past the undo window. */
  findSoftDeleted(olderThanIso?: string): MeetingRow[] {
    const sql = olderThanIso
      ? 'SELECT * FROM meetings WHERE deleted_at IS NOT NULL AND deleted_at < ?'
      : 'SELECT * FROM meetings WHERE deleted_at IS NOT NULL';
    const stmt = this.db.prepare(sql);
    const rows = (olderThanIso ? stmt.all(olderThanIso) : stmt.all()) as Record<string, unknown>[];
    return rows.map(rowToMeeting);
  }

  updateStage(id: string, stage: string): void {
    const now = new Date().toISOString();
    this.db.prepare(
      'UPDATE meetings SET pipeline_stage = ?, stage_started_at = ?, updated_at = ? WHERE id = ?',
    ).run(stage, now, now, id);
  }

  /** Notes-first marker (#252): voices were named after the notes were
   *  written with unresolved speaker labels. Cleared when notes are regenerated. */
  markNamesChangedSinceNotes(id: string): void {
    this.db.prepare('INSERT OR REPLACE INTO notes_names_changed (meeting_id, changed_at) VALUES (?, ?)')
      .run(id, new Date().toISOString());
  }

  clearNamesChangedSinceNotes(id: string): void {
    this.db.prepare('DELETE FROM notes_names_changed WHERE meeting_id = ?').run(id);
  }

  namesChangedSinceNotes(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM notes_names_changed WHERE meeting_id = ?').get(id);
  }

  updateTitle(id: string, title: string, explicit = true): void {
    this.db.prepare('UPDATE meetings SET title = ?, title_explicit = ?, updated_at = ? WHERE id = ?')
      .run(title, explicit ? 1 : 0, new Date().toISOString(), id);
  }

  updateStatus(id: string, status: string): void {
    // Any move away from 'failed' clears the stale error so a retried or
    // resumed meeting doesn't keep showing the old failure reason.
    this.db.prepare(
      'UPDATE meetings SET status = ?, error_message = NULL, updated_at = ? WHERE id = ?',
    ).run(status, new Date().toISOString(), id);
  }

  /** Mark a meeting failed and record why. Keeps the error string the
   *  pipeline caught so the detail view can explain the failure. */
  recordFailure(id: string, message: string): void {
    this.recordProcessingEvent(id, 'failure', this.findById(id)?.pipelineStage ?? 'discovered', message);
    this.db.prepare(
      "UPDATE meetings SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?",
    ).run(message, new Date().toISOString(), id);
  }

  recordProcessingEvent(id: string, kind: 'failure' | 'retry', stage: string, message: string): void {
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO processing_history(meeting_id,created_at,kind,stage,message) VALUES(?,?,?,?,?)')
        .run(id, new Date().toISOString(), kind, stage, message.slice(0, 4096));
      this.db.prepare('DELETE FROM processing_history WHERE meeting_id=? AND id NOT IN (SELECT id FROM processing_history WHERE meeting_id=? ORDER BY id DESC LIMIT 20)').run(id, id);
    })();
  }

  processingHistory(id: string): { createdAt: string; kind: string; stage: string; message: string }[] {
    return this.db.prepare('SELECT created_at AS createdAt,kind,stage,message FROM processing_history WHERE meeting_id=? ORDER BY id DESC LIMIT 20').all(id) as { createdAt: string; kind: string; stage: string; message: string }[];
  }

  updateDuration(id: string, durationS: number): void {
    this.db.prepare('UPDATE meetings SET duration_s = ?, updated_at = ? WHERE id = ?')
      .run(durationS, new Date().toISOString(), id);
  }

  updateSkipSpeakerId(id: string, skip: boolean): void {
    this.db.prepare('UPDATE meetings SET skip_speaker_id = ?, updated_at = ? WHERE id = ?')
      .run(skip ? 1 : 0, new Date().toISOString(), id);
  }

  /** Soft-delete: mark the row hidden but keep it around so the undo-delete
   *  toast can restore it. File moves to the trash dir happen in the IPC
   *  handler because they need the library root / audio paths. */
  softDelete(id: string): void {
    this.db.prepare('UPDATE meetings SET deleted_at = ?, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), new Date().toISOString(), id);
  }

  /** Clear the deleted_at stamp — user clicked Undo. */
  restore(id: string): void {
    this.db.prepare('UPDATE meetings SET deleted_at = NULL, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
  }

  /** Hard-delete: remove the row. Foreign keys in `meeting_speakers` and
   *  `action_items` cascade (see migrations.ts), so associated rows vacate
   *  automatically. File cleanup is the caller's job. Used by the purge
   *  job that runs on startup + on a timer to empty the trash. */
  hardDelete(id: string): void {
    this.db.prepare('DELETE FROM meetings WHERE id = ?').run(id);
  }

  /** Case-insensitive title substring search, newest first. Powers the
   *  Cmd+K palette's title tier — pushed down to SQL so a keystroke
   *  doesn't materialize the whole library via listAll(). Parameter-
   *  bound; excludes soft-deleted rows. */
  searchByTitle(q: string, limit: number, groupId?: string | null): MeetingRow[] {
    // Escape LIKE metacharacters so the palette matches the user's text
    // literally — "50%" or "q_2" must behave like the old .includes()
    // substring match, not as SQL wildcards.
    const escaped = q.replace(/[\\%_]/g, (c) => `\\${c}`);
    const params: Record<string, SortValue> = { query: escaped, limit };
    const group = groupSql(groupId, params);
    const rows = this.db.prepare(`
      SELECT meetings.*, (SELECT name FROM groups WHERE id = meetings.group_id) AS group_name FROM meetings
      WHERE deleted_at IS NULL AND ${group} AND title LIKE '%'||@query||'%' ESCAPE '\\' COLLATE NOCASE
      ORDER BY COALESCE(started_at, created_at) DESC
      LIMIT @limit
    `).all(params) as Record<string, unknown>[];
    return rows.map(rowToMeeting);
  }

  /** Resolve a set of folder slugs (e.g. from ripgrep content hits) to
   *  their live meeting rows in one round-trip. Parameter-bound IN list,
   *  chunked to stay under SQLite's default 999-variable limit. Excludes
   *  soft-deleted rows, matching listAll(). */
  findBySlugs(slugs: string[], groupId?: string | null): MeetingRow[] {
    const CHUNK = 900;
    const out: MeetingRow[] = [];
    for (let i = 0; i < slugs.length; i += CHUNK) {
      const chunk = slugs.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = this.db.prepare(
        `SELECT meetings.*, (SELECT name FROM groups WHERE id = meetings.group_id) AS group_name
         FROM meetings WHERE deleted_at IS NULL AND slug IN (${placeholders})`,
      ).all(...chunk) as Record<string, unknown>[];
      out.push(...rows.map(rowToMeeting).filter((row) =>
        groupId === undefined || (groupId === null ? row.groupId === null : row.groupId === groupId)));
    }
    return out;
  }

  /** All rows where `started_at` is unset. Used by the startup backfill
   *  job that parses the timestamp out of the audio filename. */
  findMissingStartedAt(): { id: string; audioPath: string }[] {
    const rows = this.db.prepare(
      'SELECT id, audio_path FROM meetings WHERE started_at IS NULL AND deleted_at IS NULL',
    ).all() as Array<{ id: string; audio_path: string }>;
    return rows.map((r) => ({ id: r.id, audioPath: r.audio_path }));
  }

  /** Set `started_at` directly. Backfill path only — normal inserts
   *  pass startedAt through `insert()`. Touches updated_at so the
   *  weekly aggregator's input-hash invalidation picks up the change. */
  setStartedAt(id: string, startedAtIso: string): void {
    this.db.prepare('UPDATE meetings SET started_at = ?, updated_at = ? WHERE id = ?')
      .run(meetingInstant(startedAtIso, this.findById(id)?.audioPath), new Date().toISOString(), id);
  }

  /** Keeps the calendar event a recording started in (#253). Attendees are
   *  display names; callers never pass e-mail addresses. */
  setCalendarEvent(id: string, event: CalendarEventSnapshot): void {
    this.db.prepare(`
      INSERT INTO meeting_calendar_events (meeting_id, title, starts_at, ends_at, attendees_json, series_id)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(meeting_id) DO UPDATE SET title = excluded.title, starts_at = excluded.starts_at,
        ends_at = excluded.ends_at, attendees_json = excluded.attendees_json, series_id = excluded.series_id
    `).run(id, event.title, event.start, event.end, JSON.stringify(event.attendees), event.seriesId);
  }

  calendarEventFor(id: string): CalendarEventSnapshot | null {
    const r = this.db.prepare('SELECT * FROM meeting_calendar_events WHERE meeting_id = ?').get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    let attendees: string[] = [];
    try {
      const parsed = JSON.parse(r.attendees_json as string) as unknown;
      if (Array.isArray(parsed)) attendees = parsed.filter((n): n is string => typeof n === 'string');
    } catch { /* unreadable row reads as no attendees */ }
    return { title: r.title as string, start: r.starts_at as string, end: r.ends_at as string,
      attendees, seriesId: (r.series_id as string | null) ?? null };
  }
}
