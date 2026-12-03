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
// Nothing is touched until every new file has been written and checked; if
// anything fails before the original is trashed, the new files and rows are
// removed and the original stays as it was.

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
import { moveToTrash, restoreFromTrash } from '../storage/trash.js';
import type { MeetingsRepo } from '../storage/meetings-repo.js';
import type { GroupsRepo } from '../storage/groups-repo.js';
import {
  contextAround, looksLikeTwoMeetings, suggestSplitPoints, SPLIT_EDGE_S,
  type SpeechSegment, type SplitContext, type SplitContextLine, type SplitPreview, type SplitResult,
} from '../../shared/split-suggestions.js';

const pExecFile = promisify(execFile);

/** Cut `[startS, startS + durationS)` of `src` into `dest` without re-encoding.
 *  `format` is the ffmpeg muxer, since the temp name has no audio extension. */
export type CutAudio = (src: string, dest: string, startS: number, durationS: number | null, format: string) => Promise<void>;

export interface SplitDeps {
  meetings: MeetingsRepo;
  groups: Pick<GroupsRepo, 'assign'>;
  libraryRoot: string;
  pipeline: { enqueue(id: string): void; getStatus?: () => { currentId: string | null; queueIds: string[] } };
  /** Output paths of recordings still being captured. */
  activeRecordingPaths?: () => string[];
  cut?: CutAudio;
  probe?: typeof probeAudio;
  /** Defaults to catalogAudio against `meetings`/`libraryRoot`. */
  catalog?: (audioPath: string) => Promise<CatalogResult>;
  /** 8 hex chars for a new filename. */
  hex?: () => string;
  logger?: { info(msg: string, data?: Record<string, unknown>): void; warn(msg: string, data?: Record<string, unknown>): void };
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

function assertSplittable(deps: SplitDeps, meetingId: string) {
  const m = deps.meetings.findById(meetingId);
  if (!m || m.deletedAt) throw new Error('This meeting no longer exists.');
  const status = deps.pipeline.getStatus?.();
  if (m.status === 'processing' || status?.currentId === meetingId || status?.queueIds.includes(meetingId)) {
    throw new Error('Wait for processing to finish or cancel it before splitting this recording.');
  }
  if (deps.activeRecordingPaths?.().includes(m.audioPath)) {
    throw new Error('This recording is still being captured. Stop it before splitting.');
  }
  if (!fs.existsSync(m.audioPath)) throw new Error('The recording file is missing, so it cannot be split.');
  return m;
}

/** Split `meetingId` at `atS` seconds into two new meetings (see file header). */
const inFlight = new Set<string>();

export async function splitMeeting(deps: SplitDeps, meetingId: string, atS: number): Promise<SplitResult> {
  if (inFlight.has(meetingId)) throw new Error('This recording is already being split.');
  inFlight.add(meetingId);
  try { return await splitOnce(deps, meetingId, atS); } finally { inFlight.delete(meetingId); }
}

async function splitOnce(deps: SplitDeps, meetingId: string, atS: number): Promise<SplitResult> {
  const m = assertSplittable(deps, meetingId);
  const probe = deps.probe ?? probeAudio;
  const { durationS } = await probe(m.audioPath);
  if (!Number.isFinite(atS) || atS < SPLIT_EDGE_S || atS > durationS - SPLIT_EDGE_S) {
    throw new Error('Choose a split point at least one minute from the start and the end.');
  }
  const cut = deps.cut ?? cutAudioCopy;
  const hex = deps.hex ?? (() => randomBytes(4).toString('hex'));
  const catalog = deps.catalog ?? ((p: string) => catalogAudio(p, { meetings: deps.meetings, libraryRoot: deps.libraryRoot }));

  const dir = path.dirname(m.audioPath);
  const ext = path.extname(m.audioPath) || '.m4a';
  const stems = deriveStemPaths(m.audioPath);
  const sources: { role: 'mixed' | 'voice' | 'system'; path: string }[] = [{ role: 'mixed', path: m.audioPath }];
  if (fs.existsSync(stems.voice)) sources.push({ role: 'voice', path: stems.voice });
  if (fs.existsSync(stems.system)) sources.push({ role: 'system', path: stems.system });

  const startMs = originalStartMs(m);
  const parts = [
    { from: 0, length: atS as number | null, expected: atS, clockMs: startMs },
    { from: atS, length: null as number | null, expected: durationS - atS, clockMs: startMs + Math.round(atS) * 1000 },
  ];
  const finalBase = (clockMs: number): string => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const base = path.join(dir, `recording-${filenameClock(clockMs)}-${hex()}`);
      const taken = [ext, `.voice${ext}`, `.system${ext}`].some((suffix) => fs.existsSync(`${base}${suffix}`));
      if (!taken) return base;
    }
    throw new Error('Could not choose a free name for the split recording.');
  };

  const temps: string[] = [];
  const finals: string[] = [];
  const created: { id: string; slug: string }[] = [];
  const rollback = () => {
    for (const file of [...temps, ...finals]) { try { fs.rmSync(file, { force: true }); } catch { /* best-effort */ } }
    for (const row of created) {
      try { deps.meetings.hardDelete(row.id); } catch { /* best-effort */ }
      try { fs.rmSync(meetingFolderPath(deps.libraryRoot, row.slug), { recursive: true, force: true }); } catch { /* best-effort */ }
    }
  };

  try {
    // 1. Cut every file of each part into temp names (no audio extension, so
    //    the Library watcher ignores them) and check each one.
    const planned = parts.map((part) => ({ part, base: finalBase(part.clockMs), files: [] as { temp: string; final: string }[] }));
    for (const plan of planned) {
      for (const source of sources) {
        const suffix = source.role === 'mixed' ? ext : `.${source.role}${ext}`;
        const temp = path.join(dir, `.split-${hex()}-${hex()}.partial`);
        temps.push(temp);
        await cut(source.path, temp, plan.part.from, plan.part.length, muxerFor(ext));
        const got = (await probe(temp)).durationS;
        if (Math.abs(got - plan.part.expected) > 2) {
          throw new Error(`A split file came out ${got.toFixed(1)} s long instead of ${plan.part.expected.toFixed(1)} s.`);
        }
        plan.files.push({ temp, final: `${plan.base}${suffix}` });
      }
    }
    // 2. Move them into place, never over an existing file.
    for (const plan of planned) {
      for (const f of plan.files) {
        renameNoClobber(f.temp, f.final);
        temps.splice(temps.indexOf(f.temp), 1);
        finals.push(f.final);
      }
    }
    // 3. Catalog both parts like any new recording.
    const ids: string[] = [];
    for (const plan of planned) {
      const mixed = plan.files[0]!.final;
      const result = await catalog(mixed);
      const row = deps.meetings.findById(result.meeting.id);
      if (!row) throw new Error('The new meeting could not be created.');
      created.push({ id: row.id, slug: row.slug });
      ids.push(row.id);
    }
    const [firstId, secondId] = ids as [string, string];
    if (m.titleExplicit) {
      deps.meetings.updateTitle(firstId, m.title, true);
      deps.meetings.updateTitle(secondId, `${m.title} (part 2)`.slice(0, 500), true);
    }
    if (m.groupId) deps.groups.assign([firstId, secondId], m.groupId);
    const event = deps.meetings.calendarEventFor(m.id);
    if (event) deps.meetings.setCalendarEvent(firstId, event);

    // 4. Original (audio, stems, folder) to Trash, restorable for 30 days.
    try {
      moveToTrash({ libraryRoot: deps.libraryRoot, meetingId: m.id, audioPath: m.audioPath, slug: m.slug });
    } catch (error) {
      try { restoreFromTrash(deps.libraryRoot, m.id); } catch { /* best-effort */ }
      throw error;
    }
    deps.meetings.softDelete(m.id);
    created.length = 0; finals.length = 0; // committed: nothing to roll back

    // 5. Process both from the start.
    for (const id of [firstId, secondId]) {
      deps.meetings.updateStatus(id, 'processing');
      deps.pipeline.enqueue(id);
    }
    deps.logger?.info('meetings:split', { meetingId: m.id, atS, firstId, secondId });
    return { firstId, secondId };
  } catch (error) {
    rollback();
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

export function splitContext(deps: Pick<SplitDeps, 'meetings' | 'libraryRoot'>, meetingId: string, atS: number): SplitContext {
  const m = deps.meetings.findById(meetingId);
  if (!m || m.deletedAt) throw new Error('This meeting no longer exists.');
  return contextAround(transcriptLines(meetingFolderPath(deps.libraryRoot, m.slug)), atS);
}

export function splitPreview(deps: Pick<SplitDeps, 'meetings' | 'libraryRoot'>, meetingId: string): SplitPreview {
  const m = deps.meetings.findById(meetingId);
  if (!m || m.deletedAt) throw new Error('This meeting no longer exists.');
  const folder = meetingFolderPath(deps.libraryRoot, m.slug);
  const durationS = m.durationS ?? 0;
  const event = deps.meetings.calendarEventFor(m.id);
  const input = {
    segments: diarizationSegments(folder), durationS, startedAt: m.startedAt,
    calendar: event ? { start: event.start, end: event.end, title: event.title } : null,
  };
  const suggestions = suggestSplitPoints(input);
  const lines = transcriptLines(folder);
  return {
    durationS,
    suggestions,
    looksLikeTwo: looksLikeTwoMeetings(input),
    context: suggestions.map((s) => contextAround(lines, s.atS)),
    hasTranscript: lines.length > 0,
  };
}
