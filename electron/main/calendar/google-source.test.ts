import { describe, expect, it, vi } from 'vitest';
import {
  attendeeNames, fetchGoogleEvents, GOOGLE_EVENTS_ENDPOINT, googleCalendarInfo, mapGoogleEvent, nameFromEmail,
  type GoogleCalendarAuth,
} from './google-source.js';
import { GOOGLE_CALENDAR_SCOPE } from '../google/oauth.js';

const item = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  status: 'confirmed', eventType: 'default', summary: 'Design review', recurringEventId: undefined,
  start: { dateTime: '2026-11-23T15:00:00Z' }, end: { dateTime: '2026-11-23T15:30:00Z' }, ...over,
});

function fakeAuth(over: Partial<GoogleCalendarAuth> = {}): GoogleCalendarAuth & { tokens: string[] } {
  const tokens = ['AT1', 'AT2', 'AT3'];
  let current = 0;
  return {
    tokens,
    hasCredentials: () => true,
    isSignedIn: () => true,
    getConnectedEmail: () => 'me@example.com',
    hasScope: () => true,
    noteScopeMissing: vi.fn(),
    getAccessToken: vi.fn(async () => tokens[current]!),
    invalidateAccessToken: vi.fn(() => { current++; }),
    ...over,
  };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

const FROM = new Date('2026-11-23T15:10:00.000Z');
const TO = new Date('2026-11-23T15:15:00.000Z');

describe('mapGoogleEvent', () => {
  it('maps a timed event to the helper shape', () => {
    expect(mapGoogleEvent(item({ recurringEventId: 'series-1' }))).toEqual({
      title: 'Design review', start: '2026-11-23T15:00:00Z', end: '2026-11-23T15:30:00Z',
      attendees: [], seriesId: 'series-1', allDay: false, declined: false,
    });
    expect(mapGoogleEvent(item({ summary: undefined }))?.title).toBe('');
    expect(mapGoogleEvent(item())?.seriesId).toBeNull();
  });
  it('skips cancelled events and non-meeting event types', () => {
    expect(mapGoogleEvent(item({ status: 'cancelled' }))).toBeNull();
    for (const eventType of ['workingLocation', 'outOfOffice', 'focusTime', 'birthday'])
      expect(mapGoogleEvent(item({ eventType }))).toBeNull();
    expect(mapGoogleEvent(item({ eventType: 'fromGmail' }))).not.toBeNull();
    expect(mapGoogleEvent(item({ status: 'tentative' }))).not.toBeNull();
  });
  it('marks date-only events all-day', () => {
    expect(mapGoogleEvent(item({ start: { date: '2026-11-23' }, end: { date: '2026-11-24' } })))
      .toMatchObject({ allDay: true, start: '2026-11-23', end: '2026-11-24' });
  });
  it('skips items without usable times and junk', () => {
    expect(mapGoogleEvent(item({ start: {} }))).toBeNull();
    expect(mapGoogleEvent(item({ end: undefined }))).toBeNull();
    expect(mapGoogleEvent(null)).toBeNull();
    expect(mapGoogleEvent('event')).toBeNull();
  });
  it('is declined when the self attendee declined', () => {
    expect(mapGoogleEvent(item({ attendees: [{ email: 'me@example.com', self: true, responseStatus: 'declined' }] }))?.declined).toBe(true);
    expect(mapGoogleEvent(item({ attendees: [{ email: 'me@example.com', self: true, responseStatus: 'accepted' },
      { email: 'bo@example.com', responseStatus: 'declined' }] }))?.declined).toBe(false);
  });
});

describe('attendeeNames', () => {
  it('keeps display names, includes the signed-in user, skips rooms and people who declined', () => {
    expect(attendeeNames([
      { email: 'ada@example.com', displayName: 'Ada Lovelace', responseStatus: 'accepted' },
      { email: 'me@example.com', displayName: 'Dan Example', self: true, responseStatus: 'accepted' },
      { email: 'room-4@resource.calendar.google.com', displayName: 'Room 4', resource: true },
      { email: 'alan@example.com', displayName: 'Alan Turing', responseStatus: 'declined' },
      { email: 'grace.hopper@example.com', responseStatus: 'needsAction' },
      { email: 'xyz123@example.com' },
      { email: 'ada@example.com', displayName: 'Ada Lovelace' },
    ])).toEqual(['Ada Lovelace', 'Dan Example', 'Grace Hopper']);
  });
  it('never returns an address, even as a display name', () => {
    const names = attendeeNames([{ email: 'ops@example.com', displayName: 'ops@example.com' },
      { email: 'mary_jane.watson@example.com', displayName: 'mary_jane.watson@example.com' }]);
    expect(names).toEqual(['Mary Jane Watson']);
    expect(JSON.stringify(names)).not.toContain('@');
  });
});

describe('nameFromEmail', () => {
  it.each([
    ['ada.lovelace@example.com', 'Ada Lovelace'],
    ['ALAN_TURING@example.com', 'Alan Turing'],
    ['grace-hopper+calendar@example.com', 'Grace Hopper'],
    ['mary.j.watson@example.com', 'Mary J Watson'],
  ])('derives %s → %s', (email, name) => {
    expect(nameFromEmail(email)).toBe(name);
  });
  it.each([
    'ada@example.com', 'a.lovelace@example.com', 'ada.l@example.com', 'ada2.lovelace@example.com', 'ada..lovelace@example.com',
    'no-reply@example.com', 'team.calendar@example.com', 'sales-team@example.com', 'first.last@group.calendar.google.com',
    'a.b.c.d.e@example.com', 'not-an-address', '@example.com', '', 42, null,
  ])('gives null for %s', (email) => {
    expect(nameFromEmail(email)).toBeNull();
  });
});

describe('googleCalendarInfo', () => {
  it('reads the connection without any request', () => {
    const auth = fakeAuth();
    expect(googleCalendarInfo(auth)).toEqual({ hasCredentials: true, signedIn: true, email: 'me@example.com', calendarGranted: true });
    expect(auth.getAccessToken).not.toHaveBeenCalled();
    expect(googleCalendarInfo(fakeAuth({ hasScope: () => null })).calendarGranted).toBe(false);
    expect(googleCalendarInfo(fakeAuth({ isSignedIn: () => false })))
      .toEqual({ hasCredentials: true, signedIn: false, email: null, calendarGranted: false });
    expect(googleCalendarInfo(undefined).hasCredentials).toBe(false);
  });
});

describe('fetchGoogleEvents', () => {
  it('asks for the primary calendar over the window, expanded, with the bearer token', async () => {
    const fetchImpl = vi.fn(async () => json(200, { items: [item(), item({ status: 'cancelled' })] }));
    const events = await fetchGoogleEvents(fakeAuth(), { from: FROM, to: TO, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(events).toHaveLength(1);
    const [url, init] = fetchImpl.mock.calls[0]! as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe(GOOGLE_EVENTS_ENDPOINT);
    expect(Object.fromEntries(u.searchParams)).toEqual({
      timeMin: FROM.toISOString(), timeMax: TO.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '50',
    });
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer AT1');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('retries once with a refreshed token after a 401', async () => {
    const auth = fakeAuth();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json(401, { error: { code: 401 } }))
      .mockResolvedValueOnce(json(200, { items: [item()] }));
    expect(await fetchGoogleEvents(auth, { from: FROM, to: TO, fetchImpl })).toHaveLength(1);
    expect(auth.invalidateAccessToken).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls.map(([, init]) => (init as RequestInit & { headers: Record<string, string> }).headers.authorization))
      .toEqual(['Bearer AT1', 'Bearer AT2']);
  });

  it('gives up after a second 401', async () => {
    const fetchImpl = vi.fn(async () => json(401, {}));
    await expect(fetchGoogleEvents(fakeAuth(), { from: FROM, to: TO, fetchImpl: fetchImpl as unknown as typeof fetch }))
      .rejects.toMatchObject({ reason: 'unauthorized' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('treats a 403 for a missing scope as not granted and forgets the grant', async () => {
    for (const response of [
      json(403, { error: { code: 403, errors: [{ reason: 'insufficientPermissions' }] } }),
      json(403, { error: { code: 403, details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } }),
      json(403, {}, { 'www-authenticate': 'Bearer error="insufficient_scope"' }),
    ]) {
      const auth = fakeAuth();
      await expect(fetchGoogleEvents(auth, { from: FROM, to: TO, fetchImpl: (async () => response) as unknown as typeof fetch }))
        .rejects.toMatchObject({ reason: 'insufficient-scope' });
      expect(auth.noteScopeMissing).toHaveBeenCalledWith(GOOGLE_CALENDAR_SCOPE);
    }
  });

  it('names other 403s without treating them as a missing grant', async () => {
    const auth = fakeAuth();
    await expect(fetchGoogleEvents(auth, { from: FROM, to: TO,
      fetchImpl: (async () => json(403, { error: { errors: [{ reason: 'accessNotConfigured', message: 'Enable it for project 123' }] } })) as unknown as typeof fetch }))
      .rejects.toMatchObject({ reason: 'api-not-enabled' });
    expect(auth.noteScopeMissing).not.toHaveBeenCalled();
  });

  it('reports a network failure with a safe reason, never the error text', async () => {
    const error = await fetchGoogleEvents(fakeAuth(), { from: FROM, to: TO,
      fetchImpl: (async () => { throw new Error('getaddrinfo ENOTFOUND for ada.lovelace@example.com'); }) as unknown as typeof fetch })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ reason: 'network' });
    expect(String(error)).not.toContain('@');
  });

  it('times out a request that never answers', async () => {
    const fetchImpl = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    await expect(fetchGoogleEvents(fakeAuth(), { from: FROM, to: TO, fetchImpl: fetchImpl as unknown as typeof fetch, timeoutMs: 20 }))
      .rejects.toMatchObject({ reason: 'timeout' });
  });

  it('times out a token refresh that never answers', async () => {
    const fetchImpl = vi.fn();
    const auth = fakeAuth({ getAccessToken: () => new Promise<string>(() => {}) });
    await expect(fetchGoogleEvents(auth, { from: FROM, to: TO, fetchImpl, timeoutMs: 20 })).rejects.toMatchObject({ reason: 'timeout' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reports a failed token as signed-out or token-failed', async () => {
    const failing = (signedIn: boolean) => fakeAuth({ isSignedIn: () => signedIn, getAccessToken: async () => { throw new Error('secret text'); } });
    await expect(fetchGoogleEvents(failing(false), { from: FROM, to: TO, fetchImpl: vi.fn() })).rejects.toMatchObject({ reason: 'signed-out' });
    await expect(fetchGoogleEvents(failing(true), { from: FROM, to: TO, fetchImpl: vi.fn() })).rejects.toMatchObject({ reason: 'token-failed' });
  });

  it('rejects a malformed body and other HTTP errors', async () => {
    await expect(fetchGoogleEvents(fakeAuth(), { from: FROM, to: TO, fetchImpl: (async () => json(200, { nope: 1 })) as unknown as typeof fetch }))
      .rejects.toMatchObject({ reason: 'malformed-events' });
    await expect(fetchGoogleEvents(fakeAuth(), { from: FROM, to: TO, fetchImpl: (async () => json(503, {})) as unknown as typeof fetch }))
      .rejects.toMatchObject({ reason: 'http-503' });
  });
});
