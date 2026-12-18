// electron/main/meetings/split.ts
//
// "Split recording…": turn one meeting whose recording holds two meetings
// (the user forgot to stop and walked into the next call) into two meetings,
// at a time the user confirmed.
//
// The mixed file and each existing stem are cut with `-c copy` (no
// re-encode) into new `recording-<UTC start>-<8hex>` files beside the
// original. Part 2's filename clock is the original start + the split point,
// so cataloging gives it the right started_at. Both parts are cataloged like
// any new recording and queued from the start. The original meeting, with
// its audio and stems, moves to Trash, where it can be restored.
//
// Safety:
// - Nothing is touched until every new file has been written and checked;
//   if anything fails before the original is trashed, the new files and rows
//   are removed and the original stays as it was.
// - Files are cut to temp names the Library watcher ignores. Each part's
//   meeting row is created (probing the temp file) BEFORE its files are
//   renamed into place, so when the watcher sees a final file the row already
//   exists and the watcher's catalog call is a no-op.
// - A journal (<library>/.split-journal/<originalId>.json) lists every file
//   a split may create. It is written before the first cut and removed when
//   the split finishes or rolls back; one left behind by a crash or quit is
//   rolled back on the next launch (recoverInterruptedSplits).
// - While a split runs, isSplitting(id) is true and the IPC handlers refuse
//   to start or re-run that meeting.

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { ffmpegPath } from '../lib/find-ffmpeg.js';
import { deriveStemPaths } from '../lib/stem-paths.js';
import { parseRecordingFilename } from '../lib/title-from-filename.js';
import { probeAudio } from '../library/ffprobe.js';
import { catalogAudio, type CatalogResult } from '../library/catalog.js';
import { meetingFolderPath } from '../storage/meeting-folder.js';
import { trashMeeting, restoreFromTrash, trashDirForMeeting } from '../storage/trash.js';
import type { MeetingsRepo } from '../storage/meetings-repo.js';
import type { GroupsRepo } from '../storage/groups-repo.js';
import {
  contextAround, looksLikeTwoMeetings, suggestSplitPoints, SPLIT_EDGE_S,
  type SpeechSegment, type SplitContext, type SplitContextLine, type SplitHint, type SplitPreview, type SplitResult,
} from '../../shared/split-suggestions.js';

const pExecFile = promisify(execFile);

/** Cut `[startS, startS + durationS)` of `src` into `dest` without re-encoding.
 *  `format` is the ffmpeg muxer, since the temp name has no audio extension. */
export type CutAudio = (src: string, dest: string, startS: number, durationS: number | null, format: string) => Promise<void>;

type Logger = { info(msg: string, data?: Record<string, unknown>): void; warn(msg: string, data?: Record<string, unknown>): void };

export interface SplitDeps {
  meetings: MeetingsRepo;
  groups: Pick<GroupsRepo, 'assign'>;
  libraryRoot: string;
  pipeline: { enqueue(id: string): void; getStatus?: () => { currentId: string | null; queueIds: string[] } };
  /** Output paths of recordings still being captured. */
  activeRecordingPaths?: () => string[];
  cut?: CutAudio;
  probe?: typeof probeAudio;
  /** Create the meeting for `audioPath` (not on disk yet), reading its length
   *  from `probePath`. Defaults to catalogAudio against `meetings`/`libraryRoot`. */
  catalog?: (audioPath: string, probePath: string) => Promise<CatalogResult>;
  /** 8 hex chars for a new filename. */
  hex?: () => string;
  /** Called right before the last check and the move to Trash (tests). */
  beforeTrash?: () => void;
  logger?: Logger;
}

export const SPLIT_BUSY_MESSAGE = 'This recording is being split. Wait for the split to finish.';

const inFlight = new Set<string>();

/** True while `meetingId` is being split; start and re-run must refuse it. */
export function isSplitting(meetingId: string): boolean {
  return inFlight.has(meetingId);
}

export const cutAudioCopy: CutAudio = async (src, dest, startS, durationS, format) => {
  const args = ['-nostdin', '-v', 'error', '-n', '-ss', String(startS), '-i', src];
  if (durationS !== null) args.push('-t', String(durationS));
  args.push('-map', '0:a', '-c', 'copy', '-f', format, dest);
  await pExecFile(ffmpegPath(), args, { timeout: 10 * 60_000 });
};

function muxerFor(ext: string): string {
  const e = ext.toLowerCase();
  if (e === '.m4a') return 'ipod';
  if (e === '.mp3') return 'mp3';
  return 'mp4';
}

/** UTC clock the built-in recorder uses in filenames: YYYYMMDD-HHMMSS. */
function filenameClock(ms: number): string {
  const iso = new Date(ms).toISOString(); // 2026-05-01T10:00:00.000Z
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
}

function originalStartMs(m: { startedAt: string | null; audioPath: string }): number {
  for (const iso of [m.startedAt, parseRecordingFilename(m.audioPath).startedAtIso]) {
    const ms = iso ? Date.parse(iso) : NaN;
    if (Number.isFinite(ms)) return Math.floor(ms / 1000) * 1000;
  }
  try { return Math.floor(fs.statSync(m.audioPath).mtimeMs / 1000) * 1000; } catch { return Math.floor(Date.now() / 1000) * 1000; }
}

/** Rename without ever replacing an existing file (link fails on EEXIST). */
function renameNoClobber(from: string, to: string): void {
  fs.linkSync(from, to);
  fs.unlinkSync(from);
}

// ── Journal ─────────────────────────────────────────────────────────────────

interface SplitJournal { originalId: string; files: string[]; createdAt: string }

function journalDir(libraryRoot: string): string { return path.join(libraryRoot, '.split-journal'); }

export function splitJournalPath(libraryRoot: string, originalId: string): string {
  return path.join(journalDir(libraryRoot), `${originalId}.json`);
}

function writeJournal(libraryRoot: string, journal: SplitJournal): void {
  fs.mkdirSync(journalDir(libraryRoot), { recursive: true });
  const target = splitJournalPath(libraryRoot, journal.originalId);
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(journal, null, 2));
  fs.renameSync(`${target}.tmp`, target);
}

function removeJournal(libraryRoot: string, originalId: string): void {
  try { fs.rmSync(splitJournalPath(libraryRoot, originalId), { force: true }); } catch { /* best-effort */ }
}

/** Delete `files` and every meeting row (with its folder) that points at one,
 *  plus `extraRows`. Files go first so the watcher never sees a file whose
 *  row is already gone. */
function removeParts(deps: Pick<SplitDeps, 'meetings' | 'libraryRoot'>, files: readonly string[],
  extraRows: readonly { id: string; slug: string }[] = []): void {
  const rows = new Map(extraRows.map((r) => [r.id, r.slug]));
  for (const file of files) {
    const row = deps.meetings.findByAudioPath(file);
    if (row) rows.set(row.id, row.slug);
  }
  for (const file of files) { try { fs.rmSync(file, { force: true }); } catch { /* best-effort */ } }
  for (const [id, slug] of rows) {
    try { deps.meetings.hardDelete(id); } catch { /* best-effort */ }
    try { fs.rmSync(meetingFolderPath(deps.libraryRoot, slug), { recursive: true, force: true }); } catch { /* best-effort */ }
  }
}

/** On launch: undo any split a crash or quit interrupted. When the original
 *  meeting is still live, the parts (files, rows, folders) are removed and
 *  anything already moved to Trash is put back. When the original is already
 *  in Trash (or gone), the split had finished and only the journal goes.
 *  Returns how many splits were rolled back. */
export function recoverInterruptedSplits(deps: Pick<SplitDeps, 'meetings' | 'libraryRoot' | 'logger'>): number {
  let names: string[];
  try { names = fs.readdirSync(journalDir(deps.libraryRoot)).filter((n) => n.endsWith('.json')); } catch { return 0; }
  let rolledBack = 0;
  for (const name of names) {
    const file = path.join(journalDir(deps.libraryRoot), name);
    let journal: Partial<SplitJournal> | null = null;
    try { journal = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SplitJournal>; } catch { /* unreadable: drop it */ }
    const original = typeof journal?.originalId === 'string' ? deps.meetings.findById(journal.originalId) : null;
    if (original && !original.deletedAt && Array.isArray(journal?.files)) {
      if (fs.existsSync(trashDirForMeeting(deps.libraryRoot, original.id))) {
        try {
          if (!restoreFromTrash(deps.libraryRoot, original.id, deps.meetings)) continue;
        } catch (error) {
          deps.logger?.warn('meetings:split-recovery-failed', { meetingId: original.id, error: String(error) });
          continue; // Keep the parts and journal until the original is safe.
        }
      }
      removeParts(deps, journal.files.filter((f): f is string => typeof f === 'string'));
      rolledBack++;
      deps.logger?.warn('meetings:split-recovered', { meetingId: original.id, note: 'An interrupted split was rolled back; the original meeting is unchanged.' });
    }
    try { fs.rmSync(file, { force: true }); } catch { /* best-effort */ }
  }
  return rolledBack;
}

// ── Split ───────────────────────────────────────────────────────────────────

function processingRefusal(deps: SplitDeps, meetingId: string): string | null {
  const m = deps.meetings.findById(meetingId);
  if (!m || m.deletedAt) return 'This meeting no longer exists.';
  const status = deps.pipeline.getStatus?.();
  if (m.status === 'processing' || status?.currentId === meetingId || status?.queueIds.includes(meetingId)) {
    return 'Wait for processing to finish or cancel it before splitting this recording.';
  }
  return null;
}

function assertSplittable(deps: SplitDeps, meetingId: string) {
  const refusal = processingRefusal(deps, meetingId);
  if (refusal) throw new Error(refusal);
  const m = deps.meetings.findById(meetingId)!;
  if (deps.activeRecordingPaths?.().includes(m.audioPath)) {
    throw new Error('This recording is still being captured. Stop it before splitting.');
  }
  if (!fs.existsSync(m.audioPath)) throw new Error('The recording file is missing, so it cannot be split.');
  return m;
}

/** Split `meetingId` at `atS` seconds into two new meetings (see file header). */
export async function splitMeeting(deps: SplitDeps, meetingId: string, atS: number): Promise<SplitResult> {
  if (inFlight.has(meetingId)) throw new Error(SPLIT_BUSY_MESSAGE);
  inFlight.add(meetingId);
  try { return await splitOnce(deps, meetingId, atS); } finally { inFlight.delete(meetingId); }
}

interface PlannedFile { source: string; temp: string; final: string; from: number; length: number | null; expected: number }

async function splitOnce(deps: SplitDeps, meetingId: string, atS: number): Promise<SplitResult> {
  const m = assertSplittable(deps, meetingId);
  const probe = deps.probe ?? probeAudio;
  const { durationS } = await probe(m.audioPath);
  if (!Number.isFinite(atS) || atS < SPLIT_EDGE_S || atS > durationS - SPLIT_EDGE_S) {
    throw new Error('Choose a split point at least one minute from the start and the end.');
  }
  const cut = deps.cut ?? cutAudioCopy;
  const hex = deps.hex ?? (() => randomBytes(4).toString('hex'));
  const catalog = deps.catalog ?? ((audioPath: string, probePath: string) =>
    catalogAudio(audioPath, { meetings: deps.meetings, libraryRoot: deps.libraryRoot, probe: () => probe(probePath) }));

  const dir = path.dirname(m.audioPath);
  const ext = path.extname(m.audioPath) || '.m4a';
  const stems = deriveStemPaths(m.audioPath);
  // Each file is measured on its own: a stem can be a few seconds shorter.
  const sources: { suffix: string; path: string; durationS: number }[] = [{ suffix: ext, path: m.audioPath, durationS }];
  for (const [role, stem] of [['voice', stems.voice], ['system', stems.system]] as const) {
    if (!fs.existsSync(stem)) continue;
    try { sources.push({ suffix: `.${role}${ext}`, path: stem, durationS: (await probe(stem)).durationS }); }
    catch (error) { deps.logger?.warn('meetings:split-stem-unreadable', { meetingId, stem: role, error: String(error) }); }
  }

  const startMs = originalStartMs(m);
  const chosen = new Set<string>();
  const finalBase = (clockMs: number): string => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const base = path.join(dir, `recording-${filenameClock(clockMs)}-${hex()}`);
      const used = chosen.has(base) || [ext, `.voice${ext}`, `.system${ext}`].some((suffix) => fs.existsSync(`${base}${suffix}`));
      if (!used) { chosen.add(base); return base; }
    }
    throw new Error('Could not choose a free name for the split recording.');
  };
  const bases = [finalBase(startMs), finalBase(startMs + Math.round(atS) * 1000)] as const;
  const tempName = () => path.join(dir, `.split-${hex()}-${hex()}.partial`);
  const parts: [PlannedFile[], PlannedFile[]] = [[], []];
  for (const source of sources) {
    const firstLength = Math.min(atS, source.durationS);
    parts[0].push({ source: source.path, temp: tempName(), final: `${bases[0]}${source.suffix}`, from: 0, length: firstLength, expected: firstLength });
    const rest = source.durationS - atS;
    if (rest >= 1) {
      parts[1].push({ source: source.path, temp: tempName(), final: `${bases[1]}${source.suffix}`, from: atS, length: null, expected: rest });
    } else {
      deps.logger?.info('meetings:split-stem-short', { meetingId, file: path.basename(source.path), durationS: source.durationS, atS,
        note: 'This track ends before the split point, so part 2 has no copy of it.' });
    }
  }
  const allFiles = [...parts[0], ...parts[1]].flatMap((f) => [f.temp, f.final]);
  const created: { id: string; slug: string }[] = [];

  writeJournal(deps.libraryRoot, { originalId: m.id, files: allFiles, createdAt: new Date().toISOString() });
  try {
    // 1. Cut every file into a temp name and check its length.
    for (const f of [...parts[0], ...parts[1]]) {
      await cut(f.source, f.temp, f.from, f.length, muxerFor(ext));
      const got = (await probe(f.temp)).durationS;
      if (Math.abs(got - f.expected) > 2) {
        throw new Error(`A split file came out ${got.toFixed(1)} s long instead of ${f.expected.toFixed(1)} s.`);
      }
    }
    // 2. For each part: create its meeting first, then move its files into
    //    place (never over an existing file). The watcher then finds the row.
    const ids: string[] = [];
    for (const files of parts) {
      const mixed = files[0]!;
      const result = await catalog(mixed.final, mixed.temp);
      const row = deps.meetings.findById(result.meeting.id);
      if (!row) throw new Error('The new meeting could not be created.');
      created.push({ id: row.id, slug: row.slug });
      ids.push(row.id);
      for (const f of files) renameNoClobber(f.temp, f.final);
    }
    const [firstId, secondId] = ids as [string, string];
    if (m.titleExplicit) {
      deps.meetings.updateTitle(firstId, m.title, true);
      deps.meetings.updateTitle(secondId, `${m.title} (part 2)`.slice(0, 500), true);
    }
    if (m.groupId) deps.groups.assign([firstId, secondId], m.groupId);
    const event = deps.meetings.calendarEventFor(m.id);
    if (event) deps.meetings.setCalendarEvent(firstId, event);

    // 3. Last check, then the original (audio, stems, folder) to Trash.
    deps.beforeTrash?.();
    const refusal = processingRefusal(deps, m.id);
    if (refusal) throw new Error(refusal);
    trashMeeting({
      libraryRoot: deps.libraryRoot, meetingId: m.id, audioPath: m.audioPath,
      slug: m.slug, splitInto: [firstId, secondId],
    }, deps.meetings);
    removeJournal(deps.libraryRoot, m.id); // committed

    // 4. Process both from the start.
    for (const id of [firstId, secondId]) {
      deps.meetings.updateStatus(id, 'processing');
      deps.pipeline.enqueue(id);
    }
    deps.logger?.info('meetings:split', { meetingId: m.id, atS, firstId, secondId });
    return { firstId, secondId };
  } catch (error) {
    if (!deps.meetings.findById(m.id)?.deletedAt && !fs.existsSync(trashDirForMeeting(deps.libraryRoot, m.id))) {
      removeParts(deps, allFiles, created);
      removeJournal(deps.libraryRoot, m.id);
    }
    deps.logger?.warn('meetings:split-failed', { meetingId: m.id, atS, error: String(error) });
    throw error;
  }
}

// ── Suggestions and transcript context for the dialog ──────────────────────

function readJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown; } catch { return null; }
}

function diarizationSegments(folder: string): SpeechSegment[] {
  const data = readJson(path.join(folder, 'diarization.json')) as { segments?: unknown } | null;
  if (!data || !Array.isArray(data.segments)) return [];
  return data.segments.filter((s): s is SpeechSegment => !!s && typeof s === 'object'
    && typeof (s as SpeechSegment).start === 'number' && typeof (s as SpeechSegment).end === 'number'
    && typeof (s as SpeechSegment).speaker === 'string');
}

const LINE = /^\[(.+)\s(\d+):(\d{2})\]\s?(.*)$/;

/** transcript.md lines (`[Name mm:ss] text`), or transcript.raw.json segments. */
export function transcriptLines(folder: string): SplitContextLine[] {
  try {
    const md = fs.readFileSync(path.join(folder, 'transcript.md'), 'utf8');
    const lines: SplitContextLine[] = [];
    for (const raw of md.split('\n')) {
      const match = LINE.exec(raw.trim());
      if (match) lines.push({ startS: Number(match[2]) * 60 + Number(match[3]), speaker: match[1]!.trim(), text: match[4]!.trim() });
    }
    if (lines.length > 0) return lines;
  } catch { /* fall back to the raw transcript */ }
  const data = readJson(path.join(folder, 'transcript.raw.json')) as { segments?: unknown } | null;
  if (!data || !Array.isArray(data.segments)) return [];
  return data.segments
    .filter((s): s is { start: number; text: string } => !!s && typeof s === 'object'
      && typeof (s as { start: unknown }).start === 'number' && typeof (s as { text: unknown }).text === 'string')
    .map((s) => ({ startS: s.start, speaker: null, text: s.text.trim() }));
}

/** Read access for the dialog and banner. `timeZone` defaults to the Mac's. */
export type SplitReadDeps = Pick<SplitDeps, 'meetings' | 'libraryRoot' | 'probe'> & { timeZone?: string };

function liveMeeting(deps: SplitReadDeps, meetingId: string) {
  const m = deps.meetings.findById(meetingId);
  if (!m || m.deletedAt) throw new Error('This meeting no longer exists.');
  return m;
}

function splitInputFor(deps: SplitReadDeps, m: { id: string; slug: string; startedAt: string | null }, durationS: number) {
  const event = deps.meetings.calendarEventFor(m.id);
  return {
    segments: diarizationSegments(meetingFolderPath(deps.libraryRoot, m.slug)), durationS, startedAt: m.startedAt,
    calendar: event ? { start: event.start, end: event.end, title: event.title } : null,
    ...(deps.timeZone ? { timeZone: deps.timeZone } : {}),
  };
}

export function splitContext(deps: SplitReadDeps, meetingId: string, atS: number): SplitContext {
  const m = liveMeeting(deps, meetingId);
  return contextAround(transcriptLines(meetingFolderPath(deps.libraryRoot, m.slug)), atS);
}

/** Everything the Split dialog shows. Probes the file for its real length. */
export async function splitPreview(deps: SplitReadDeps, meetingId: string): Promise<SplitPreview> {
  const m = liveMeeting(deps, meetingId);
  let durationS = m.durationS ?? 0;
  try { durationS = (await (deps.probe ?? probeAudio)(m.audioPath)).durationS; } catch { /* keep the stored length */ }
  const input = splitInputFor(deps, m, durationS);
  const suggestions = suggestSplitPoints(input);
  const lines = transcriptLines(meetingFolderPath(deps.libraryRoot, m.slug));
  return {
    durationS,
    suggestions,
    looksLikeTwo: looksLikeTwoMeetings(input),
    context: suggestions.map((s) => contextAround(lines, s.atS)),
    hasTranscript: lines.length > 0,
  };
}

const hintCache = new Map<string, { key: string; hint: SplitHint }>();

/** The banner's cheap check: stored length, no transcript read, no probe.
 *  Cached per meeting until diarization.json, the length, the start or the
 *  calendar event changes. */
export function splitHint(deps: SplitReadDeps, meetingId: string): SplitHint {
  const m = liveMeeting(deps, meetingId);
  let mtime = 0;
  try { mtime = Math.floor(fs.statSync(path.join(meetingFolderPath(deps.libraryRoot, m.slug), 'diarization.json')).mtimeMs); } catch { /* none yet */ }
  const event = deps.meetings.calendarEventFor(m.id);
  const key = [mtime, m.durationS, m.startedAt, event?.end ?? '', deps.timeZone ?? ''].join('|');
  const cached = hintCache.get(m.id);
  if (cached && cached.key === key) return cached.hint;
  let hint: SplitHint = { looksLikeTwo: false, best: null };
  if (mtime > 0) {
    const input = splitInputFor(deps, m, m.durationS ?? 0);
    hint = { looksLikeTwo: looksLikeTwoMeetings(input), best: suggestSplitPoints(input)[0] ?? null };
  }
  if (hintCache.size >= 500) hintCache.clear();
  hintCache.set(m.id, { key, hint });
  return hint;
}
