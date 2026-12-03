import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../storage/db.js';
import { MeetingsRepo } from '../storage/meetings-repo.js';
import { GroupsRepo } from '../storage/groups-repo.js';
import { catalogAudio } from '../library/catalog.js';
import { probeAudio } from '../library/ffprobe.js';
import { ffmpegPath } from '../lib/find-ffmpeg.js';
import { meetingFolderPath } from '../storage/meeting-folder.js';
import { restoreFromTrash, trashDirForMeeting } from '../storage/trash.js';
import { cutAudioCopy, splitMeeting, splitPreview, splitContext, type SplitDeps } from './split.js';

let hasFfmpeg = true;
try { ffmpegPath(); } catch { hasFfmpeg = false; }

let dir: string;
let db: Database.Database;
let meetings: MeetingsRepo;
let groups: GroupsRepo;
let recordings: string;
let original: string;

const START_ISO = '2026-05-01T10:00:00.000Z';
const AT_S = 100;

function tone(file: string, seconds: number, freq: number): void {
  execFileSync(ffmpegPath(), ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}`,
    '-ar', '16000', '-ac', '1', '-c:a', 'aac', '-b:a', '24k', '-f', 'ipod', file]);
}

function audioFiles(): string[] {
  return fs.readdirSync(recordings).sort();
}

async function seed(opts: { explicitTitle?: boolean } = {}): Promise<string> {
  const result = await catalogAudio(original, { meetings, libraryRoot: dir });
  const id = result.meeting.id;
  if (opts.explicitTitle !== false) meetings.updateTitle(id, 'Design review', true);
  return id;
}

function deps(over: Partial<SplitDeps> = {}) {
  const enqueue = vi.fn();
  const d: SplitDeps = {
    meetings, groups, libraryRoot: dir,
    pipeline: { enqueue, getStatus: () => ({ currentId: null, queueIds: [] }) },
    activeRecordingPaths: () => [],
    hex: (() => { let n = 0; return () => (0x1a2b3c00 + n++).toString(16); })(),
    ...over,
  };
  return { d, enqueue };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-split-'));
  recordings = path.join(dir, 'recordings');
  fs.mkdirSync(recordings);
  db = openDb(path.join(dir, 'db.sqlite'));
  meetings = new MeetingsRepo(db);
  groups = new GroupsRepo(db);
  original = path.join(recordings, 'recording-20260501-100000-0badf00d.m4a');
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!hasFfmpeg)('splitMeeting on a real recording', () => {
  // Synthesize once (about 4 minutes of tone per file), copy per test.
  let template: string;
  const names = ['', '.voice', '.system'];
  beforeAll(() => {
    template = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-split-audio-'));
    names.forEach((stem, i) => tone(path.join(template, `t${stem}.m4a`), 240, 330 + i * 110));
  });
  afterAll(() => { fs.rmSync(template, { recursive: true, force: true }); });
  beforeEach(() => {
    for (const stem of names) fs.copyFileSync(path.join(template, `t${stem}.m4a`), original.replace('.m4a', `${stem}.m4a`));
  });

  it('cuts the recording and its stems into two meetings and trashes the original', async () => {
    const id = await seed();
    const group = groups.create('Platform');
    groups.assign([id], group.id);
    const event = { title: 'Design review', start: START_ISO, end: '2026-05-01T10:30:00.000Z', attendees: ['Ana'], seriesId: null };
    meetings.setCalendarEvent(id, event);
    const { d, enqueue } = deps();

    const { firstId, secondId } = await splitMeeting(d, id, AT_S);

    const first = meetings.findById(firstId)!;
    const second = meetings.findById(secondId)!;
    // Two playable files per part, mixed + both stems, with the expected lengths.
    for (const [row, expected] of [[first, AT_S], [second, 240 - AT_S]] as const) {
      expect(path.dirname(row.audioPath)).toBe(recordings);
      expect(path.basename(row.audioPath)).toMatch(/^recording-\d{8}-\d{6}-[0-9a-f]{8}\.m4a$/);
      for (const file of [row.audioPath, row.audioPath.replace('.m4a', '.voice.m4a'), row.audioPath.replace('.m4a', '.system.m4a')]) {
        const { durationS } = await probeAudio(file);
        expect(Math.abs(durationS - expected)).toBeLessThan(2);
      }
      expect(fs.existsSync(path.join(meetingFolderPath(dir, row.slug), 'audio.mp3'))).toBe(true);
    }
    expect(path.basename(first.audioPath)).toMatch(/^recording-20260501-100000-/);
    expect(path.basename(second.audioPath)).toMatch(/^recording-20260501-100140-/);
    // started_at comes from the filename: part 2 = original + atS.
    expect(first.startedAt).toBe(START_ISO);
    expect(Date.parse(second.startedAt!) - Date.parse(START_ISO)).toBe(AT_S * 1000);
    // Explicit title kept; group copied to both; calendar event on part 1 only.
    expect(first.title).toBe('Design review');
    expect(second.title).toBe('Design review (part 2)');
    expect(first.groupId).toBe(group.id);
    expect(second.groupId).toBe(group.id);
    expect(meetings.calendarEventFor(firstId)).toEqual(event);
    expect(meetings.calendarEventFor(secondId)).toBeNull();
    // Both queued from the start.
    expect(enqueue.mock.calls.map((c) => c[0])).toEqual([firstId, secondId]);
    expect(first.status).toBe('processing');
    expect(first.pipelineStage).toBe('discovered');
    // No temp files left; the original and its stems are in Trash.
    expect(audioFiles().filter((f) => f.endsWith('.partial'))).toEqual([]);
    expect(fs.existsSync(original)).toBe(false);
    expect(meetings.findById(id)!.deletedAt).not.toBeNull();
    expect(fs.readdirSync(trashDirForMeeting(dir, id)).sort()).toEqual([
      'manifest.json', 'meeting-folder', path.basename(original),
      path.basename(original).replace('.m4a', '.system.m4a'), path.basename(original).replace('.m4a', '.voice.m4a'),
    ].sort());
    // ...and can be restored.
    expect(restoreFromTrash(dir, id)).toBe(true);
    meetings.restore(id);
    expect(fs.existsSync(original)).toBe(true);
    expect(fs.existsSync(original.replace('.m4a', '.voice.m4a'))).toBe(true);
    expect(meetings.findById(id)!.deletedAt).toBeNull();
  });

  it('leaves automatic titles automatic', async () => {
    const id = await seed({ explicitTitle: false });
    const { d } = deps();
    const { firstId, secondId } = await splitMeeting(d, id, AT_S);
    expect(meetings.findById(firstId)!.titleExplicit).toBe(false);
    expect(meetings.findById(secondId)!.titleExplicit).toBe(false);
    expect(meetings.findById(secondId)!.title).not.toContain('(part 2)');
  });

  it.each([
    ['the second cut fails', (n: number) => n === 2],
    ['the last stem cut fails', (n: number) => n === 6],
  ])('leaves the original untouched and no orphans when %s', async (_label, failOn) => {
    const id = await seed();
    const before = audioFiles();
    let n = 0;
    const { d, enqueue } = deps({
      cut: async (...args) => { if (failOn(++n)) throw new Error('synthetic ffmpeg failure'); return cutAudioCopy(...args); },
    });
    await expect(splitMeeting(d, id, AT_S)).rejects.toThrow(/synthetic ffmpeg failure/);
    expect(audioFiles()).toEqual(before);
    expect(meetings.listAll().map((m) => m.id)).toEqual([id]);
    expect(meetings.findById(id)!.deletedAt).toBeNull();
    expect(fs.readdirSync(path.join(dir, 'meetings'))).toEqual([meetings.findById(id)!.slug]);
    expect(fs.existsSync(path.join(dir, '.trash'))).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('rolls back the new meetings when cataloging part 2 fails', async () => {
    const id = await seed();
    const before = audioFiles();
    let calls = 0;
    const { d } = deps({
      catalog: async (p) => {
        if (++calls === 2) throw new Error('synthetic catalog failure');
        return catalogAudio(p, { meetings, libraryRoot: dir });
      },
    });
    await expect(splitMeeting(d, id, AT_S)).rejects.toThrow(/synthetic catalog failure/);
    expect(audioFiles()).toEqual(before);
    expect(meetings.listAll().map((m) => m.id)).toEqual([id]);
    expect(fs.readdirSync(path.join(dir, 'meetings'))).toHaveLength(1);
  });
});

describe('splitMeeting refusals', () => {
  beforeEach(() => { fs.writeFileSync(original, 'not really audio'); });
  const probe = async () => ({ durationS: 240 });

  it('refuses while the meeting is processing, queued or still recording', async () => {
    const id = await catalogAudio(original, { meetings, libraryRoot: dir, probe }).then((r) => r.meeting.id);
    const cut = vi.fn();
    meetings.updateStatus(id, 'processing');
    await expect(splitMeeting(deps({ cut, probe }).d, id, AT_S)).rejects.toThrow(/Wait for processing/);
    meetings.updateStatus(id, 'pending');
    const queued = deps({ cut, probe, pipeline: { enqueue: vi.fn(), getStatus: () => ({ currentId: null, queueIds: [id] }) } }).d;
    await expect(splitMeeting(queued, id, AT_S)).rejects.toThrow(/Wait for processing/);
    const recording = deps({ cut, probe, activeRecordingPaths: () => [original] }).d;
    await expect(splitMeeting(recording, id, AT_S)).rejects.toThrow(/still being captured/);
    expect(cut).not.toHaveBeenCalled();
    expect(fs.existsSync(original)).toBe(true);
  });

  it('refuses a split point within a minute of either end', async () => {
    const id = await catalogAudio(original, { meetings, libraryRoot: dir, probe }).then((r) => r.meeting.id);
    const cut = vi.fn();
    for (const at of [30, 59, 181, 240, Number.NaN]) {
      await expect(splitMeeting(deps({ cut, probe }).d, id, at)).rejects.toThrow(/at least one minute/);
    }
    expect(cut).not.toHaveBeenCalled();
  });

  it('fails cleanly when ffmpeg is missing', async () => {
    const id = await catalogAudio(original, { meetings, libraryRoot: dir, probe }).then((r) => r.meeting.id);
    const before = audioFiles();
    const missing = Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' });
    const { d, enqueue } = deps({ probe, cut: async () => { throw missing; } });
    await expect(splitMeeting(d, id, AT_S)).rejects.toThrow(/ENOENT/);
    expect(audioFiles()).toEqual(before);
    expect(meetings.listAll()).toHaveLength(1);
    expect(meetings.findById(id)!.deletedAt).toBeNull();
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe('splitPreview', () => {
  it('reads diarization and the transcript to suggest a point with context', async () => {
    fs.writeFileSync(original, 'x');
    const id = await catalogAudio(original, { meetings, libraryRoot: dir, probe: async () => ({ durationS: 6000 }) }).then((r) => r.meeting.id);
    const folder = meetingFolderPath(dir, meetings.findById(id)!.slug);
    const segments: { start: number; end: number; speaker: string }[] = [];
    for (let t = 0; t + 9 <= 3600; t += 10) segments.push({ start: t, end: t + 9, speaker: t % 20 ? 'A1' : 'A2' });
    for (let t = 3612; t + 9 <= 6000; t += 10) segments.push({ start: t, end: t + 9, speaker: t % 20 ? 'B1' : 'B2' });
    fs.writeFileSync(path.join(folder, 'diarization.json'), JSON.stringify({ segments }));
    fs.writeFileSync(path.join(folder, 'transcript.md'), [
      '[Ana 59:20] Thanks everyone, that is all.',
      '[Ana 59:50] Bye.',
      '[Raj Patel 60:20] Hi, this is the vendor call.',
      '[Raj Patel 61:00] Shall we start?',
    ].join('\n'));
    const preview = splitPreview({ meetings, libraryRoot: dir }, id);
    expect(preview.looksLikeTwo).toBe(true);
    expect(preview.hasTranscript).toBe(true);
    expect(preview.suggestions[0]!.reason).toBe('speakers');
    expect(preview.context[0]!.before.map((l) => l.speaker)).toEqual(['Ana', 'Ana']);
    expect(preview.context[0]!.after[0]).toEqual({ startS: 3620, speaker: 'Raj Patel', text: 'Hi, this is the vendor call.' });
    expect(splitContext({ meetings, libraryRoot: dir }, id, 3600).after.map((l) => l.startS)).toEqual([3620, 3660]);
  });
});
