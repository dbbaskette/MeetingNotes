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
import type { CalendarEventSnapshot, CalendarLookup } from '../calendar/service.js';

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
/** A recording with no calendar event at its start takes the first event
 *  that comes along as its own (people press Record a few minutes early),
 *  unless it has already run this long without one. */
export const BOUNDARY_ADOPT_WITHIN_MS = 20 * 60_000;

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
  /** The calendar at `now`. Never called while the policy says the
   *  calendar is off. */
  lookup?: (now: Date) => Promise<CalendarLookup>;
  /** What the start-of-recording lookup found: undefined while it runs.
   *  `available` false = it could not read the calendar (off, or no
   *  access), so its null event says nothing. */
  recordingEvent: () => CalendarLookup | undefined;
  /** True while the silence prompt is up. It takes precedence: no boundary
   *  question is asked while it shows. */
  silencePromptActive: () => boolean;
  onPrompt: (prompt: BoundaryPrompt) => void;
  onCleared: (reason: BoundaryClearReason) => void;
  /** The calendar countdown ran out with automatic splitting on. */
  onAutoSplit: (prompt: BoundaryPrompt) => void;
  /** The recording had no event and has silently taken `event` as its own:
   *  the one under way when it started (found once the calendar could be
   *  read), or one it was started a few minutes early for. The owner applies
   *  it like an event found at the start: title and attendees. */
  onAdopt?: (event: CalendarEventSnapshot) => void;
}

export class MeetingBoundaryWatcher {
  private prompt: BoundaryPrompt | null = null;
  /** The event the pending calendar prompt is about. */
  private promptEvent: CalendarEventSnapshot | null = null;
  /** Events already asked about; none is asked about twice. */
  private asked: CalendarEventSnapshot[] = [];
  private reminded = false;
  /** The event the recording has taken as its own after it started
   *  (adopted, or kept); wins over the start-of-recording lookup. */
  private adopted: CalendarEventSnapshot | null = null;
  /** When the calendar could not be read as the recording started: the
   *  lookup at the start time made once it could. Stands in for the
   *  start-of-recording lookup from then on. */
  private startLookup: CalendarLookup | null = null;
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
  keep(): void {
    if (this.promptEvent) this.adopted = this.promptEvent;
    this.clear('kept');
  }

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
      const atStart = this.deps.recordingEvent();
      // The calendar is asked only with the setting on, and only once the
      // recording's own event is known (else every recording would be asked
      // about the meeting it was started for).
      if (policy.calendarAware && this.deps.lookup && atStart !== undefined && this.prompt?.kind !== 'calendar') {
        const now = Date.now();
        let current: CalendarLookup | null = null;
        try { current = await this.deps.lookup(new Date(now)); } catch { current = null; }
        if (this.stopped) return;
        // The calendar could not be read when the recording started (turned
        // on, Google connected, or access granted mid-recording). The first
        // time it can, ask what was on at the start: that event is the
        // recording's own, even if it has ended by now.
        if (current?.available && !atStart.available && !this.startLookup && !this.adopted) {
          let found: CalendarLookup | null = null;
          try { found = await this.deps.lookup(new Date(this.deps.startedAtMs)); } catch { found = null; }
          if (this.stopped) return;
          if (found?.available) {
            this.startLookup = found;
            if (found.event && !this.adopted) this.adopt(found.event);
          }
        }
        const event = current?.event ?? null;
        // The recording may have ended, or another prompt appeared, while the calendar answered.
        if (this.deps.silencePromptActive() || this.pendingKind() === 'calendar') return;
        if (event && this.isNextMeeting(event, this.startLookup ?? atStart)) {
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

  /** Whether `event` is a new meeting to ask about. Otherwise it is the
   *  recording's own meeting (taken on silently when the recording has none
   *  yet), or not worth a question. */
  private isNextMeeting(event: CalendarEventSnapshot, atStart: CalendarLookup): boolean {
    const now = Date.now();
    const start = Date.parse(event.start);
    // An event about to start is not one that "has started": wait for it.
    if (!(start <= now)) return false;
    if (this.asked.some((e) => sameCalendarEvent(e, event))) return false;
    const own = this.adopted ?? atStart.event;
    if (own && sameCalendarEvent(event, own)) return false;
    if (!own) {
      // No event at the start. When the calendar could not be read then
      // (turned on, or access granted, mid-recording), or the recording is
      // young (Record pressed a few minutes early), this is its meeting.
      if (!atStart.available || now - this.deps.startedAtMs < BOUNDARY_ADOPT_WITHIN_MS || start <= this.deps.startedAtMs) {
        this.adopt(event);
        return false;
      }
      return true;
    }
    // A long block that began before the recording, or before its own
    // event, overlaps it; it is not the next meeting.
    return start > this.deps.startedAtMs && start > Date.parse(own.start);
  }

  /** Take `event` as the recording's own without asking, and tell the owner. */
  private adopt(event: CalendarEventSnapshot): void {
    this.adopted = event;
    try { this.deps.onAdopt?.(event); } catch { /* an observer cannot interrupt capture */ }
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
