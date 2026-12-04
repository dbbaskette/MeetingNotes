import { describe, it, expect, vi } from 'vitest';
import { GoogleAuth, type GoogleAuthDeps } from './auth.js';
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
  });
});
