import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IpcMain } from 'electron';
import { openDb } from '../storage/db.js';
import { MeetingsRepo } from '../storage/meetings-repo.js';
import { moveToTrash } from '../storage/trash.js';
import { registerMeetingHandlers } from './meeting-handlers.js';
import type { IpcServices } from './handlers.js';
import type * as SplitModule from '../meetings/split.js';

// A split of meeting 'busy' is running for the whole test.
vi.mock('../meetings/split.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SplitModule>();
  return { ...actual, isSplitting: (id: string) => id === 'busy' };
});

type Handler = (event: unknown, ...args: unknown[]) => unknown;

describe('meeting handlers while a recording is being split', () => {
  let dir: string;
  let db: ReturnType<typeof openDb>;
  let meetings: MeetingsRepo;
  let handlers: Map<string, Handler>;
  const enqueue = vi.fn();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-split-ipc-'));
    db = openDb(path.join(dir, 'db.sqlite'));
    meetings = new MeetingsRepo(db);
    for (const [id, status, stage] of [['busy', 'pending', 'discovered'], ['gate', 'awaiting_user', 'awaiting_speaker_id']] as const) {
      meetings.insert({ id, slug: id, title: id, startedAt: null, durationS: 600, audioPath: path.join(dir, `${id}.m4a`), status, pipelineStage: stage });
    }
    handlers = new Map();
    const services = {
      meetings, libraryRoot: dir,
      pipeline: { enqueue, getStatus: () => ({ paused: false, currentId: null, queueLength: 0, queueIds: [] }) },
      speakers: { unlinkMeeting: () => {} }, actionItems: { deleteForMeeting: () => {} },
      settings: { get: () => '' }, gateNotified: new Set<string>(),
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    } as unknown as IpcServices;
    registerMeetingHandlers({ handle: (channel: string, fn: Handler) => handlers.set(channel, fn) } as unknown as IpcMain, services);
    enqueue.mockClear();
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);

  it('refuses start, re-run and start-many for the meeting being split', () => {
    expect(() => call('meetings:delete', 'busy')).toThrow(/being split/);
    expect(() => call('meetings:start', 'busy')).toThrow(/being split/);
    expect(() => call('meetings:rerun', 'busy', 'transcribing')).toThrow(/being split/);
    expect(call('meetings:start-many-detailed', ['busy'])).toEqual({ startedIds: [], failedIds: ['busy'] });
    expect(enqueue).not.toHaveBeenCalled();
    expect(meetings.findById('busy')!.status).toBe('pending');
  });

  it('still starts other meetings', () => {
    meetings.updateStatus('gate', 'pending');
    expect(call('meetings:start-many-detailed', ['gate'])).toEqual({ startedIds: ['gate'], failedIds: [] });
    expect(enqueue).toHaveBeenCalledWith('gate');
  });

  it('reports the two parts when a split original is restored', () => {
    fs.writeFileSync(path.join(dir, 'gate.m4a'), 'audio');
    moveToTrash({ libraryRoot: dir, meetingId: 'gate', audioPath: path.join(dir, 'gate.m4a'), slug: 'gate', splitInto: ['p1', 'p2'] });
    meetings.softDelete('gate');
    expect(call('meetings:undo-delete', 'gate')).toEqual({ restored: true, splitInto: ['p1', 'p2'] });
    expect(fs.existsSync(path.join(dir, 'gate.m4a'))).toBe(true);
    // An ordinary delete still restores as plain `true`.
    moveToTrash({ libraryRoot: dir, meetingId: 'gate', audioPath: path.join(dir, 'gate.m4a'), slug: 'gate' });
    meetings.softDelete('gate');
    expect(call('meetings:undo-delete', 'gate')).toBe(true);
  });
});
