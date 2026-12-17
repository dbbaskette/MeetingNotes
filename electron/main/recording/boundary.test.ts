import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { RecordingSessionsRepo } from '../storage/recording-sessions-repo.js';
import { CalendarService, type CalendarEventSnapshot, type CalendarLookup } from '../calendar/service.js';
import {
  BOUNDARY_SPLIT_FAILED_REASON, BOUNDARY_SPLIT_REASON, BOUNDARY_STOP_FAILED_REASON, BOUNDARY_STOP_REASON, RecordingManager,
  type BoundaryPolicy, type BoundaryPrompt, type BoundarySplitOutcome, type SilencePolicy,
} from './manager.js';
import { BOUNDARY_CHECK_INTERVAL_MS, readBoundaryPolicy, sameCalendarEvent } from './boundary.js';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const MIN = 60_000;
const COUNTDOWN = 90_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const event = (title: string, startMs: number, endMs: number, seriesId: string | null = null): CalendarEventSnapshot =>
  ({ title, start: iso(startMs), end: iso(endMs), attendees: [], seriesId });
const FIRST = event('Design review', T0, T0 + 30 * MIN);
const NEXT = event('Weekly sync', T0 + 30 * MIN, T0 + 60 * MIN);

function fakeRepo() {
  const repo = {
    insert: vi.fn(),
    updateHelperPid: vi.fn(),
    finalize: vi.fn(),
    markError: vi.fn(),
    setCalendarEvent: vi.fn(),
    setTitleIfUnset: vi.fn(() => true),
    findOpen: () => [],
    findOrphaned: () => [],
  };
  return repo as typeof repo & RecordingSessionsRepo;
}

function fakeProcess(exitOnTerm = true) {
  const stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  const proc = Object.assign(new EventEmitter(), {
    pid: 4242,
    stdout,
    stderr: { on: () => {}, setEncoding: () => {} },
    kill: vi.fn((signal: string) => {
      if (signal === 'SIGTERM' && exitOnTerm) queueMicrotask(() => proc.emit('exit', 0));
      return true;
    }),
  }) as unknown as ChildProcessWithoutNullStreams;
  queueMicrotask(() => stdout.emit('data', '{"event":"started"}\n'));
  return proc;
}

interface Options {
  policy?: Partial<BoundaryPolicy>;
  silence?: Partial<SilencePolicy>;
  /** What the calendar says at the start of the recording. */
  initial?: CalendarEventSnapshot | null;
  /** Replaces the fake lookup (a real CalendarService, say). */
  calendarEventAt?: (now: Date) => Promise<CalendarEventSnapshot | null>;
  /** A lookup that also says whether the calendar could be read. */
  calendarLookup?: (now: Date, opts: { cacheStatusMs?: number }) => Promise<CalendarLookup>;
  failSecondSpawn?: boolean;
  /** The first recorder ignores SIGTERM; the test emits its exit. */
  holdFirstExit?: boolean;
  isProcessAlive?: () => boolean;
  /** The title given at the start; null = none (the calendar may name it). */
  title?: string | null;
}

async function recording(opts: Options = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  const repo = fakeRepo(), onFinalized = vi.fn();
  const procs: ChildProcessWithoutNullStreams[] = [];
  const spawn = vi.fn((_cmd: string, args: string[]) => {
    if (opts.failSecondSpawn && procs.length >= 1) throw new Error('helper missing');
    const proc = fakeProcess(!(opts.holdFirstExit && procs.length === 0));
    procs.push(proc);
    void args;
    return proc;
  });
  const calendar = { now: opts.initial === undefined ? FIRST : opts.initial };
  const eventAt = vi.fn(async (_now: Date) => calendar.now);
  // Mutable on purpose: the manager must read it again, not remember it.
  const policy: BoundaryPolicy = { calendarAware: true, autoSplit: true, countdownMs: COUNTDOWN, reminderAfterMs: 0, ...opts.policy };
  const silence: SilencePolicy = { autoStopOnSilence: false, promptAfterMs: 120_000, countdownMs: 60_000, ...opts.silence };
  const alive = { value: true };
  const mgr = new RecordingManager({
    helperPath: '/h', recordingsDir: '/synthetic', repo, spawn, onFinalized,
    calendarEventAt: opts.calendarEventAt ?? eventAt,
    ...(opts.calendarLookup ? { calendarLookup: opts.calendarLookup } : {}),
    getBoundaryPolicy: () => policy,
    getSilencePolicy: () => silence,
    isProcessAlive: opts.isProcessAlive ?? (() => alive.value),
  });
  const prompts: BoundaryPrompt[] = [], cleared: string[] = [], splits: BoundarySplitOutcome[] = [];
  const states: [string, string, string | undefined][] = [];
  mgr.on('boundary-prompt', (p) => prompts.push(p));
  mgr.on('boundary-cleared', (id, reason) => cleared.push(`${id}:${reason}`));
  mgr.on('boundary-split', (o) => splits.push(o));
  mgr.on('state-change', (id, state, reason) => states.push([id, state, reason]));
  // Never both prompts on screen at once.
  const both = vi.fn();
  mgr.on('boundary-prompt', () => { if (mgr.silenceState()) both(); });
  mgr.on('silence-prompt', () => { if (mgr.boundaryState()) both(); });
  const { sessionId } = await mgr.start({ targetPid: 77, targetLabel: 'Zoom', mic: true, groupId: 'g1', ...(opts.title === null ? {} : { title: opts.title ?? 'Picked title' }) });
  const advance = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  /** Move the clock to `ms` after the recording started. */
  const at = (ms: number): Promise<unknown> => advance(T0 + ms - Date.now());
  return { mgr, repo, spawn, procs, onFinalized, eventAt, calendar, policy, silence, alive, prompts, cleared, splits, states, both, sessionId, advance, at };
}

afterEach(() => { vi.useRealTimers(); });

describe('meeting boundaries: the next calendar meeting', () => {
  it('asks when a different event starts, then splits when nobody answers', async () => {
    const t = await recording();
    await t.at(29 * MIN);
    expect(t.prompts).toEqual([]);
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    const prompt = { sessionId: t.sessionId, kind: 'calendar', nextTitle: 'Weekly sync', autoActionAtMs: T0 + 30 * MIN + COUNTDOWN };
    expect(t.prompts).toEqual([prompt]);
    expect(t.mgr.boundaryState()).toEqual(prompt);
    // Asking changes nothing yet.
    expect(t.mgr.state(t.sessionId)).toBe('recording');
    expect(t.procs[0]!.kill).not.toHaveBeenCalled();

    await t.advance(COUNTDOWN - 1);
    expect(t.splits).toEqual([]);
    await t.advance(1);
    // The old recording was stopped and finalized normally...
    expect(t.procs[0]!.kill).toHaveBeenCalledWith('SIGTERM');
    expect(t.repo.finalize).toHaveBeenCalledWith(t.sessionId);
    expect(t.onFinalized).toHaveBeenCalledWith(t.sessionId, expect.stringContaining(t.sessionId));
    // ...before a new one started from the same source, mic and group, with no title.
    expect(t.spawn).toHaveBeenCalledTimes(2);
    expect(t.spawn.mock.calls[0]![1].slice(0, 3)).toEqual(['--pid', '77', '--mic']);
    expect(t.spawn.mock.calls[1]![1].slice(0, 3)).toEqual(['--pid', '77', '--mic']);
    expect(t.repo.finalize.mock.invocationCallOrder[0]!).toBeLessThan(t.spawn.mock.invocationCallOrder[1]!);
    const [first, second] = t.repo.insert.mock.calls.map((c) => c[0] as { id: string; targetPid: number; targetLabel: string; groupId: string | null; title?: string });
    expect(first).toMatchObject({ targetPid: 77, targetLabel: 'Zoom', groupId: 'g1', title: 'Picked title' });
    expect(second).toMatchObject({ targetPid: 77, targetLabel: 'Zoom', groupId: 'g1' });
    expect(second!.title).toBeUndefined();
    const next = t.splits[0]!;
    expect(next).toMatchObject({ oldSessionId: t.sessionId, automatic: true, kind: 'calendar', nextTitle: 'Weekly sync', result: 'started',
      startInput: { targetPid: 77, targetLabel: 'Zoom', mic: true, groupId: 'g1' } });
    const newId = (next as { sessionId: string }).sessionId;
    expect(newId).toBe(second!.id);
    expect(t.mgr.active().map((a) => [a.sessionId, a.state])).toEqual([[newId, 'recording']]);
    expect(t.cleared).toEqual([`${t.sessionId}:split`]);
    expect(t.states).toContainEqual([t.sessionId, 'idle', BOUNDARY_SPLIT_REASON]);
    expect(t.mgr.boundaryState()).toBeNull();
    // The new recording takes the new event's title through the normal lookup.
    await t.advance(0);
    expect(t.repo.setTitleIfUnset).toHaveBeenCalledWith(newId, 'Weekly sync');
    // ...and is in that event, so it is not asked about it again.
    await t.advance(10 * MIN);
    expect(t.prompts).toHaveLength(1);
    await t.mgr.stop(newId);
  });

  it('Start new recording splits at once, without waiting for the countdown', async () => {
    const t = await recording();
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    await t.mgr.respondToBoundary(t.sessionId, 'split');
    expect(t.splits).toHaveLength(1);
    expect(t.splits[0]).toMatchObject({ automatic: false, result: 'started' });
    expect(t.repo.finalize).toHaveBeenCalledWith(t.sessionId);
    // A second answer (another window, the notification) does nothing.
    await t.mgr.respondToBoundary(t.sessionId, 'split');
    expect(t.spawn).toHaveBeenCalledTimes(2);
    await t.mgr.stop((t.splits[0] as { sessionId: string }).sessionId);
  });

  it('never asks while the calendar shows the same event, or an event that has not started yet', async () => {
    const t = await recording();
    // Same event, details reformatted (seriesId and start decide).
    t.calendar.now = { ...FIRST, attendees: ['Ann'] };
    await t.at(20 * MIN);
    // The next meeting shows up five minutes early in the lookup window.
    t.calendar.now = NEXT;
    await t.at(30 * MIN - 1);
    expect(t.prompts).toEqual([]);
    expect(t.eventAt.mock.calls.length).toBeGreaterThan(25);
    await t.mgr.stop(t.sessionId);
  });

  it('ignores all-day events (through the real calendar lookup)', async () => {
    const allDay = { title: 'Offsite', start: iso(T0 - 8 * 60 * MIN), end: iso(T0 + 16 * 60 * MIN), attendees: [], seriesId: null, allDay: true, declined: false };
    const runner = vi.fn(async (args: string[]) => ({
      stdout: args[1] === 'status' ? '{"status":"fullAccess"}' : JSON.stringify({ events: [allDay] }),
    }));
    const calendar = new CalendarService({ helperPath: '/h', enabled: () => true, runner });
    const t = await recording({ calendarEventAt: (now) => calendar.eventAt(now) });
    await t.at(45 * MIN);
    expect(runner.mock.calls.some((c) => c[0][1] === 'events')).toBe(true);
    expect(t.prompts).toEqual([]);
    await t.mgr.stop(t.sessionId);
  });

  it('never asks the calendar while calendar-aware recording is off', async () => {
    const runner = vi.fn(async () => ({ stdout: '{"status":"fullAccess"}' }));
    const calendar = new CalendarService({ helperPath: '/h', enabled: () => false, runner });
    const lookup = vi.fn((now: Date) => calendar.eventAt(now));
    const t = await recording({ policy: { calendarAware: false }, calendarEventAt: lookup });
    await t.at(3 * 60 * MIN);
    // Only the existing start-of-recording lookup, which is itself off.
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(runner).not.toHaveBeenCalled();
    expect(t.prompts).toEqual([]);
    await t.mgr.stop(t.sessionId);
  });

  it('Keep as one: no second question about that event, and the recording carries on', async () => {
    const t = await recording();
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    await t.mgr.respondToBoundary(t.sessionId, 'keep');
    expect(t.cleared).toEqual([`${t.sessionId}:kept`]);
    expect(t.mgr.boundaryState()).toBeNull();
    await t.advance(COUNTDOWN + 20 * MIN);
    expect(t.prompts).toHaveLength(1);
    expect(t.splits).toEqual([]);
    expect(t.mgr.state(t.sessionId)).toBe('recording');
    // A third meeting is a new question.
    t.calendar.now = event('Retro', T0 + 60 * MIN, T0 + 90 * MIN);
    await t.at(61 * MIN);
    expect(t.prompts.map((p) => p.nextTitle)).toEqual(['Weekly sync', 'Retro']);
    await t.mgr.stop(t.sessionId);
  });

  it('Stop ends the recording, says why, and starts nothing', async () => {
    const t = await recording();
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    await t.mgr.respondToBoundary(t.sessionId, 'stop');
    expect(t.cleared).toEqual([`${t.sessionId}:stopped`]);
    expect(t.repo.finalize).toHaveBeenCalledTimes(1);
    expect(t.states.at(-1)).toEqual([t.sessionId, 'idle', BOUNDARY_STOP_REASON]);
    expect(t.mgr.active()).toEqual([]);
    await t.advance(COUNTDOWN * 2);
    expect(t.spawn).toHaveBeenCalledTimes(1);
  });

  it('with automatic splitting off, the question stays and nothing happens', async () => {
    const t = await recording({ policy: { autoSplit: false } });
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    expect(t.prompts).toEqual([{ sessionId: t.sessionId, kind: 'calendar', nextTitle: 'Weekly sync', autoActionAtMs: null }]);
    await t.advance(30 * MIN);
    expect(t.splits).toEqual([]);
    expect(t.spawn).toHaveBeenCalledTimes(1);
    expect(t.mgr.boundaryState()).not.toBeNull();
    await t.mgr.stop(t.sessionId);
    expect(t.cleared).toEqual([`${t.sessionId}:recording-ended`]);
  });

  it('turned off during the countdown: the expiry does nothing and the countdown is withdrawn', async () => {
    const t = await recording();
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    t.policy.autoSplit = false;
    await t.advance(COUNTDOWN);
    expect(t.splits).toEqual([]);
    expect(t.prompts.at(-1)).toEqual({ sessionId: t.sessionId, kind: 'calendar', nextTitle: 'Weekly sync', autoActionAtMs: null });
    expect(t.mgr.state(t.sessionId)).toBe('recording');
    await t.mgr.stop(t.sessionId);
  });

  it('a new recording that cannot start leaves the old one finalized and reports the error', async () => {
    const t = await recording({ failSecondSpawn: true });
    t.calendar.now = NEXT;
    await t.at(30 * MIN + COUNTDOWN);
    expect(t.repo.finalize).toHaveBeenCalledWith(t.sessionId);
    expect(t.onFinalized).toHaveBeenCalledTimes(1);
    expect(t.splits).toEqual([expect.objectContaining({ result: 'start-failed', error: 'helper missing', oldSessionId: t.sessionId })]);
    expect(t.states.at(-1)).toEqual([t.sessionId, 'idle', BOUNDARY_SPLIT_FAILED_REASON]);
    expect(t.mgr.active()).toEqual([]);
  });

  it('when the recorded app has quit, only stops, and says so', async () => {
    const t = await recording();
    t.alive.value = false;
    t.calendar.now = NEXT;
    await t.at(30 * MIN + COUNTDOWN);
    expect(t.repo.finalize).toHaveBeenCalledTimes(1);
    expect(t.spawn).toHaveBeenCalledTimes(1);
    expect(t.splits).toEqual([expect.objectContaining({ result: 'app-gone', targetLabel: 'Zoom' })]);
    expect(t.states.at(-1)).toEqual([t.sessionId, 'idle', BOUNDARY_SPLIT_FAILED_REASON]);
  });

  it('withdraws the question when the recording ends another way', async () => {
    const t = await recording();
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    t.procs[0]!.emit('exit', 1);
    expect(t.cleared).toEqual([`${t.sessionId}:recording-ended`]);
    expect(t.mgr.boundaryState()).toBeNull();
    await t.advance(COUNTDOWN * 2);
    expect(t.splits).toEqual([]);
    expect(t.spawn).toHaveBeenCalledTimes(1);
  });

  it('the silence prompt takes precedence, and its automatic stop wins', async () => {
    const t = await recording({ silence: { autoStopOnSilence: true, promptAfterMs: 2 * MIN, countdownMs: MIN } });
    t.calendar.now = event('Weekly sync', T0 + MIN, T0 + 30 * MIN);
    await t.at(MIN);
    expect(t.prompts).toHaveLength(1);
    // Two minutes of silence: the boundary question gives way.
    await t.at(2 * MIN);
    expect(t.cleared).toEqual([`${t.sessionId}:superseded`]);
    expect(t.mgr.boundaryState()).toBeNull();
    expect(t.mgr.silenceState()).not.toBeNull();
    // The silence countdown stops the recording; no split ever happens.
    await t.at(3 * MIN + COUNTDOWN);
    expect(t.mgr.active()).toEqual([]);
    expect(t.splits).toEqual([]);
    expect(t.spawn).toHaveBeenCalledTimes(1);
    expect(t.prompts).toHaveLength(1);
    expect(t.both).not.toHaveBeenCalled();
  });
});

describe('meeting boundaries: the long-recording reminder', () => {
  it('reminds once at the set length, and its expiry does nothing', async () => {
    const t = await recording({ policy: { calendarAware: false, reminderAfterMs: 60 * MIN }, initial: null });
    await t.at(60 * MIN - 1);
    expect(t.prompts).toEqual([]);
    await t.at(60 * MIN);
    expect(t.prompts).toEqual([{ sessionId: t.sessionId, kind: 'reminder', nextTitle: null, autoActionAtMs: null }]);
    await t.advance(3 * 60 * MIN);
    expect(t.prompts).toHaveLength(1);
    expect(t.splits).toEqual([]);
    expect(t.mgr.state(t.sessionId)).toBe('recording');
    await t.mgr.respondToBoundary(t.sessionId, 'keep');
    await t.advance(3 * 60 * MIN);
    expect(t.prompts).toHaveLength(1);
    await t.mgr.stop(t.sessionId);
  });

  it('is off at 0', async () => {
    const t = await recording({ policy: { calendarAware: false, reminderAfterMs: 0 } });
    await t.advance(8 * 60 * MIN);
    expect(t.prompts).toEqual([]);
    await t.mgr.stop(t.sessionId);
  });

  it('the calendar question wins over a pending reminder', async () => {
    const t = await recording({ policy: { reminderAfterMs: 20 * MIN } });
    await t.at(20 * MIN);
    expect(t.prompts.map((p) => p.kind)).toEqual(['reminder']);
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    expect(t.cleared).toEqual([`${t.sessionId}:superseded`]);
    expect(t.prompts.map((p) => p.kind)).toEqual(['reminder', 'calendar']);
    expect(t.mgr.boundaryState()?.kind).toBe('calendar');
    await t.mgr.stop(t.sessionId);
  });

  it('a reminder split starts a new recording from the same source', async () => {
    const t = await recording({ policy: { calendarAware: false, reminderAfterMs: 15 * MIN }, initial: null });
    await t.at(15 * MIN);
    await t.mgr.respondToBoundary(t.sessionId, 'split');
    expect(t.splits).toEqual([expect.objectContaining({ kind: 'reminder', result: 'started', automatic: false })]);
    await t.mgr.stop((t.splits[0] as { sessionId: string }).sessionId);
  });
});

describe('meeting boundaries: Stop and quitting during a split', () => {
  async function splitting(opts: Options = {}) {
    const t = await recording({ holdFirstExit: true, ...opts });
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    const split = t.mgr.respondToBoundary(t.sessionId, 'split');
    await t.advance(0);
    expect(t.procs[0]!.kill).toHaveBeenCalledWith('SIGTERM');
    return { ...t, split };
  }

  it('a Stop while the split is stopping the old recording: nothing new starts, an ordinary stop', async () => {
    const t = await splitting();
    const stop = t.mgr.stop(t.sessionId);
    t.procs[0]!.emit('exit', 0);
    await stop; await t.split;
    expect(t.repo.finalize).toHaveBeenCalledWith(t.sessionId);
    expect(t.spawn).toHaveBeenCalledTimes(1);
    expect(t.mgr.active()).toEqual([]);
    expect(t.splits).toEqual([expect.objectContaining({ result: 'stopped', by: 'user' })]);
    // No split reason: the state is that of any user Stop.
    expect(t.states.filter(([, s, reason]) => s === 'idle' && reason)).toEqual([]);
  });

  it('a Stop after the old recording is saved but before the new one starts: nothing starts, no error', async () => {
    const hook = { fn: (): boolean => true };
    const t = await splitting({ isProcessAlive: () => hook.fn() });
    let stopped: Promise<void> | null = null;
    // Runs after the old entry is gone and before start() is called.
    hook.fn = () => { stopped = t.mgr.stop(t.sessionId); return true; };
    t.procs[0]!.emit('exit', 0);
    await t.split;
    await expect(stopped).resolves.toBeUndefined();
    expect(t.spawn).toHaveBeenCalledTimes(1);
    expect(t.mgr.active()).toEqual([]);
    expect(t.splits).toEqual([expect.objectContaining({ result: 'stopped', by: 'user' })]);
    // A Stop from a window still showing the saved recording is quiet too.
    await expect(t.mgr.stop(t.sessionId)).resolves.toBeUndefined();
  });

  it('a late Stop for a recording a split already saved is quiet', async () => {
    const t = await recording();
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    await t.mgr.respondToBoundary(t.sessionId, 'split');
    const newId = (t.splits[0] as { sessionId: string }).sessionId;
    await expect(t.mgr.stop(t.sessionId)).resolves.toBeUndefined();
    expect(t.mgr.state(newId)).toBe('recording');
    await t.mgr.stop(newId);
  });

  it('quitting during a split: nothing new starts, and boundary checks end', async () => {
    const t = await splitting();
    const settled = t.mgr.beginShutdown();
    t.procs[0]!.emit('exit', 0);
    await settled; await t.split;
    expect(t.spawn).toHaveBeenCalledTimes(1);
    expect(t.mgr.active()).toEqual([]);
    expect(t.splits).toEqual([expect.objectContaining({ result: 'stopped', by: 'quit' })]);
    expect(t.repo.finalize).toHaveBeenCalledWith(t.sessionId);
  });

  it('quitting withdraws a pending prompt and its countdown, and start() refuses', async () => {
    const t = await recording();
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    await t.mgr.beginShutdown();
    expect(t.cleared).toEqual([`${t.sessionId}:recording-ended`]);
    expect(t.mgr.boundaryState()).toBeNull();
    await t.advance(COUNTDOWN * 3);
    expect(t.splits).toEqual([]);
    expect(t.prompts).toHaveLength(1);
    await t.mgr.stop(t.sessionId);
    await expect(t.mgr.start({ targetPid: 'system', targetLabel: 'All', mic: true })).rejects.toThrow(/quitting/);
    expect(t.spawn).toHaveBeenCalledTimes(1);
  });

  it('Stop from the prompt that cannot confirm exit keeps Stop on offer and says so', async () => {
    const t = await recording({ holdFirstExit: true });
    t.calendar.now = NEXT;
    await t.at(30 * MIN);
    const answered = t.mgr.respondToBoundary(t.sessionId, 'stop');
    await t.advance(7_000);
    await answered;
    expect(t.states.at(-1)).toEqual([t.sessionId, 'stopping', BOUNDARY_STOP_FAILED_REASON]);
    expect(t.repo.finalize).not.toHaveBeenCalled();
    const retry = t.mgr.stop(t.sessionId); t.procs[0]!.emit('exit', 0); await retry;
    expect(t.repo.finalize).toHaveBeenCalledTimes(1);
  });
});

describe('meeting boundaries: which event is the recording\'s own', () => {
  it('Record pressed early: the first event is adopted without asking; a later one is asked about', async () => {
    const t = await recording({ initial: null });
    t.calendar.now = event('Planning', T0 + 10 * MIN, T0 + 40 * MIN);
    await t.at(15 * MIN);
    expect(t.prompts).toEqual([]);
    t.calendar.now = event('Weekly sync', T0 + 40 * MIN, T0 + 70 * MIN);
    await t.at(40 * MIN);
    expect(t.prompts.map((p) => p.nextTitle)).toEqual(['Weekly sync']);
    await t.mgr.stop(t.sessionId);
  });

  it('after 20 minutes with no event, the first event is asked about', async () => {
    const t = await recording({ initial: null });
    await t.at(25 * MIN);
    t.calendar.now = event('Weekly sync', T0 + 25 * MIN, T0 + 55 * MIN);
    await t.at(26 * MIN);
    expect(t.prompts.map((p) => p.nextTitle)).toEqual(['Weekly sync']);
    await t.mgr.stop(t.sessionId);
  });

  it('calendar turned on mid-recording: the event it then shows is the recording\'s own', async () => {
    const answer = { value: { available: false, event: null } as CalendarLookup };
    const lookup = vi.fn(async () => answer.value);
    const t = await recording({ calendarLookup: lookup });
    await t.at(30 * MIN);
    answer.value = { available: true, event: event('Weekly sync', T0 + 25 * MIN, T0 + 60 * MIN) };
    await t.at(32 * MIN);
    expect(t.prompts).toEqual([]);
    // The boundary check reuses a recent permission state.
    expect(lookup.mock.calls.at(-1)![1]).toEqual({ cacheStatusMs: 600_000 });
    answer.value = { available: true, event: event('Retro', T0 + 60 * MIN, T0 + 90 * MIN) };
    await t.at(60 * MIN);
    expect(t.prompts.map((p) => p.nextTitle)).toEqual(['Retro']);
    await t.mgr.stop(t.sessionId);
  });

  // Google connected 11 minutes into a recording, by when the meeting's
  // event could already have ended: the event on at the start names it.
  const STAFF = event('Staff call', T0 - 2 * MIN, T0 + 15 * MIN);
  /** Unreadable until `readableFrom`; then the calendar at the time asked. */
  function calendarAt(readableFrom: number, events: CalendarEventSnapshot[]) {
    return vi.fn(async (now: Date, _opts?: { cacheStatusMs?: number }): Promise<CalendarLookup> => {
      if (Date.now() < T0 + readableFrom) return { available: false, event: null };
      const t = now.getTime();
      return { available: true, event: events.find((e) => Date.parse(e.start) - 5 * MIN <= t && t < Date.parse(e.end)) ?? null };
    });
  }
  const askedAboutStart = (lookup: ReturnType<typeof calendarAt>): number =>
    lookup.mock.calls.filter(([now]) => now.getTime() === T0).length;

  it('calendar readable only mid-recording: the event on at the start names the recording, though it has ended', async () => {
    const lookup = calendarAt(11 * MIN, [STAFF]);
    const t = await recording({ calendarLookup: lookup, title: null });
    expect(askedAboutStart(lookup)).toBe(1); // the start-of-recording lookup: unreadable
    await t.at(25 * MIN); // the call ended at 15 min
    expect(askedAboutStart(lookup)).toBe(2); // asked again once readable, and only once
    expect(t.repo.setCalendarEvent).toHaveBeenCalledWith(t.sessionId, STAFF);
    expect(t.repo.setTitleIfUnset).toHaveBeenCalledWith(t.sessionId, 'Staff call');
    expect(t.states.some(([id, , reason]) => id === t.sessionId && reason === 'calendar-title')).toBe(true);
    expect(t.mgr.active().find((r) => r.sessionId === t.sessionId)?.startInput.title).toBe('Staff call');
    expect(t.prompts).toEqual([]);
    await t.mgr.stop(t.sessionId);
  });

  it('…and a title given at the start is kept; the event is still kept for speaker names', async () => {
    const t = await recording({ calendarLookup: calendarAt(11 * MIN, [STAFF]) });
    await t.at(13 * MIN);
    expect(t.repo.setCalendarEvent).toHaveBeenCalledWith(t.sessionId, STAFF);
    expect(t.repo.setTitleIfUnset).not.toHaveBeenCalled();
    await t.mgr.stop(t.sessionId);
  });

  it('calendar readable only mid-recording, nothing on at the start: after 20 minutes a new event is asked about', async () => {
    const weekly = event('Weekly sync', T0 + 25 * MIN, T0 + 55 * MIN);
    const t = await recording({ calendarLookup: calendarAt(11 * MIN, [weekly]), title: null });
    await t.at(26 * MIN);
    expect(t.prompts.map((p) => p.nextTitle)).toEqual(['Weekly sync']);
    expect(t.repo.setTitleIfUnset).not.toHaveBeenCalled();
    await t.mgr.stop(t.sessionId);
  });

  it('Record pressed early: the adopted event names the recording', async () => {
    const t = await recording({ initial: null, title: null });
    const planning = event('Planning', T0 + 3 * MIN, T0 + 40 * MIN);
    t.calendar.now = planning;
    await t.at(4 * MIN);
    expect(t.repo.setCalendarEvent).toHaveBeenCalledWith(t.sessionId, planning);
    expect(t.repo.setTitleIfUnset).toHaveBeenCalledWith(t.sessionId, 'Planning');
    expect(t.prompts).toEqual([]);
    await t.mgr.stop(t.sessionId);
  });

  it('an overlapping event that began before the recording is not the next meeting', async () => {
    const t = await recording();
    t.calendar.now = event('Focus block', T0 - 60 * MIN, T0 + 3 * 60 * MIN);
    await t.at(45 * MIN);
    expect(t.prompts).toEqual([]);
    await t.mgr.stop(t.sessionId);
  });
});

describe('calendar lookup status cache', () => {
  it('re-reads the permission state at most every ten minutes, and at once after being turned off', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const enabled = { value: true };
    const runner = vi.fn(async (args: string[]) => ({
      stdout: args[1] === 'status' ? '{"status":"fullAccess"}' : JSON.stringify({ events: [] }),
    }));
    const calendar = new CalendarService({ helperPath: '/h', enabled: () => enabled.value, runner });
    const statusCalls = (): number => runner.mock.calls.filter((c) => c[0][1] === 'status').length;
    expect(await calendar.lookup(new Date(), { cacheStatusMs: 600_000 })).toEqual({ available: true, event: null });
    await calendar.lookup(new Date(), { cacheStatusMs: 600_000 });
    expect(statusCalls()).toBe(1);
    vi.setSystemTime(T0 + 10 * MIN);
    await calendar.lookup(new Date(), { cacheStatusMs: 600_000 });
    expect(statusCalls()).toBe(2);
    enabled.value = false;
    expect(await calendar.lookup(new Date(), { cacheStatusMs: 600_000 })).toEqual({ available: false, event: null });
    enabled.value = true;
    await calendar.lookup(new Date(), { cacheStatusMs: 600_000 });
    expect(statusCalls()).toBe(3);
    // Without the option (the start-of-recording lookup) it always asks.
    await calendar.lookup(new Date());
    expect(statusCalls()).toBe(4);
  });
});

describe('boundary helpers', () => {
  it('compares events by start and series, else by start and title', () => {
    expect(sameCalendarEvent(FIRST, { ...FIRST, attendees: ['x'] })).toBe(true);
    expect(sameCalendarEvent(FIRST, NEXT)).toBe(false);
    expect(sameCalendarEvent({ ...FIRST, seriesId: 's' }, { ...FIRST, title: 'Renamed', seriesId: 's' })).toBe(true);
    expect(sameCalendarEvent({ ...FIRST, seriesId: 's' }, { ...FIRST, seriesId: 't' })).toBe(false);
    expect(sameCalendarEvent(FIRST, { ...FIRST, title: 'Other' })).toBe(false);
  });

  it('reads a missing or broken policy as the defaults', () => {
    expect(readBoundaryPolicy()).toEqual({ calendarAware: false, autoSplit: true, countdownMs: 90_000, reminderAfterMs: 3_600_000 });
    expect(readBoundaryPolicy(() => { throw new Error('db closed'); }).autoSplit).toBe(true);
    expect(readBoundaryPolicy(() => ({ calendarAware: true, autoSplit: false, countdownMs: -1, reminderAfterMs: 0 })))
      .toEqual({ calendarAware: true, autoSplit: false, countdownMs: 90_000, reminderAfterMs: 0 });
    expect(BOUNDARY_CHECK_INTERVAL_MS).toBe(60_000);
  });
});
