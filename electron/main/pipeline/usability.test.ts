import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDb } from '../storage/db.js';
import { MeetingsRepo } from '../storage/meetings-repo.js';
import { SpeakersRepo } from '../storage/speakers-repo.js';
import { Pipeline, type PipelineDeps } from './pipeline.js';
import type { PipelineContext } from './context.js';
import { sequentialSpeech } from './speech-scheduling.js';
let db: ReturnType<typeof openDb>, meetings: MeetingsRepo;
beforeEach(() => { db = openDb(':memory:'); meetings = new MeetingsRepo(db); });
afterEach(() => db.close());
const noop = async (): Promise<void> => {};
function fixture(id: string, durationS = 7200): void {
  meetings.insert({ id, slug: id, title: id, audioPath: '/synthetic', startedAt: null, durationS, status: 'processing', pipelineStage: 'discovered' });
  meetings.updateSkipSpeakerId(id, true);
}
function context(): PipelineContext { return { meetings, libraryRoot: '/tmp', speakers: new SpeakersRepo(db), settings: { get: () => false }, logger: { info() {}, error() {}, warn() {} } } as unknown as PipelineContext; }
const stages = (): PipelineDeps['stages'] => ({ transcribing: noop, diarizing: noop, merging: noop, identifying: noop, summarizing: noop, extracting: noop });
it('serializes long recordings and exposes separate completion states', async () => {
  fixture('long'); const work = stages(); let active = 0, peak = 0; const states: string[] = [];
  const simulatedModel = async (): Promise<void> => { active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 5)); active--; };
  work.transcribing = simulatedModel; work.diarizing = simulatedModel;
  const pipeline = new Pipeline({ ctx: context(), stages: work });
  pipeline.onStatusChange(status => { if (status.speechWork) states.push(`${status.speechWork.transcription}/${status.speechWork.speakers}`); });
  await pipeline.run('long');
  expect(peak).toBe(1); expect(states).toContain('complete/waiting'); expect(states).toContain('complete/running'); expect(states).toContain('complete/complete');
  expect(sequentialSpeech(600, 8 * 1024 ** 3)).toBe(false); expect(sequentialSpeech(600, 1024 ** 3)).toBe(true);
});
it('cancels only the selected current meeting and allows the queued meeting to finish', async () => {
  fixture('cancel'); fixture('next'); const work = stages(); let signal: AbortSignal | undefined;
  let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
  work.transcribing = async ({ meetingId }, ctx) => {
    if (meetingId !== 'cancel') return;
    signal = ctx.signal; started();
    await new Promise((_, reject) => ctx.signal!.addEventListener('abort', () => reject(ctx.signal!.reason), { once: true }));
  };
  const pipeline = new Pipeline({ ctx: context(), stages: work });
  const done = new Promise<void>(resolve => pipeline.onMeetingComplete(id => { if (id === 'next') resolve(); }));
  pipeline.enqueue('cancel'); pipeline.enqueue('next'); await ready;
  expect(() => pipeline.cancelCurrent('next')).toThrow(/no longer/);
  const stopped = pipeline.cancelCurrent('cancel');
  pipeline.enqueue('cancel');
  await stopped;
  expect(signal?.aborted).toBe(true);
  expect(pipeline.getStatus().queueIds).not.toContain('cancel');
  expect(meetings.findById('cancel')).toMatchObject({status: 'pending', pipelineStage: 'discovered', errorMessage: null});
  expect(meetings.processingHistory('cancel')).toEqual([]);
  await done;
  expect(meetings.findById('next')?.status).toBe('done');
});
it('does not enter the speaker gate if stopped during the review lookup', async () => {
  fixture('gate'); meetings.updateSkipSpeakerId('gate', false);
  const ctx = context();
  ctx.speakers.linkToMeeting('gate', 'SPEAKER_00', null, 0);
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let finish!: () => void;
  const lookup = new Promise<void>(resolve => { finish = resolve; });
  ctx.artifactCache = { readJson: async () => { started(); await lookup; return null; } } as unknown as PipelineContext['artifactCache'];
  const pipeline = new Pipeline({ ctx, stages: stages() });
  const gates: string[] = [];
  pipeline.onAwaitingSpeakerId(id => gates.push(id));
  pipeline.enqueue('gate');
  await ready;
  const stopped = pipeline.cancelCurrent('gate');
  finish();
  await stopped;
  expect(gates).toEqual([]);
  expect(meetings.findById('gate')?.status).toBe('pending');
});
it('notes-first continues without marking unknown voices confirmed', async () => {
  fixture('notes'); meetings.updateSkipSpeakerId('notes', false);
  const ctx = context(); ctx.settings = { get: (key: string) => key === 'notesFirst' } as PipelineContext['settings'];
  ctx.speakers.linkToMeeting('notes', 'SPEAKER_00', null, 0);
  const pipeline = new Pipeline({ ctx, stages: stages() }); await pipeline.run('notes');
  expect(meetings.findById('notes')?.status).toBe('done');
  expect(ctx.speakers.listForMeeting('notes')[0]?.rosterSpeakerId).toBeNull();
});

it('binds a subscription to one recording through review and forgets it on removal or restart', async () => {
  fixture('recording'); fixture('other');
  meetings.updateSkipSpeakerId('recording', false);
  const ctx = context();
  ctx.speakers.linkToMeeting('recording', 'SPEAKER_00', null, 0);
  ctx.artifactCache = { readJson: async () => null } as unknown as PipelineContext['artifactCache'];
  const seen: string[] = [];
  const work = stages();
  work.transcribing = async () => { seen.push('speech'); };
  work.summarizing = async (_, run) => { seen.push(run.subscriptionProvider ?? 'configured'); };
  work.extracting = async () => { seen.push('extract'); };
  const pipeline = new Pipeline({ctx, stages: work});
  pipeline.pause();
  pipeline.enqueue('other', 'claude');
  pipeline.removeQueued('other');
  expect(pipeline.pendingProvider('other')).toBeUndefined();
  pipeline.enqueue('other', 'claude');
  pipeline.clearQueue();
  expect(pipeline.pendingProvider('other')).toBeUndefined();
  pipeline.enqueue('recording', 'codex');
  const idle = () => new Promise<void>(resolve => {
    const off = pipeline.onStatusChange(s => { if (!s.currentId && !s.queueLength) { off(); resolve(); } });
  });
  const parked = idle();
  pipeline.resume();
  await parked;
  expect(meetings.findById('recording')?.status).toBe('awaiting_user');
  expect(seen).toEqual(['speech']);
  expect(new Pipeline({ctx, stages: work}).pendingProvider('recording')).toBeUndefined();
  meetings.updateStage('recording', 'summarizing');
  meetings.updateStatus('recording', 'processing');
  const done = idle();
  pipeline.enqueue('recording', pipeline.pendingProvider('recording'));
  pipeline.enqueue('other');
  await done;
  expect(seen).toEqual(['speech', 'codex', 'speech', 'configured', 'extract']);
  expect(pipeline.pendingProvider('recording')).toBeUndefined();
});

it('quitting aborts and awaits a subscription run instead of leaving its CLI running', async () => {
  fixture('quit');
  meetings.updateStage('quit', 'summarizing');
  const work = stages();
  let stopped = false;
  work.summarizing = async (_, ctx) => {
    await new Promise<void>(resolve => ctx.signal!.addEventListener('abort', () => resolve(), { once: true }));
    stopped = true;
  };
  const pipeline = new Pipeline({ctx: context(), stages: work});
  pipeline.enqueue('quit', 'claude');
  await pipeline.drain();
  expect(stopped).toBe(true);
  expect(meetings.findById('quit')?.status).toBe('pending');
  expect(pipeline.getStatus().currentId).toBeNull();
});
