// electron/main/recording/boundary.ts
//
// Meeting boundaries during a recording. People forget to press Stop and go
// straight into their next meeting; the meeting app's audio never pauses
// long enough for the silence prompt, so one recording ends up holding two
// meetings. The calendar can tell where one meeting ends:
//
//  - calendar: while recording (and only with calendar-aware recording on),
//    ask the calendar every minute which event is happening. When it is a
//    different event from the one the recording is in, ask whether to start
//    a new recording, and start one when nobody answers.
//  - reminder: without a calendar, once a recording has run a set time, ask
//    whether it is still the same meeting. Nothing happens automatically.
//
// One watcher per recording, owned by RecordingManager, which does the
// actual split and stop. Electron-free; timers are the global ones so tests
// drive them with fake timers.
import type { CalendarEventSnapshot } from '../calendar/service.js';

/** How boundaries are handled. Read again at every check and at the end of
 *  a countdown, so a Settings change reaches a recording in progress. */
export interface BoundaryPolicy {
  /** The calendar-aware setting: false = the calendar is never asked. */
  calendarAware: boolean;
  /** Start a new recording when the calendar countdown runs out. */
  autoSplit: boolean;
  /** How long the calendar prompt waits before splitting. */
  countdownMs: number;
  /** Remind after a recording has run this long. 0 = never. */
  reminderAfterMs: number;
}
export const DEFAULT_BOUNDARY_POLICY: BoundaryPolicy = { calendarAware: false, autoSplit: true, countdownMs: 90_000, reminderAfterMs: 60 * 60_000 };
/** How often the calendar is asked while recording. */
export const BOUNDARY_CHECK_INTERVAL_MS = 60_000;

export type BoundaryKind = 'calendar' | 'reminder';
/** A pending "is this a new meeting?" question. `autoActionAtMs` (epoch ms)
 *  is when a new recording starts by itself; null = nothing happens unless
 *  someone answers. */
export interface BoundaryPrompt { sessionId: string; kind: BoundaryKind; nextTitle: string | null; autoActionAtMs: number | null }
export type BoundaryAction = 'split' | 'keep' | 'stop';
export type BoundaryClearReason = 'split' | 'kept' | 'stopped' | 'recording-ended' | 'superseded';

/** The same calendar event: same start and, when both have one, the same
 *  series; otherwise the same title. */
export function sameCalendarEvent(a: CalendarEventSnapshot, b: CalendarEventSnapshot): boolean {
  if (Date.parse(a.start) !== Date.parse(b.start)) return false;
  if (a.seriesId && b.seriesId) return a.seriesId === b.seriesId;
  return a.title === b.title;
}

/** Read a policy that may be missing or broken, field by field. */
export function readBoundaryPolicy(get?: () => BoundaryPolicy): BoundaryPolicy {
  let policy: Partial<BoundaryPolicy> | undefined;
  try { policy = get?.(); } catch { /* fall back to defaults */ }
  const d = DEFAULT_BOUNDARY_POLICY;
  const ms = (value: unknown, fallback: number, zeroOk = false): number =>
    typeof value === 'number' && Number.isFinite(value) && (value > 0 || (zeroOk && value === 0)) ? value : fallback;
  return {
    calendarAware: typeof policy?.calendarAware === 'boolean' ? policy.calendarAware : d.calendarAware,
    autoSplit: typeof policy?.autoSplit === 'boolean' ? policy.autoSplit : d.autoSplit,
    countdownMs: ms(policy?.countdownMs, d.countdownMs),
    reminderAfterMs: ms(policy?.reminderAfterMs, d.reminderAfterMs, true),
  };
}

type Timer = ReturnType<typeof setTimeout>;

export interface BoundaryWatcherDeps {
  sessionId: string;
  /** Epoch ms the recording started. */
  startedAtMs: number;
  policy: () => BoundaryPolicy;
  /** The event happening at `now`, or null. Never called while the policy
   *  says the calendar is off. */
  eventAt?: (now: Date) => Promise<CalendarEventSnapshot | null>;
  /** The event the recording is in: undefined while its start-of-recording
   *  lookup has not finished, null when there was none. */
  recordingEvent: () => CalendarEventSnapshot | null | undefined;
  /** True while the silence prompt is up. It takes precedence: no boundary
   *  question is asked while it shows. */
  silencePromptActive: () => boolean;
  onPrompt: (prompt: BoundaryPrompt) => void;
  onCleared: (reason: BoundaryClearReason) => void;
  /** The calendar countdown ran out with automatic splitting on. */
  onAutoSplit: (prompt: BoundaryPrompt) => void;
}

export class MeetingBoundaryWatcher {
  private prompt: BoundaryPrompt | null = null;
  /** The event the pending calendar prompt is about. */
  private promptEvent: CalendarEventSnapshot | null = null;
  /** Events already asked about; none is asked about twice. */
  private asked: CalendarEventSnapshot[] = [];
  private reminded = false;
  private checkTimer: Timer | null = null;
  private countdownTimer: Timer | null = null;
  private checking = false;
  private stopped = false;

  constructor(private readonly deps: BoundaryWatcherDeps) {}

  start(): void {
    if (this.stopped) return;
    this.scheduleCheck();
  }

  /** The recording is ending: no more checks, and no prompt left behind. */
  stop(reason: BoundaryClearReason): void {
    this.stopped = true;
    this.clearTimer('check');
    this.clear(reason);
  }

  state(): BoundaryPrompt | null { return this.prompt ? { ...this.prompt } : null; }

  private pendingKind(): BoundaryKind | null { return this.prompt?.kind ?? null; }

  /** The recording stays one: the event asked about becomes the one the
   *  recording is in, so it is not asked about again. */
  keep(): void { this.clear('kept'); }

  /** Withdraw a pending prompt and say why. */
  clear(reason: BoundaryClearReason): void {
    if (!this.prompt) return;
    this.prompt = null;
    this.promptEvent = null;
    this.clearTimer('countdown');
    try { this.deps.onCleared(reason); } catch { /* an observer cannot interrupt capture */ }
  }

  /** The silence prompt appeared. Never show both: this one gives way, and
   *  is asked again later if the recording carries on. */
  yieldToSilence(): void {
    if (!this.prompt) return;
    if (this.prompt.kind === 'reminder') this.reminded = false;
    const event = this.promptEvent;
    if (event) this.asked = this.asked.filter((e) => e !== event);
    this.clear('superseded');
  }

  private clearTimer(which: 'check' | 'countdown'): void {
    const timer = which === 'check' ? this.checkTimer : this.countdownTimer;
    if (timer !== null) clearTimeout(timer);
    if (which === 'check') this.checkTimer = null; else this.countdownTimer = null;
  }

  private setTimer(which: 'check' | 'countdown', delayMs: number, run: () => void): void {
    this.clearTimer(which);
    const timer = setTimeout(run, Math.max(0, delayMs));
    // Boundary checks should not keep a test process or the app alive by themselves.
    (timer as Timer & { unref?: () => void }).unref?.();
    if (which === 'check') this.checkTimer = timer; else this.countdownTimer = timer;
  }

  /** Next check: once a minute, or sooner when the reminder falls due. */
  private scheduleCheck(): void {
    if (this.stopped) return;
    const policy = readBoundaryPolicy(this.deps.policy);
    let delay = BOUNDARY_CHECK_INTERVAL_MS;
    if (!this.reminded && policy.reminderAfterMs > 0) {
      const due = this.deps.startedAtMs + policy.reminderAfterMs - Date.now();
      if (due > 0) delay = Math.min(delay, due);
    }
    this.setTimer('check', delay, () => {
      this.checkTimer = null;
      void this.check().finally(() => this.scheduleCheck());
    });
  }

  private async check(): Promise<void> {
    if (this.stopped || this.checking || this.deps.silencePromptActive()) return;
    this.checking = true;
    try {
      const policy = readBoundaryPolicy(this.deps.policy);
      const recordingEvent = this.deps.recordingEvent();
      // The calendar is asked only with the setting on, and only once the
      // recording's own event is known (else every recording would be asked
      // about the meeting it was started for).
      if (policy.calendarAware && this.deps.eventAt && recordingEvent !== undefined && this.prompt?.kind !== 'calendar') {
        const now = Date.now();
        let event: CalendarEventSnapshot | null = null;
        try { event = await this.deps.eventAt(new Date(now)); } catch { event = null; }
        // The recording may have ended, or another prompt appeared, while the calendar answered.
        if (this.stopped || this.deps.silencePromptActive() || this.pendingKind() === 'calendar') return;
        // An event about to start is not one that "has started": wait for it.
        if (event && Date.parse(event.start) <= Date.now() && !(recordingEvent && sameCalendarEvent(event, recordingEvent))
          && !this.asked.some((e) => sameCalendarEvent(e, event!))) {
          // The calendar question wins over a pending reminder.
          if (this.prompt) this.clear('superseded');
          this.asked.push(event);
          this.raise('calendar', event, readBoundaryPolicy(this.deps.policy));
          return;
        }
      }
      if (!this.prompt && !this.reminded && policy.reminderAfterMs > 0 && Date.now() - this.deps.startedAtMs >= policy.reminderAfterMs) {
        this.reminded = true;
        this.raise('reminder', null, policy);
      }
    } finally {
      this.checking = false;
    }
  }

  private raise(kind: BoundaryKind, event: CalendarEventSnapshot | null, policy: BoundaryPolicy): void {
    const automatic = kind === 'calendar' && policy.autoSplit;
    const prompt: BoundaryPrompt = {
      sessionId: this.deps.sessionId,
      kind,
      nextTitle: event ? (event.title || null) : null,
      autoActionAtMs: automatic ? Date.now() + policy.countdownMs : null,
    };
    this.prompt = prompt;
    this.promptEvent = event;
    if (automatic) this.setTimer('countdown', policy.countdownMs, () => {
      this.countdownTimer = null;
      if (this.stopped || this.prompt !== prompt) return;
      // Turned off while the prompt was showing: keep asking, do nothing.
      if (!readBoundaryPolicy(this.deps.policy).autoSplit) {
        this.prompt = { ...prompt, autoActionAtMs: null };
        this.emitPrompt();
        return;
      }
      try { this.deps.onAutoSplit({ ...prompt }); } catch { /* the owner reports its own failures */ }
    });
    this.emitPrompt();
  }

  private emitPrompt(): void {
    if (!this.prompt) return;
    try { this.deps.onPrompt({ ...this.prompt }); } catch { /* an observer cannot interrupt capture */ }
  }
}
