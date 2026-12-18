import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from './db.js';
import { createMeetingFolder } from './meeting-folder.js';
import { MeetingsRepo } from './meetings-repo.js';
import {
  moveToTrash, purgeTrashDir, readTrashManifest, recoverInterruptedTrash,
  restoreFromTrash, trashDirForMeeting, trashMeeting,
} from './trash.js';

describe('meeting trash transactions', () => {
  let db: ReturnType<typeof openDb>;
  let meetings: MeetingsRepo;
  let libraryRoot: string;
  let audioPath: string;
  let folder: string;
  let trash: string;
  const meetingId = 'meeting';
  const slug = 'review';
  const request = () => ({ libraryRoot, meetingId, audioPath, slug });
  const deleted = () => meetings.findById(meetingId)?.deletedAt;
  const restore = () => restoreFromTrash(libraryRoot, meetingId, meetings);
  const logger = { warn: vi.fn() };

  beforeEach(() => {
    logger.warn.mockClear();
    libraryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-trash-'));
    db = openDb(path.join(libraryRoot, 'db.sqlite'));
    meetings = new MeetingsRepo(db);
    audioPath = path.join(libraryRoot, 'review.m4a');
    fs.writeFileSync(audioPath, 'recording');
    fs.writeFileSync(path.join(libraryRoot, 'review.voice.m4a'), 'voice');
    folder = createMeetingFolder(libraryRoot, slug, audioPath);
    fs.writeFileSync(path.join(folder, 'summary.md'), 'notes');
    meetings.insert({ id: meetingId, slug, audioPath, title: 'Review', status: 'done',
      pipelineStage: 'done', startedAt: null, durationS: 60 });
    trash = trashDirForMeeting(libraryRoot, meetingId);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    fs.rmSync(libraryRoot, { recursive: true, force: true });
  });

  function expectLive() {
    expect(deleted()).toBeNull();
    expect(fs.readFileSync(audioPath, 'utf8')).toBe('recording');
    expect(fs.readFileSync(path.join(libraryRoot, 'review.voice.m4a'), 'utf8')).toBe('voice');
    expect(fs.readFileSync(path.join(folder, 'summary.md'), 'utf8')).toBe('notes');
    expect(fs.existsSync(trash)).toBe(false);
  }

  it('rolls back moved files when the last directory cannot move', () => {
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (from === folder) throw new Error('Folder is locked');
      rename(from, to);
    });
    expect(() => trashMeeting(request(), meetings)).toThrow('Folder is locked');
    expectLive();
  });

  it('rolls back a failure to mark the row deleted', () => {
    expect(() => trashMeeting(request(), { softDelete() { throw new Error('Database is locked'); } }))
      .toThrow('Database is locked');
    expectLive();
  });

  it('rolls an unsuccessful restore back into trash and allows another attempt', () => {
    trashMeeting(request(), meetings);
    vi.spyOn(meetings, 'restore').mockImplementationOnce(() => { throw new Error('Database is locked'); });
    expect(restore).toThrow('Database is locked');
    expect(deleted()).toBeTruthy();
    expect(fs.existsSync(audioPath)).toBe(false);
    expect(fs.readFileSync(path.join(trash, 'review.m4a'), 'utf8')).toBe('recording');
    expect(readTrashManifest(libraryRoot, meetingId)?.restoring).toBeFalsy();
    expect(restore()).toBe(true);
    expectLive();
  });

  it('preflights the whole restore and never merges folders or overwrites newer recordings', () => {
    trashMeeting(request(), meetings);
    fs.mkdirSync(folder);
    expect(restore).toThrow(/already exists/);
    expect(fs.existsSync(audioPath)).toBe(false);
    expect(fs.readdirSync(folder)).toEqual([]);
    fs.rmdirSync(folder);
    fs.writeFileSync(audioPath, 'newer');
    expect(restore).toThrow(/already exists/);
    expect(fs.readFileSync(audioPath, 'utf8')).toBe('newer');
    expect(deleted()).toBeTruthy();
    fs.unlinkSync(audioPath);
    fs.symlinkSync('missing', audioPath);
    expect(restore).toThrow(/already exists/);
    expect(fs.readlinkSync(audioPath)).toBe('missing');
    fs.unlinkSync(audioPath);
    expect(restore()).toBe(true);
    expectLive();
  });

  it('does not report success if a previously present file has disappeared', () => {
    trashMeeting(request(), meetings);
    fs.unlinkSync(path.join(trash, 'review.voice.m4a'));
    expect(restore).toThrow(/missing/);
    expect(deleted()).toBeTruthy();
    expect(fs.existsSync(audioPath)).toBe(false);
  });

  it('never adopts a different recording if the audio was missing before deletion', () => {
    fs.unlinkSync(audioPath);
    trashMeeting(request(), meetings);
    fs.writeFileSync(audioPath, 'unrelated');
    expect(restore).toThrow(/already exists/);
    expect(deleted()).toBeTruthy();
    expect(fs.readFileSync(audioPath, 'utf8')).toBe('unrelated');
  });

  it('allows a new deletion after quitting while writing the initial journal', () => {
    fs.mkdirSync(trash, { recursive: true });
    fs.writeFileSync(path.join(trash, 'manifest.tmp'), '{');
    recoverInterruptedTrash(libraryRoot, meetings, logger);
    expectLive();
    trashMeeting(request(), meetings);
    expect(deleted()).toBeTruthy();
  });

  it('recovers an interrupted delete, including a crash between hard link and unlink', () => {
    moveToTrash(request()); // Files were moved but SQLite never committed.
    fs.renameSync(path.join(trash, 'meeting-folder'), folder);
    fs.linkSync(path.join(trash, 'review.voice.m4a'), path.join(libraryRoot, 'review.voice.m4a'));
    recoverInterruptedTrash(libraryRoot, meetings, logger);
    expect(logger.warn).not.toHaveBeenCalled();
    expectLive();
  });

  it('keeps a committed deletion, then completes a partially restored meeting on relaunch', () => {
    const manifest = trashMeeting(request(), meetings);
    recoverInterruptedTrash(libraryRoot, meetings, logger);
    expect(deleted()).toBeTruthy();
    fs.writeFileSync(path.join(trash, 'manifest.json'), JSON.stringify({ ...manifest, restoring: true }));
    fs.renameSync(path.join(trash, 'review.m4a'), audioPath);
    expect(purgeTrashDir(libraryRoot, meetingId)).toBe(false);
    recoverInterruptedTrash(libraryRoot, meetings, logger);
    expectLive();
  });

  it('leaves conflicting files and the recovery journal intact for retry', () => {
    moveToTrash(request());
    fs.writeFileSync(audioPath, 'newer');
    recoverInterruptedTrash(libraryRoot, meetings, logger);
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(fs.readFileSync(audioPath, 'utf8')).toBe('newer');
    expect(fs.readFileSync(path.join(trash, 'review.m4a'), 'utf8')).toBe('recording');
    expect(() => trashMeeting(request(), meetings)).toThrow(/unfinished/);
    fs.unlinkSync(audioPath);
    recoverInterruptedTrash(libraryRoot, meetings, logger);
    expectLive();
  });

  it('preserves unjournaled files on purge instead of losing the only remaining copy', () => {
    trashMeeting(request(), meetings);
    fs.unlinkSync(path.join(trash, 'manifest.json'));
    expect(purgeTrashDir(libraryRoot, meetingId)).toBe(false);
    expect(fs.readFileSync(path.join(trash, 'review.m4a'), 'utf8')).toBe('recording');
  });

  it('still restores pre-upgrade manifests without a list of parts', () => {
    const legacy = trashMeeting(request(), meetings);
    delete legacy.parts;
    fs.writeFileSync(path.join(trash, 'manifest.json'), JSON.stringify(legacy));
    expect(restore()).toBe(true);
    expectLive();
  });
});
