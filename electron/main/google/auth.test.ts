import { describe, it, expect, vi } from 'vitest';
import { GoogleAuth, SIGN_IN_BUSY_MESSAGE, type GoogleAuthDeps } from './auth.js';
import { GOOGLE_TOKEN_ENDPOINT, GOOGLE_USERINFO_ENDPOINT } from './oauth.js';

/** A fetch that routes by URL to scripted JSON responses. */
function routedFetch(routes: Record<string, { status: number; body: unknown }>): typeof fetch {
  return vi.fn(async (url: string | URL) => {
    const key = String(url);
    const r = routes[key];
    if (!r) throw new Error(`unexpected fetch: ${key}`);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  }) as unknown as typeof fetch;
}

function makeDeps(over: Partial<GoogleAuthDeps> = {}): GoogleAuthDeps & {
  store: { refresh: string | null; email: string | null };
} {
  const store = { refresh: null as string | null, email: null as string | null };
  const deps: GoogleAuthDeps = {
    getCredentials: () => ({ clientId: 'cid', clientSecret: 'sec' }),
    getRefreshToken: () => store.refresh,
    setRefreshToken: (t) => { store.refresh = t; },
    getAccountEmail: () => store.email,
    setAccountEmail: (e) => { store.email = e; },
    openExternal: async () => {},
    ...over,
  };
  return Object.assign(deps, { store });
}

describe('GoogleAuth.completeAuthorization', () => {
  it('exchanges the code, stores the refresh token, and records the email', async () => {
    const deps = makeDeps({
      fetchImpl: routedFetch({
        [GOOGLE_TOKEN_ENDPOINT]: { status: 200, body: { access_token: 'AT', refresh_token: 'RT', expires_in: 3600 } },
        [GOOGLE_USERINFO_ENDPOINT]: { status: 200, body: { email: 'me@example.com' } },
      }),
    });
    const auth = new GoogleAuth(deps);
    const out = await auth.completeAuthorization('CODE', 'verifier', 'http://127.0.0.1:5000');
    expect(out.email).toBe('me@example.com');
    expect(deps.store.refresh).toBe('RT');
    expect(deps.store.email).toBe('me@example.com');
    expect(auth.isSignedIn()).toBe(true);
    // Access token is cached — getAccessToken shouldn't need to refresh.
    expect(await auth.getAccessToken()).toBe('AT');
  });
});

describe('GoogleAuth.getAccessToken', () => {
  it.each([
    { status: 503, body: { error: 'temporarily_unavailable' } },
    { status: 429, body: { error: 'rate_limit_exceeded' } },
    { status: 400, body: { error: 'invalid_client', error_description: 'invalid_grant mentioned in text' } },
    { status: 503, body: { error: 'invalid_grant' } },
    { status: 200, body: {} },
  ])('keeps the session on non-definitive refresh failures: $status $body', async ({ status, body }) => {
    const deps = makeDeps({ fetchImpl: routedFetch({ [GOOGLE_TOKEN_ENDPOINT]: { status, body } }) });
    deps.store.refresh = 'RT'; deps.store.email = 'me@example.com';
    const auth = new GoogleAuth(deps);
    await expect(auth.getAccessToken()).rejects.toThrow(/kept your session/);
    expect(deps.store).toEqual({ refresh: 'RT', email: 'me@example.com' });
    expect(auth.isSignedIn()).toBe(true);
  });

  it('keeps the session after a network error and recovers on retry without leaking error text', async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error('invalid_grant in proxy URL?secret=SYNTHETIC_TOKEN'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'FRESH', expires_in: 3600 })));
    const deps = makeDeps({ fetchImpl: fetcher as typeof fetch });
    deps.store.refresh = 'RT'; deps.store.email = 'me@example.com';
    const auth = new GoogleAuth(deps);
    const error = await auth.getAccessToken().catch((e: unknown) => e);
    expect(String(error)).toContain('kept your session');
    expect(String(error)).not.toContain('SYNTHETIC_TOKEN');
    expect(auth.isSignedIn()).toBe(true);
    expect(await auth.getAccessToken()).toBe('FRESH');
    expect(deps.store).toEqual({ refresh: 'RT', email: 'me@example.com' });
  });

  it('refreshes using the stored refresh token when there is no cached token', async () => {
    const deps = makeDeps({
      getRefreshToken: () => 'RT',
      fetchImpl: routedFetch({
        [GOOGLE_TOKEN_ENDPOINT]: { status: 200, body: { access_token: 'FRESH', expires_in: 3600 } },
      }),
    });
    const auth = new GoogleAuth(deps);
    expect(await auth.getAccessToken()).toBe('FRESH');
  });

  it('throws when not signed in', async () => {
    const auth = new GoogleAuth(makeDeps({ getRefreshToken: () => null }));
    await expect(auth.getAccessToken()).rejects.toThrow(/Not signed in/);
  });

  it('clears the session and asks to reconnect when the refresh token is revoked', async () => {
    const deps = makeDeps({
      fetchImpl: routedFetch({
        [GOOGLE_TOKEN_ENDPOINT]: { status: 400, body: { error: 'invalid_grant' } },
      }),
    });
    deps.store.refresh = 'RT'; // default getRefreshToken reads store.refresh
    const auth = new GoogleAuth(deps);
    await expect(auth.getAccessToken()).rejects.toThrow(/reconnect/i);
    expect(deps.store.refresh).toBeNull(); // session cleared
    expect(auth.isSignedIn()).toBe(false);
  });
});

describe('GoogleAuth.signOut', () => {
  it('clears stored tokens + email', () => {
    const deps = makeDeps();
    deps.store.refresh = 'RT'; deps.store.email = 'me@x.com';
    const auth = new GoogleAuth(deps);
    auth.signOut();
    expect(deps.store.refresh).toBeNull();
    expect(deps.store.email).toBeNull();
    expect(auth.isSignedIn()).toBe(false);
  });
});

describe('GoogleAuth.startSignIn', () => {
  it('refuses when no credentials are configured', async () => {
    const auth = new GoogleAuth(makeDeps({ getCredentials: () => null }));
    await expect(auth.startSignIn()).rejects.toThrow(/Client ID/i);
  });
});

describe('granted scopes', () => {
  const TASKS = 'https://www.googleapis.com/auth/tasks';
  const DRIVE = 'https://www.googleapis.com/auth/drive.file';
  const CAL = 'https://www.googleapis.com/auth/calendar.events.readonly';
  function scoped(tokenBody: Record<string, unknown>) {
    const granted = { scopes: null as string[] | null };
    const deps = makeDeps({
      getGrantedScopes: () => granted.scopes,
      setGrantedScopes: (s) => { granted.scopes = s; },
      fetchImpl: routedFetch({
        [GOOGLE_TOKEN_ENDPOINT]: { status: 200, body: tokenBody },
        [GOOGLE_USERINFO_ENDPOINT]: { status: 200, body: { email: 'me@example.com' } },
      }),
    });
    return { deps, granted, auth: new GoogleAuth(deps) };
  }

  it('stores the scopes Google granted on code exchange', async () => {
    const { auth, granted } = scoped({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600, scope: `openid email ${TASKS} ${DRIVE} ${CAL}` });
    await auth.completeAuthorization('CODE', 'v', 'http://127.0.0.1:1');
    expect(granted.scopes).toEqual(['openid', 'email', TASKS, DRIVE, CAL]);
    expect(auth.hasScope(CAL)).toBe(true);
    expect(auth.scopeKnownMissing(TASKS)).toBe(false);
  });

  it('records a granular untick: the calendar box left clear is not granted', async () => {
    const { auth, granted } = scoped({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600, scope: `openid email ${TASKS} ${DRIVE}` });
    await auth.completeAuthorization('CODE', 'v', 'http://127.0.0.1:1');
    expect(granted.scopes).not.toContain(CAL);
    expect(auth.hasScope(CAL)).toBe(false);
    expect(auth.scopeKnownMissing(CAL)).toBe(true);
  });

  it('a calendar-only connect records that Tasks and Drive are missing', async () => {
    const { auth } = scoped({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600, scope: `openid email ${CAL}` });
    await auth.completeAuthorization('CODE', 'v', 'http://127.0.0.1:1');
    expect(auth.scopeKnownMissing(TASKS)).toBe(true);
    expect(auth.scopeKnownMissing(DRIVE)).toBe(true);
  });

  it('updates the scopes on refresh when the response carries them, and keeps them when it does not', async () => {
    const withScope = scoped({ access_token: 'FRESH', expires_in: 3600, scope: `openid ${CAL}` });
    withScope.deps.store.refresh = 'RT'; withScope.granted.scopes = ['openid'];
    await withScope.auth.getAccessToken();
    expect(withScope.granted.scopes).toEqual(['openid', CAL]);
    const without = scoped({ access_token: 'FRESH', expires_in: 3600 });
    without.deps.store.refresh = 'RT'; without.granted.scopes = ['openid', TASKS];
    await without.auth.getAccessToken();
    expect(without.granted.scopes).toEqual(['openid', TASKS]);
  });

  it('unknown scopes (a sign-in from before they were recorded) read as null, and as false when signed out', () => {
    const { auth, deps } = scoped({});
    expect(auth.hasScope(CAL)).toBe(false);
    deps.store.refresh = 'RT';
    expect(auth.hasScope(CAL)).toBeNull();
    expect(auth.scopeKnownMissing(TASKS)).toBe(false);
  });

  it('forgets a scope Google refused, and signOut clears the list', () => {
    const { auth, deps, granted } = scoped({});
    deps.store.refresh = 'RT'; granted.scopes = ['openid', CAL];
    auth.noteScopeMissing(CAL);
    expect(granted.scopes).toEqual(['openid']);
    auth.signOut();
    expect(granted.scopes).toBeNull();
  });

  it('invalidateAccessToken forces the next call to refresh', async () => {
    let n = 0;
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ access_token: `T${++n}`, expires_in: 3600 })));
    const deps = makeDeps({ fetchImpl: fetchImpl as unknown as typeof fetch });
    deps.store.refresh = 'RT';
    const auth = new GoogleAuth(deps);
    expect(await auth.getAccessToken()).toBe('T1');
    expect(await auth.getAccessToken()).toBe('T1');
    auth.invalidateAccessToken();
    expect(await auth.getAccessToken()).toBe('T2');
  });

  it('startSignIn sends the requested scopes to the consent screen', async () => {
    const opened: string[] = [];
    const fakeServer = {
      listen: (_p: number, _h: string, cb: () => void) => cb(),
      address: () => ({ port: 4321 }),
      close: () => {},
    };
    const auth = new GoogleAuth(makeDeps({
      openExternal: async (url) => { opened.push(url); },
      createServer: (() => fakeServer) as unknown as GoogleAuthDeps['createServer'],
      signInTimeoutMs: 10,
    }));
    await expect(auth.startSignIn(['openid', 'email', CAL])).rejects.toThrow(/timed out/);
    const q = new URL(opened[0]!).searchParams;
    expect(q.get('scope')).toBe(`openid email ${CAL}`);
    expect(q.get('include_granted_scopes')).toBe('true');
    await expect(auth.startSignIn()).rejects.toThrow(/timed out/);
    expect(new URL(opened[1]!).searchParams.get('scope')).toBe(`${TASKS} ${DRIVE} openid email`);
    expect(new URL(opened[1]!).searchParams.get('login_hint')).toBeNull();
  });

  it('a token response without `scope` keeps the known list and adds what was asked for', async () => {
    // First sign-in: the requested scopes stand in.
    const first = scoped({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600 });
    await first.auth.completeAuthorization('CODE', 'v', 'http://127.0.0.1:1', ['openid', 'email', CAL]);
    expect(first.granted.scopes).toEqual(['openid', 'email', CAL]);
    expect(first.auth.hasScope(CAL)).toBe(true);
    // Already signed in with a known list: merged, never replaced by null.
    const known = scoped({ access_token: 'AT', refresh_token: 'RT2', expires_in: 3600 });
    known.deps.store.refresh = 'RT'; known.deps.store.email = 'me@example.com';
    known.granted.scopes = ['openid', 'email', TASKS, DRIVE];
    await known.auth.completeAuthorization('CODE', 'v', 'http://127.0.0.1:1', ['openid', 'email', CAL]);
    expect(known.granted.scopes).toEqual(['openid', 'email', TASKS, DRIVE, CAL]);
    // A legacy sign-in (unknown list) asked for GOOGLE_SCOPES.
    const legacy = scoped({ access_token: 'AT', expires_in: 3600 });
    legacy.deps.store.refresh = 'RT'; legacy.deps.store.email = 'me@example.com';
    await legacy.auth.completeAuthorization('CODE', 'v', 'http://127.0.0.1:1', ['openid', 'email', CAL]);
    expect(legacy.granted.scopes).toEqual([TASKS, DRIVE, 'openid', 'email', CAL]);
    expect(legacy.auth.scopeKnownMissing(TASKS)).toBe(false);
  });
});

describe('sign-in in flight', () => {
  function pendingAuth(over: Partial<GoogleAuthDeps> = {}) {
    const opened: string[] = [];
    const fakeServer = { listen: (_p: number, _h: string, cb: () => void) => cb(), address: () => ({ port: 4321 }), close: () => {} };
    const deps = makeDeps({
      openExternal: async (url) => { opened.push(url); },
      createServer: (() => fakeServer) as unknown as GoogleAuthDeps['createServer'],
      signInTimeoutMs: 30,
      ...over,
    });
    return { auth: new GoogleAuth(deps), opened, deps };
  }

  it('joins a sign-in that asked for the same scopes, in any order', async () => {
    const { auth, opened } = pendingAuth();
    const a = auth.startSignIn(['openid', 'email', 'x']);
    const b = auth.startSignIn(['x', 'email', 'openid']);
    await expect(a).rejects.toThrow(/timed out/);
    await expect(b).rejects.toThrow(/timed out/);
    expect(opened).toHaveLength(1);
  });

  it('refuses a sign-in for other scopes while one is open, with a clear message', async () => {
    const { auth, opened } = pendingAuth();
    const integrations = auth.startSignIn();
    await expect(auth.startSignIn(['openid', 'email', 'https://www.googleapis.com/auth/calendar.events.readonly']))
      .rejects.toThrow(SIGN_IN_BUSY_MESSAGE);
    expect(SIGN_IN_BUSY_MESSAGE).toBe('A Google sign-in is already open in your browser. Finish or close it, then try again.');
    await expect(integrations).rejects.toThrow(/timed out/);
    expect(opened).toHaveLength(1);
    // Once it has ended, a new one may start.
    await expect(auth.startSignIn(['openid'])).rejects.toThrow(/timed out/);
    expect(opened).toHaveLength(2);
  });

  it('pre-selects the connected account on the consent screen', async () => {
    const { auth, opened, deps } = pendingAuth();
    (deps as ReturnType<typeof makeDeps>).store.refresh = 'RT';
    (deps as ReturnType<typeof makeDeps>).store.email = 'me@example.com';
    await expect(auth.startSignIn()).rejects.toThrow(/timed out/);
    expect(new URL(opened[0]!).searchParams.get('login_hint')).toBe('me@example.com');
  });
});

describe('account switch', () => {
  function exchange(email: string | null) {
    const log = vi.fn();
    const granted = { scopes: ['openid', 'email', 'https://www.googleapis.com/auth/tasks'] as string[] | null };
    const deps = makeDeps({
      log,
      getGrantedScopes: () => granted.scopes,
      setGrantedScopes: (s) => { granted.scopes = s; },
      fetchImpl: routedFetch({
        [GOOGLE_TOKEN_ENDPOINT]: { status: 200, body: { access_token: 'NEW_AT', refresh_token: 'NEW_RT', expires_in: 3600, scope: 'openid email' } },
        [GOOGLE_USERINFO_ENDPOINT]: email ? { status: 200, body: { email } } : { status: 500, body: {} },
      }),
    });
    return { deps, granted, log, auth: new GoogleAuth(deps) };
  }

  it('refuses a different account and stores nothing', async () => {
    const { auth, deps, granted, log } = exchange('other@example.com');
    deps.store.refresh = 'RT'; deps.store.email = 'me@example.com';
    await expect(auth.completeAuthorization('CODE', 'v', 'r')).rejects.toThrow(
      'You chose other@example.com, but MeetingNotes is connected to me@example.com. Sign out under Settings → Integrations first to switch accounts.');
    expect(deps.store).toEqual({ refresh: 'RT', email: 'me@example.com' });
    expect(granted.scopes).toEqual(['openid', 'email', 'https://www.googleapis.com/auth/tasks']);
    expect(JSON.stringify(log.mock.calls)).not.toContain('@');
  });

  it('accepts the same account in another case', async () => {
    const { auth, deps } = exchange('Me@Example.com');
    deps.store.refresh = 'RT'; deps.store.email = 'me@example.com';
    await auth.completeAuthorization('CODE', 'v', 'r');
    expect(deps.store.refresh).toBe('NEW_RT');
  });

  it('refuses when the chosen account cannot be confirmed while one is connected', async () => {
    const { auth, deps } = exchange(null);
    deps.store.refresh = 'RT'; deps.store.email = 'me@example.com';
    await expect(auth.completeAuthorization('CODE', 'v', 'r')).rejects.toThrow(/Could not confirm/);
    expect(deps.store).toEqual({ refresh: 'RT', email: 'me@example.com' });
  });

  it('a first sign-in takes whichever account was chosen, and the log names no address', async () => {
    const { auth, deps, log } = exchange('new@example.com');
    expect(await auth.completeAuthorization('CODE', 'v', 'r')).toEqual({ email: 'new@example.com' });
    expect(deps.store).toEqual({ refresh: 'NEW_RT', email: 'new@example.com' });
    expect(log).toHaveBeenCalledWith('google:signed-in', { scopes: 2, scopesReported: true });
    expect(JSON.stringify(log.mock.calls)).not.toContain('@');
  });
});

describe('concurrent refresh', () => {
  it('shares one refresh between concurrent callers', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const fetchImpl = vi.fn(async () => { await gate; return new Response(JSON.stringify({ access_token: 'ONE', expires_in: 3600 })); });
    const deps = makeDeps({ fetchImpl: fetchImpl as unknown as typeof fetch });
    deps.store.refresh = 'RT';
    const auth = new GoogleAuth(deps);
    const calls = [auth.getAccessToken(), auth.getAccessToken(), auth.getAccessToken()];
    release();
    expect(await Promise.all(calls)).toEqual(['ONE', 'ONE', 'ONE']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps invalid_grant sign-out and network keep-session behaviour for every waiter, then refreshes again', async () => {
    const dead = makeDeps({ fetchImpl: routedFetch({ [GOOGLE_TOKEN_ENDPOINT]: { status: 400, body: { error: 'invalid_grant' } } }) });
    dead.store.refresh = 'RT';
    const deadAuth = new GoogleAuth(dead);
    const both = await Promise.allSettled([deadAuth.getAccessToken(), deadAuth.getAccessToken()]);
    expect(both.map(r => r.status)).toEqual(['rejected', 'rejected']);
    expect(String((both[0] as PromiseRejectedResult).reason)).toMatch(/reconnect/i);
    expect(dead.store.refresh).toBeNull();
    expect(vi.mocked(dead.fetchImpl!)).toHaveBeenCalledTimes(1);

    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'BACK', expires_in: 3600 })));
    const flaky = makeDeps({ fetchImpl: fetcher as typeof fetch });
    flaky.store.refresh = 'RT';
    const flakyAuth = new GoogleAuth(flaky);
    const waiting = await Promise.allSettled([flakyAuth.getAccessToken(), flakyAuth.getAccessToken()]);
    expect(waiting.every(r => r.status === 'rejected' && /kept your session/.test(String(r.reason)))).toBe(true);
    expect(flaky.store.refresh).toBe('RT');
    expect(await flakyAuth.getAccessToken()).toBe('BACK');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
