// electron/main/calendar/google-source.ts
//
// Google Calendar as a source for calendar-aware recording. Reads the
// primary calendar directly over the Google Calendar API with the app's own
// Google sign-in (read-only scope, requested on its own). Asks only for the
// events around the moment a recording starts or is checked; nothing is
// written. Events are mapped to the same shape the macOS helper prints, so
// pickEventAt and everything after it is shared. E-mail addresses never
// leave this module: attendees become display names, or a name derived from
// a `first.last` address, or nothing.
import { GOOGLE_CALENDAR_SCOPE, type FetchImpl } from '../google/oauth.js';
import type { HelperCalendarEvent } from './service.js';

export const GOOGLE_EVENTS_ENDPOINT = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
/** Bounds a whole lookup (token refresh, a 401 retry and the request). */
export const GOOGLE_EVENTS_TIMEOUT_MS = 5_000;

/** The part of GoogleAuth the calendar needs. */
export interface GoogleCalendarAuth {
  hasCredentials(): boolean;
  isSignedIn(): boolean;
  getConnectedEmail(): string | null;
  hasScope(scope: string): boolean | null;
  noteScopeMissing(scope: string): void;
  getAccessToken(): Promise<string>;
  invalidateAccessToken(): void;
}

/** Google connection as the Settings card shows it. Computed without any
 *  network request. */
export interface GoogleCalendarInfo {
  hasCredentials: boolean;
  signedIn: boolean;
  email: string | null;
  /** The calendar scope is known to be granted. A sign-in from before the
   *  granted scopes were recorded never asked for it, so unknown = false. */
  calendarGranted: boolean;
}

export function googleCalendarInfo(auth: GoogleCalendarAuth | undefined): GoogleCalendarInfo {
  if (!auth) return { hasCredentials: false, signedIn: false, email: null, calendarGranted: false };
  const signedIn = auth.isSignedIn();
  return {
    hasCredentials: auth.hasCredentials(),
    signedIn,
    email: signedIn ? auth.getConnectedEmail() : null,
    calendarGranted: signedIn && auth.hasScope(GOOGLE_CALENDAR_SCOPE) === true,
  };
}

/** A failure with a reason that is safe to log (never a title, name,
 *  address, token or response text). */
export class GoogleCalendarError extends Error {
  constructor(readonly reason: string) {
    super(`google-calendar: ${reason}`);
    this.name = 'GoogleCalendarError';
  }
}

/** Events overlapping [from, to) on the primary calendar, recurring events
 *  expanded. One retry after a 401 with a refreshed token; a 403 for a
 *  missing scope forgets the calendar grant. Throws GoogleCalendarError. */
export async function fetchGoogleEvents(auth: GoogleCalendarAuth, opts: {
  from: Date;
  to: Date;
  fetchImpl?: FetchImpl;
  timeoutMs?: number;
}): Promise<HelperCalendarEvent[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? GOOGLE_EVENTS_TIMEOUT_MS);
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new GoogleCalendarError('timeout')), { once: true });
  });
  aborted.catch(() => {});
  const url = new URL(GOOGLE_EVENTS_ENDPOINT);
  url.searchParams.set('timeMin', opts.from.toISOString());
  url.searchParams.set('timeMax', opts.to.toISOString());
  url.searchParams.set('singleEvents', 'true');
  url.searchParams.set('orderBy', 'startTime');
  url.searchParams.set('maxResults', '50');
  const request = async (): Promise<Response> => {
    let token: string;
    try { token = await Promise.race([auth.getAccessToken(), aborted]); } catch (error) {
      if (error instanceof GoogleCalendarError) throw error;
      throw new GoogleCalendarError(auth.isSignedIn() ? 'token-failed' : 'signed-out');
    }
    try {
      return await Promise.race([fetchImpl(url.toString(), {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: controller.signal,
      }), aborted]);
    } catch (error) {
      if (error instanceof GoogleCalendarError) throw error;
      throw new GoogleCalendarError(controller.signal.aborted ? 'timeout' : 'network');
    }
  };
  try {
    let resp = await request();
    if (resp.status === 401) {
      auth.invalidateAccessToken();
      resp = await request();
    }
    if (resp.status === 401) throw new GoogleCalendarError('unauthorized');
    if (resp.status === 403) {
      const body = await Promise.race([resp.json().catch(() => null), aborted]) as unknown;
      if (insufficientScope(resp, body)) {
        auth.noteScopeMissing(GOOGLE_CALENDAR_SCOPE);
        throw new GoogleCalendarError('insufficient-scope');
      }
      throw new GoogleCalendarError(forbiddenReason(body));
    }
    if (!resp.ok) throw new GoogleCalendarError(`http-${resp.status}`);
    const body = await Promise.race([resp.json(), aborted]).catch((error: unknown) => {
      if (error instanceof GoogleCalendarError) throw error;
      throw new GoogleCalendarError('malformed-events');
    }) as { items?: unknown } | null;
    if (!body || !Array.isArray(body.items)) throw new GoogleCalendarError('malformed-events');
    return body.items.flatMap((item) => {
      const event = mapGoogleEvent(item);
      return event ? [event] : [];
    });
  } finally {
    clearTimeout(timer);
  }
}

function insufficientScope(resp: Response, body: unknown): boolean {
  const header = resp.headers?.get?.('www-authenticate') ?? '';
  if (/insufficient_scope/i.test(header)) return true;
  const error = (body as { error?: { errors?: { reason?: unknown }[]; details?: { reason?: unknown }[] } } | null)?.error;
  return Boolean(error?.errors?.some(e => e?.reason === 'insufficientPermissions')
    || error?.details?.some(d => d?.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'));
}

function forbiddenReason(body: unknown): string {
  const reasons = ((body as { error?: { errors?: { reason?: unknown }[] } } | null)?.error?.errors ?? []).map(e => e?.reason);
  if (reasons.includes('accessNotConfigured')) return 'api-not-enabled';
  if (reasons.some(r => r === 'rateLimitExceeded' || r === 'userRateLimitExceeded')) return 'rate-limited';
  return 'forbidden';
}

/** Event types that are not meetings. */
const SKIPPED_EVENT_TYPES = new Set(['workingLocation', 'outOfOffice', 'focusTime', 'birthday']);

interface GoogleAttendee {
  email?: unknown;
  displayName?: unknown;
  self?: unknown;
  resource?: unknown;
  responseStatus?: unknown;
}

/** One API item as the helper would print it, or null when it is not a
 *  meeting (cancelled, a working-location/out-of-office/focus/birthday
 *  entry, or no usable times). */
export function mapGoogleEvent(raw: unknown): HelperCalendarEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as {
    status?: unknown; eventType?: unknown; summary?: unknown; recurringEventId?: unknown;
    start?: { dateTime?: unknown; date?: unknown }; end?: { dateTime?: unknown; date?: unknown };
    attendees?: unknown;
  };
  if (item.status === 'cancelled') return null;
  if (typeof item.eventType === 'string' && SKIPPED_EVENT_TYPES.has(item.eventType)) return null;
  const startTime = typeof item.start?.dateTime === 'string' ? item.start.dateTime : null;
  const startDate = typeof item.start?.date === 'string' ? item.start.date : null;
  const endTime = typeof item.end?.dateTime === 'string' ? item.end.dateTime : null;
  const endDate = typeof item.end?.date === 'string' ? item.end.date : null;
  const start = startTime ?? startDate, end = endTime ?? endDate;
  if (!start || !end) return null;
  const attendees: GoogleAttendee[] = Array.isArray(item.attendees)
    ? item.attendees.filter((a): a is GoogleAttendee => Boolean(a) && typeof a === 'object') : [];
  const me = attendees.find(a => a.self === true);
  return {
    title: typeof item.summary === 'string' ? item.summary : '',
    start,
    end,
    attendees: attendeeNames(attendees),
    seriesId: typeof item.recurringEventId === 'string' && item.recurringEventId ? item.recurringEventId : null,
    allDay: !startTime && Boolean(startDate),
    declined: me?.responseStatus === 'declined',
  };
}

/** Display names of the people invited. Rooms and other resources and
 *  people who declined are left out. The signed-in user is kept, as the
 *  macOS helper keeps the current user: their voice is in the recording
 *  too. Without a display name, a name is derived from a `first.last`
 *  address; otherwise the person is left out. Never returns an address. */
export function attendeeNames(attendees: readonly GoogleAttendee[]): string[] {
  const names: string[] = [];
  for (const a of attendees) {
    if (a.resource === true || a.responseStatus === 'declined') continue;
    const display = typeof a.displayName === 'string' ? a.displayName.trim() : '';
    const name = display && !display.includes('@') ? display : nameFromEmail(a.email);
    if (name && !name.includes('@') && !names.includes(name)) names.push(name);
  }
  return names;
}

/** Local parts that name a role or a mailbox, not a person. */
const NOT_A_PERSON = new Set([
  'no', 'noreply', 'reply', 'do', 'not', 'team', 'info', 'admin', 'support', 'calendar', 'group', 'help',
  'sales', 'notifications', 'notification', 'list', 'all', 'staff', 'office', 'room', 'conference',
  'meeting', 'meetings', 'events', 'event', 'hello', 'contact', 'mail', 'mailer', 'bot', 'service',
]);

/** "Ada Lovelace" from `ada.lovelace@example.com` (also `_`, `-`, and a
 *  `+tag` is ignored). Null unless the local part is 2 to 4 runs of letters
 *  with a separator, the first and last at least two letters long, none a
 *  mailbox word. Calendar resource and group addresses give null. */
export function nameFromEmail(email: unknown): string | null {
  if (typeof email !== 'string') return null;
  const at = email.lastIndexOf('@');
  if (at <= 0) return null;
  const domain = email.slice(at + 1).toLowerCase();
  if (domain.endsWith('calendar.google.com')) return null;
  const local = email.slice(0, at).split('+')[0]!;
  const parts = local.split(/[._-]/);
  if (parts.length < 2 || parts.length > 4) return null;
  if (!parts.every(p => /^[A-Za-z]+$/.test(p))) return null;
  if (parts[0]!.length < 2 || parts.at(-1)!.length < 2) return null;
  if (parts.some(p => NOT_A_PERSON.has(p.toLowerCase()))) return null;
  return parts.map(p => p[0]!.toUpperCase() + p.slice(1).toLowerCase()).join(' ');
}
