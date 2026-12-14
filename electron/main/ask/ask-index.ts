import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { meetingFolderPath } from '../storage/meeting-folder.js';
import { chunkSummary, chunkTranscript, type Passage } from './passages.js';

export interface IndexedMeeting { id: string; slug: string }
export interface PassageHit extends Passage { meetingId: string; rank: number }
/** Narrows a search: only these meetings, only notes or only transcript. */
export interface PassageFilter { meetingIds?: readonly string[]; kind?: Passage['kind'] }

/** Full-text index over every meeting's notes and transcript, kept in the
 *  library database. It is a cache of files on disk: `sync` rebuilds only the
 *  meetings whose files changed, and dropping both tables loses nothing. */
export class AskIndex {
  constructor(private readonly db: Database.Database, private readonly libraryRoot: string) {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS ask_passages USING fts5(
        body, meeting_id UNINDEXED, kind UNINDEXED, start_s UNINDEXED, heading UNINDEXED,
        tokenize = 'porter unicode61 remove_diacritics 2');
      CREATE TABLE IF NOT EXISTS ask_indexed (meeting_id TEXT PRIMARY KEY, stamp TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS purge_ask AFTER DELETE ON meetings BEGIN
        DELETE FROM ask_passages WHERE meeting_id=OLD.id;
        DELETE FROM ask_indexed WHERE meeting_id=OLD.id;
      END;
    `);
    // Repair stale cache entries left by earlier versions without reading meeting files.
    if (db.prepare('SELECT 1 FROM ask_indexed WHERE meeting_id NOT IN (SELECT id FROM meetings) LIMIT 1').get()) {
      db.transaction(() => {
        db.exec('DELETE FROM ask_passages WHERE meeting_id NOT IN (SELECT id FROM meetings)');
        db.exec('DELETE FROM ask_indexed WHERE meeting_id NOT IN (SELECT id FROM meetings)');
      })();
    }
  }

  /** Size and modified time of the two source files; changes when either does. */
  private stamp(slug: string): string {
    const folder = meetingFolderPath(this.libraryRoot, slug);
    return ['summary.md', 'transcript.md'].map((name) => {
      try { const stat = fs.statSync(path.join(folder, name)); return `${stat.size}:${stat.mtimeMs}`; } catch { return '-'; }
    }).join('|');
  }

  /** Bring the index in line with the library. Yields between meetings so a
   *  first build over a large library does not freeze the app. */
  async sync(meetings: readonly IndexedMeeting[], signal?: AbortSignal, scoped = false): Promise<{ updated: number; removed: number }> {
    const known = new Map<string,string>();
    // A partial refresh can neither scan nor prune unrelated meetings.
    if (scoped) {
      const lookup = this.db.prepare('SELECT stamp FROM ask_indexed WHERE meeting_id = ?');
      for (const {id} of meetings) {
        const row = lookup.get(id) as {stamp:string} | undefined;
        if (row) known.set(id,row.stamp);
      }
    } else {
      for (const row of this.db.prepare('SELECT meeting_id AS id, stamp FROM ask_indexed').all() as {id:string;stamp:string}[]) known.set(row.id,row.stamp);
    }
    const remove = this.db.prepare('DELETE FROM ask_passages WHERE meeting_id = ?');
    const forget = this.db.prepare('DELETE FROM ask_indexed WHERE meeting_id = ?');
    const insert = this.db.prepare('INSERT INTO ask_passages (body, meeting_id, kind, start_s, heading) VALUES (?, ?, ?, ?, ?)');
    const remember = this.db.prepare('INSERT INTO ask_indexed (meeting_id, stamp) VALUES (?, ?) ON CONFLICT(meeting_id) DO UPDATE SET stamp = excluded.stamp');
    const replace = this.db.transaction((id: string, stamp: string, passages: Passage[]) => {
      remove.run(id);
      for (const p of passages) insert.run(p.text, id, p.kind, p.startS, p.heading);
      remember.run(id, stamp);
    });
    let updated = 0;
    let scanned = 0;
    for (const meeting of meetings) {
      if (++scanned % 100 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      signal?.throwIfAborted();
      const stamp = this.stamp(meeting.slug);
      const previous = known.get(meeting.id);
      known.delete(meeting.id);
      if (previous === stamp) continue;
      signal?.throwIfAborted();
      const folder = meetingFolderPath(this.libraryRoot, meeting.slug);
      const read = (name: string): string => { try { return fs.readFileSync(path.join(folder, name), 'utf8'); } catch { return ''; } };
      replace(meeting.id, stamp, [...chunkSummary(read('summary.md')), ...chunkTranscript(read('transcript.md'))]);
      updated++;
      if (updated % 5 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    // Whatever is left was deleted, trashed or belongs to another library.
    const drop = this.db.transaction((ids: string[]) => { for (const id of ids) { remove.run(id); forget.run(id); } });
    drop([...known.keys()]); const removed = known.size;
    return { updated, removed };
  }

  /** Best passages for an FTS5 MATCH expression, best first, with at most
   *  `perMeeting` from any one meeting so one long meeting cannot crowd out
   *  the rest. `filter.meetingIds` keeps only those meetings' passages (an
   *  empty list matches nothing) and `filter.kind` only notes or only
   *  transcript passages; both apply before the limit. */
  search(match: string, limit = 10, perMeeting = 3, filter: PassageFilter = {}): PassageHit[] {
    if (filter.meetingIds && filter.meetingIds.length === 0) return [];
    const where = ['ask_passages MATCH @match'];
    const params: Record<string, string | number> = { match, take: limit * 6 };
    if (filter.meetingIds) {
      where.push('meeting_id IN (SELECT value FROM json_each(@ids))');
      params.ids = JSON.stringify(filter.meetingIds);
    }
    if (filter.kind) { where.push('kind = @kind'); params.kind = filter.kind; }
    const rows = this.db.prepare(`
      SELECT body AS text, meeting_id AS meetingId, kind, start_s AS startS, heading, bm25(ask_passages) AS rank
      FROM ask_passages WHERE ${where.join(' AND ')} ORDER BY rank LIMIT @take`).all(params) as PassageHit[];
    const taken = new Map<string, number>(), hits: PassageHit[] = [];
    for (const row of rows) {
      const count = taken.get(row.meetingId) ?? 0;
      if (count >= perMeeting) continue;
      taken.set(row.meetingId, count + 1);
      hits.push(row);
      if (hits.length === limit) break;
    }
    return hits;
  }
}
