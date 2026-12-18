// electron/main/calendar/service.ts
//
// Calendar-aware recording (#253). A thin, read-only wrapper around the
// capture helper's `calendar` subcommand (EventKit). Opt-in: while the
// `calendarAware` setting is off nothing here spawns the helper, so no
// calendar API is ever called. Event titles and attendee names are never
// logged (counts only).
//
// Two sources, chosen by the `calendarSource` setting (read on every call):
// 'mac' reads EventKit through the helper (nothing leaves the Mac); 'google'
// reads the primary Google calendar over the API with the app's Google
// sign-in (google-source.ts) and never spawns the helper.
import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { FetchImpl } from '../google/oauth.js';
import { fetchGoogleEvents, googleCalendarInfo, GoogleCalendarError, type GoogleCalendarAuth, type GoogleCalendarInfo } from './google-source.js';

export type CalendarAccess = 'notDetermined' | 'denied' | 'restricted' | 'fullAccess' | 'writeOnly';
/** `off`: the setting is off (nothing was asked). `unavailable`: the helper
 *  is missing or failed, so the state is unknown. `googleNotConnected`: the
 *  source is Google and there is no client ID, no sign-in, or no calendar
 *  grant (googleCalendarInfo says which). With Google, `fullAccess` means the
 *  calendar scope is granted. */
export type CalendarState = CalendarAccess | 'off' | 'unavailable' | 'googleNotConnected';
export type CalendarSource = 'mac' | 'google';

/** What is kept for a meeting: no e-mail addresses, display names only. */
export interface CalendarEventSnapshot {
  title: string;
  start: string;
  end: string;
  attendees: string[];
  seriesId: string | null;
}

/** A lookup's answer: `available` is false when the setting is off or
 *  calendar access is not granted, so no event could have been seen. */
export interface CalendarLookup { available: boolean; conflict?: boolean; event: CalendarEventSnapshot | null }

export const CalendarEventSnapshotSchema = z.object({
  title: z.string().max(500),
  start: z.string().max(64),
  end: z.string().max(64),
  attendees: z.array(z.string().max(200)).max(500),
  seriesId: z.string().max(500).nullable(),
}).strict();

const ACCESS = ['notDetermined', 'denied', 'restricted', 'fullAccess', 'writeOnly'] as const;
const StatusOutput = z.object({ status: z.enum(ACCESS) });
const HelperEvent = z.object({
  title: z.string().catch(''),
  start: z.string(),
  end: z.string(),
  attendees: z.array(z.string()).catch([]),
  seriesId: z.string().nullable().catch(null),
  allDay: z.boolean().catch(false),
  declined: z.boolean().catch(false),
});
export type HelperCalendarEvent = z.infer<typeof HelperEvent>;
const EventsOutput = z.object({ events: z.array(z.unknown()) });

/** Runs the helper with `args`. Rejects on a non-zero exit, with `stdout`
 *  on the error when there was any (as `execFile` does). */
export type CalendarRunner = (args: string[], opts: { timeoutMs: number }) => Promise<{ stdout: string }>;

/** A recording that starts this long before an event still counts as that
 *  event: people often press Record a minute or two early. */
export const EVENT_LEAD_MS = 5 * 60_000;
// The lookup runs alongside capture (never delaying it); these only bound
// how long a stuck helper lingers.
const STATUS_TIMEOUT_MS = 2_000;
const EVENTS_TIMEOUT_MS = 3_000;
/** The permission dialog waits for the user. */
const REQUEST_TIMEOUT_MS = 5 * 60_000;

export interface CalendarLog { info(msg: string, data?: Record<string, unknown>): void; warn(msg: string, data?: Record<string, unknown>): void }

export class CalendarService {
  constructor(private readonly deps: {
    helperPath: string;
    /** Read on every call so turning the setting off takes effect at once. */
    enabled: () => boolean;
    /** Where events come from; read on every call so a switch applies at
     *  once, mid-recording too. Omitted = 'mac'. */
    source?: () => CalendarSource;
    /** Google sign-in, for the 'google' source. */
    google?: GoogleCalendarAuth;
    fetchImpl?: FetchImpl;
    runner?: CalendarRunner;
    clock?: () => Date;
    logger?: CalendarLog;
  }) {}

  private run(args: string[], timeoutMs: number): Promise<{ stdout: string }> {
    const runner = this.deps.runner ?? defaultRunner(this.deps.helperPath);
    return runner(['calendar', ...args], { timeoutMs });
  }

  source(): CalendarSource {
    return this.deps.source?.() === 'google' ? 'google' : 'mac';
  }

  /** The Google connection (no network), for the Settings card. */
  googleInfo(): GoogleCalendarInfo {
    return googleCalendarInfo(this.deps.google);
  }

  /** Current permission state. Never prompts. `off` without spawning anything.
   *  With Google as the source, derived from the stored sign-in alone. */
  async status(): Promise<CalendarState> {
    if (!this.deps.enabled()) return 'off';
    if (this.source() === 'google') return this.googleInfo().calendarGranted ? 'fullAccess' : 'googleNotConnected';
    try {
      return parseStatus((await this.run(['status'], STATUS_TIMEOUT_MS)).stdout) ?? 'unavailable';
    } catch (error) {
      this.deps.logger?.warn('calendar:status-failed', { reason: reasonOf(error) });
      return 'unavailable';
    }
  }

  /** Shows the macOS permission dialog when access was never asked. Called
   *  only when the user turns the setting on in Settings. With Google as the
   *  source nothing is shown or spawned: connecting is its own button. */
  async requestAccess(): Promise<CalendarState> {
    if (!this.deps.enabled()) return 'off';
    if (this.source() === 'google') return this.status();
    try {
      const state = parseStatus((await this.run(['request'], REQUEST_TIMEOUT_MS)).stdout) ?? 'unavailable';
      this.deps.logger?.info('calendar:access-requested', { state });
      return state;
    } catch (error) {
      this.deps.logger?.warn('calendar:request-failed', { reason: reasonOf(error) });
      return 'unavailable';
    }
  }

  /** The event happening at `now` (see pickEventAt), or null. Returns null
   *  without calling anything when the setting is off, and without asking
   *  for events when access is not granted. Never throws. */
  async eventAt(now: Date = this.deps.clock?.() ?? new Date()): Promise<CalendarEventSnapshot | null> {
    return (await this.lookup(now)).event;
  }

  /** Like eventAt, and also says whether the calendar could be read at all
   *  (`available`: the setting is on and access is granted). With
   *  `cacheStatusMs`, a permission state read less than that long ago is
   *  reused, so a repeated check costs one helper run instead of two. */
  async lookup(now: Date = this.deps.clock?.() ?? new Date(), opts: { cacheStatusMs?: number } = {}): Promise<CalendarLookup> {
    if (!this.deps.enabled()) { this.statusCache = null; return { available: false, event: null }; }
    const at = Date.now();
    const source = this.source();
    let state: CalendarState;
    if (opts.cacheStatusMs && this.statusCache && this.statusCache.source === source && at - this.statusCache.at < opts.cacheStatusMs) state = this.statusCache.state;
    else {
      state = await this.status();
      this.statusCache = { state, at, source };
    }
    if (state !== 'fullAccess') return { available: false, event: null };
    if (source === 'google') return this.readGoogleEventAt(now);
    return this.readEventAt(now);
  }

  private statusCache: { state: CalendarState; at: number; source: CalendarSource } | null = null;

  private async readGoogleEventAt(now: Date): Promise<CalendarLookup> {
    if (!this.deps.google) return { available: false, event: null };
    try {
      const events = await fetchGoogleEvents(this.deps.google, {
        from: new Date(now.getTime()), to: new Date(now.getTime() + EVENT_LEAD_MS), fetchImpl: this.deps.fetchImpl,
      });
      const picked = pickEventAt(events, now);
      this.deps.logger?.info('calendar:lookup', { source: 'google', events: events.length, matched: picked ? 1 : 0, attendees: picked?.attendees.length ?? 0 });
      return calendarMatch(events, now, picked);
    } catch (error) {
      const reason = error instanceof GoogleCalendarError ? error.reason : 'failed';
      this.deps.logger?.warn('calendar:lookup-failed', { source: 'google', reason });
      // Without the grant the calendar cannot be read at all; anything else
      // is a failed read of a readable calendar, like a helper failure.
      if (reason === 'insufficient-scope' || reason === 'signed-out') { this.statusCache = null; return { available: false, event: null }; }
      return { available: true, event: null };
    }
  }

  /** Settings' "Check calendar now": reads the calendar the way a recording
   *  would, over the next CHECK_WINDOW_MS, and says which event a recording
   *  started now would take and which one comes next. Unlike lookup it
   *  reports why the calendar could not be read. Titles and names go to the
   *  window only; the log gets counts and reasons. Never throws. */
  async check(now: Date = this.deps.clock?.() ?? new Date()): Promise<CalendarCheck> {
    const source = this.source();
    if (!this.deps.enabled()) return { ok: false, source, state: 'off', reason: 'off' };
    const state = await this.status();
    if (state !== 'fullAccess') return { ok: false, source, state, reason: 'no-access' };
    const from = new Date(now.getTime()), to = new Date(now.getTime() + CHECK_WINDOW_MS);
    let events: HelperCalendarEvent[];
    try {
      if (source === 'google') {
        if (!this.deps.google) return { ok: false, source, state: 'googleNotConnected', reason: 'signed-out' };
        events = await fetchGoogleEvents(this.deps.google, { from, to, fetchImpl: this.deps.fetchImpl, timeoutMs: CHECK_TIMEOUT_MS });
      } else {
        events = parseEvents((await this.run(['events', '--from', from.toISOString(), '--to', to.toISOString()], CHECK_TIMEOUT_MS)).stdout);
      }
    } catch (error) {
      const reason = error instanceof GoogleCalendarError ? error.reason : reasonOf(error);
      this.deps.logger?.warn('calendar:check-failed', { source, reason });
      if (reason === 'insufficient-scope' || reason === 'signed-out') this.statusCache = null;
      return { ok: false, source, state, reason };
    }
    const current = pickEventAt(events, now);
    const next = nextEventAfter(events, now, current);
    this.deps.logger?.info('calendar:check', { source, events: events.length, current: current ? 1 : 0, next: next ? 1 : 0 });
    const upcoming = events.filter(e=>!e.allDay&&!e.declined&&Date.parse(e.end)>now.getTime()&&Number.isFinite(Date.parse(e.start)))
      .sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))
      .map(e=>({...(e.seriesId?{seriesId:e.seriesId.slice(0,500)}:{}),title:cleanTitle(e.title),start:new Date(e.start).toISOString(),end:new Date(e.end).toISOString(),attendees:cleanAttendees(e.attendees)}));
    return { ok: true, source, now: current && checkEvent(current), next, ...(upcoming.length>2?{upcoming}:{}) };
  }

  private async readEventAt(now: Date): Promise<CalendarLookup> {
    try {
      const from = new Date(now.getTime()).toISOString();
      const to = new Date(now.getTime() + EVENT_LEAD_MS).toISOString();
      const { stdout } = await this.run(['events', '--from', from, '--to', to], EVENTS_TIMEOUT_MS);
      const events = parseEvents(stdout);
      const picked = pickEventAt(events, now);
      this.deps.logger?.info('calendar:lookup', { events: events.length, matched: picked ? 1 : 0, attendees: picked?.attendees.length ?? 0 });
      return calendarMatch(events, now, picked);
    } catch (error) {
      this.deps.logger?.warn('calendar:lookup-failed', { reason: reasonOf(error) });
      return { available: true, event: null };
    }
  }
}

/** The service as the IPC handlers see it: built from the shared services,
 *  reading the `calendarAware` setting on every call. Stateless, so one per
 *  use is fine; `calendar` lets a caller supply its own (tests). */
export function calendarFromServices(s: {
  helperPath: string;
  settings: { get(key: 'calendarAware'): boolean; get(key: 'calendarSource'): CalendarSource };
  logger?: CalendarLog;
  googleAuth?: GoogleCalendarAuth;
  calendar?: CalendarService;
}): CalendarService {
  return s.calendar ?? new CalendarService({
    helperPath: s.helperPath, enabled: () => s.settings.get('calendarAware'),
    source: () => s.settings.get('calendarSource'), google: s.googleAuth, logger: s.logger,
  });
}

function defaultRunner(helperPath: string): CalendarRunner {
  return (args, { timeoutMs }) => new Promise((resolve, reject) => {
    execFile(helperPath, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(Object.assign(error, { stdout: String(stdout ?? '') }));
      else resolve({ stdout: String(stdout) });
    });
  });
}

function lastJsonLine(stdout: string): unknown {
  const line = stdout.split('\n').map(l => l.trim()).filter(Boolean).at(-1);
  if (!line) return null;
  try { return JSON.parse(line) as unknown; } catch { return null; }
}

export function parseStatus(stdout: string): CalendarAccess | null {
  const parsed = StatusOutput.safeParse(lastJsonLine(stdout));
  return parsed.success ? parsed.data.status : null;
}

export function parseEvents(stdout: string): HelperCalendarEvent[] {
  const parsed = EventsOutput.safeParse(lastJsonLine(stdout));
  if (!parsed.success) throw new Error('malformed-events');
  return parsed.data.events.flatMap((raw) => {
    const event = HelperEvent.safeParse(raw);
    return event.success ? [event.data] : [];
  });
}

/** How far ahead "Check calendar now" looks for the next meeting. */
export const CHECK_WINDOW_MS = 24 * 60 * 60_000;
/** The check waits for the person who clicked, so it can be more patient
 *  than a lookup beside a starting recording. */
const CHECK_TIMEOUT_MS = 10_000;

/** An event as "Check calendar now" shows it. */
export interface CalendarCheckEvent { seriesId?:string; title: string; start: string; end: string; attendees: string[] }

export type CalendarCheck =
  | { ok: true; source: CalendarSource; now: CalendarCheckEvent | null; next: CalendarCheckEvent | null; upcoming?: CalendarCheckEvent[] }
  /** `reason`: 'off', 'no-access' (see `state`), or a read failure such as
   *  'timeout', 'network', 'api-not-enabled', 'insufficient-scope'. */
  | { ok: false; source: CalendarSource; state: CalendarState; reason: string };

function checkEvent(e: CalendarEventSnapshot): CalendarCheckEvent {
  return { ...(e.seriesId?{seriesId:e.seriesId}:{}), title: e.title, start: e.start, end: e.end, attendees: e.attendees };
}

/** The first meeting starting after `now` (all-day and declined events
 *  skipped, as for recordings), other than `current`. */
export function nextEventAfter(events: readonly HelperCalendarEvent[], now: Date, current: CalendarEventSnapshot | null): CalendarCheckEvent | null {
  const t = now.getTime();
  let best: { event: HelperCalendarEvent; start: number } | null = null;
  for (const event of events) {
    if (event.allDay || event.declined) continue;
    const start = Date.parse(event.start), end = Date.parse(event.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start <= t) continue;
    if (current && Date.parse(current.start) === start && cleanTitle(event.title) === current.title) continue;
    if (!best || start < best.start) best = { event, start };
  }
  if (!best) return null;
  return {
    ...(best.event.seriesId?{seriesId:best.event.seriesId.slice(0,500)}:{}),
    title: cleanTitle(best.event.title),
    start: new Date(best.start).toISOString(),
    end: new Date(Date.parse(best.event.end)).toISOString(),
    attendees: cleanAttendees(best.event.attendees),
  };
}

// A best match is useful for naming a recording. It is insufficient
// evidence for interrupting one when multiple invitations overlap.
function calendarMatch(events: HelperCalendarEvent[], now: Date, event: CalendarEventSnapshot | null): CalendarLookup {
  const count = events.filter(e => !e.allDay && !e.declined &&
    Date.parse(e.start) <= now.getTime() && Date.parse(e.end) > now.getTime()).length;
  return { available: true, event, ...(count > 1 ? { conflict: true } : {}) };
}

/** The event a recording starting at `now` belongs to: all-day and declined
 *  events are skipped; an event counts when it is under way or starts within
 *  `leadMs`; of several, the one whose start is closest to `now` wins. */
export function pickEventAt(events: readonly HelperCalendarEvent[], now: Date, leadMs = EVENT_LEAD_MS): CalendarEventSnapshot | null {
  const t = now.getTime();
  let best: { event: HelperCalendarEvent; distance: number } | null = null;
  for (const event of events) {
    if (event.allDay || event.declined) continue;
    const start = Date.parse(event.start), end = Date.parse(event.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (!(start - leadMs <= t && t < end)) continue;
    const distance = Math.abs(start - t);
    if (!best || distance < best.distance) best = { event, distance };
  }
  if (!best) return null;
  const { event } = best;
  return {
    title: cleanTitle(event.title),
    start: new Date(Date.parse(event.start)).toISOString(),
    end: new Date(Date.parse(event.end)).toISOString(),
    attendees: cleanAttendees(event.attendees),
    seriesId: event.seriesId ? event.seriesId.slice(0, 500) : null,
  };
}

/** One line, at most 200 characters: usable as a recording title. */
export function cleanTitle(value: string): string {
  return [...value].map(c => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('')
    .replace(/\s+/g, ' ').trim().slice(0, 200).trim();
}

/** Display names only: anything that looks like an e-mail address is
 *  dropped, duplicates are removed. */
export function cleanAttendees(names: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = cleanTitle(raw);
    if (!name || name.includes('@')) continue;
    const key = name.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 200) break;
  }
  return out;
}

/** A failure reason safe to log: never helper output, which can hold titles. */
function reasonOf(error: unknown): string {
  const e = error as { code?: unknown; killed?: boolean; message?: string; stdout?: string };
  if (e?.killed) return 'timeout';
  const helperError = (lastJsonLine(e?.stdout ?? '') as { error?: unknown } | null)?.error;
  if (typeof helperError === 'string' && /^[a-z-]{1,40}$/.test(helperError)) return helperError;
  if (typeof e?.code === 'string' && /^[A-Z_]{1,40}$/.test(e.code)) return e.code;
  if (typeof e?.code === 'number') return `exit-${e.code}`;
  if (e?.message === 'malformed-events') return 'malformed-events';
  return 'failed';
}
