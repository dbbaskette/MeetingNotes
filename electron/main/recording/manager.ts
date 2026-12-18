import type { RecordingDisposition, RecordingStopResult } from '../../shared/recording-stop.js';
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import { captureTitle } from '../../shared/capture-title.js';
import { assertBackupIdle } from '../storage/backup-gate.js';
import path from 'node:path';
import type { RecordingSessionsRepo } from '../storage/recording-sessions-repo.js';
import type { CalendarEventSnapshot, CalendarLookup } from '../calendar/service.js';
import {
  MeetingBoundaryWatcher, type BoundaryAction, type BoundaryClearReason, type BoundaryPolicy, type BoundaryPrompt,
} from './boundary.js';

export type { BoundaryAction, BoundaryClearReason, BoundaryPolicy, BoundaryPrompt } from './boundary.js';

export type RecordingState = 'idle' | 'starting' | 'recording' | 'stopping' | 'error';

export interface StartInput {
  targetPid: number | 'system';
  targetLabel: string;
  mic: boolean;
  groupId?: string | null;
  title?: string;
}

export interface StartResult {
  sessionId: string;
  outputPath: string;
}

/** Reason on the state-change re-sent when a calendar title is applied to a
 *  live recording (#253). The state itself does not change. */
export const CALENDAR_TITLE_REASON = 'calendar-title';
/** A level at or below this peak counts as silence. */
export const SILENCE_THRESHOLD_DB = -50;
/** How silence is handled (#305). Read again each time detection is armed or
 *  a timer fires, so a Settings change applies to a recording in progress. */
export interface SilencePolicy {
  /** False = never prompt and never stop a recording for silence. */
  autoStopOnSilence: boolean;
  /** Continuous silence before the stop-or-continue prompt. */
  promptAfterMs: number;
  /** How long the prompt waits for an answer before stopping. */
  countdownMs: number;
}
export const DEFAULT_SILENCE_POLICY: SilencePolicy = { autoStopOnSilence: true, promptAfterMs: 120_000, countdownMs: 60_000 };
/** Each Continue doubles the next prompt window, up to this. */
export const SILENCE_PROMPT_MAX_MS = 30 * 60_000;
/** Longest wait before the policy is read again, so a changed setting reaches
 *  a recording that is already running. */
export const SILENCE_POLICY_POLL_MS = 15_000;
/** The reason an automatic stop carries on its `idle` state change. */
export const SILENCE_AUTO_STOP_REASON = 'Stopped automatically after audio went silent';
/** A pending stop-or-continue prompt. `autoStopAtMs` is epoch milliseconds. */
export interface SilencePrompt { sessionId: string; silentForMs: number; autoStopAtMs: number }
export type SilenceClearReason = 'audio-resumed' | 'continued' | 'stopped' | 'auto-stopped';
/** Reasons on the `idle` state change of a recording that a meeting
 *  boundary ended. The renderer keeps hand-written twins (lib/boundary-prompt.ts). */
export const BOUNDARY_SPLIT_REASON = 'Stopped to start a new recording for the next meeting';
export const BOUNDARY_SPLIT_FAILED_REASON = 'Stopped for the next meeting, but a new recording could not start';
export const BOUNDARY_STOP_REASON = 'Stopped when the meeting ended';
/** Reason on the `stopping` state change when Stop from the next-meeting
 *  prompt could not confirm the recorder exited. */
export const BOUNDARY_STOP_FAILED_REASON = 'Stop failed. Retry Stop to confirm recorder exit.';
/** How long the boundary check reuses a calendar permission state. */
export const CALENDAR_STATUS_CACHE_MS = 10 * 60_000;
type CalendarLookupFn = (now: Date, opts: { cacheStatusMs?: number }) => Promise<CalendarLookup>;
/** A split under way: the old recording is stopping or saved, the new one
 *  not yet started. A user Stop in that window cancels the new one. */
interface SplitInProgress { oldSessionId: string; newSessionId: string | null; stopRequested: boolean }
/** What a split did. The old recording is always stopped and finalized
 *  first; `started` names the new one. */
export type BoundarySplitOutcome = { oldSessionId: string; automatic: boolean; kind: BoundaryPrompt['kind']; nextTitle: string | null } & (
  | { result: 'started'; sessionId: string; startedAt: string; startInput: StartInput }
  | { result: 'app-gone'; targetLabel: string }
  | { result: 'start-failed'; error: string }
  /** A Stop (or quitting) arrived during the split: an ordinary stop. */
  | { result: 'stopped'; by: 'user' | 'quit' }
  | { result: 'stop-failed'; error: string });

export type RecordingLevelSource = 'mic' | 'system' | 'mixed';
const CAPTURE_TIMING_FIELDS = ['sample_rate', 'channels', 'requested_frames', 'input_frames',
  'converted_frames', 'callback_age_ms', 'holdback_ms', 'mic_late_frames', 'system_late_frames',
  'attempt', 'stalled_ms',
  // App-audio tap format, as the tap, its aggregate device and the stream report it.
  'tap_sr', 'agg_sr', 'sr', 'ch', 'bits', 'bytes_per_frame', 'fmt_flags',
  // Whether the aggregate device is running, and its stream format once started.
  'device_is_running', 'stream_sr', 'stream_ch',
  // IOProc callback counts, and the shape of the buffers it was handed.
  'ioproc_fires', 'ioproc_fires_total', 'fire', 'abl_count', 'buf0_bytes', 'buf0_chans', 'frames',
  // Frames produced by the app-audio converter.
  'out_frames'] as const;
const CAPTURE_DIAGNOSTIC_STAGES = ['mic_format', 'capture_timing', 'capture_timing_stop',
  // The app-audio tap stopped delivering and was rebuilt / is delivering again.
  'tap_stalled', 'tap_recovered',
  // App-audio tap setup, its first callbacks and its final callback count.
  'tap_format', 'after_start', 'ioproc', 'post_conv', 'stop'] as const;
/** The helper reports these with an error string or nothing at all. The stage
 *  name alone is kept: it says the conversion failed, and nothing else. */
const CAPTURE_MARKER_STAGES = ['pcmbuf_nil', 'conv_err'] as const;
/** The helper's once-a-second callback count has no stage of its own. */
const TAP_HEARTBEAT_STAGE = 'tap_heartbeat';
/** Stages the helper repeats for the whole recording, with how many of the
 *  first reports are kept before they are thinned to one per interval. */
const REPEATING_DIAGNOSTIC_BURST: Partial<Record<CaptureDiagnostic['stage'], number>> = { ioproc: 3, [TAP_HEARTBEAT_STAGE]: 1 };
export const REPEATING_DIAGNOSTIC_INTERVAL_MS = 60_000;
export type CaptureDiagnostic = Partial<Record<typeof CAPTURE_TIMING_FIELDS[number], number>> & {
  stage: typeof CAPTURE_DIAGNOSTIC_STAGES[number] | typeof CAPTURE_MARKER_STAGES[number] | typeof TAP_HEARTBEAT_STAGE;
  source?: 'mic' | 'system';
};

type SpawnFn = (cmd: string, args: string[]) => ChildProcessWithoutNullStreams;
type LevelListener = (sessionId: string, source: RecordingLevelSource, peakDb: number) => void;
type StateListener = (sessionId: string, state: RecordingState, reason?: string) => void;
type SilencePromptListener = (prompt: SilencePrompt) => void;
type SilenceClearedListener = (sessionId: string, reason: SilenceClearReason) => void;
type BoundaryPromptListener = (prompt: BoundaryPrompt) => void;
type BoundaryClearedListener = (sessionId: string, reason: BoundaryClearReason) => void;
type BoundarySplitListener = (outcome: BoundarySplitOutcome) => void;
type Timer = ReturnType<typeof setTimeout>;

/** Silence handling for one recording. With `prompt` null it is detecting:
 *  `timer` wakes to compare the quiet time against the window. With `prompt`
 *  set it is counting down: `timer` is the automatic stop. */
interface SilenceWatch {
  timer: Timer | null;
  /** Epoch ms of the last level above the threshold (or when detection began). */
  lastAudibleAt: number;
  /** Times the user chose Continue; each one doubles the next window. */
  continues: number;
  prompt: SilencePrompt | null;
}

interface SessionEntry {
  proc: ChildProcessWithoutNullStreams;
  outputPath: string;
  state: RecordingState;
  silence: SilenceWatch;
  /** Last report kept for each repeating diagnostic stage. */
  repeating: Map<string, { count: number; at: number; running: number | undefined }>;
  stopPromise: Promise<void> | null;
  disposition?: RecordingDisposition;
  outcome?: Promise<RecordingStopResult | undefined>;
  exited: boolean;
  started: boolean;
  finalized: boolean;
  disposable: boolean;
  input: StartInput;
  startedAt: string;
  /** What the calendar lookup started with the recording found: undefined
   *  while it runs. */
  calendarEvent: CalendarLookup | undefined;
  /** Meeting-boundary checks; set once the recording is under way. */
  boundary: MeetingBoundaryWatcher | null;
}

export class RecordingManager {
  private sessions = new Map<string, SessionEntry>();
  private intentRevision = 0;
  /** Set by beginShutdown: nothing new may start. */
  private shuttingDown = false;
  private splitting: SplitInProgress | null = null;
  private splitPromise: Promise<void> | null = null;
  /** Recordings a split recently saved, so a late Stop for one is quiet. */
  private splitDone = new Set<string>();
  get startRevision(): number { return this.intentRevision; }
  cancelPendingStarts(): void { this.intentRevision++; }
  private listeners = {
    level: new Set<(sessionId: string, source: RecordingLevelSource, peakDb: number) => void>(),
    stateChange: new Set<(sessionId: string, state: RecordingState, reason?: string) => void>(),
    silencePrompt: new Set<SilencePromptListener>(),
    silenceCleared: new Set<SilenceClearedListener>(),
    boundaryPrompt: new Set<BoundaryPromptListener>(),
    boundaryCleared: new Set<BoundaryClearedListener>(),
    boundarySplit: new Set<BoundarySplitListener>(),
  };

  constructor(private readonly deps: {
    helperPath: string;
    recordingsDir: string;
    repo: RecordingSessionsRepo;
    spawn?: SpawnFn;
    clock?: () => Date;
    /** How silence is handled; read each time it is needed. Omitted = defaults. */
    getSilencePolicy?: () => SilencePolicy;
    /** Called once a recording has been stopped and finalized for silence. */
    onAutoStop?: (sessionId: string, silentForMs: number) => void;
    onFinalized?: (sessionId: string, outputPath: string, choice?: RecordingDisposition) => void | Promise<RecordingStopResult | undefined>;
    onDiagnostic?: (sessionId: string, diagnostic: CaptureDiagnostic) => void;
    /** Calendar-aware recording (#253): the event happening at `now`, or
     *  null. Runs alongside capture, never before it; expected to call
     *  nothing when the feature is off (CalendarService.eventAt). */
    calendarEventAt?: (now: Date) => Promise<CalendarEventSnapshot | null>;
    /** The same lookup, also saying whether the calendar could be read
     *  (CalendarService.lookup). Preferred over calendarEventAt when given;
     *  `cacheStatusMs` lets the once-a-minute boundary check reuse a recent
     *  permission state. */
    calendarLookup?: (now: Date, opts: { cacheStatusMs?: number }) => Promise<CalendarLookup>;
    /** Called when a late calendar lookup has been stored on the session.
     *  `title` is the event title when it was applied, else null. The
     *  session may already be stopped and its meeting cataloged. */
    onCalendarEvent?: (info: { sessionId: string; outputPath: string; event: CalendarEventSnapshot; title: string | null }) => void;
    /** How meeting boundaries are handled; read each time it is needed.
     *  Omitted = defaults (calendar off, reminder after an hour). */
    getBoundaryPolicy?: () => BoundaryPolicy;
    /** Whether the recorded app is still running, checked before a split
     *  starts the new recording. Default: signal 0 to the pid. */
    isProcessAlive?: (pid: number) => boolean;
  }) {}

  async start(input: StartInput, internal: { outputDir?: string; disposable?: boolean; expectedRevision?: number; split?: SplitInProgress } = {}): Promise<StartResult> {
    // The app is quitting: nothing new may start, or it would be orphaned.
    if (this.shuttingDown) throw new Error('MeetingNotes is quitting.');
    assertBackupIdle();
    input = { ...input, title: captureTitle(input.title) };
    // All entry points converge here, AFTER any asynchronous enumeration.
    // Claim synchronously before spawning; a starting/stopping capture also
    // owns the slot. Persisted orphan detection must finish before a new start.
    if (internal.expectedRevision !== undefined && internal.expectedRevision !== this.intentRevision) throw new Error('Recording request was cancelled while sources were loading.');
    // A split owns the slot from its stop until its new recording starts.
    if (this.sessions.size > 0 || this.deps.repo.findOpen().length > 0 || (this.splitting && this.splitting !== internal.split)) {
      throw new Error('Already recording or stopping. Finish the active capture first.');
    }
    const now = this.deps.clock?.() ?? new Date();
    // Short random ID — collision-resistant enough for single-user app, easy
    // to copy from logs. (ulid helper isn't present in this project.)
    const sessionId = crypto.randomUUID().slice(0, 8);
    const stamp = now.toISOString()
      .replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
    const outputPath = path.join(internal.outputDir ?? this.deps.recordingsDir, `recording-${stamp}-${sessionId}.m4a`);

    const args: string[] = [];
    if (input.targetPid === 'system') {
      args.push('--system-audio');
    } else {
      args.push('--pid', String(input.targetPid));
    }
    if (input.mic) args.push('--mic'); else args.push('--no-mic');
    args.push('--out', outputPath);

    // Persist capture intent before spawning. The helper can create its file
    // immediately and the watcher may catalog it before start() resolves.
    if (!internal.disposable) this.deps.repo.insert({
      id: sessionId,
      helperPid: -1,
      targetPid: input.targetPid === 'system' ? null : input.targetPid,
      targetLabel: input.targetLabel,
      outputPath,
      groupId: input.groupId ?? null,
      title: input.title,
    });
    const spawnFn = this.deps.spawn ?? nodeSpawn;
    let proc!: ChildProcessWithoutNullStreams;
    try {
      proc = spawnFn(this.deps.helperPath, args);
    } catch (error) {
      if (!internal.disposable) this.deps.repo.markError(sessionId);
      throw error;
    }
    // Calendar-aware recording (#253): looked up alongside capture, never
    // before it. Capture tests are disposable and never consult the calendar.
    const lookup = internal.disposable ? null : this.calendarLookupFn();
    if (lookup) this.lookupCalendarEvent(lookup, sessionId, outputPath, now, !!input.title);
    const entry: SessionEntry = {
      proc,
      outputPath,
      state: 'starting',
      silence: { timer: null, lastAudibleAt: 0, continues: 0, prompt: null },
      repeating: new Map(),
      stopPromise: null,
      exited: false,
      started: false,
      finalized: false,
      disposable: internal.disposable ?? false,
      input,
      startedAt: now.toISOString(),
      calendarEvent: lookup ? undefined : { available: false, event: null },
      boundary: null,
    };
    this.sessions.set(sessionId, entry);
    if (internal.split) internal.split.newSessionId = sessionId;
    this.transition(sessionId, 'starting');
    try {
      if (!internal.disposable) this.deps.repo.updateHelperPid(sessionId, proc.pid ?? -1);
      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');
    } catch (error) {
      // Once spawn has succeeded, even setup failures retain the reservation
      // until Stop confirms exit. Never free the slot merely after kill().
      await this.stopInternal(sessionId).catch(() => { /* retain stopping entry */ });
      throw error;
    }

    // Wait for the started event (helper emits {"event":"started"} when CoreAudio is attached).
    let startupFailure: Error | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          startupFailure = new Error('Recorder did not become ready within 15 seconds. Check audio permissions and retry.');
          // Keep the shared slot until exit is confirmed, even after a
          // startup timeout. A retry must not create an overlapping helper.
          this.transition(sessionId, 'stopping');
          void this.stopInternal(sessionId).catch(() => { /* retain retryable controls */ });
          reject(startupFailure);
        }, 15_000);
        const succeed = (): void => { clearTimeout(timer); resolve(); };
        const fail = (error: Error): void => { clearTimeout(timer); reject(error); };
        let buf = '';
        const onChunk = (chunk: string): void => {
          buf += chunk;
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
            if (this.handleLine(sessionId, line)) succeed();
          }
        };
        proc.stdout.on('data', onChunk);
        // A missing/non-executable binary emits 'error' and NEVER 'exit' —
        // without this listener the EventEmitter throws uncaught and this
        // promise (and the renderer's Record invoke) hangs forever.
        proc.on('error', (err: Error) => {
          if (!proc.pid) entry.exited = true;
          startupFailure = new Error(`helper failed to spawn: ${err.message}`);
          fail(startupFailure);
        });
        proc.on('exit', (code: number | null) => {
          entry.exited = true;
          if (entry.state === 'stopping' && !entry.stopPromise) {
            this.finalize(sessionId, entry, entry.started && code === 0);
            this.transition(sessionId, 'idle', 'Recorder confirmed exit after the Stop timeout');
            this.sessions.delete(sessionId);
          }
          if (this.sessions.get(sessionId)?.state !== 'recording') {
            startupFailure = new Error(`helper exited before started (code=${code})`);
            fail(startupFailure);
          }
        });
      });
      // A started line and exit/error can arrive in the same event-loop turn.
      // Promise resolution alone must not declare a dead helper recording.
      if (startupFailure) throw startupFailure;
    } catch (e) {
      // A failed start must not leave a live-looking session behind: an open
      // 'recording' row suppresses meeting auto-detect and makes every later
      // meetingnotes://record answer "Already recording" until app restart.
      // An explicit stop owns finalization; don't relabel it as an error or
      // remove its entry while performStop is still using it.
      if (entry.state === 'starting') {
        if (!entry.exited) await this.stopInternal(sessionId).catch(() => { /* preserve unconfirmed helper */ });
        else {
          try { if (!entry.disposable) this.deps.repo.markError(sessionId); } catch { /* best-effort */ }
          this.transition(sessionId, 'error', 'Recorder could not start');
          if (this.sessions.get(sessionId) === entry) this.sessions.delete(sessionId);
        }
      }
      throw e;
    }
    // A stop can land while we were still 'starting' (URL-scheme stop knows
    // the session id before this method returns). performStop has already
    // finalized the row and killed the helper — resurrecting the session to
    // 'recording' here would report success for a capture that never ran and
    // double-finalize on the helper's exit.
    if (this.sessions.get(sessionId)?.state !== 'starting') {
      throw new Error('recording was stopped before capture started');
    }
    this.transition(sessionId, 'recording');
    entry.started = true;
    // A test capture is short and has no live row to answer a prompt.
    if (!entry.disposable) {
      this.watchForSilence(sessionId, entry);
      if (!this.shuttingDown) this.watchForBoundary(sessionId, entry, now.getTime());
    }
    // Keep draining stdout for level events for the lifetime of the session.
    // The handler installed above keeps running because we never removed it.
    proc.on('exit', (code: number | null) => {
      const cur = this.sessions.get(sessionId);
      if (cur && cur.state === 'recording') {
        // Helper exited on its own (target app quit / parent watchdog).
        // The reason rides along on the state-change broadcast so the
        // renderer can tell the user WHY their capture ended instead of
        // silently swallowing the banner (#191).
        this.endSilenceWatch(sessionId, cur, 'stopped');
        cur.boundary?.stop('recording-ended');
        this.transition(sessionId, 'idle', `helper exited unexpectedly (code=${code ?? 'null'})`);
        try { this.finalize(sessionId, cur, code === 0); } catch { /* best-effort */ }
        this.sessions.delete(sessionId);
      }
    });
    return { sessionId, outputPath };
  }

  async stopWithDisposition(sessionId: string, disposition: RecordingDisposition): Promise<RecordingStopResult | undefined> {
    const entry = this.sessions.get(sessionId);
    // Bind the choice before sending SIGTERM. A split, another window or a
    // late exit must never apply a stale discard to a different recording.
    if (!entry || entry.disposable || entry.stopPromise || this.splitting) {
      throw new Error('Recording changed or is already stopping.');
    }
    entry.disposition = disposition;
    await this.stop(sessionId);
    return entry.outcome;
  }

  /** Stop a recording: the user asked (window, menu bar, shortcut, URL,
   *  notification). During a split this also cancels the new recording. */
  async stop(sessionId: string): Promise<void> {
    this.cancelPendingStarts();
    const split = this.splitting;
    if (split && (split.oldSessionId === sessionId || split.newSessionId === sessionId)) {
      split.stopRequested = true;
      // The old recording is already saved; stop the one the split is starting.
      if (!this.sessions.has(sessionId)) {
        if (split.newSessionId && this.sessions.has(split.newSessionId)) await this.stopSession(split.newSessionId);
        return;
      }
    } else if (!this.sessions.has(sessionId) && this.splitDone.has(sessionId)) {
      // The window still shows the recording a split already saved.
      return;
    }
    return this.stopSession(sessionId);
  }

  private stopSession(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) return Promise.reject(new Error(`no such session: ${sessionId}`));
    if (s.stopPromise) return s.stopPromise;
    s.stopPromise = this.performStop(sessionId, s).catch((error: unknown) => {
      s.stopPromise = null;
      // Keep the slot and controls until actual helper exit, never report a
      // successful stop merely because a signal was sent.
      throw error;
    });
    return s.stopPromise;
  }

  private async performStop(sessionId: string, s: SessionEntry): Promise<void> {
    this.endSilenceWatch(sessionId, s, 'stopped');
    s.boundary?.stop('recording-ended');
    this.transition(sessionId, 'stopping');
    if (!s.exited) await new Promise<void>((resolve, reject) => {
      let done = false;
      let hardKillTimer: ReturnType<typeof setTimeout> | null = null;
      let exitTimer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = (): void => {
        if (hardKillTimer !== null) clearTimeout(hardKillTimer);
        if (exitTimer !== null) clearTimeout(exitTimer);
        s.proc.removeListener('exit', finish);
      };
      const finish = (): void => {
        if (done) return;
        done = true;
        cleanup();
        resolve();
      };
      s.proc.on('exit', finish);
      // Hard-kill safety: if SIGTERM doesn't end it in 5s, SIGKILL.
      hardKillTimer = setTimeout(() => {
        try { s.proc.kill('SIGKILL'); } catch { /* already dead */ }
        exitTimer = setTimeout(() => {
          if (done) return;
          done = true;
          cleanup();
          reject(new Error('Recorder has not confirmed exit. Keep these controls open and retry Stop.'));
        }, 2000);
      }, 5000);
      try { s.proc.kill('SIGTERM'); }
      catch (error) { done = true; cleanup(); reject(error); }
    });
    this.finalize(sessionId, s, s.started);
    if (!s.started || s.disposable) this.transition(sessionId, 'idle', s.started ? undefined : 'Capture did not become ready; recorder has exited');
    if (this.sessions.get(sessionId) === s) this.sessions.delete(sessionId);
  }

  state(sessionId: string): RecordingState {
    return this.sessions.get(sessionId)?.state ?? 'idle';
  }

  recordedOutput(sessionId: string): string | null { return this.deps.repo.findById(sessionId)?.outputPath ?? null; }

  active(): { sessionId: string; state: RecordingState; label: string; startedAt: string; startInput: StartInput; disposable: boolean; outputPath: string }[] {
    return [...this.sessions].map(([sessionId, entry]) => ({ sessionId, state: entry.state, label: entry.input.targetLabel,
      startedAt: entry.startedAt, startInput: entry.input, disposable: entry.disposable, outputPath: entry.outputPath }));
  }

  private finalize(sessionId: string, entry: SessionEntry, eligible: boolean): void {
    if (entry.finalized) return;
    if (!entry.disposable) this.deps.repo.finalize(sessionId);
    entry.finalized = true;
    if (eligible && !entry.disposable) {
      try {
        const outcome = this.deps.onFinalized?.(sessionId, entry.outputPath, entry.disposition);
        if (outcome) entry.outcome = outcome.catch(() => undefined);
      } catch { /* observer cannot invalidate a completed stop */ }
    }
  }

  on(event: 'level', cb: LevelListener): () => void;
  on(event: 'state-change', cb: StateListener): () => void;
  on(event: 'silence-prompt', cb: SilencePromptListener): () => void;
  on(event: 'silence-cleared', cb: SilenceClearedListener): () => void;
  on(event: 'boundary-prompt', cb: BoundaryPromptListener): () => void;
  on(event: 'boundary-cleared', cb: BoundaryClearedListener): () => void;
  on(event: 'boundary-split', cb: BoundarySplitListener): () => void;
  on(event: 'level' | 'state-change' | 'silence-prompt' | 'silence-cleared' | 'boundary-prompt' | 'boundary-cleared' | 'boundary-split',
    cb: LevelListener | StateListener | SilencePromptListener | SilenceClearedListener
      | BoundaryPromptListener | BoundaryClearedListener | BoundarySplitListener): () => void {
    const sets = {
      'level': this.listeners.level,
      'state-change': this.listeners.stateChange,
      'silence-prompt': this.listeners.silencePrompt,
      'silence-cleared': this.listeners.silenceCleared,
      'boundary-prompt': this.listeners.boundaryPrompt,
      'boundary-cleared': this.listeners.boundaryCleared,
      'boundary-split': this.listeners.boundarySplit,
    };
    const set = sets[event] as Set<typeof cb>;
    set.add(cb);
    return () => { set.delete(cb); };
  }

  /** The stop-or-continue prompt that is waiting for an answer, if any. */
  silenceState(): SilencePrompt | null {
    for (const entry of this.sessions.values()) if (entry.silence.prompt) return { ...entry.silence.prompt };
    return null;
  }

  /** Answer the prompt with Continue: the recording carries on and the next
   *  prompt waits twice as long. Does nothing when no prompt is pending, so a
   *  second answer from another window or the menu bar is harmless. */
  continueSilence(sessionId: string): void {
    const entry = this.sessions.get(sessionId);
    if (!entry?.silence.prompt || entry.state !== 'recording') return;
    entry.silence.continues++;
    this.clearSilencePrompt(sessionId, entry, 'continued');
    this.watchForSilence(sessionId, entry);
  }

  /** Runs the calendar lookup without holding up capture. When an event
   *  comes back it is kept with the session; its title is applied only when
   *  the recording had no explicit title (picker or URL `title=`) and the
   *  session still has none. A lookup that fails, times out or outlives the
   *  database (app quitting) changes nothing and never rejects. */
  private lookupCalendarEvent(lookup: CalendarLookupFn, sessionId: string, outputPath: string, now: Date, explicitTitle: boolean): void {
    void (async () => {
      let found: CalendarLookup;
      try { found = await lookup(now, {}); } catch { found = { available: false, event: null }; }
      const { event } = found;
      // The boundary watcher compares later events against this one.
      const entry = this.sessions.get(sessionId);
      if (entry && entry.calendarEvent === undefined) entry.calendarEvent = found;
      if (!event) return;
      try {
        this.deps.repo.setCalendarEvent(sessionId, event);
        let title: string | null = null;
        if (!explicitTitle) {
          try { title = captureTitle(event.title) ?? null; } catch { title = null; }
          if (title && !this.deps.repo.setTitleIfUnset(sessionId, title)) title = null;
        }
        const live = this.sessions.get(sessionId);
        if (title && live) {
          live.input = { ...live.input, title };
          // Re-announce the current state so windows refresh the live row
          // (recording.active() now reports the title). Same state, no change.
          if (live.state === 'starting' || live.state === 'recording' || live.state === 'stopping') {
            for (const cb of this.listeners.stateChange) cb(sessionId, live.state, CALENDAR_TITLE_REASON);
          }
        }
        this.deps.onCalendarEvent?.({ sessionId, outputPath, event, title });
      } catch { /* database closed (quitting) or a listener failed: nothing more to do */ }
    })();
  }

  private transition(sessionId: string, state: RecordingState, reason?: string): void {
    const s = this.sessions.get(sessionId);
    if (s) { s.state = state; }
    for (const cb of this.listeners.stateChange) cb(sessionId, state, reason);
  }

  private handleLine(sessionId: string, line: string): boolean {
    if (!line.trim().startsWith('{')) return false;
    let payload: Record<string, unknown> | undefined;
    try { payload = JSON.parse(line); } catch { return false; }
    if (payload?.event === 'started') return true;
    const stage = CAPTURE_DIAGNOSTIC_STAGES.find((known) => known === payload?.stage);
    if (payload?.event === 'diag' && stage) {
      // Persist only stable numeric capture metadata. Never forward arbitrary
      // helper JSON (paths, device names, meeting content or error strings).
      const diagnostic: CaptureDiagnostic = { stage };
      if (payload.source === 'mic' || payload.source === 'system') diagnostic.source = payload.source;
      for (const key of CAPTURE_TIMING_FIELDS) {
        const value = payload[key];
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER) diagnostic[key] = value;
      }
      if (Object.keys(diagnostic).some((key) => key !== 'stage' && key !== 'source')) this.reportDiagnostic(sessionId, diagnostic);
    } else if (payload?.event === 'diag') {
      const marker = CAPTURE_MARKER_STAGES.find((known) => known === payload?.stage);
      if (marker) this.reportDiagnostic(sessionId, { stage: marker });
      else if (payload.stage === undefined) {
        // The once-a-second tap heartbeat: callback count and device state.
        const heartbeat: CaptureDiagnostic = { stage: TAP_HEARTBEAT_STAGE };
        for (const key of ['ioproc_fires', 'device_is_running'] as const) {
          const value = payload[key];
          if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER) heartbeat[key] = value;
        }
        if (heartbeat.ioproc_fires !== undefined) this.reportDiagnostic(sessionId, heartbeat);
      }
    }
    if (payload?.event === 'level' && typeof payload.peak_db === 'number') {
      const source: RecordingLevelSource = payload.source === 'mic' || payload.source === 'system'
        || payload.source === 'mixed' ? payload.source : 'mixed';
      if (payload.peak_db > SILENCE_THRESHOLD_DB) this.heardAudio(sessionId);
      for (const cb of this.listeners.level) cb(sessionId, source, payload.peak_db);
    }
    return false;
  }

  /** Hands a diagnostic to the observer. Stages the helper repeats all
   *  recording long are thinned: the first few, then one per interval, plus
   *  any report where the device's running state changed. */
  private reportDiagnostic(sessionId: string, diagnostic: CaptureDiagnostic): void {
    const burst = REPEATING_DIAGNOSTIC_BURST[diagnostic.stage];
    const entry = this.sessions.get(sessionId);
    if (burst !== undefined && entry) {
      const now = Date.now();
      const seen = entry.repeating.get(diagnostic.stage) ?? { count: 0, at: 0, running: undefined };
      const runningChanged = seen.count > 0 && diagnostic.device_is_running !== seen.running;
      if (seen.count >= burst && !runningChanged && now - seen.at < REPEATING_DIAGNOSTIC_INTERVAL_MS) return;
      entry.repeating.set(diagnostic.stage, { count: seen.count + 1, at: now, running: diagnostic.device_is_running });
    }
    try { this.deps.onDiagnostic?.(sessionId, diagnostic); } catch { /* logging must not interrupt capture */ }
  }

  // --- Silence: prompt, then stop if nobody answers (#305) -----------------

  private silencePolicy(): SilencePolicy {
    let policy: SilencePolicy | undefined;
    try { policy = this.deps.getSilencePolicy?.(); } catch { /* fall back to defaults */ }
    const ms = (value: unknown, fallback: number): number =>
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
    return {
      autoStopOnSilence: typeof policy?.autoStopOnSilence === 'boolean' ? policy.autoStopOnSilence : DEFAULT_SILENCE_POLICY.autoStopOnSilence,
      promptAfterMs: ms(policy?.promptAfterMs, DEFAULT_SILENCE_POLICY.promptAfterMs),
      countdownMs: ms(policy?.countdownMs, DEFAULT_SILENCE_POLICY.countdownMs),
    };
  }

  private setSilenceTimer(entry: SessionEntry, delayMs: number, run: () => void): void {
    if (entry.silence.timer !== null) clearTimeout(entry.silence.timer);
    entry.silence.timer = setTimeout(run, delayMs);
    // Silence handling should not keep a test process or the app alive by itself.
    (entry.silence.timer as Timer & { unref?: () => void }).unref?.();
  }

  /** Phase 1: start (or restart) counting silence from now. */
  private watchForSilence(sessionId: string, entry: SessionEntry): void {
    entry.silence.lastAudibleAt = Date.now();
    this.scheduleSilenceCheck(sessionId, entry);
  }

  /** Wake when the quiet time could reach the window, or sooner to pick up a
   *  changed policy. Level events only move `lastAudibleAt`; they never touch
   *  the timer, so a loud meeting costs no timer churn. */
  private scheduleSilenceCheck(sessionId: string, entry: SessionEntry): void {
    const policy = this.silencePolicy();
    const windowMs = Math.min(Math.max(policy.promptAfterMs, SILENCE_PROMPT_MAX_MS),
      policy.promptAfterMs * 2 ** Math.min(entry.silence.continues, 16));
    const silentForMs = Math.max(0, Date.now() - entry.silence.lastAudibleAt);
    if (policy.autoStopOnSilence && silentForMs >= windowMs) {
      this.promptForSilence(sessionId, entry, silentForMs, policy.countdownMs);
      return;
    }
    const wait = policy.autoStopOnSilence ? Math.min(windowMs - silentForMs, SILENCE_POLICY_POLL_MS) : SILENCE_POLICY_POLL_MS;
    this.setSilenceTimer(entry, wait, () => {
      const current = this.sessions.get(sessionId);
      if (current !== entry || entry.state !== 'recording' || entry.silence.prompt) return;
      entry.silence.timer = null;
      this.scheduleSilenceCheck(sessionId, entry);
    });
  }

  /** Phase 2: tell the user, keep recording, and stop when the countdown ends. */
  private promptForSilence(sessionId: string, entry: SessionEntry, silentForMs: number, countdownMs: number): void {
    // Never both prompts: silence (and its automatic stop) wins.
    entry.boundary?.yieldToSilence();
    const prompt: SilencePrompt = { sessionId, silentForMs, autoStopAtMs: Date.now() + countdownMs };
    entry.silence.prompt = prompt;
    this.setSilenceTimer(entry, countdownMs, () => {
      if (this.sessions.get(sessionId) !== entry || entry.state !== 'recording' || entry.silence.prompt !== prompt) return;
      entry.silence.timer = null;
      // Turned off while the prompt was showing: leave the recording running.
      if (!this.silencePolicy().autoStopOnSilence) {
        this.clearSilencePrompt(sessionId, entry, 'continued');
        this.watchForSilence(sessionId, entry);
        return;
      }
      this.autoStop(sessionId, entry, Math.max(0, Date.now() - entry.silence.lastAudibleAt));
    });
    for (const cb of this.listeners.silencePrompt) {
      try { cb({ ...prompt }); } catch { /* an observer cannot interrupt capture */ }
    }
  }

  private autoStop(sessionId: string, entry: SessionEntry, silentForMs: number): void {
    this.clearSilencePrompt(sessionId, entry, 'auto-stopped');
    void this.stopInternal(sessionId).then(() => {
      // An ordinary Stop is announced by whoever asked for it. Nobody asked
      // for this one, so the reason rides on the state change like any other
      // capture that ended by itself.
      this.transition(sessionId, 'idle', SILENCE_AUTO_STOP_REASON);
      try { this.deps.onAutoStop?.(sessionId, silentForMs); } catch { /* observer only */ }
    }, () => this.transition(sessionId, 'stopping', 'Automatic Stop failed. Retry Stop to confirm recorder exit.'));
  }

  /** A level above the threshold arrived. */
  private heardAudio(sessionId: string): void {
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.state !== 'recording' || entry.disposable) return;
    entry.silence.lastAudibleAt = Date.now();
    if (!entry.silence.prompt) return;
    this.clearSilencePrompt(sessionId, entry, 'audio-resumed');
    this.scheduleSilenceCheck(sessionId, entry);
  }

  /** Withdraw a pending prompt and its countdown, and say why. */
  private clearSilencePrompt(sessionId: string, entry: SessionEntry, reason: SilenceClearReason): void {
    if (!entry.silence.prompt) return;
    entry.silence.prompt = null;
    if (entry.silence.timer !== null) clearTimeout(entry.silence.timer);
    entry.silence.timer = null;
    for (const cb of this.listeners.silenceCleared) {
      try { cb(sessionId, reason); } catch { /* an observer cannot interrupt capture */ }
    }
  }

  /** The recording is ending: no more detection, and no prompt left behind. */
  private endSilenceWatch(sessionId: string, entry: SessionEntry, reason: SilenceClearReason): void {
    this.clearSilencePrompt(sessionId, entry, reason);
    if (entry.silence.timer !== null) clearTimeout(entry.silence.timer);
    entry.silence.timer = null;
  }

  // --- Meeting boundaries: split when the next meeting starts --------------

  /** The "is this a new meeting?" prompt that is waiting, if any. */
  boundaryState(): BoundaryPrompt | null {
    for (const entry of this.sessions.values()) {
      const prompt = entry.boundary?.state();
      if (prompt) return prompt;
    }
    return null;
  }

  /** Answer the boundary prompt. `split` stops and finalizes this recording
   *  and starts a new one from the same source; `keep` leaves it as one;
   *  `stop` stops it. Does nothing when no prompt is pending, so a second
   *  answer from another window or the notification is harmless. */
  async respondToBoundary(sessionId: string, action: BoundaryAction): Promise<void> {
    const entry = this.sessions.get(sessionId);
    const prompt = entry?.boundary?.state();
    if (!entry?.boundary || !prompt || entry.state !== 'recording') return;
    if (action === 'keep') { entry.boundary.keep(); return; }
    if (action === 'stop') {
      entry.boundary.clear('stopped');
      try {
        await this.stop(sessionId);
      } catch {
        // Like a failed automatic stop: keep Stop on offer and say so.
        this.transition(sessionId, 'stopping', BOUNDARY_STOP_FAILED_REASON);
        return;
      }
      // Nobody pressed a window's Stop, so say why it ended.
      this.transition(sessionId, 'idle', BOUNDARY_STOP_REASON);
      return;
    }
    await this.split(sessionId, entry, prompt, false);
  }

  /** The app is quitting. No boundary check, countdown or split may start
   *  a new recording from now on, and start() refuses. Resolves once a
   *  split in progress has finished (as a stop), so the caller then sees
   *  every recording that is still open. */
  async beginShutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const entry of this.sessions.values()) entry.boundary?.stop('recording-ended');
    const pending = this.splitPromise;
    if (pending) await pending.catch(() => { /* reported by split itself */ });
  }

  /** Stop requested by the recorder itself (startup failure, silence,
   *  split), not by the user. */
  private stopInternal(sessionId: string): Promise<void> {
    this.cancelPendingStarts();
    return this.stopSession(sessionId);
  }

  private calendarLookupFn(): CalendarLookupFn | null {
    if (this.deps.calendarLookup) return this.deps.calendarLookup;
    const eventAt = this.deps.calendarEventAt;
    if (!eventAt) return null;
    return async (now) => ({ available: true, event: await eventAt(now) });
  }

  private watchForBoundary(sessionId: string, entry: SessionEntry, startedAtMs: number): void {
    const watcher = new MeetingBoundaryWatcher({
      sessionId,
      startedAtMs,
      policy: () => this.deps.getBoundaryPolicy?.() as BoundaryPolicy,
      lookup: (() => {
        const lookup = this.calendarLookupFn();
        return lookup ? (now: Date) => lookup(now, { cacheStatusMs: CALENDAR_STATUS_CACHE_MS }) : undefined;
      })(),
      recordingEvent: () => entry.calendarEvent,
      silencePromptActive: () => entry.silence.prompt !== null,
      onPrompt: (prompt) => {
        for (const cb of this.listeners.boundaryPrompt) {
          try { cb({ ...prompt }); } catch { /* an observer cannot interrupt capture */ }
        }
      },
      onCleared: (reason) => {
        for (const cb of this.listeners.boundaryCleared) {
          try { cb(sessionId, reason); } catch { /* an observer cannot interrupt capture */ }
        }
      },
      onAutoSplit: (prompt) => {
        if (this.shuttingDown || this.sessions.get(sessionId) !== entry || entry.state !== 'recording') return;
        void this.split(sessionId, entry, prompt, true);
      },
    });
    entry.boundary = watcher;
    watcher.start();
  }

  /** Stop and finalize this recording, then start a new one from the same
   *  source, group and microphone, with no title so it takes the new
   *  event's title from the calendar. Audio is never lost: the old
   *  recording is finalized before anything new starts, and a new one that
   *  cannot start leaves it that way. */
  private split(sessionId: string, entry: SessionEntry, prompt: BoundaryPrompt, automatic: boolean): Promise<void> {
    if (this.splitting) return this.splitPromise ?? Promise.resolve();
    const split: SplitInProgress = { oldSessionId: sessionId, newSessionId: null, stopRequested: false };
    this.splitting = split;
    const run = this.runSplit(split, entry, prompt, automatic).finally(() => {
      if (this.splitting === split) this.splitting = null;
      this.splitPromise = null;
      this.splitDone.add(sessionId);
      if (this.splitDone.size > 20) this.splitDone.delete(this.splitDone.values().next().value!);
    });
    this.splitPromise = run;
    return run;
  }

  private async runSplit(split: SplitInProgress, entry: SessionEntry, prompt: BoundaryPrompt, automatic: boolean): Promise<void> {
    const sessionId = split.oldSessionId;
    entry.boundary?.clear('split');
    const { targetPid, targetLabel, mic, groupId } = entry.input;
    const base = { oldSessionId: sessionId, automatic, kind: prompt.kind, nextTitle: prompt.nextTitle };
    const report = (outcome: BoundarySplitOutcome): void => {
      for (const cb of this.listeners.boundarySplit) {
        try { cb(outcome); } catch { /* observer only */ }
      }
    };
    // Someone asked to stop, or the app is quitting: this is an ordinary
    // stop, and nothing new may start.
    const cancelled = (): BoundarySplitOutcome | null => (split.stopRequested || this.shuttingDown
      ? { ...base, result: 'stopped', by: this.shuttingDown ? 'quit' : 'user' } : null);
    try {
      await this.stopInternal(sessionId);
    } catch (error) {
      this.transition(sessionId, 'stopping', 'Could not stop for the next meeting. Retry Stop to confirm recorder exit.');
      report({ ...base, result: 'stop-failed', error: (error as Error).message });
      return;
    }
    if (!cancelled() && typeof targetPid === 'number' && !this.processAlive(targetPid)) {
      this.transition(sessionId, 'idle', BOUNDARY_SPLIT_FAILED_REASON);
      report({ ...base, result: 'app-gone', targetLabel });
      return;
    }
    // Checked last thing before starting: the old recording is saved and
    // gone, and a Stop for it means no new one.
    const before = cancelled();
    if (before) { report(before); return; }
    const startInput: StartInput = { targetPid, targetLabel, mic, ...(groupId !== undefined ? { groupId } : {}) };
    try {
      const started = await this.start(startInput, { split });
      // A stop that landed while the new recording was starting already
      // stopped it (start would have thrown); one that lands right here
      // stops it now.
      const after = cancelled();
      if (after) {
        await this.stopInternal(started.sessionId).catch(() => { /* its own state change reports it */ });
        report(after);
        return;
      }
      const live = this.sessions.get(started.sessionId);
      this.transition(sessionId, 'idle', BOUNDARY_SPLIT_REASON);
      report({ ...base, result: 'started', sessionId: started.sessionId, startedAt: live?.startedAt ?? new Date().toISOString(), startInput });
    } catch (error) {
      const stopped = cancelled();
      if (stopped) { report(stopped); return; }
      this.transition(sessionId, 'idle', BOUNDARY_SPLIT_FAILED_REASON);
      report({ ...base, result: 'start-failed', error: (error as Error).message });
    }
  }

  private processAlive(pid: number): boolean {
    if (this.deps.isProcessAlive) {
      try { return this.deps.isProcessAlive(pid); } catch { return false; }
    }
    try { process.kill(pid, 0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
  }
}
