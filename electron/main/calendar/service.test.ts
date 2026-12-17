import { describe, expect, it, vi } from 'vitest';
import { CalendarService, calendarFromServices, cleanAttendees, pickEventAt, type CalendarRunner, type HelperCalendarEvent } from './service.js';
import type { GoogleCalendarAuth } from './google-source.js';

const NOW = new Date('2026-11-23T15:10:00.000Z');
const ev = (over: Partial<HelperCalendarEvent>): HelperCalendarEvent => ({
  title: 'Weekly sync', start: '2026-11-23T15:00:00Z', end: '2026-11-23T15:30:00Z',
  attendees: [], seriesId: null, allDay: false, declined: false, ...over,
});

function fakeRunner(responses: Record<string, string | Error>) {
  return vi.fn<CalendarRunner>(async (args) => {
    const r = responses[args[1]!];
    if (r instanceof Error) throw r;
    if (r === undefined) throw new Error(`unexpected ${args.join(' ')}`);
    return { stdout: r };
  });
}

describe('pickEventAt', () => {
  it('skips all-day events and events the user declined', () => {
    expect(pickEventAt([ev({ allDay: true, start: '2026-11-23T00:00:00Z', end: '2026-11-24T00:00:00Z' })], NOW)).toBeNull();
    expect(pickEventAt([ev({ declined: true })], NOW)).toBeNull();
    expect(pickEventAt([ev({ allDay: true, title: 'Holiday' }), ev({ title: 'Real' })], NOW)?.title).toBe('Real');
  });
  it('prefers the overlapping event whose start is closest to now', () => {
    const picked = pickEventAt([
      ev({ title: 'Long block', start: '2026-11-23T13:00:00Z', end: '2026-11-23T17:00:00Z' }),
      ev({ title: 'Standup', start: '2026-11-23T15:05:00Z', end: '2026-11-23T15:20:00Z' }),
      ev({ title: 'Earlier', start: '2026-11-23T14:30:00Z', end: '2026-11-23T15:30:00Z' }),
    ], NOW);
    expect(picked?.title).toBe('Standup');
  });
  it('counts an event that starts within the lead window, but not one that ended or is far off', () => {
    expect(pickEventAt([ev({ title: 'Soon', start: '2026-11-23T15:13:00Z', end: '2026-11-23T16:00:00Z' })], NOW)?.title).toBe('Soon');
    expect(pickEventAt([ev({ start: '2026-11-23T15:40:00Z', end: '2026-11-23T16:00:00Z' })], NOW)).toBeNull();
    expect(pickEventAt([ev({ start: '2026-11-23T14:00:00Z', end: '2026-11-23T15:10:00Z' })], NOW)).toBeNull();
  });
  it('returns null when nothing overlaps', () => {
    expect(pickEventAt([], NOW)).toBeNull();
  });
  it('keeps display names only, never an e-mail address', () => {
    const picked = pickEventAt([ev({ attendees: ['Ada Lovelace', 'grace@example.com', 'ada lovelace', ' Alan  Turing '], seriesId: 'S1' })], NOW);
    expect(picked).toEqual({ title: 'Weekly sync', start: '2026-11-23T15:00:00.000Z', end: '2026-11-23T15:30:00.000Z', attendees: ['Ada Lovelace', 'Alan Turing'], seriesId: 'S1' });
    expect(JSON.stringify(picked)).not.toContain('@');
    expect(cleanAttendees(['Bob <bob@example.com>'])).toEqual([]);
  });
});

describe('CalendarService', () => {
  it('with the setting off never invokes the runner, for status, request or lookup', async () => {
    const runner = fakeRunner({});
    const svc = new CalendarService({ helperPath: '/h', enabled: () => false, runner });
    expect(await svc.status()).toBe('off');
    expect(await svc.requestAccess()).toBe('off');
    expect(await svc.eventAt(NOW)).toBeNull();
    expect(runner).toHaveBeenCalledTimes(0);
  });
  it('does not ask for events when access is not granted', async () => {
    for (const status of ['notDetermined', 'denied', 'restricted', 'writeOnly']) {
      const runner = fakeRunner({ status: JSON.stringify({ status }) });
      const svc = new CalendarService({ helperPath: '/h', enabled: () => true, runner });
      expect(await svc.eventAt(NOW)).toBeNull();
      expect(runner.mock.calls.map(([args]) => args[1])).toEqual(['status']);
    }
  });
  it('status never asks for access', async () => {
    const runner = fakeRunner({ status: '{"status":"denied"}\n' });
    const svc = new CalendarService({ helperPath: '/h', enabled: () => true, runner });
    expect(await svc.status()).toBe('denied');
    expect(runner.mock.calls.every(([args]) => args[1] === 'status')).toBe(true);
  });
  it('looks up the event happening now with full access', async () => {
    const runner = fakeRunner({
      status: '{"status":"fullAccess"}',
      events: JSON.stringify({ events: [ev({ title: 'Design review', attendees: ['Ada', 'ada@example.com'] })] }),
    });
    const svc = new CalendarService({ helperPath: '/h', enabled: () => true, runner });
    expect(await svc.eventAt(NOW)).toMatchObject({ title: 'Design review', attendees: ['Ada'] });
    expect(runner.mock.calls[1]![0]).toEqual(['calendar', 'events', '--from', NOW.toISOString(), '--to', '2026-11-23T15:15:00.000Z']);
  });
  it('treats a failing or garbled helper as no event and never logs titles or names', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const failing = Object.assign(new Error('Command failed: Secret Board Meeting'), { code: 3, stdout: '{"error":"no-access","status":"denied"}' });
    for (const events of [failing, 'not json', JSON.stringify({ events: [ev({ title: 'Secret Board Meeting', attendees: ['Ada'] })] })]) {
      const svc = new CalendarService({ helperPath: '/h', enabled: () => true, logger,
        runner: fakeRunner({ status: '{"status":"fullAccess"}', events }) });
      await svc.eventAt(NOW);
    }
    expect(await new CalendarService({ helperPath: '/h', enabled: () => true, runner: fakeRunner({ status: new Error('ENOENT') }) }).status()).toBe('unavailable');
    const logged = JSON.stringify([...logger.info.mock.calls, ...logger.warn.mock.calls]);
    expect(logged).not.toMatch(/Secret|Board|Ada/);
    expect(logged).toContain('"attendees":1');
  });
});

describe('CalendarService with Google as the source', () => {
  function google(over: Partial<GoogleCalendarAuth> = {}): GoogleCalendarAuth {
    return {
      hasCredentials: () => true, isSignedIn: () => true, getConnectedEmail: () => 'me@example.com',
      hasScope: () => true, noteScopeMissing: vi.fn(), getAccessToken: async () => 'AT', invalidateAccessToken: vi.fn(), ...over,
    };
  }
  const googleItems = (items: unknown[]) => vi.fn(async () => new Response(JSON.stringify({ items }), { status: 200 }));

  it('never runs the helper: status, requestAccess and lookup', async () => {
    const runner = fakeRunner({});
    const fetchImpl = googleItems([{ summary: 'Design review', start: { dateTime: '2026-11-23T15:00:00Z' }, end: { dateTime: '2026-11-23T15:30:00Z' },
      attendees: [{ email: 'ada.lovelace@example.com' }, { email: 'me@example.com', displayName: 'Me Myself', self: true }] }]);
    const svc = new CalendarService({ helperPath: '/h', enabled: () => true, source: () => 'google', google: google(), runner, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await svc.status()).toBe('fullAccess');
    expect(await svc.requestAccess()).toBe('fullAccess');
    expect(await svc.lookup(NOW)).toEqual({ available: true, event: {
      title: 'Design review', start: '2026-11-23T15:00:00.000Z', end: '2026-11-23T15:30:00.000Z', attendees: ['Ada Lovelace', 'Me Myself'], seriesId: null } });
    expect(runner).toHaveBeenCalledTimes(0);
    const url = new URL(String((fetchImpl.mock.calls[0] as unknown[])[0]));
    expect(url.searchParams.get('timeMin')).toBe(NOW.toISOString());
    expect(url.searchParams.get('timeMax')).toBe('2026-11-23T15:15:00.000Z');
  });

  it('reads as not connected, without a request, when there is no client, no sign-in or no calendar grant', async () => {
    for (const auth of [google({ hasCredentials: () => false, isSignedIn: () => false }), google({ isSignedIn: () => false }),
      google({ hasScope: () => false }), google({ hasScope: () => null }), undefined]) {
      const runner = fakeRunner({});
      const fetchImpl = vi.fn();
      const svc = new CalendarService({ helperPath: '/h', enabled: () => true, source: () => 'google', google: auth, runner, fetchImpl });
      expect(await svc.status()).toBe('googleNotConnected');
      expect(await svc.requestAccess()).toBe('googleNotConnected');
      expect(await svc.lookup(NOW)).toEqual({ available: false, event: null });
      expect(runner).toHaveBeenCalledTimes(0);
      expect(fetchImpl).toHaveBeenCalledTimes(0);
    }
  });

  it('a running recording sees Google connected at its next check: the state is never cached', async () => {
    const granted = { value: false };
    const fetchImpl = googleItems([]);
    const svc = new CalendarService({ helperPath: '/h', enabled: () => true, source: () => 'google',
      google: google({ hasScope: () => granted.value }), fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await svc.lookup(NOW, { cacheStatusMs: 600_000 })).toEqual({ available: false, event: null });
    granted.value = true; // Connect Google Calendar, a minute later
    expect(await svc.lookup(NOW, { cacheStatusMs: 600_000 })).toEqual({ available: true, event: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('is off, fetching nothing, while the setting is off', async () => {
    const fetchImpl = vi.fn();
    const svc = new CalendarService({ helperPath: '/h', enabled: () => false, source: () => 'google', google: google(), fetchImpl });
    expect(await svc.status()).toBe('off');
    expect(await svc.lookup(NOW)).toEqual({ available: false, event: null });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a failed read is a readable calendar with no event; a missing scope is not readable; neither logs names', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const failing = new CalendarService({ helperPath: '/h', enabled: () => true, source: () => 'google', google: google(), logger,
      fetchImpl: (async () => { throw new Error('ada.lovelace@example.com Secret Board'); }) as unknown as typeof fetch });
    expect(await failing.lookup(NOW)).toEqual({ available: true, event: null });
    const auth = google();
    const scoped = new CalendarService({ helperPath: '/h', enabled: () => true, source: () => 'google', google: auth, logger,
      fetchImpl: (async () => new Response(JSON.stringify({ error: { errors: [{ reason: 'insufficientPermissions' }] } }), { status: 403 })) as unknown as typeof fetch });
    expect(await scoped.lookup(NOW)).toEqual({ available: false, event: null });
    expect(auth.noteScopeMissing).toHaveBeenCalled();
    const logged = JSON.stringify([...logger.info.mock.calls, ...logger.warn.mock.calls]);
    expect(logged).not.toMatch(/Secret|Board|ada|@/i);
    expect(logged).toContain('"reason":"network"');
    expect(logged).toContain('"reason":"insufficient-scope"');
  });

  it('reads the source on every call, so a switch applies at once and the cached state is not reused across sources', async () => {
    let source: 'mac' | 'google' = 'mac';
    const runner = fakeRunner({ status: '{"status":"fullAccess"}', events: JSON.stringify({ events: [ev({ title: 'Mac event' })] }) });
    const fetchImpl = googleItems([{ summary: 'Google event', start: { dateTime: '2026-11-23T15:00:00Z' }, end: { dateTime: '2026-11-23T15:30:00Z' } }]);
    const svc = new CalendarService({ helperPath: '/h', enabled: () => true, source: () => source, google: google({ hasScope: () => false }), runner, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect((await svc.lookup(NOW, { cacheStatusMs: 60_000 })).event?.title).toBe('Mac event');
    source = 'google';
    // Mac access was cached as granted; Google is not connected, so nothing is read.
    expect(await svc.lookup(NOW, { cacheStatusMs: 60_000 })).toEqual({ available: false, event: null });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runner.mock.calls.map(([args]) => args[1])).toEqual(['status', 'events']);
    expect(svc.source()).toBe('google');
  });

  it('calendarFromServices reads the source setting and passes Google auth', async () => {
    const settings = { get: (key: string) => (key === 'calendarAware' ? true : 'google') } as unknown as Parameters<typeof calendarFromServices>[0]['settings'];
    const svc = calendarFromServices({ helperPath: '/nonexistent/helper', settings, googleAuth: google({ hasScope: () => false }) });
    expect(svc.source()).toBe('google');
    expect(await svc.requestAccess()).toBe('googleNotConnected');
    expect(svc.googleInfo()).toEqual({ hasCredentials: true, signedIn: true, email: 'me@example.com', calendarGranted: false });
  });
});

describe('CalendarService.check (Settings "Check calendar now")', () => {
  const googleAuth = (over: Partial<GoogleCalendarAuth> = {}): GoogleCalendarAuth => ({
    hasCredentials: () => true, isSignedIn: () => true, getConnectedEmail: () => 'me@example.com',
    hasScope: () => true, noteScopeMissing: vi.fn(), getAccessToken: async () => 'AT', invalidateAccessToken: vi.fn(), ...over,
  });

  it('reports the event a recording would take now and the next one, over the next 24 hours', async () => {
    const runner = fakeRunner({
      status: '{"status":"fullAccess"}',
      events: JSON.stringify({ events: [
        ev({ title: 'Holiday', allDay: true, start: '2026-11-23T00:00:00Z', end: '2026-11-24T00:00:00Z' }),
        ev({ title: 'Weekly sync', attendees: ['Ada', 'ada@example.com'] }),
        ev({ title: 'Declined thing', declined: true, start: '2026-11-23T15:45:00Z', end: '2026-11-23T16:00:00Z' }),
        ev({ title: 'Planning', start: '2026-11-23T17:00:00Z', end: '2026-11-23T18:00:00Z', attendees: ['Grace'] }),
        ev({ title: 'Later', start: '2026-11-23T19:00:00Z', end: '2026-11-23T19:30:00Z' }),
      ] }),
    });
    const svc = new CalendarService({ helperPath: '/h', enabled: () => true, runner });
    const result=await svc.check(NOW);
    expect(result.ok && result.upcoming?.map(e=>e.title)).toEqual(['Weekly sync','Planning','Later']);
    expect(result).toEqual({ ok: true, source: 'mac', upcoming:expect.any(Array),
      now: { title: 'Weekly sync', start: '2026-11-23T15:00:00.000Z', end: '2026-11-23T15:30:00.000Z', attendees: ['Ada'] },
      next: { title: 'Planning', start: '2026-11-23T17:00:00.000Z', end: '2026-11-23T18:00:00.000Z', attendees: ['Grace'] } });
    expect(runner.mock.calls[1]![0]).toEqual(['calendar', 'events', '--from', NOW.toISOString(), '--to', '2026-11-24T15:10:00.000Z']);
  });

  it('an event starting within the lead time is "now", not also "next"', async () => {
    const runner = fakeRunner({ status: '{"status":"fullAccess"}', events: JSON.stringify({ events: [
      ev({ title: 'Soon', start: '2026-11-23T15:13:00Z', end: '2026-11-23T16:00:00Z' }),
    ] }) });
    const result = await new CalendarService({ helperPath: '/h', enabled: () => true, runner }).check(NOW);
    expect(result).toMatchObject({ ok: true, now: { title: 'Soon' }, next: null });
  });

  it('says why the calendar could not be read, without reading it', async () => {
    const off = new CalendarService({ helperPath: '/h', enabled: () => false, runner: fakeRunner({}) });
    expect(await off.check(NOW)).toEqual({ ok: false, source: 'mac', state: 'off', reason: 'off' });
    const denied = fakeRunner({ status: '{"status":"denied"}' });
    expect(await new CalendarService({ helperPath: '/h', enabled: () => true, runner: denied }).check(NOW))
      .toEqual({ ok: false, source: 'mac', state: 'denied', reason: 'no-access' });
    expect(denied.mock.calls.map(([args]) => args[1])).toEqual(['status']);
    const fetchImpl = vi.fn();
    const noGrant = new CalendarService({ helperPath: '/h', enabled: () => true, source: () => 'google', google: googleAuth({ hasScope: () => false }), fetchImpl });
    expect(await noGrant.check(NOW)).toEqual({ ok: false, source: 'google', state: 'googleNotConnected', reason: 'no-access' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reads Google over the same window and reports a failed read with a safe reason, never logging titles or names', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ items: [
      { summary: 'Secret Board', start: { dateTime: '2026-11-23T15:00:00Z' }, end: { dateTime: '2026-11-23T15:30:00Z' }, attendees: [{ email: 'ada.lovelace@example.com' }] },
    ] }), { status: 200 }));
    const svc = new CalendarService({ helperPath: '/h', enabled: () => true, source: () => 'google', google: googleAuth(), logger,
      fetchImpl: fetchImpl as unknown as typeof fetch, runner: fakeRunner({}) });
    expect(await svc.check(NOW)).toMatchObject({ ok: true, source: 'google', now: { title: 'Secret Board', attendees: ['Ada Lovelace'] }, next: null });
    const url = new URL(String((fetchImpl.mock.calls[0] as unknown[])[0]));
    expect(url.searchParams.get('timeMax')).toBe('2026-11-24T15:10:00.000Z');

    const disabled = new CalendarService({ helperPath: '/h', enabled: () => true, source: () => 'google', google: googleAuth(), logger,
      fetchImpl: (async () => new Response(JSON.stringify({ error: { errors: [{ reason: 'accessNotConfigured' }] } }), { status: 403 })) as unknown as typeof fetch });
    expect(await disabled.check(NOW)).toEqual({ ok: false, source: 'google', state: 'fullAccess', reason: 'api-not-enabled' });
    const logged = JSON.stringify([...logger.info.mock.calls, ...logger.warn.mock.calls]);
    expect(logged).not.toMatch(/Secret|Board|ada|@/i);
    expect(logged).toContain('"reason":"api-not-enabled"');
  });
});
