// electron/main/google/auth.ts
//
// Google account lifecycle for the desktop (loopback) OAuth flow. Owns the
// access-token cache + refresh, the one-shot loopback HTTP server, and the
// sign-in/out orchestration. All storage + side effects (settings,
// safeStorage encryption, opening the browser) are injected so the
// token/refresh logic stays unit-testable.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  buildConsentUrl, exchangeCodeForTokens, refreshAccessToken, fetchAccountEmail,
  parseCallbackUrl, pkceChallenge, randomUrlSafe, GoogleTokenError, GOOGLE_SCOPES, type FetchImpl,
} from './oauth.js';

export interface GoogleCredentials { clientId: string; clientSecret: string; }

export interface GoogleAuthDeps {
  /** OAuth client credentials: BYO from settings, or a shipped default.
   *  Returns null when neither is configured (sign-in unavailable). */
  getCredentials: () => GoogleCredentials | null;
  /** Decrypted refresh token, or null when not signed in. */
  getRefreshToken: () => string | null;
  /** Persist the refresh token (the impl encrypts via safeStorage) or clear
   *  it with null. */
  setRefreshToken: (token: string | null) => void;
  getAccountEmail: () => string | null;
  setAccountEmail: (email: string | null) => void;
  /** Scopes the user granted, as last reported by Google; null = unknown
   *  (signed in before they were recorded, or not signed in). Non-secret. */
  getGrantedScopes?: () => string[] | null;
  setGrantedScopes?: (scopes: string[] | null) => void;
  /** Open the consent URL in the system browser (shell.openExternal). */
  openExternal: (url: string) => Promise<void>;
  fetchImpl?: FetchImpl;
  /** Test seam — defaults to node http.createServer. */
  createServer?: typeof http.createServer;
  /** Max time to wait for the browser callback before giving up. */
  signInTimeoutMs?: number;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

const TOKEN_REFRESH_BUFFER_MS = 60_000;

export class GoogleAuth {
  private accessToken: string | null = null;
  private accessTokenExpiresAt = 0;
  private signInInFlight: { key: string; promise: Promise<{ email: string | null }> } | null = null;
  private refreshInFlight: Promise<string> | null = null;

  constructor(private readonly deps: GoogleAuthDeps) {}

  private get fetchImpl(): FetchImpl { return this.deps.fetchImpl ?? fetch; }

  hasCredentials(): boolean { return this.deps.getCredentials() !== null; }
  isSignedIn(): boolean { return this.deps.getRefreshToken() !== null; }
  getConnectedEmail(): string | null { return this.deps.getAccountEmail(); }

  /** Scopes Google last said were granted, or null when unknown. */
  grantedScopes(): string[] | null {
    if (!this.isSignedIn()) return null;
    return this.deps.getGrantedScopes?.() ?? null;
  }

  /** Whether `scope` is granted: false when signed out, null when signed in
   *  but the granted scopes are unknown (a sign-in from before they were
   *  recorded). */
  hasScope(scope: string): boolean | null {
    if (!this.isSignedIn()) return false;
    const granted = this.grantedScopes();
    return granted ? granted.includes(scope) : null;
  }

  /** Signed in, and Google said `scope` was not granted (granular consent
   *  lets the user untick it). False when signed out or unknown. */
  scopeKnownMissing(scope: string): boolean {
    return this.hasScope(scope) === false && this.isSignedIn();
  }

  /** Google said a request lacked `scope` (403 insufficient scope): forget
   *  it, so status reads as not granted until the user grants it again. An
   *  unknown list stays unknown. */
  noteScopeMissing(scope: string): void {
    const granted = this.grantedScopes();
    if (granted?.includes(scope)) this.deps.setGrantedScopes?.(granted.filter(s => s !== scope));
  }

  /** Drop the cached access token so the next getAccessToken refreshes
   *  (after a 401 from an API). */
  invalidateAccessToken(): void {
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
  }

  /** Begin (or join) an interactive sign-in. Resolves with the connected
   *  account email once tokens are stored. `scopes` defaults to
   *  GOOGLE_SCOPES (Tasks + Doc export); the calendar connect flow asks for
   *  the calendar scope alone. Earlier grants are kept either way
   *  (include_granted_scopes). A sign-in already in flight is joined only
   *  when it asked for the same scopes; otherwise this one is refused, since
   *  joining would report the other sign-in's grant as this one's. */
  async startSignIn(scopes: readonly string[] = GOOGLE_SCOPES): Promise<{ email: string | null }> {
    const key = [...new Set(scopes)].sort().join(' ');
    if (this.signInInFlight) {
      if (this.signInInFlight.key === key) return this.signInInFlight.promise;
      throw new Error(SIGN_IN_BUSY_MESSAGE);
    }
    const promise = this.runSignIn(scopes).finally(() => { this.signInInFlight = null; });
    this.signInInFlight = { key, promise };
    return promise;
  }

  private async runSignIn(scopes: readonly string[]): Promise<{ email: string | null }> {
    const creds = this.deps.getCredentials();
    if (!creds) throw new Error('Add a Google OAuth Client ID + Secret in Settings first.');
    const state = randomUrlSafe();
    const verifier = randomUrlSafe(48);
    const challenge = pkceChallenge(verifier);

    const loopback = await this.startLoopback(state);
    try {
      const connected = this.isSignedIn() ? this.deps.getAccountEmail() : null;
      const url = buildConsentUrl({
        clientId: creds.clientId, redirectUri: loopback.redirectUri, state, codeChallenge: challenge, scopes,
        loginHint: connected ?? undefined,
      });
      await this.deps.openExternal(url);
      const code = await loopback.codePromise;
      return await this.completeAuthorization(code, verifier, loopback.redirectUri, scopes);
    } finally {
      loopback.close();
    }
  }

  /** Exchange a callback code for tokens and persist them. Separated from the
   *  loopback orchestration so it's unit-testable with an injected fetch.
   *  `requestedScopes` (default GOOGLE_SCOPES) stands in for the grant when
   *  Google's response does not list it. While an account is connected, a
   *  different account is refused and nothing is stored: switching would
   *  silently move the exporters and the calendar to it. */
  async completeAuthorization(
    code: string, codeVerifier: string, redirectUri: string, requestedScopes: readonly string[] = GOOGLE_SCOPES,
  ): Promise<{ email: string | null }> {
    const creds = this.deps.getCredentials();
    if (!creds) throw new Error('Google OAuth credentials missing.');
    const tokens = await exchangeCodeForTokens(this.fetchImpl, {
      clientId: creds.clientId, clientSecret: creds.clientSecret,
      code, redirectUri, codeVerifier,
    });
    const email = await fetchAccountEmail(this.fetchImpl, tokens.accessToken);
    const wasSignedIn = this.isSignedIn();
    const connected = wasSignedIn ? this.deps.getAccountEmail() : null;
    if (connected) {
      if (!email) throw new Error('Could not confirm which Google account you chose, so nothing was changed. Try again.');
      if (email.toLowerCase() !== connected.toLowerCase()) {
        this.deps.log?.('google:sign-in-refused', { reason: 'different-account' });
        throw new Error(`You chose ${email}, but MeetingNotes is connected to ${connected}. Sign out under Settings → Integrations first to switch accounts.`);
      }
    }
    // Google lists the granted scopes (all of them, with
    // include_granted_scopes). Without the list, keep what was known and add
    // what was asked for: a legacy sign-in with an unknown list asked for
    // GOOGLE_SCOPES. A known list is never replaced by null here.
    const previous = wasSignedIn ? (this.deps.getGrantedScopes?.() ?? GOOGLE_SCOPES) : [];
    const granted = tokens.scopes ?? [...new Set([...previous, ...requestedScopes])];
    if (tokens.refreshToken) this.deps.setRefreshToken(tokens.refreshToken);
    this.deps.setGrantedScopes?.(granted);
    this.accessToken = tokens.accessToken;
    this.accessTokenExpiresAt = Date.now() + tokens.expiresInSec * 1000;
    this.deps.setAccountEmail(email);
    this.deps.log?.('google:signed-in', { scopes: granted.length, scopesReported: tokens.scopes !== null });
    return { email };
  }

  /** A live access token, refreshing via the stored refresh token when the
   *  cached one is missing or about to expire. Throws (and clears the session)
   *  if the refresh token is revoked/expired. */
  async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.accessTokenExpiresAt - TOKEN_REFRESH_BUFFER_MS) {
      return this.accessToken;
    }
    // Concurrent callers (an export and a calendar check) share one refresh.
    if (!this.refreshInFlight) this.refreshInFlight = this.refresh().finally(() => { this.refreshInFlight = null; });
    return this.refreshInFlight;
  }

  private async refresh(): Promise<string> {
    const creds = this.deps.getCredentials();
    const refreshToken = this.deps.getRefreshToken();
    if (!creds || !refreshToken) {
      throw new Error('Not signed in to Google — connect your account in Settings.');
    }
    try {
      const { accessToken, expiresInSec, scopes } = await refreshAccessToken(this.fetchImpl, {
        clientId: creds.clientId, clientSecret: creds.clientSecret, refreshToken,
      });
      // A response without `scope` says nothing: keep the list as it is.
      if (scopes) this.deps.setGrantedScopes?.(scopes);
      this.accessToken = accessToken;
      this.accessTokenExpiresAt = Date.now() + expiresInSec * 1000;
      return accessToken;
    } catch (e) {
      // Only a definitive invalid_grant means the refresh token is dead
      // (revoked/expired) — that's the one case where forcing re-sign-in
      // helps. Network blips and Google 5xxs must NOT destroy the stored
      // token, or a captive portal logs the user out of Google.
      if (e instanceof GoogleTokenError && e.status === 400 && e.code === 'invalid_grant') {
        this.signOut();
        // eslint-disable-next-line preserve-caught-error -- keep token endpoint details out of logs
        throw new Error('Google session expired — reconnect your account in Settings.');
      }
      // eslint-disable-next-line preserve-caught-error -- keep token endpoint details out of logs
      throw new Error('Google token refresh failed (kept your session). Check connectivity and Google credentials, then retry.');
    }
  }

  signOut(): void {
    this.deps.setRefreshToken(null);
    this.deps.setAccountEmail(null);
    this.deps.setGrantedScopes?.(null);
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
    this.deps.log?.('google:signed-out');
  }

  // ── Loopback server ────────────────────────────────────────────────────
  // Google's installed-app flow allows any 127.0.0.1 port, so we bind an
  // ephemeral one and use it as the redirect target. The server lives only
  // for the duration of one sign-in.
  private async startLoopback(
    expectedState: string,
  ): Promise<{ redirectUri: string; codePromise: Promise<string>; close: () => void }> {
    const createServer = this.deps.createServer ?? http.createServer;
    let resolveCode!: (code: string) => void;
    let rejectCode!: (err: Error) => void;
    const codePromise = new Promise<string>((res, rej) => { resolveCode = res; rejectCode = rej; });

    const server = createServer((req, res) => {
      const reqUrl = req.url ?? '/';
      // Ignore stray requests (favicon, etc.) that carry no OAuth params.
      if (!/[?&](code|error)=/.test(reqUrl)) {
        res.statusCode = 204; res.end(); return;
      }
      try {
        const code = parseCallbackUrl(reqUrl, expectedState);
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html');
        res.end(SUCCESS_PAGE_HTML);
        resolveCode(code);
      } catch (e) {
        res.statusCode = 400;
        res.setHeader('content-type', 'text/html');
        res.end(ERROR_PAGE_HTML);
        rejectCode(e instanceof Error ? e : new Error(String(e)));
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const redirectUri = `http://127.0.0.1:${port}`;

    const timeoutMs = this.deps.signInTimeoutMs ?? 5 * 60_000;
    const timer = setTimeout(
      () => rejectCode(new Error('Google sign-in timed out — no response from the browser.')),
      timeoutMs,
    );
    const close = (): void => { clearTimeout(timer); server.close(); };
    return { redirectUri, codePromise, close };
  }
}

export const SIGN_IN_BUSY_MESSAGE = 'A Google sign-in is already open in your browser. Finish or close it, then try again.';

const SUCCESS_PAGE_HTML =
  '<!doctype html><meta charset="utf-8"><title>MeetingNotes</title>' +
  '<body style="font-family:system-ui;text-align:center;padding:3rem;color:#1c1c1f">' +
  '<h2>✓ Connected to Google</h2><p>You can close this tab and return to MeetingNotes.</p></body>';

const ERROR_PAGE_HTML =
  '<!doctype html><meta charset="utf-8"><title>MeetingNotes</title>' +
  '<body style="font-family:system-ui;text-align:center;padding:3rem;color:#b91c1c">' +
  '<h2>Sign-in failed</h2><p>Return to MeetingNotes and try again.</p></body>';
