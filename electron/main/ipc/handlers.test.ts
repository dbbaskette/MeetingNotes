import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { registerIpcHandlers, type IpcServices } from './handlers.js';
import type * as mergingModule from '../pipeline/stages/merging.js';
import { LMStudioError } from '../lm-studio/client.js';
import { NotesHistory } from '../storage/notes-history.js';
import { TerminologyRepo } from '../storage/terminology-repo.js';
import { TerminologyService } from '../terminology/service.js';
import { runSummarizing } from '../pipeline/stages/summarizing.js';
import { Pipeline } from '../pipeline/pipeline.js';
import type { PipelineContext } from '../pipeline/context.js';
import { remergeTranscript } from '../pipeline/stages/merging.js';
import { ArtifactCache } from '../library/artifact-cache.js';
import { openDb } from '../storage/db.js';
import { MeetingsRepo } from '../storage/meetings-repo.js';
import { GroupsRepo } from '../storage/groups-repo.js';
import { SpeakersRepo } from '../storage/speakers-repo.js';
import { ActionItemsRepo } from '../storage/action-items-repo.js';

type TestHandler = Parameters<IpcMain['handle']>[1];
const ipcEvent = {} as IpcMainInvokeEvent;

// Mock the merge step so speaker rename/merge tests can assert the re-merge
// fan-out without needing real transcript files on disk.
vi.mock('../pipeline/stages/merging.js', () => ({
  remergeTranscript: vi.fn(),
  runMerging: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(remergeTranscript).mockClear();
});

describe('paginated meeting summaries', () => {
  let db: ReturnType<typeof openDb>;
  let meetings: MeetingsRepo;
  let groups: GroupsRepo;
  let speakers: SpeakersRepo;
  let actionItems: ActionItemsRepo;
  let handlers: Map<string, TestHandler>;
  const insert = (id: string, status = 'done') => meetings.insert({
    id, slug: id, title: id, startedAt: '2026-09-01T12:00:00Z', durationS: 60,
    audioPath: `/audio/${id}`, status, pipelineStage: 'done',
  });
  const invoke = (channel: string, input?: unknown, extra?: unknown) => {
    const handler = handlers.get(channel);
    expect(handler, `${channel} must be registered`).toBeTypeOf('function');
    return extra === undefined ? handler!(ipcEvent, input) : handler!(ipcEvent, input, extra);
  };
  beforeEach(() => {
    db = openDb(':memory:');
    meetings = new MeetingsRepo(db);
    groups = new GroupsRepo(db);
    speakers = new SpeakersRepo(db);
    actionItems = new ActionItemsRepo(db);
    handlers = new Map();
    registerIpcHandlers({ handle: (channel: string, handler: TestHandler) => handlers.set(channel, handler) } as unknown as IpcMain,
      baseServices({ meetings, groups, speakers, actionItems }));
  });
  afterEach(() => db.close());

  it('defaults to 50, caps at 100, and returns library-wide counts with a filtered total', () => {
    for (let i = 0; i < 105; i++) insert(`done-${String(i).padStart(3, '0')}`);
    insert('pending', 'pending');
    insert('gate', 'awaiting_user');
    insert('processing', 'processing');
    insert('failed', 'failed');
    insert('deleted');
    db.prepare('UPDATE meetings SET deleted_at = ? WHERE id = ?').run('2026-09-08', 'deleted');
    const query = { filter: 'done', sort: 'newest' };
    const first = invoke('meetings:list-page', query);
    expect(first.items).toHaveLength(50);
    expect(first.total).toBe(105);
    expect(first.counts).toEqual({ all: 109, pending: 1, processing: 2, done: 105, failed: 1 });
    const capped = invoke('meetings:list-page', { ...query, pageSize: 1000 });
    expect(capped.items).toHaveLength(100);
    const last = invoke('meetings:list-page', { ...query, cursor: capped.nextCursor });
    expect(last.items.map((m: { id: string }) => m.id)).toEqual(['done-100', 'done-101', 'done-102', 'done-103', 'done-104']);
    expect(last.nextCursor).toBeNull();
    expect(invoke('meetings:list-ids', 'processing')).toEqual(['gate', 'processing']);
  });

  it('validates group IPC and applies scoped pages, counts, ID selection, and assignment', () => {
    insert('one'); insert('two'); insert('free');
    const group = invoke('groups:create', 'Project Alpha');
    expect(group.name).toBe('Project Alpha');
    expect(() => invoke('groups:create', 'project alpha')).toThrow(/already exists/);
    expect(() => invoke('groups:create', '   ')).toThrow();
    expect(() => invoke('groups:assign', { ids: ['one', 'two'], groupId: 'bad' })).toThrow();
    expect(invoke('groups:assign', { ids: ['one', 'two'], groupId: group.id }).moved).toHaveLength(2);
    const page = invoke('meetings:list-page', { filter: 'all', sort: 'newest', groupId: group.id });
    expect(page.items.map((item: { id: string }) => item.id).sort()).toEqual(['one', 'two']);
    expect(page.items[0].groupName).toBe('Project Alpha');
    expect(page.counts.all).toBe(2);
    expect(invoke('meetings:list-page', { filter: 'all', sort: 'newest', groupId: null }).items.map((item: { id: string }) => item.id)).toEqual(['free']);
    expect(invoke('meetings:list-ids', 'all', group.id)).toEqual(['one', 'two']);
    expect(invoke('groups:list').ungroupedCount).toBe(1);
    expect(() => invoke('meetings:list-page', { filter: 'all', sort: 'newest', groupId: 'bad' })).toThrow();
    invoke('groups:rename', group.id, 'Renamed');
    expect(invoke('groups:list').groups[0].name).toBe('Renamed');
    expect(invoke('groups:delete', group.id)).toBe(true);
    expect(meetings.findById('one')?.groupId).toBeNull();
  });

  it('scopes content search before the hit limit and annotates the global result', async () => {
    const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'mn-group-search-'));
    try {
      const group = groups.create('Project Alpha');
      for (let i = 0; i < 8; i++) insert(`outside-${i}`);
      insert('inside');
      groups.assign(['inside'], group.id);
      for (const id of [...Array.from({ length: 8 }, (_, i) => `outside-${i}`), 'inside']) {
        const folder = path.join(root, 'meetings', id);
        fsSync.mkdirSync(folder, { recursive: true });
        fsSync.writeFileSync(path.join(folder, 'summary.md'), 'We need to coordinate the next release.\n');
      }
      handlers = new Map();
      registerIpcHandlers({ handle: (channel: string, handler: TestHandler) => handlers.set(channel, handler) } as unknown as IpcMain,
        baseServices({ meetings, groups, speakers, actionItems, libraryRoot: root }));
      const search = handlers.get('search:query')!;
      const scoped = await search(ipcEvent, 'coordinate', 1, group.id);
      expect(scoped.map((hit: { meetingId: string }) => hit.meetingId)).toEqual(['inside']);
      expect(scoped[0].groupName).toBe('Project Alpha');
      const global = await search(ipcEvent, 'coordinate', 20);
      expect(global.some((hit: { meetingId: string }) => hit.meetingId === 'outside-0')).toBe(true);
    } finally { fsSync.rmSync(root, { recursive: true, force: true }); }
  });

  it('returns truthful guidance for content-only filters without text and preserves metadata facets before caps',async()=>{
    const sender={id:99,once:vi.fn()},event={sender} as unknown as IpcMainInvokeEvent;
    const search=handlers.get('search:query')!;
    const response=await search(event,'',20,undefined,{clientId:'fixture',requestId:1,facets:{content:'summary'}});
    expect(response).toEqual({hits:[],status:'partial',message:expect.stringContaining('at least two')});
    for(let i=0;i<100;i++)insert(`done${i}`);
    insert('wanted','failed');
    const filtered=await search(event,'',1,undefined,{clientId:'fixture',requestId:2,facets:{status:'failed'}});
    expect(filtered.status).toBe('complete');expect(filtered.hits.map((hit:{meetingId:string})=>hit.meetingId)).toEqual(['wanted']);
    await expect(search(event,42,20,undefined,{clientId:'fixture',requestId:3})).rejects.toThrow(/text/);
  });

  it.each([
    { filter: 'bogus', sort: 'newest' }, { filter: 'all', sort: 'DROP TABLE meetings' },
    { filter: 'all', sort: 'newest', pageSize: 0 }, { filter: 'all', sort: 'newest', pageSize: 1.5 },
    { filter: 'all', sort: 'newest', pageSize: Infinity }, { filter: 'all', sort: 'newest', pageSize: '50' },
    { filter: 'all', sort: 'newest', cursor: '' }, { filter: 'all', sort: 'newest', cursor: 'not-json' },
    { filter: 'all', sort: 'newest', cursor: null },
    { filter: 'all', sort: 'newest', cursor: Buffer.from(JSON.stringify({ v: 1, statusRank: 4, id: 'x', sortValue: { sort: 'title', values: ['x', null] } })).toString('base64url') },
    { filter: 'all', sort: 'newest', cursor: Buffer.from(JSON.stringify({ v: 1, statusRank: 4, id: 'x', sortValue: { sort: 'newest', values: [42] } })).toString('base64url') },
  ])('rejects invalid query input before repository work: %j', (query) => {
    expect(handlers.has('meetings:list-page')).toBe(true);
    const page = vi.spyOn(meetings, 'listPage');
    expect(() => invoke('meetings:list-page', query)).toThrow();
    expect(page).not.toHaveBeenCalled();
  });

  it('rejects invalid ID filters and hydration inputs, including over-limit duplicates', () => {
    expect(handlers.has('meetings:list-ids')).toBe(true);
    expect(handlers.has('meetings:get-many')).toBe(true);
    const find = vi.spyOn(meetings, 'findByIds');
    const listIds = vi.spyOn(meetings, 'listIds');
    expect(() => invoke('meetings:list-ids', 'awaiting_user')).toThrow();
    expect(listIds).not.toHaveBeenCalled();
    for (const input of [null, 'm1', [''], [1], Array(1001).fill('m1')]) {
      expect(() => invoke('meetings:get-many', input)).toThrow();
    }
    expect(find).not.toHaveBeenCalled();
    expect(invoke('meetings:get-many', Array(1000).fill('missing'))).toEqual([]);
    expect(find).toHaveBeenLastCalledWith(['missing']);
  });

  it('enriches only page/hydrated IDs, preserves summary shape and first-occurrence order', () => {
    for (const id of ['a', 'b', 'outside', 'deleted']) insert(id);
    db.prepare('UPDATE meetings SET deleted_at = ? WHERE id = ?').run('2026-09-08', 'deleted');
    const rosterId = speakers.create({ displayName: 'Alex' });
    speakers.linkToMeeting('a', 'SPEAKER_00', rosterId, 1);
    speakers.linkToMeeting('a', 'SPEAKER_01', null, 0);
    speakers.linkToMeeting('outside', 'SPEAKER_00', null, 0);
    actionItems.create('a', { text: 'One' });
    actionItems.create('a', { text: 'Two' });
    actionItems.create('outside', { text: 'Excluded' });
    // The summary every list surface must agree on, hydrated once up front.
    const reference = invoke('meetings:get-many', ['a'])[0];
    const allSpeakers = vi.spyOn(speakers, 'listForAllMeetings');
    const allCounts = vi.spyOn(actionItems, 'countsByMeeting');
    const scopedSpeakers = vi.spyOn(speakers, 'listForMeetings');
    const scopedCounts = vi.spyOn(actionItems, 'countsForMeetings');
    const page = invoke('meetings:list-page', { filter: 'all', sort: 'newest', pageSize: 1 });
    expect(page.items).toEqual([reference]);
    expect(page.items[0]).toMatchObject({ unidentifiedCount: 1, actionItemsCount: 2, stageEtaMs: null, stageEtaRough: false });
    expect(scopedSpeakers).toHaveBeenLastCalledWith(['a']);
    expect(scopedCounts).toHaveBeenLastCalledWith(['a'],new Map([['a','One']]));
    const hydrated = invoke('meetings:get-many', ['b', 'missing', 'a', 'b', 'deleted']);
    expect(hydrated.map((m: { id: string }) => m.id)).toEqual(['b', 'a']);
    expect(hydrated[1]).toEqual(page.items[0]);
    expect(scopedSpeakers).toHaveBeenLastCalledWith(['b', 'a']);
    expect(scopedCounts).toHaveBeenLastCalledWith(['b', 'a'],expect.any(Map));
    expect(allSpeakers).not.toHaveBeenCalled();
    expect(allCounts).not.toHaveBeenCalled();
    scopedSpeakers.mockClear(); scopedCounts.mockClear();
    expect(invoke('meetings:get-many', [])).toEqual([]);
    expect(scopedSpeakers).not.toHaveBeenCalled();
    expect(scopedCounts).not.toHaveBeenCalled();
    scopedSpeakers.mockClear(); scopedCounts.mockClear();
    const shells = invoke('meetings:get-many', ['a', 'b'], { shell: true });
    expect(shells.map((m: { id: string }) => m.id)).toEqual(['a', 'b']);
    // Shells skip the action aggregate but carry the same unidentifiedCount
    // as the Library row, from one batched speaker query (#252).
    expect(shells[0]).toMatchObject({ speakers: [], actionItemsCount: 0, unidentifiedCount: reference.unidentifiedCount, stageEtaMs: null });
    expect(shells[0].unidentifiedCount).toBe(1);
    expect(shells[1].unidentifiedCount).toBe(0);
    expect(scopedSpeakers).toHaveBeenCalledTimes(1);
    expect(scopedSpeakers).toHaveBeenLastCalledWith(['a', 'b']);
    expect(scopedCounts).not.toHaveBeenCalled();
  });

  it('can look up finished meetings with unnamed voices independently of processing', () => {
    for (const id of ['named', 'unnamed', 'pending-unnamed', 'deleted-unnamed', 'none']) insert(id, id === 'pending-unnamed' ? 'pending' : 'done');
    db.prepare('UPDATE meetings SET deleted_at = ? WHERE id = ?').run('2026-09-08', 'deleted-unnamed');
    const rosterId = speakers.create({ displayName: 'Alex' });
    speakers.linkToMeeting('named', 'SPEAKER_00', rosterId, 1);
    for (const id of ['unnamed', 'pending-unnamed', 'deleted-unnamed']) {
      speakers.linkToMeeting(id, 'SPEAKER_00', rosterId, 1);
      speakers.linkToMeeting(id, 'SPEAKER_01', null, 0);
    }
    expect(invoke('meetings:list-ids', 'unnamedVoices')).toEqual(['unnamed']);
    // Same rule as the Library row count.
    expect(invoke('meetings:get-many', ['unnamed'])[0].unidentifiedCount).toBe(1);
    expect(() => invoke('meetings:list-page', { filter: 'unnamedVoices', sort: 'newest' })).toThrow();
  });

  it('reuses first-page counts for continuation pages of the same query', () => {
    for (let i = 0; i < 3; i++) insert(`done-${i}`);
    const counts = vi.spyOn(meetings, 'counts');
    const first = invoke('meetings:list-page', { filter: 'all', sort: 'newest', pageSize: 1 });
    const next = invoke('meetings:list-page', { filter: 'all', sort: 'newest', pageSize: 1, cursor: first.nextCursor });
    expect(next.items).toHaveLength(1);
    expect(next.counts).toEqual(first.counts);
    expect(counts).toHaveBeenCalledTimes(1);
  });

  it('starts only exact pending snapshot IDs and returns failures without aborting later items', () => {
    for (const id of ['first', 'locked', 'last', 'later', 'deleted']) insert(id, 'pending');
    insert('done');
    insert('processing', 'processing');
    db.prepare('UPDATE meetings SET deleted_at = ? WHERE id = ?').run('2026-09-08', 'deleted');
    const update = meetings.updateStatus.bind(meetings);
    vi.spyOn(meetings, 'updateStatus').mockImplementation((id, status) => {
      if (id === 'locked') throw new Error('locked');
      update(id, status);
    });
    expect(invoke('meetings:start-many-detailed', ['first', 'locked', 'done', 'deleted', 'missing', 'processing', 'last', 'first'])).toEqual({
      startedIds: ['first', 'last'], failedIds: ['locked', 'done', 'deleted', 'missing', 'processing'],
    });
    expect(meetings.findById('first')?.status).toBe('processing');
    expect(meetings.findById('last')?.status).toBe('processing');
    expect(meetings.findById('locked')?.status).toBe('pending');
    expect(meetings.findById('later')?.status).toBe('pending');
    expect(meetings.findById('done')?.status).toBe('done');
  });

  it('validates detailed batch IDs before any status mutation', () => {
    insert('pending', 'pending');
    const update = vi.spyOn(meetings, 'updateStatus');
    for (const input of [null, 'pending', [''], [1], ['pending', 1], Array(1001).fill('pending')]) {
      expect(() => invoke('meetings:start-many-detailed', input)).toThrow();
    }
    expect(update).not.toHaveBeenCalled();
    expect(invoke('meetings:start-many-detailed', [])).toEqual({ startedIds: [], failedIds: [] });
    expect(invoke('meetings:start-many-detailed', ['pending', 'missing']).startedIds).toEqual(['pending']);
  });

  it('keeps an enqueue failure pending and retryable while starting subsequent IDs', () => {
    insert('retry', 'pending');
    insert('next', 'pending');
    const enqueued: string[] = [];
    registerIpcHandlers({ handle: (channel: string, handler: TestHandler) => handlers.set(channel, handler) } as unknown as IpcMain,
      baseServices({ meetings, speakers, actionItems, pipeline: {
        enqueue: (id: string) => {
          if (id === 'retry') throw new Error('queue unavailable');
          enqueued.push(id);
        },
      } }));
    expect(invoke('meetings:start-many-detailed', ['retry', 'next'])).toEqual({ startedIds: ['next'], failedIds: ['retry'] });
    expect(meetings.findById('retry')?.status).toBe('pending');
    expect(enqueued).toEqual(['next']);
  });

  it('distinguishes a new B deletion from an earlier A deletion so bulk Undo restores only B', () => {
    const libraryRoot = fsSync.mkdtempSync(path.join(os.tmpdir(), 'mn-delete-accounting-'));
    try {
      for (const id of ['A', 'B']) {
        const audioPath = path.join(libraryRoot, `${id}.m4a`);
        fsSync.writeFileSync(audioPath, id);
        meetings.insert({ id, slug: id, title: id, startedAt: null, durationS: 60, audioPath, status: 'done', pipelineStage: 'done' });
      }
      registerIpcHandlers({ handle: (channel: string, handler: TestHandler) => handlers.set(channel, handler) } as unknown as IpcMain,
        baseServices({ meetings, speakers, actionItems, libraryRoot }));
      // Selected A/B, then A was deleted through the single-row action.
      expect(invoke('meetings:delete', 'A')).toBe(true);
      const originalADeletion = meetings.findById('A')?.deletedAt;
      const ids = ['A', 'B', 'missing'];
      const newlyDeleted = ids.map((id) => invoke('meetings:delete', id));
      expect(newlyDeleted).toEqual([false, true, false]);
      expect(meetings.findById('A')?.deletedAt).toBe(originalADeletion);
      const undoIds = ids.filter((_, index) => newlyDeleted[index] === true);
      expect(undoIds).toEqual(['B']);
      for (const id of undoIds) expect(invoke('meetings:undo-delete', id)).toBe(true);
      expect(meetings.findById('A')?.deletedAt).toBeTruthy();
      expect(meetings.findById('B')?.deletedAt).toBeNull();
      expect(fsSync.existsSync(path.join(libraryRoot, 'A.m4a'))).toBe(false);
      expect(fsSync.readFileSync(path.join(libraryRoot, 'B.m4a'), 'utf8')).toBe('B');
    } finally {
      fsSync.rmSync(libraryRoot, { recursive: true, force: true });
    }
  });

  it('reuses a corrected transcript, saves notes and tasks together and rejects late results', async () => {
    const libraryRoot = fsSync.mkdtempSync(path.join(os.tmpdir(), 'mn-subscription-'));
    try {
      insert('planning');
      const folder = path.join(libraryRoot, 'meetings', 'planning');
      fsSync.mkdirSync(folder, {recursive: true});
      const summary = path.join(folder, 'summary.md'), transcript = path.join(folder, 'transcript.md');
      fsSync.writeFileSync(summary, 'Original user notes');
      fsSync.writeFileSync(transcript, 'Alice: Ship the revised design.');
      actionItems.replaceForMeeting('planning', [{ text: 'Keep my task', owner: 'Bob', due_date: null }]);
      const original = actionItems.listByMeeting('planning')[0]!;
      const artifactCache = new ArtifactCache();
      const terminology = new TerminologyService(new TerminologyRepo(db), {
        libraryRoot, meetings, speakers, artifactCache, actionItems, userName: () => '',
        beforeSummaryChange: id => notesHistory.capture(id, 'Before notes changed'),
      });
      const notesHistory = new NotesHistory(db, { libraryRoot, meetings, items: actionItems, terminology });
      const result = { summary: '## Overview\nDesign review\n\n## Action Items\n- Ship the revised design',
        actionItems: [{ text: 'Ship the revised design', owner: 'Alice', due_date: null }] };
      const summarize = vi.fn(async () => result);
      const unexpected = vi.fn(async () => {});
      const pipeline = new Pipeline({
        ctx: { libraryRoot, meetings, terminology, artifactCache, notesHistory, actionItems,
          subscriptions: { summarize }, settings: { get: () => undefined },
          logger: { info() {}, error() {} }, llmSupervisor: { ensureReady: unexpected },
        } as unknown as PipelineContext,
        stages: { transcribing: unexpected, diarizing: unexpected, merging: unexpected, identifying: unexpected,
          extracting: unexpected, summarizing: runSummarizing },
      });
      registerIpcHandlers({ handle: (channel: string, handler: TestHandler) => handlers.set(channel, handler) } as unknown as IpcMain,
        baseServices({ meetings, speakers, actionItems, libraryRoot, pipeline, terminology, notesHistory, artifactCache }));
      const request = () => invoke('subscriptions:summarize', 'planning', { provider: 'claude', confirmed: true });
      expect(() => invoke('subscriptions:summarize', 'planning', { provider: 'claude' })).toThrow(/Confirm/);
      request();
      expect(() => request()).toThrow(/Stop/);
      expect(fsSync.readFileSync(summary, 'utf8')).toBe('Original user notes');
      await vi.waitFor(() => expect(meetings.findById('planning')?.status).toBe('done'));
      expect(summarize).toHaveBeenCalledWith('claude', expect.stringContaining('planning'), 'Alice: Ship the revised design.', expect.anything());
      expect((await invoke('meetings:get', 'planning')).models.llm).toBe('Claude Code');
      expect(notesHistory.list('planning')).toHaveLength(1);
      expect(actionItems.listByMeeting('planning')).toEqual(expect.arrayContaining([original,
        expect.objectContaining({ sourceQuote: 'Ship the revised design' })]));
      const revision = notesHistory.revision('planning');
      summarize.mockImplementationOnce(async () => {
        fsSync.writeFileSync(transcript, 'New transcript');
        return { ...result, summary: '## Overview\nStale answer' };
      });
      request();
      await vi.waitFor(() => expect(meetings.findById('planning')?.status).toBe('failed'));
      fsSync.writeFileSync(transcript, 'Alice: Ship the revised design.');
      expect(notesHistory.revision('planning')).toBe(revision);
      request();
      await invoke('pipeline:cancel', 'planning');
      expect(notesHistory.revision('planning')).toBe(revision);
      expect(pipeline.pendingProvider('planning')).toBeUndefined();
      expect(unexpected).not.toHaveBeenCalled();
      expect(invoke('meetings:delete', 'planning')).toBe(true);
    } finally {
      fsSync.rmSync(libraryRoot, { recursive: true, force: true });
    }
  });

  it('cancels a waiting recording independently, then waits for summary cleanup before allowing deletion', async () => {
    const libraryRoot = fsSync.mkdtempSync(path.join(os.tmpdir(), 'mn-stop-delete-'));
    try {
      for (const id of ['active', 'waiting', 'later']) {
        const audioPath = path.join(libraryRoot, id + '.m4a');
        fsSync.writeFileSync(audioPath, id);
        meetings.insert({ id, slug: id, title: id, startedAt: null, durationS: 60, audioPath, status: 'processing',
          pipelineStage: id === 'active' ? 'summarizing' : 'discovered' });
      }
      let release!: () => void;
      const cleanup = new Promise<void>(resolve => { release = resolve; });
      let signal: AbortSignal | undefined;
      const unexpected = vi.fn(async () => {});
      const pipeline = new Pipeline({
        ctx: { libraryRoot, meetings, logger: { info() {}, error() {} } } as unknown as PipelineContext,
        stages: { transcribing: unexpected, diarizing: unexpected, merging: unexpected, identifying: unexpected,
          extracting: unexpected, summarizing: async (_, ctx) => { signal = ctx.signal; await cleanup; } },
      });
      const changes: string[] = [];
      pipeline.onMeetingStageChange(id => changes.push(id));
      registerIpcHandlers({ handle: (channel: string, handler: TestHandler) => handlers.set(channel, handler) } as unknown as IpcMain,
        baseServices({ meetings, speakers, actionItems, libraryRoot, pipeline }));
      pipeline.enqueue('active'); pipeline.enqueue('waiting'); pipeline.enqueue('later');
      pipeline.pause();
      await invoke('pipeline:cancel', 'waiting');
      expect(changes).toContain('waiting');
      expect(signal?.aborted).toBe(false);
      expect(pipeline.getStatus()).toMatchObject({ currentId: 'active', queueIds: ['later'] });
      expect(meetings.findById('waiting')?.status).toBe('pending');
      expect(invoke('meetings:delete', 'waiting')).toBe(true);
      expect(() => invoke('meetings:start', 'waiting')).toThrow(/not found/);
      const stopped = invoke('pipeline:cancel', 'active');
      expect(signal?.aborted).toBe(true);
      expect(pipeline.getStatus().cancelling).toBe(true);
      expect(() => invoke('meetings:delete', 'active')).toThrow(/Wait for processing/);
      release();
      await stopped;
      expect(pipeline.getStatus()).toMatchObject({ currentId: null, queueIds: ['later'], paused: true });
      expect(unexpected).not.toHaveBeenCalled();
      expect(invoke('meetings:delete', 'active')).toBe(true);
      for (const id of ['active', 'waiting']) {
        expect(invoke('meetings:undo-delete', id)).toBe(true);
        expect(meetings.findById(id)?.status).toBe('pending');
        expect(fsSync.readFileSync(path.join(libraryRoot, id + '.m4a'), 'utf8')).toBe(id);
      }
    } finally {
      fsSync.rmSync(libraryRoot, { recursive: true, force: true });
    }
  });

  it('blocks deleting the currently executing meeting and dequeues a queued meeting before trashing', () => {
    const libraryRoot = fsSync.mkdtempSync(path.join(os.tmpdir(), 'mn-delete-active-'));
    try {
      for (const id of ['running', 'queued']) {
        const audioPath = path.join(libraryRoot, `${id}.m4a`);
        fsSync.writeFileSync(audioPath, id);
        meetings.insert({ id, slug: id, title: id, startedAt: null, durationS: 60, audioPath, status: 'processing', pipelineStage: 'summarizing' });
      }
      const removeQueued = vi.fn(() => true);
      registerIpcHandlers({ handle: (channel: string, handler: TestHandler) => handlers.set(channel, handler) } as unknown as IpcMain,
        baseServices({
          meetings, speakers, actionItems, libraryRoot,
          pipeline: {
            enqueue: () => {},
            getStatus: () => ({ paused: false, currentId: 'running', queueLength: 1, queueIds: ['queued'] }),
            removeQueued,
            pause: () => {},
            resume: () => {},
            clearQueue: () => [],
            cancelCurrent: () => {},
          },
        }));
      expect(() => invoke('meetings:delete', 'running')).toThrow(/Wait for processing to finish or cancel/i);
      expect(meetings.findById('running')?.deletedAt).toBeNull();
      expect(fsSync.existsSync(path.join(libraryRoot, 'running.m4a'))).toBe(true);

      expect(invoke('meetings:delete', 'queued')).toBe(true);
      expect(removeQueued).toHaveBeenCalledWith('queued');
      expect(meetings.findById('queued')?.deletedAt).toBeTruthy();
      expect(fsSync.existsSync(path.join(libraryRoot, 'queued.m4a'))).toBe(false);
    } finally {
      fsSync.rmSync(libraryRoot, { recursive: true, force: true });
    }
  });
});

function baseServices(overrides: Record<string, unknown> = {}): IpcServices {
  return {
    meetings: { listAll: () => [] },
    speakers: { list: () => [] },
    actionItems: { listByMeeting: () => [] },
    settings: { getAll: () => ({}), get: () => '', set: () => {} },
    lmStudio: { listModels: async () => [] },
    recordingManager: { start: async () => ({ sessionId: 's', outputPath: '/o' }), stop: async () => {}, state: () => 'idle', on: () => {} },
    recordingRecovery: { list: async () => [], recover: async () => ({}), trim: async () => ({}), reveal: () => {}, dismiss: () => {} },
    appEnumerator: { list: async () => [] },
    helperPath: '/bin/meeting-notes-tap',
    roster: { confirmSpeaker: () => 'id', confirmSpeakerFor: () => {} },
    pipeline: {
      enqueue: () => {},
      getStatus: () => ({ paused: false, currentId: null, queueLength: 0, queueIds: [] }),
      pause: () => {},
      resume: () => {},
      clearQueue: () => [],
    },
    exporters: {},
    libraryRoot: '/tmp',
    artifactCache: new ArtifactCache(),
    llmSupervisor: { ensureReady: async () => {}, ensureServerUp: async () => {} },
    logger: { info: () => {}, error: () => {} },
    gateNotified: new Set<string>(),
    ...overrides,
  } as unknown as IpcServices;
}

describe('registerIpcHandlers', () => {
  it('later speaker naming resolves exact labels in notes and tasks after capturing history', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-label-resolution-'));
    const db = openDb(':memory:');
    try {
      const meetings = new MeetingsRepo(db), speakers = new SpeakersRepo(db), actionItems = new ActionItemsRepo(db);
      meetings.insert({ id: 'm', slug: 'm', title: 'Planning', audioPath: '/synthetic', startedAt: null, durationS: 60, status: 'done', pipelineStage: 'done' });
      const person = speakers.create({ displayName: 'Dana' });
      speakers.linkToMeeting('m', 'SPEAKER_00', null, 0);
      actionItems.replaceForMeeting('m', [{ text: 'SPEAKER_00 will call Dan', owner: null, due_date: null }]);
      const task = actionItems.listByMeeting('m')[0]!; actionItems.update(task.id, { ownerName: 'SPEAKER_00' });
      const folder = path.join(root, 'meetings', 'm'); await fs.mkdir(folder, { recursive: true });
      const summary = path.join(folder, 'summary.md'); await fs.writeFile(summary, '## Notes\nSPEAKER_00 follows up. Dan keeps his name. My manual edit.');
      const capture = vi.fn(() => {
        expect(fsSync.readFileSync(summary, 'utf8')).toContain('SPEAKER_00');
        expect(actionItems.listByMeeting('m')[0]?.ownerName).toBe('SPEAKER_00');
      });
      const handle = vi.fn(); registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({ libraryRoot: root, meetings, speakers, actionItems, notesHistory: { capture } }));
      const assign = handle.mock.calls.find(call => call[0] === 'speakers:assign')![1] as TestHandler;
      await assign(ipcEvent, { meetingId: 'm', localLabel: 'SPEAKER_00', mode: 'existing', rosterId: person });
      expect(capture).toHaveBeenCalledOnce();
      expect(fsSync.readFileSync(summary, 'utf8')).toBe('## Notes\nDana follows up. Dan keeps his name. My manual edit.');
      expect(actionItems.listByMeeting('m')[0]).toMatchObject({ ownerName: 'Dana', text: 'Dana will call Dan' });
      meetings.updateStatus('m', 'processing');
      await expect(assign(ipcEvent, { meetingId: 'm', localLabel: 'SPEAKER_00', mode: 'existing', rosterId: person })).rejects.toThrow(/finish processing/);
    } finally { db.close(); await fs.rm(root, { recursive: true, force: true }); }
  });
  it('notes-first naming links task owners, flags the notes for regeneration and clears the flag on regenerate (#252)', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-names-changed-'));
    const db = openDb(':memory:');
    try {
      const meetings = new MeetingsRepo(db), speakers = new SpeakersRepo(db), actionItems = new ActionItemsRepo(db);
      for (const id of ['first', 'known']) {
        meetings.insert({ id, slug: id, title: id, audioPath: '/synthetic', startedAt: null, durationS: 60, status: 'done', pipelineStage: 'done' });
        await fs.mkdir(path.join(root, 'meetings', id), { recursive: true });
      }
      const me = speakers.create({ displayName: 'Dana' });
      // Notes written before the voice was named.
      speakers.linkToMeeting('first', 'SPEAKER_00', null, 0);
      actionItems.replaceForMeeting('first', [{ text: 'Send the plan', owner: 'SPEAKER_00', due_date: null }]);
      await fs.writeFile(path.join(root, 'meetings', 'first', 'summary.md'), 'SPEAKER_00 sends the plan.');
      // Notes written when every name was already known.
      speakers.linkToMeeting('known', 'SPEAKER_00', null, 0);
      await fs.writeFile(path.join(root, 'meetings', 'known', 'summary.md'), 'Dana sends the plan.');
      const handlers = new Map<string, TestHandler>();
      registerIpcHandlers({ handle: (channel: string, handler: TestHandler) => handlers.set(channel, handler) } as unknown as IpcMain, baseServices({
        libraryRoot: root, meetings, speakers, actionItems,
        settings: { getAll: () => ({ userSpeakerId: me }), get: () => '', set: () => {} },
      }));
      const get = async (id: string) => await handlers.get('meetings:get')!(ipcEvent, id);
      expect((await get('first')).namesChangedSinceNotes).toBe(false);
      expect((await get('first')).actionItems[0].isMine).toBe(false);

      await handlers.get('speakers:assign')!(ipcEvent, { meetingId: 'first', localLabel: 'SPEAKER_00', mode: 'existing', rosterId: me });
      await handlers.get('speakers:assign')!(ipcEvent, { meetingId: 'known', localLabel: 'SPEAKER_00', mode: 'existing', rosterId: me });
      const first = await get('first');
      expect(first.namesChangedSinceNotes).toBe(true);
      expect(first.summaryMd).toBe('Dana sends the plan.');
      expect(actionItems.listByMeeting('first')[0]).toMatchObject({ ownerName: 'Dana', ownerSpeakerId: me });
      expect(first.actionItems[0].isMine).toBe(true);
      expect((await get('known')).namesChangedSinceNotes).toBe(false);

      // Extracting redoes only the tasks: the notes still predate the names.
      handlers.get('meetings:rerun')!(ipcEvent, 'first', 'extracting');
      expect(meetings.namesChangedSinceNotes('first')).toBe(true);
      meetings.updateStatus('first', 'done');
      // "Notes and action items only" regenerates the notes with the names.
      handlers.get('meetings:rerun')!(ipcEvent, 'first', 'summarizing');
      expect(meetings.namesChangedSinceNotes('first')).toBe(false);
    } finally { db.close(); await fs.rm(root, { recursive: true, force: true }); }
  });
  it('summary save refreshes the shared cache even with an unchanged fingerprint', async () => {
    const libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-save-cache-'));
    try {
      const folder = path.join(libraryRoot, 'meetings', 'slug');
      await fs.mkdir(folder, { recursive: true });
      const summaryPath = path.join(folder, 'summary.md');
      await fs.writeFile(summaryPath, 'Old summary');
      const artifactCache = new ArtifactCache({
        stat: async (filePath) => ({ size: (await fs.stat(filePath)).size, mtimeMs: 1, ctimeMs: 1 }),
      });
      const handle = vi.fn();
      registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
        libraryRoot, artifactCache,
        meetings: { findById: () => ({ id: 'm1', slug: 'slug' }), processingHistory: () => [] },
        speakers: { listForMeeting: () => [] },
      }));
      const get = handle.mock.calls.find(([channel]) => channel === 'meetings:get')![1];
      const save = handle.mock.calls.find(([channel]) => channel === 'meetings:save-summary')![1];
      expect((await get(null, 'm1')).summaryMd).toBe('Old summary');
      const entriesBeforeSave = artifactCache.stats().entries;

      const writeFileSync = fsSync.writeFileSync.bind(fsSync);
      let entriesAtWrite = -1;
      const write = vi.spyOn(fsSync, 'writeFileSync').mockImplementation((...args) => {
        entriesAtWrite = artifactCache.stats().entries;
        return writeFileSync(...args);
      });
      try {
        expect(save(null,'m1','New summary','stale')).toEqual({saved:false,text:'Old summary'});
        expect(save(null,'m1','New summary','Old summary')).toEqual({saved:true,text:'New summary'});
      } finally {
        write.mockRestore();
      }

      expect((await get(null, 'm1')).summaryMd).toBe('New summary');
      // Only summary.md is evicted; tiny provenance entries stay cached.
      expect(entriesAtWrite).toBe(entriesBeforeSave - 1);
    } finally {
      await fs.rm(libraryRoot, { recursive: true, force: true });
    }
  });

  it.each([
    'speakers:rename', 'meetings:set-skip-speaker-id', 'meetings:continue-from-speaker-id',
  ])('%s remerges with the shared cache and refreshes transcript bytes', async (channel) => {
    const libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-rename-cache-'));
    try {
      const folder = path.join(libraryRoot, 'meetings', 'slug');
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(path.join(folder, 'transcript.raw.json'), JSON.stringify({
        segments: [{ start: 0, end: 1, text: 'Hi.' }],
      }));
      await fs.writeFile(path.join(folder, 'diarization.json'), JSON.stringify({
        segments: [{ start: 0, end: 1, speaker: 'SPEAKER_00' }],
      }));
      await fs.writeFile(path.join(folder, 'transcript.md'), '[Alice 00:00] Hi.');
      const artifactCache = new ArtifactCache({
        stat: async (filePath) => ({ size: (await fs.stat(filePath)).size, mtimeMs: 1, ctimeMs: 1 }),
      });
      // Exercise the actual writer for this integration test; other tests only
      // need the mocked fan-out because they have no transcript files.
      const actual = await vi.importActual<typeof mergingModule>('../pipeline/stages/merging.js');
      vi.mocked(remergeTranscript).mockImplementationOnce(actual.remergeTranscript);
      const handle = vi.fn();
      registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
        libraryRoot, artifactCache,
        meetings: {
          findById: () => ({ id: 'm1', slug: 'slug', pipelineStage: 'awaiting_speaker_id' }),
          updateSkipSpeakerId: () => {}, updateStatus: () => {}, updateStage: () => {},
        },
        speakers: {
          rename: () => {},
          meetingIdsForSpeaker: () => ['m1'],
          listForMeeting: () => [{ localLabel: 'SPEAKER_00', displayName: 'Bobby' }],
        },
      }));
      const get = handle.mock.calls.find(([channel]) => channel === 'meetings:get-transcript')![1];
      const mutate = handle.mock.calls.find(([registered]) => registered === channel)![1];
      expect((await get(null, 'm1')).transcriptMd).toBe('[Alice 00:00] Hi.');

      if (channel === 'speakers:rename') mutate(null, 'speaker-1', 'Bobby');
      else mutate(null, 'm1', true);

      expect((await get(null, 'm1')).transcriptMd).toBe('[Bobby 00:00] Hi.');
    } finally {
      await fs.rm(libraryRoot, { recursive: true, force: true });
    }
  });

  it('rerun invalidates the shared cache before artifacts are recreated', async () => {
    const libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-rerun-cache-'));
    try {
      const folder = path.join(libraryRoot, 'meetings', 'slug');
      const summaryPath = path.join(folder, 'summary.md');
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(summaryPath, 'Old summary');
      const artifactCache = new ArtifactCache({
        stat: async (filePath) => ({ size: (await fs.stat(filePath)).size, mtimeMs: 1, ctimeMs: 1 }),
      });
      const handle = vi.fn();
      registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
        libraryRoot, artifactCache,
        meetings: {
          findById: () => ({ id: 'm1', slug: 'slug' }),
          updateStatus: () => {}, updateStage: () => {},
          processingHistory: () => [], recordProcessingEvent: () => {}, clearNamesChangedSinceNotes: () => {},
        },
        speakers: { listForMeeting: () => [] },
        actionItems: { listByMeeting: () => [], deleteForMeeting: () => {} },
      }));
      const get = handle.mock.calls.find(([channel]) => channel === 'meetings:get')![1];
      const rerun = handle.mock.calls.find(([channel]) => channel === 'meetings:rerun')![1];
      expect((await get(null, 'm1')).summaryMd).toBe('Old summary');
      rerun(null, 'm1', 'summarizing');
      await fs.writeFile(summaryPath, 'New summary');
      expect((await get(null, 'm1')).summaryMd).toBe('New summary');
    } finally {
      await fs.rm(libraryRoot, { recursive: true, force: true });
    }
  });

  it('registers all known channels', () => {
    const handle = vi.fn();
    const fakeIpc = { handle } as unknown as IpcMain;
    registerIpcHandlers(fakeIpc, baseServices());
    const channels = handle.mock.calls.map((c) => c[0]);
    expect(channels).toContain('meetings:list-page');
    // Removed in #302: superseded channels must not come back unnoticed.
    for (const gone of ['meetings:list', 'meetings:start-many', 'speakers:confirm', 'speakers:suggestions', 'weekly:get', 'weekly:regenerate']) expect(channels).not.toContain(gone);
    expect(channels).toContain('meetings:get');
    expect(channels).toContain('meetings:get-transcript');
    expect(channels).toContain('meetings:get-speaker-review');
    // Light detail-view status poll (no transcript/summary file reads).
    expect(channels).toContain('meetings:get-status');
    expect(channels).toContain('export:run');
    expect(channels).toContain('models:list');
    // New endpoints from the UX-review pass: Settings "Test connection"
    // probes (one per LLM/STT side) and the drag-and-drop import handler.
    expect(channels).not.toContain('stt:probe');
    expect(channels).toContain('llm:probe');
    expect(channels).toContain('meetings:import-dropped');
    expect(channels).toContain('transcript:export');
    // Queue controls (pause / resume / clear / status snapshot).
    expect(channels).toContain('pipeline:pause');
    expect(channels).toContain('pipeline:resume');
    expect(channels).toContain('pipeline:clear');
    expect(channels).toContain('pipeline:status');
    // Reasoning-model health check.
    expect(channels).toContain('llm:health-check-model');
    // Re-extract action items from the edited summary.
    expect(channels).toContain('action-items:reextract');
    // Reveal a storage location (library/models/logs/hfCache) in Finder.
    expect(channels).toContain('settings:reveal-storage');
    expect(channels).toContain('trash:list');
    // Roster management (rename existed already; merge is new).
    expect(channels).toContain('speakers:rename');
    expect(channels).toContain('speakers:merge');
    expect(channels).toContain('speakers:assign-bulk');
    expect(channels).toContain('recovery:list');
  });

  it('recovery:reveal waits for the Finder handoff to finish', async () => {
    const handle = vi.fn();
    let finish!: () => void;
    const reveal = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({ recordingRecovery: {
      list: async () => [], recover: async () => ({}), trim: async () => ({}), reveal, dismiss: () => {},
    } }));
    const call = handle.mock.calls.find((c) => c[0] === 'recovery:reveal');
    const result = (call![1] as (event: unknown, id: unknown) => Promise<void>)(null, 'r1');

    expect(result).toBeInstanceOf(Promise);
    let completed = false;
    void result.then(() => { completed = true; });
    await Promise.resolve();
    expect(completed).toBe(false);
    finish();
    await result;
    expect(reveal).toHaveBeenCalledWith('r1');
  });

  it('recovery:reveal propagates Finder errors to the caller', async () => {
    const handle = vi.fn();
    const reveal = vi.fn(async () => { throw new Error('Finder could not open the folder'); });
    registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({ recordingRecovery: {
      list: async () => [], recover: async () => ({}), trim: async () => ({}), reveal, dismiss: () => {},
    } }));
    const call = handle.mock.calls.find((c) => c[0] === 'recovery:reveal');
    const invoke = call![1] as (event: unknown, id: unknown) => Promise<void>;
    await expect(invoke(null, 'r1')).rejects.toThrow('Finder could not open the folder');
    expect(() => invoke(null, '')).toThrow('recovery id required');
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it('loads only the summary into the async meeting shell', async () => {
    const libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-artifact-shell-'));
    const folder = path.join(libraryRoot, 'meetings', 'design-sync');
    await fs.mkdir(folder, { recursive: true });
    const summaryPath = path.join(folder, 'summary.md');
    const transcriptPath = path.join(folder, 'transcript.md');
    const rawPath = path.join(folder, 'transcript.raw.json');
    const diarizationPath = path.join(folder, 'diarization.json');
    await Promise.all([
      fs.writeFile(summaryPath, '# Summary\nDecision recorded.'),
      fs.writeFile(transcriptPath, 'x'.repeat(2 * 1024 * 1024)),
      fs.writeFile(rawPath, JSON.stringify({ text: 'Early raw preview', segments: [] })),
      fs.writeFile(diarizationPath, JSON.stringify({ segments: [] })),
    ]);
    const readText = vi.fn(async (filePath: string) => fs.readFile(filePath, 'utf8').catch(() => null));
    const readJson = vi.fn(async (filePath: string) => {
      const source = await fs.readFile(filePath, 'utf8').catch(() => null);
      return source === null ? null : JSON.parse(source);
    });
    const handle = vi.fn();
    registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
      libraryRoot,
      artifactCache: { readText, readJson },
      meetings: {
        listAll: () => [],
        processingHistory: () => [],
        findById: (id: string) => id === 'm1' ? {
          id, slug: 'design-sync', title: 'Design sync', startedAt: null, durationS: null,
          pipelineStage: 'done', status: 'done', errorMessage: null, stageStartedAt: null,
          skipSpeakerId: false, audioPath: '/audio/design-sync.m4a',
        } : null,
      },
      speakers: {
        list: () => [],
        listForMeeting: () => [{
          localLabel: 'SPEAKER_00', rosterSpeakerId: 'spk-alice', displayName: 'Alice', confidence: 1,
        }],
      },
    }));
    const get = handle.mock.calls.find((call) => call[0] === 'meetings:get')![1] as (
      event: unknown, id: unknown,
    ) => Promise<Record<string, unknown> | null>;

    const shell = await get(null, 'm1');

    expect(shell).toMatchObject({ summaryMd: '# Summary\nDecision recorded.' });
    expect(shell).not.toHaveProperty('transcriptMd');
    expect(shell).not.toHaveProperty('rawTranscriptText');
    expect(shell?.speakers).toEqual([{
      localLabel: 'SPEAKER_00', rosterId: 'spk-alice', displayName: 'Alice', confidence: 1,
    }]);
    expect(readText).toHaveBeenCalledWith(summaryPath);
    expect(readText).not.toHaveBeenCalledWith(transcriptPath);
    expect(readJson).not.toHaveBeenCalledWith(rawPath);
    expect(readJson).not.toHaveBeenCalledWith(diarizationPath);
  });

  it('names the transcription engine that was pinned for the meeting, not the current setting', async () => {
    const libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-engine-label-'));
    const folder = path.join(libraryRoot, 'meetings', 'design-sync');
    await fs.mkdir(folder, { recursive: true });
    const handle = vi.fn();
    registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
      libraryRoot,
      artifactCache: {
        readText: async () => null,
        readJson: async (filePath: string) => JSON.parse(await fs.readFile(filePath, 'utf8')),
      },
      meetings: {
        listAll: () => [], processingHistory: () => [],
        findById: (id: string) => ({ id, slug: 'design-sync', title: 'Design sync', startedAt: null, durationS: null,
          pipelineStage: 'done', status: 'done', errorMessage: null, stageStartedAt: null, skipSpeakerId: false, audioPath: '/audio/x.m4a' }),
      },
      speakers: { list: () => [], listForMeeting: () => [] },
    }));
    const get = handle.mock.calls.find((call) => call[0] === 'meetings:get')![1] as (
      event: unknown, id: unknown) => Promise<{ models: { stt?: string } } | null>;
    const pinned = path.join(folder, 'processing-speech.json');
    // No provenance: an old meeting is not relabelled.
    expect((await get(null, 'm1'))?.models.stt).toBeUndefined();
    await fs.writeFile(pinned, JSON.stringify({ provider: 'native', language: 'en' }));
    expect((await get(null, 'm1'))?.models.stt).toBe('Apple SpeechTranscriber');
    await fs.writeFile(pinned, JSON.stringify({ provider: 'native', language: 'en', engine: 'apple' }));
    expect((await get(null, 'm1'))?.models.stt).toBe('Apple SpeechTranscriber');
    await fs.writeFile(pinned, JSON.stringify({ provider: 'native', language: 'de', engine: 'whisperkit', model: 'openai_whisper-large-v3-v20240930_626MB' }));
    expect((await get(null, 'm1'))?.models.stt).toBe('WhisperKit large-v3-turbo');
  });

  it('loads transcript markdown and early raw preview through the transcript artifact handler', async () => {
    const libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-transcript-artifact-'));
    const folder = path.join(libraryRoot, 'meetings', 'design-sync');
    await fs.mkdir(folder, { recursive: true });
    const transcriptPath = path.join(folder, 'transcript.md');
    const rawPath = path.join(folder, 'transcript.raw.json');
    await Promise.all([
      fs.writeFile(transcriptPath, 'Alice: Decision recorded.'),
      fs.writeFile(rawPath, JSON.stringify({ text: 'Early raw preview', segments: [] })),
    ]);
    const readText = vi.fn(async (filePath: string) => fs.readFile(filePath, 'utf8').catch(() => null));
    const readJson = vi.fn(async (filePath: string) => {
      const source = await fs.readFile(filePath, 'utf8').catch(() => null);
      return source === null ? null : JSON.parse(source);
    });
    const handle = vi.fn();
    registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
      libraryRoot,
      artifactCache: { readText, readJson },
      meetings: { listAll: () => [], findById: (id: string) => id === 'm1' ? { id, slug: 'design-sync' } : null },
    }));
    const getTranscript = handle.mock.calls.find((call) => call[0] === 'meetings:get-transcript')![1] as (
      event: unknown, id: unknown,
    ) => Promise<{ transcriptMd: string | null; rawTranscriptText: string | null } | null>;

    await expect(getTranscript(null, 'm1')).resolves.toEqual({
      transcriptMd: 'Alice: Decision recorded.', rawTranscriptText: null,
    });
    expect(readText).toHaveBeenCalledWith(transcriptPath);
    expect(readJson).not.toHaveBeenCalled();
  });

  it('loads the raw preview only when transcript markdown is missing', async () => {
    const libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-transcript-raw-fallback-'));
    const folder = path.join(libraryRoot, 'meetings', 'design-sync');
    await fs.mkdir(folder, { recursive: true });
    const transcriptPath = path.join(folder, 'transcript.md');
    const rawPath = path.join(folder, 'transcript.raw.json');
    await fs.writeFile(rawPath, JSON.stringify({ text: 'Early raw preview', segments: [] }));
    const readText = vi.fn(async (filePath: string) => fs.readFile(filePath, 'utf8').catch(() => null));
    const readJson = vi.fn(async (filePath: string) => {
      const source = await fs.readFile(filePath, 'utf8').catch(() => null);
      return source === null ? null : JSON.parse(source);
    });
    const handle = vi.fn();
    registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
      libraryRoot,
      artifactCache: { readText, readJson },
      meetings: { listAll: () => [], findById: (id: string) => id === 'm1' ? { id, slug: 'design-sync' } : null },
    }));
    const getTranscript = handle.mock.calls.find((call) => call[0] === 'meetings:get-transcript')![1] as (
      event: unknown, id: unknown,
    ) => Promise<{ transcriptMd: string | null; rawTranscriptText: string | null } | null>;

    await expect(getTranscript(null, 'm1')).resolves.toEqual({
      transcriptMd: null, rawTranscriptText: 'Early raw preview',
    });
    expect(readText).toHaveBeenCalledWith(transcriptPath);
    expect(readJson).toHaveBeenCalledWith(rawPath);
  });

  it('loads speaker review metadata through the speaker-review artifact handler', async () => {
    const libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mn-review-artifact-'));
    const folder = path.join(libraryRoot, 'meetings', 'design-sync');
    await fs.mkdir(folder, { recursive: true });
    const rawPath = path.join(folder, 'transcript.raw.json');
    const diarizationPath = path.join(folder, 'diarization.json');
    await Promise.all([
      fs.writeFile(rawPath, JSON.stringify({ segments: [{ start: 0, end: 4, text: 'Decision recorded.' }] })),
      fs.writeFile(diarizationPath, JSON.stringify({ segments: [{ start: 0, end: 4, speaker: 'SPEAKER_00' }] })),
    ]);
    const readJson = vi.fn(async (filePath: string) => {
      const source = await fs.readFile(filePath, 'utf8').catch(() => null);
      return source === null ? null : JSON.parse(source);
    });
    const handle = vi.fn();
    registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
      libraryRoot,
      artifactCache: { readText: async () => null, readJson },
      meetings: { listAll: () => [], findById: (id: string) => id === 'm1' ? { id, slug: 'design-sync' } : null },
      speakers: {
        list: () => [],
        listForMeeting: () => [{
          localLabel: 'SPEAKER_00', rosterSpeakerId: 'spk-alice', displayName: 'Alice', confidence: 1,
        }],
      },
    }));
    const getSpeakerReview = handle.mock.calls.find((call) => call[0] === 'meetings:get-speaker-review')![1] as (
      event: unknown, id: unknown,
    ) => Promise<{ speakers: unknown[] } | null>;

    await expect(getSpeakerReview(null, 'm1')).resolves.toEqual({
      speakers: [{
        localLabel: 'SPEAKER_00', rosterId: 'spk-alice', displayName: 'Alice', confidence: 1,
        state: 'confirmed', needsReview: true, segmentCount: 1, durationS: 4, lineCount: 1,
      }],
    });
    expect(readJson).toHaveBeenCalledWith(rawPath);
    expect(readJson).toHaveBeenCalledWith(diarizationPath);
  });

  it('returns null for unknown meeting IDs from every detail-artifact handler', async () => {
    const handle = vi.fn();
    registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
      meetings: { listAll: () => [], findById: () => null },
    }));
    const handler = (channel: string) => handle.mock.calls.find((call) => call[0] === channel)![1] as (
      event: unknown, id: unknown,
    ) => Promise<unknown>;

    await expect(handler('meetings:get')(null, 'missing')).resolves.toBeNull();
    await expect(handler('meetings:get-transcript')(null, 'missing')).resolves.toBeNull();
    await expect(handler('meetings:get-speaker-review')(null, 'missing')).resolves.toBeNull();
  });

  it('speakers:assign-bulk links every label and re-merges once', async () => {
    const linkToMeeting = vi.fn();
    const handle = vi.fn();
    const readJson = vi.fn(async () => ({ segments: [] }));
    registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
      meetings: { listAll: () => [], findById: () => ({ id: 'm1', slug: 'meeting-1' }) },
      speakers: {
        list: () => [], findById: (id: string) => id === 'spk_a' ? { id, displayName: 'Alice' } : null,
        listForMeeting: () => [],
        linkToMeeting,
      },
      artifactCache: { readJson, readText: async () => null },
    }));
    const call = handle.mock.calls.find((c) => c[0] === 'speakers:assign-bulk');
    const handler = call![1] as (event: unknown, input: unknown) => Promise<{ assigned: number; impactedLines: number }>;

    const result = await handler(null, { meetingId: 'm1', localLabels: ['SPEAKER_00', 'SPEAKER_01'], rosterId: 'spk_a' });

    expect(linkToMeeting.mock.calls).toEqual([
      ['m1', 'SPEAKER_00', 'spk_a', 1],
      ['m1', 'SPEAKER_01', 'spk_a', 1],
    ]);
    expect(vi.mocked(remergeTranscript)).toHaveBeenCalledTimes(1);
    expect(readJson).toHaveBeenCalled();
    expect(result.assigned).toBe(2);
  });

  it('speakers:rename updates the roster row and re-merges every affected transcript', async () => {
    const rename = vi.fn();
    const handle = vi.fn();
    const fakeIpc = { handle } as unknown as IpcMain;
    const services = baseServices({
      meetings: { findById: () => ({ status: 'awaiting_user' }) },
      speakers: {
        list: () => [],
        rename,
        meetingIdsForSpeaker: vi.fn(() => ['m1', 'm2']),
      },
    });
    registerIpcHandlers(fakeIpc, services);
    const call = handle.mock.calls.find((c) => c[0] === 'speakers:rename');
    expect(call).toBeDefined();
    const handler = call![1] as (e: unknown, id: unknown, name: unknown) => Promise<void>;

    await handler(null, 'spk_1', 'Dan Baskette');

    expect(rename).toHaveBeenCalledWith('spk_1', 'Dan Baskette');
    // Both linked meetings get their transcript.md rewritten with the new name.
    expect(vi.mocked(remergeTranscript).mock.calls.map((c) => c[0])).toEqual(['m1', 'm2']);

    await expect(handler(null, 42 as unknown, 'x')).rejects.toThrow(/invalid args/);
  });

  it('speakers:merge validates ids, merges via the repo, and re-merges affected transcripts', async () => {
    const mergeSpeakers = vi.fn(() => ['m1', 'm3']);
    const known = new Set(['spk_a', 'spk_b']);
    const stored: Record<string, unknown> = { userSpeakerId: 'spk_a' };
    const handle = vi.fn();
    const fakeIpc = { handle } as unknown as IpcMain;
    const services = baseServices({
      meetings: { findById: () => ({ status: 'awaiting_user' }) },
      speakers: {
        meetingIdsForSpeaker: () => ['m1', 'm3'],
        list: () => [],
        findById: (id: string) => (known.has(id) ? { id, displayName: id } : null),
        mergeSpeakers,
      },
      settings: {
        getAll: () => ({}),
        get: (key: string) => stored[key] ?? '',
        set: (key: string, value: unknown) => { stored[key] = value; },
      },
    });
    registerIpcHandlers(fakeIpc, services);
    const call = handle.mock.calls.find((c) => c[0] === 'speakers:merge');
    expect(call).toBeDefined();
    const handler = call![1] as (e: unknown, src: unknown, tgt: unknown) => Promise<{ affectedMeetingIds: string[] }>;

    // Bad inputs never reach the repo.
    await expect(handler(null, '', 'spk_b')).rejects.toThrow(/invalid args/);
    await expect(handler(null, 'spk_a', 42)).rejects.toThrow(/invalid args/);
    await expect(handler(null, 'spk_a', 'spk_a')).rejects.toThrow(/cannot merge a speaker into itself/);
    await expect(handler(null, 'spk_nope', 'spk_b')).rejects.toThrow(/source speaker not found/);
    await expect(handler(null, 'spk_a', 'spk_nope')).rejects.toThrow(/target speaker not found/);
    expect(mergeSpeakers).not.toHaveBeenCalled();

    const result = await handler(null, 'spk_a', 'spk_b');

    expect(mergeSpeakers).toHaveBeenCalledWith('spk_a', 'spk_b');
    expect(result.affectedMeetingIds).toEqual(['m1', 'm3']);
    // Each affected meeting's transcript is rewritten with the survivor's name.
    expect(vi.mocked(remergeTranscript).mock.calls.map((c) => c[0])).toEqual(['m1', 'm3']);
    // The "You are…" pointer follows the merge when it referenced the source.
    expect(stored.userSpeakerId).toBe('spk_b');
  });

  it('trash:list purges expired entries then returns the rest, newest first', () => {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const rows = [
      { id: 'old', title: 'Ancient standup', deletedAt: new Date(now - 40 * day).toISOString() },
      { id: 'a', title: 'Design sync', deletedAt: new Date(now - 2 * day).toISOString() },
      { id: 'b', title: 'Retro', deletedAt: new Date(now - 1 * day).toISOString() },
    ];
    const hardDelete = vi.fn((id: string) => {
      const i = rows.findIndex((r) => r.id === id);
      if (i >= 0) rows.splice(i, 1);
    });
    const findSoftDeleted = vi.fn((olderThanIso?: string) =>
      olderThanIso ? rows.filter((r) => r.deletedAt < olderThanIso) : [...rows]);
    const handle = vi.fn();
    const fakeIpc = { handle } as unknown as IpcMain;
    const services = baseServices({
      meetings: { listAll: () => [], findSoftDeleted, hardDelete },
    });
    registerIpcHandlers(fakeIpc, services);
    const call = handle.mock.calls.find((c) => c[0] === 'trash:list');
    expect(call).toBeDefined();
    const handler = call![1] as () => { id: string; title: string; deletedAt: string }[];

    const list = handler();

    // The 40-day-old entry is past the 30-day retention window: purged…
    expect(hardDelete).toHaveBeenCalledTimes(1);
    expect(hardDelete).toHaveBeenCalledWith('old');
    // …and the survivors come back newest-deletion first.
    expect(list.map((m) => m.id)).toEqual(['b', 'a']);
    expect(list[0]).toEqual({ id: 'b', title: 'Retro', deletedAt: rows[1]!.deletedAt });
  });

  it('llm:health-check-model reports ok for a well-behaved model and loops for one that burns its budget', async () => {
    const handle = vi.fn();
    const fakeIpc = { handle } as unknown as IpcMain;
    const stored: Record<string, unknown> = {};
    const chat = vi.fn()
      .mockResolvedValueOnce('[]')
      .mockRejectedValueOnce(new LMStudioError(
        'LM Studio produced no answer — the model spent its entire token budget "thinking" (~500 reasoning words) without writing any output.',
      ));
    const services = baseServices({
      settings: {
        getAll: () => ({}),
        get: (key: string) => stored[key] ?? {},
        set: (key: string, value: unknown) => { stored[key] = value; },
      },
      lmStudio: { listModels: async () => [], chat },
    });
    registerIpcHandlers(fakeIpc, services);
    const call = handle.mock.calls.find((c) => c[0] === 'llm:health-check-model');
    expect(call).toBeDefined();
    const handler = call![1] as (e: unknown, modelId: unknown) => Promise<{ verdict: string; checkedAt: string }>;

    const ok = await handler(null, 'good-model');
    expect(ok.verdict).toBe('ok');

    const loops = await handler(null, 'bad-model');
    expect(loops.verdict).toBe('loops');

    // Both verdicts get cached under their model id.
    const cache = stored.modelHealthChecks as Record<string, { verdict: string }>;
    expect(cache['good-model']!.verdict).toBe('ok');
    expect(cache['bad-model']!.verdict).toBe('loops');
  });

  it('llm:health-check-model re-throws a genuine (non-reasoning-loop) error', async () => {
    const handle = vi.fn();
    const fakeIpc = { handle } as unknown as IpcMain;
    const chat = vi.fn().mockRejectedValueOnce(new LMStudioError('LM Studio 500 on /v1/chat/completions'));
    const services = baseServices({ lmStudio: { listModels: async () => [], chat } });
    registerIpcHandlers(fakeIpc, services);
    const call = handle.mock.calls.find((c) => c[0] === 'llm:health-check-model');
    const handler = call![1] as (e: unknown, modelId: unknown) => Promise<unknown>;
    await expect(handler(null, 'some-model')).rejects.toThrow('LM Studio 500');
  });

  it('action-items:reextract previews changes before applying approved rows', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-re-'));
    const folder = path.join(dir, 'meetings', 'slug');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, 'summary.md'),
      '## Action Items\n- Send the update — Dan — 2026-04-22',
    );

    const chat = vi.fn().mockResolvedValue(
      '[{"text":"Send the update","owner":"Dan","due_date":"2026-04-22"}]',
    );
    const applyReview = vi.fn((_id, _changes, publish) => publish());
    const handle = vi.fn();
    const fakeIpc = { handle } as unknown as IpcMain;
    const services = baseServices({
      libraryRoot: dir,
      meetings: { listAll: () => [], findById: () => ({ id: 'm', slug: 'slug' }) },
      actionItems: { listByMeeting: () => [], applyReview },
      settings: { getAll: () => ({}), get: () => 'llama-3.1-8b', set: () => {} },
      lmStudio: { listModels: async () => [], chat },
    });
    registerIpcHandlers(fakeIpc, services);
    const call = handle.mock.calls.find((c) => c[0] === 'action-items:reextract');
    expect(call).toBeDefined();
    const event={sender:{id:11}};
    const result = await call![1](event, 'm');
    expect(applyReview).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(folder,'action-items.json'))).toBe(false);

    // Sent the summary with the strict extract prompt, room to reason (6000),
    // and the re-sample retry that clears an intermittent spiral.
    const arg = chat.mock.calls[0]![0] as { maxTokens: number; resampleRetries: number; messages: { content: string }[] };
    expect(arg.maxTokens).toBe(6000);
    expect(arg.resampleRetries).toBe(2);
    expect(arg.messages[1]!.content).toContain('## Action Items');
    const apply=handle.mock.calls.find(c=>c[0]==='action-items:apply-review')![1];
    expect(()=>apply(event,'m','wrong',[0])).toThrow();
    apply(event,'m',result.token,[0]);
    expect(applyReview).toHaveBeenCalledWith('m',[expect.objectContaining({kind:'add',proposed:expect.objectContaining({text:'Send the update'})})],expect.any(Function));
    expect(()=>apply(event,'m',result.token,[0])).toThrow();
    // Persisted the JSON snapshot alongside the summary.
    expect(fs.existsSync(path.join(folder, 'action-items.json'))).toBe(true);
  });

  it('action-items:set-status whitelists the status value and validates the id', () => {
    const setStatus = vi.fn();
    const handle = vi.fn();
    const fakeIpc = { handle } as unknown as IpcMain;
    const services = baseServices({
      actionItems: { listByMeeting: () => [], setStatus, findById:()=>({meetingId:'m'}) },
      meetings:{findById:()=>({id:'m',status:'done',deletedAt:null})},
    });
    registerIpcHandlers(fakeIpc, services);
    const call = handle.mock.calls.find((c) => c[0] === 'action-items:set-status');
    expect(call).toBeDefined();
    const handler = call![1] as (e: unknown, id: unknown, status: unknown) => unknown;

    handler(null, 'ai-1', 'done');
    expect(setStatus).toHaveBeenCalledWith('ai-1', 'done');
    handler(null, 'ai-1', 'open');
    expect(setStatus).toHaveBeenCalledWith('ai-1', 'open');

    // Anything outside the open|done whitelist is rejected before the store.
    expect(() => handler(null, 'ai-1', 'archived')).toThrow(/invalid status/);
    expect(() => handler(null, 'ai-1', 42)).toThrow(/invalid status/);
    // Bad ids never reach the store either.
    expect(() => handler(null, '', 'done')).toThrow(/invalid args/);
    expect(() => handler(null, 42, 'done')).toThrow(/invalid args/);
    expect(setStatus).toHaveBeenCalledTimes(2);
  });

  it('clearing the speaker-ID gate flag lets a re-entry notify again', () => {
    const gateNotified = new Set<string>(['m1']); // already notified this visit
    const handle = vi.fn();
    const fakeIpc = { handle } as unknown as IpcMain;
    const services = baseServices({
      gateNotified,
      libraryRoot: '/tmp/mn-gate-clear',
      settings: { getAll: () => ({}), get: () => '', set: () => {} },
      speakers: { list: () => [], listForMeeting: () => [] },
      meetings: {
        listAll: () => [],
        findById: () => ({ id: 'm1', slug: 'm1', pipelineStage: 'awaiting_speaker_id', status: 'awaiting_user' }),
        updateStage: () => {},
        updateStatus: () => {},
      },
    });
    registerIpcHandlers(fakeIpc, services);
    const call = handle.mock.calls.find((c) => c[0] === 'meetings:continue-from-speaker-id');
    expect(call).toBeDefined();
    const handler = call![1] as (e: unknown, id: unknown) => void;
    handler(null, 'm1');
    expect(gateNotified.has('m1')).toBe(false);
  });

  it('action-items:reextract throws (without calling the LLM) when summary.md is missing', async () => {
    const chat = vi.fn();
    const handle = vi.fn();
    const fakeIpc = { handle } as unknown as IpcMain;
    const services = baseServices({
      libraryRoot: '/tmp/does-not-exist-mn',
      meetings: { listAll: () => [], findById: () => ({ id: 'm', slug: 'no-such-slug' }) },
      lmStudio: { listModels: async () => [], chat },
    });
    registerIpcHandlers(fakeIpc, services);
    const call = handle.mock.calls.find((c) => c[0] === 'action-items:reextract');
    const handler = call![1] as (e: unknown, id: unknown) => Promise<unknown>;
    await expect(handler(null, 'm')).rejects.toThrow(/summary\.md is missing or empty/);
    expect(chat).not.toHaveBeenCalled();
  });
});

describe('recording silence prompt handlers', () => {
  it('reports the pending prompt and answers Continue for the named session', () => {
    const prompt = { sessionId: 'a1b2c3d4', silentForMs: 120_000, autoStopAtMs: 1_800_000_060_000 };
    const continueSilence = vi.fn(), handle = vi.fn();
    registerIpcHandlers({ handle } as unknown as IpcMain, baseServices({
      recordingManager: { on: () => {}, continueSilence, silenceState: () => prompt },
    }));
    const handler = (channel: string): TestHandler => handle.mock.calls.find(call => call[0] === channel)![1] as TestHandler;
    expect(handler('recording:silence-state')(ipcEvent)).toEqual(prompt);
    expect(handler('recording:continue-silence')(ipcEvent, 'a1b2c3d4')).toBeUndefined();
    expect(continueSilence.mock.calls).toEqual([['a1b2c3d4']]);
    expect(() => handler('recording:continue-silence')(ipcEvent, 7)).toThrow(/sessionId required/);
    expect(continueSilence).toHaveBeenCalledOnce();
  });
});
