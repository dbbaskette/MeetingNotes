// electron/renderer/src/views/settings/IntegrationsSettings.tsx
// Integrations section: Google account and webhook exporter cards.
import { useEffect, useRef, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon, IconLabel } from '../../components/icons';
import { Field } from './Field';
import type { Settings } from './types';

/** Fired after a Google sign-in, calendar connect or sign-out, so the
 *  Integrations card and the Recording calendar card (both stay mounted
 *  while Settings is open) re-read the connection. */
export const GOOGLE_AUTH_CHANGED = 'meetingnotes:google-auth-changed';

const GOOGLE_CLOUD_CONSOLE_URL = 'https://console.cloud.google.com/';
/** docs/google-setup.md is not packaged with the app; the public copy is. */
const GOOGLE_SETUP_GUIDE_URL = 'https://github.com/dbbaskette/MeetingNotes/blob/main/docs/google-setup.md';

/** Calls `refresh` on open, when the window regains focus (the sign-in
 *  happens in the browser) and after any Google connection change. */
export function useRefreshOnGoogleChange(refresh: () => void): void {
  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener(GOOGLE_AUTH_CHANGED, refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener(GOOGLE_AUTH_CHANGED, refresh);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- listeners registered once
}

/** Google account card. BYO OAuth credentials (Client ID + Secret from a
 *  Google Cloud "Desktop" client) + sign-in, which enables the Google Tasks
 *  and Google Doc exporters. The refresh token is stored encrypted in the
 *  main process (safeStorage); this card only holds the non-secret client
 *  id/secret and shows the connected account. */
export function GoogleAccountCard({
  settings,
  onUpdate,
  onPersist,
}: {
  settings: Settings;
  onUpdate: (patch: Partial<Settings>) => void;
  onPersist: <K extends keyof Settings>(key: K, value: Settings[K]) => Promise<boolean>;
}): React.JSX.Element {
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.google.authStatus>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const helpRef = useRef<HTMLDivElement>(null);
  // The steps open below the fold at most window sizes; bring them into view.
  useEffect(() => {
    if (showHelp) helpRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [showHelp]);

  async function refresh(): Promise<void> {
    setStatus(await api.google.authStatus());
  }
  useRefreshOnGoogleChange(() => { void refresh().catch(() => {}); });

  const hasCreds = settings.googleClientId.trim().length > 0 && settings.googleClientSecret.trim().length > 0;

  async function signIn(): Promise<void> {
    setBusy(true); setError(null);
    try {
      if (!await onPersist('googleClientId', settings.googleClientId) || !await onPersist('googleClientSecret', settings.googleClientSecret))
        throw new Error('Save valid Google credentials before connecting');
      await api.google.authStart();
      window.dispatchEvent(new Event(GOOGLE_AUTH_CHANGED));
    } catch (e) {
      // Main's message (a sign-in already open, a different account) without
      // Electron's "Error invoking remote method" wrapper.
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
    } finally {
      setBusy(false);
    }
  }
  async function signOut(): Promise<void> {
    setBusy(true); setError(null);
    try { await api.google.signOut(); window.dispatchEvent(new Event(GOOGLE_AUTH_CHANGED)); }
    finally { setBusy(false); }
  }

  return (
    <section className="border-t border-surface-border pt-5">
      <div className="settings-section-title text-ink-muted font-semibold mb-2">Google account</div>
      <p className="text-xs text-ink-muted mb-3">
        Connect a Google account to export action items to <strong>Google Tasks</strong> and meetings to a <strong>Google Doc</strong>.
      </p>

      {status?.signedIn ? (<>
        <div className="flex items-center gap-3 bg-status-okBg/40 border border-status-ok/30 rounded-lg px-3 py-2.5">
          <span className="text-status-ok"><Icon name="check" className="w-3.5 h-3.5" /></span>
          <div className="flex-1 min-w-0">
            <div className="text-sm text-ink">Connected</div>
            <div className="text-xs text-ink-muted truncate">{status.email ?? 'Google account'}</div>
          </div>
          <button
            onClick={() => void signOut()}
            disabled={busy}
            className="text-xs font-semibold text-ink-muted hover:text-danger-text px-3 py-1.5 rounded-lg border border-surface-border hover:border-danger-border disabled:opacity-50 transition"
          >
            Sign out
          </button>
        </div>
        {/* Google's consent screen lets people untick a scope; and a
            calendar-only connect grants neither Tasks nor Drive. */}
        {(status.tasksGranted === false || status.docsGranted === false) && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-status-warnText" role="status">
            <span>
              {status.tasksGranted === false && status.docsGranted === false ? 'Google Tasks and Google Doc export were not allowed for this account.'
                : status.tasksGranted === false ? 'Google Tasks export was not allowed for this account.'
                : 'Google Doc export was not allowed for this account.'}
            </span>
            <button type="button" className="btn-secondary" onClick={() => void signIn()} disabled={busy}>
              {busy ? 'Connecting…' : 'Sign in with Google'}
            </button>
          </div>
        )}
      </>) : (
        <div className="space-y-3">
          <Field label="OAuth Client ID">
            <input
              value={settings.googleClientId}
              onChange={(e) => onUpdate({googleClientId: e.target.value})} onBlur={() => void onPersist('googleClientId', settings.googleClientId)}
              placeholder="xxxxxxxx.apps.googleusercontent.com"
              className="input font-mono text-xs"
            />
          </Field>
          <Field label="OAuth Client Secret">
            <input
              type="password"
              value={settings.googleClientSecret}
              onFocus={(e) => e.target.select()}
              onChange={(e) => onUpdate({googleClientSecret: e.target.value})} onBlur={() => void onPersist('googleClientSecret', settings.googleClientSecret)}
              placeholder="GOCSPX-…"
              className="input font-mono text-xs"
            />
          </Field>
          <div className="flex items-center gap-3">
            <button
              onClick={() => void signIn()}
              disabled={!hasCreds || busy}
              className="text-sm font-semibold bg-brand-solid text-white px-4 py-1.5 rounded-lg hover:bg-brand-solid/90 disabled:opacity-40 disabled:cursor-not-allowed transition"
              title={hasCreds ? undefined : 'Enter your Client ID and Secret first'}
            >
              {busy ? 'Connecting…' : 'Sign in with Google'}
            </button>
            <button
              onClick={() => setShowHelp((v) => !v)}
              className="text-xs text-brand-indigo hover:underline"
            >
              How to get these
            </button>
          </div>
          {showHelp && (
            <div ref={helpRef} className="text-[11px] text-ink-muted bg-surface-sunken/50 rounded-lg p-3 space-y-2">
              <ol className="list-decimal pl-4 space-y-1">
                <li>Open <button type="button" className="font-mono text-brand-indigo hover:underline"
                  onClick={() => void api.onboarding.openExternal(GOOGLE_CLOUD_CONSOLE_URL)}>console.cloud.google.com</button> and create a project.</li>
                <li>Enable the <strong>Google Tasks API</strong> and <strong>Google Drive API</strong> (and the <strong>Google Calendar API</strong> to use Google as the calendar source).</li>
                <li>Configure the OAuth consent screen: <strong>External</strong> (or <strong>Internal</strong> for a project inside your work Google Workspace); add the Tasks, drive.file and calendar.events.readonly scopes. For External, add yourself as a test user and publish to <strong>In production</strong> so the sign-in lasts (testing mode expires weekly).</li>
                <li>Create credentials → <strong>OAuth client ID</strong> → application type <strong>Desktop app</strong>.</li>
                <li>Copy the Client ID and Client Secret here and click Sign in with Google.</li>
              </ol>
              <button type="button" className="text-brand-indigo hover:underline"
                onClick={() => void api.onboarding.openExternal(GOOGLE_SETUP_GUIDE_URL)}>Open the full setup guide</button>
            </div>
          )}
        </div>
      )}
      {error && <div className="text-[11px] text-danger mt-2">{error}</div>}
    </section>
  );
}

/** Webhook exporter card. Local state for the URL / secret / template /
 *  filter, persisted via `onPersist`. The "Send test payload" button
 *  POSTs a synthetic meeting.completed body via the same code path as
 *  the pipeline's auto-fire, so what you see here matches what real
 *  meetings would push. (#79) */
export function WebhookExporterCard({
  settings,
  onUpdate,
  onPersist,
}: {
  settings: Settings;
  onUpdate: (patch: Partial<Settings>) => void;
  onPersist: <K extends keyof Settings>(key: K, value: Settings[K]) => Promise<boolean>;
}): React.JSX.Element {
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<Settings['webhookLastResult'] | null>(null);

  function set<K extends keyof Settings>(key: K, value: Settings[K]): void {
    onUpdate({ [key]: value } as Partial<Settings>);
    onPersist(key, value);
  }

  async function runTest(): Promise<void> {
    setTesting(true); setTestResult(null);
    try {
      for (const key of ['webhookUrl', 'webhookSecret', 'webhookTemplate', 'webhookOwnerFilter'] as const) {
        if (!await onPersist(key, settings[key])) {setTestResult({ts: new Date().toISOString(),status: null,error: 'Save valid webhook settings before sending a test'}); return;}
      }
      const r = await api.webhook.testSend();
      setTestResult(r);
    } finally {
      setTesting(false);
    }
  }

  const lastResult = testResult ?? settings.webhookLastResult;

  return (
    <section className="border-t border-surface-border pt-5">
      <div className="settings-section-title text-ink-muted font-semibold mb-2">Webhook exporter</div>
      <label className="flex items-start gap-3 cursor-pointer mb-3">
        <input
          type="checkbox"
          checked={settings.exporterWebhook}
          onChange={(e) => set('exporterWebhook', e.target.checked)}
          className="mt-0.5"
        />
        <div className="flex-1">
          <div className="text-sm text-ink">Push completed meetings to a webhook</div>
          <div className="text-xs text-ink-muted mt-0.5">
            When a meeting finishes (summary + action items done), POST the
            payload to an HTTPS endpoint. Use it to forward results to
            Telegram, Slack, or your own automation. Retries 3× on 5xx /
            network errors with exponential backoff.
          </div>
        </div>
      </label>
      {settings.exporterWebhook && (
        <div className="space-y-3 pl-7">
          <Field label="Webhook URL (HTTPS)">
            <input
              value={settings.webhookUrl}
              onChange={(e) => onUpdate({webhookUrl: e.target.value})} onBlur={() => onPersist('webhookUrl', settings.webhookUrl)}
              placeholder="https://example.com/hooks/meetingnotes"
              className="input"
              spellCheck={false}
            />
          </Field>
          <Field label="Bearer token (optional)">
            <input
              type="password"
              value={settings.webhookSecret}
              onFocus={(e) => e.target.select()}
              onChange={(e) => onUpdate({webhookSecret: e.target.value})} onBlur={() => onPersist('webhookSecret', settings.webhookSecret)}
              placeholder="Sent as Authorization: Bearer …"
              className="input"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <Field label="Payload template">
            <select
              value={settings.webhookTemplate}
              onChange={(e) => set('webhookTemplate', e.target.value as Settings['webhookTemplate'])}
              className="input"
            >
              <option value="compact">Compact JSON (summary + action items, no transcript)</option>
              <option value="full">Full JSON (includes transcript markdown)</option>
              <option value="telegram-markdown">Telegram sendMessage (Markdown)</option>
              <option value="slack-blocks">Slack Block Kit</option>
            </select>
          </Field>
          <Field label="Include which action items">
            <select
              value={settings.webhookOwnerFilter}
              onChange={(e) => set('webhookOwnerFilter', e.target.value as Settings['webhookOwnerFilter'])}
              className="input"
            >
              <option value="mine">Only mine (assigned to my speaker)</option>
              <option value="all">All items</option>
              <option value="none">None (summary only)</option>
            </select>
          </Field>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void runTest()}
              disabled={testing || !settings.webhookUrl}
              className="text-xs font-semibold px-3 py-1.5 rounded-md border border-surface-border bg-surface hover:border-ink/30 hover:text-ink text-ink-muted disabled:opacity-50 disabled:cursor-not-allowed transition shrink-0"
            >
              {testing ? 'Sending…' : 'Send test payload'}
            </button>
            {lastResult && lastResult.error == null && (
              <span className="text-xs text-status-ok font-medium">
                <IconLabel icon="check">HTTP {lastResult.status} at {new Date(lastResult.ts).toLocaleTimeString()}</IconLabel>
              </span>
            )}
            {lastResult && lastResult.error != null && (
              <span className="text-xs text-danger truncate max-w-[20rem]" title={lastResult.error}>
                <IconLabel icon="x">{lastResult.error}</IconLabel>
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
