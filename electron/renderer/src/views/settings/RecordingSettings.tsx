// electron/renderer/src/views/settings/RecordingSettings.tsx
// Recording section: meeting auto-detect and silence, menu bar and shortcut,
// and audio permissions.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../../ipc/client';
import { IconLabel } from '../../components/icons';
import { acceleratorFromEvent, formatAccelerator } from '../../lib/shortcut';
import { Field } from './Field';
import { GOOGLE_AUTH_CHANGED, useRefreshOnGoogleChange } from './IntegrationsSettings';
import type { AudioPerms, PermState, Settings, UpdateSetting } from './types';

export function MeetingDetectionSettings({ s, update }: { s: Settings; update: UpdateSetting }): React.JSX.Element {
  const calendar = useCalendarStatus(s.calendarAware ?? false);
  return (
    <>
      <section className="border-t border-surface-border pt-5">
        <div className="settings-section-title text-ink-muted font-semibold mb-2">Meeting auto-detect</div>
        <label className="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={s.autoDetectMeetings.browserTabs}
            onChange={(e) => update('autoDetectMeetings', { ...s.autoDetectMeetings, browserTabs: e.target.checked })}
            className="mt-0.5"
          />
          <div className="flex-1">
            <div className="text-sm text-ink">Watch browser tabs for meeting URLs</div>
            <div className="text-xs text-ink-muted mt-0.5">
              When a tab in Chrome, Safari, Arc, Edge, or Brave opens a known
              meeting URL (Meet, Zoom web, Teams, Whereby, Jitsi, …), a banner
              offers to start recording. Requires granting MeetingNotes
              Automation permission for each browser you use (macOS will
              prompt the first time).
            </div>
            <div className="text-xs text-ink-muted mt-1">
              Note: the recorder captures the whole browser process, so audio
              from other tabs (YouTube, etc.) will bleed in.
            </div>
          </div>
        </label>
        <label className="flex items-start gap-3 cursor-pointer mt-3">
          <input
            type="checkbox"
            checked={s.autoDetectMeetings.nativeApps}
            onChange={(e) => update('autoDetectMeetings', { ...s.autoDetectMeetings, nativeApps: e.target.checked })}
            className="mt-0.5"
          />
          <div className="flex-1">
            <div className="text-sm text-ink">Watch native meeting apps (Zoom, Teams, FaceTime, Slack, Discord, WhatsApp)</div>
            <div className="text-xs text-ink-muted mt-0.5">
              Fires when one of those apps starts producing audio. A banner
              offers to record the app directly — no need to pick the source
              in the Record menu. Brief notification beeps are filtered out
              by a {Math.round(s.autoDetectMeetings.silenceMs / 1000)}-second
              sustained-audio threshold. Dismissing the banner suppresses
              that app for 15 minutes.
            </div>
          </div>
        </label>
        {/* Per-app auto-record (#78 follow-up). Indented under the native
            toggle because it's a no-op when the parent isn't on. Zoom-only
            in v1; the wiring is parameterized in main so additional apps
            can join later as separate toggles. */}
        <label className={`flex items-start gap-3 cursor-pointer mt-3 ml-6 ${s.autoDetectMeetings.nativeApps ? '' : 'opacity-50'}`}>
          <input
            type="checkbox"
            checked={s.autoRecordZoom}
            disabled={!s.autoDetectMeetings.nativeApps}
            onChange={(e) => update('autoRecordZoom', e.target.checked)}
            className="mt-0.5"
          />
          <div className="flex-1">
            <div className="text-sm text-ink">Always record Zoom — skip the confirm banner</div>
            <div className="text-xs text-ink-muted mt-0.5">
              When Zoom starts producing audio, MeetingNotes begins
              recording immediately. Other meeting apps still surface the
              confirm-first banner. Requires the native-app detector
              above to be on.
            </div>
          </div>
        </label>
      </section>

      <section className="border-t border-surface-border pt-5 space-y-3">
        <div className="settings-section-title text-ink-muted font-semibold">When audio goes silent</div>
        <label className="flex items-start gap-3 cursor-pointer">
          <input type="checkbox" className="mt-0.5 accent-brand-solid" checked={s.autoStopOnSilence}
            onChange={(e) => void update('autoStopOnSilence', e.target.checked)} />
          <div className="flex-1">
            <div className="text-sm text-ink">Ask before stopping a silent recording</div>
            <div className="text-xs text-ink-muted mt-0.5">
              When the microphone and app audio have both been silent for a while (a call ended and Stop was
              forgotten), MeetingNotes asks whether to stop or continue and shows a countdown. With no answer it
              stops and saves the recording. Turn this off to keep recording until you stop it.
            </div>
          </div>
        </label>
        <div className={`flex flex-wrap gap-4 text-sm ${s.autoStopOnSilence ? '' : 'opacity-50'}`}>
          <label className="flex flex-col gap-1">Ask after
            <select className="input !w-auto" disabled={!s.autoStopOnSilence} value={s.silencePromptAfterS}
              onChange={(e) => void update('silencePromptAfterS', Number(e.target.value))}>
              {[...new Set([60, 120, 300, 600, 900, s.silencePromptAfterS])].sort((a, b) => a - b).map(seconds =>
                <option key={seconds} value={seconds}>{seconds % 60 === 0 ? `${seconds / 60} min of silence` : `${seconds} s of silence`}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">Then stop after
            <select className="input !w-auto" disabled={!s.autoStopOnSilence} value={s.silenceCountdownS}
              onChange={(e) => void update('silenceCountdownS', Number(e.target.value))}>
              {[...new Set([30, 60, 120, 300, s.silenceCountdownS])].sort((a, b) => a - b).map(seconds =>
                <option key={seconds} value={seconds}>{seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`} with no answer</option>)}
            </select>
          </label>
        </div>
      </section>

      <CalendarAwareSettings s={s} update={update} status={calendar.status} refresh={calendar.refresh} />
      <NextMeetingSettings s={s} update={update} googleMissing={googleNotReady(s, calendar.status)} />
    </>
  );
}

/** A recording that runs into the next meeting: split it when the next
 *  calendar event starts, or remind after a set time. */
function NextMeetingSettings({ s, update, googleMissing }: { s: Settings; update: UpdateSetting;
  /** Google is the calendar source but its calendar cannot be read. */
  googleMissing: boolean }): React.JSX.Element {
  const calendarOn = (s.calendarAware ?? false) && !googleMissing;
  const autoSplit = s.autoSplitOnNextMeeting ?? true;
  const countdown = s.boundaryCountdownS ?? 90;
  const [reminder, setReminder] = useState(String(s.longRecordingReminderMin ?? 60));
  useEffect(() => { setReminder(String(s.longRecordingReminderMin ?? 60)); }, [s.longRecordingReminderMin]);
  const reminderValue = Number(reminder);
  const reminderValid = reminder.trim() !== '' && Number.isInteger(reminderValue) && (reminderValue === 0 || (reminderValue >= 15 && reminderValue <= 480));
  return (
    <section className="border-t border-surface-border pt-5 space-y-3">
      <div className="settings-section-title text-ink-muted font-semibold">When the next meeting starts</div>
      <label className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" className="mt-0.5 accent-brand-solid" checked={autoSplit}
          onChange={(e) => void update('autoSplitOnNextMeeting', e.target.checked)} />
        <div className="flex-1">
          <div className="text-sm text-ink">When the next calendar meeting starts: start a new recording automatically</div>
          <div className="text-xs text-ink-muted mt-0.5">
            If you are still recording when your next calendar meeting starts, MeetingNotes asks whether to start a
            new recording. With no answer, it saves the current recording and starts a new one. Turn this off to only ask.
          </div>
          {!calendarOn && <div className="text-xs text-status-warnText mt-1">
            {s.calendarAware && googleMissing ? 'Needs Google Calendar connected above.' : 'Needs Calendar turned on above.'}</div>}
        </div>
      </label>
      <div className={`flex flex-wrap gap-4 text-sm ${autoSplit && calendarOn ? '' : 'opacity-50'}`}>
        <label className="flex flex-col gap-1">Start the new recording after
          <select className="input !w-auto" disabled={!autoSplit || !calendarOn} value={countdown}
            onChange={(e) => void update('boundaryCountdownS', Number(e.target.value))}>
            {[...new Set([30, 60, 90, 120, 300, countdown])].sort((a, b) => a - b).map(seconds =>
              <option key={seconds} value={seconds}>{seconds < 60 || seconds % 60 !== 0 ? `${seconds} s` : `${seconds / 60} min`} with no answer</option>)}
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        <span>Remind me after a recording runs <input type="number" inputMode="numeric" min={0} max={480} step={5}
          className="input !w-20 mx-1 inline-block" aria-label="Reminder after minutes" value={reminder}
          aria-invalid={!reminderValid}
          onChange={(e) => {
            setReminder(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value.trim() !== '' && Number.isInteger(n) && (n === 0 || (n >= 15 && n <= 480))) void update('longRecordingReminderMin', n);
          }} /> minutes (0 = off)</span>
        <span className={`text-xs ${reminderValid ? 'text-ink-muted' : 'text-danger'}`}>
          {reminderValid
            ? 'Asks once whether it is still the same meeting. Works without a calendar; nothing happens unless you answer.'
            : 'Enter 0, or 15 to 480 minutes.'}
        </span>
      </label>
    </section>
  );
}

type CalendarStatus = Awaited<ReturnType<typeof api.permissions.calendar>>;

function calendarStateText(status: CalendarStatus | null): string {
  if (!status) return 'Checking…';
  switch (status.state) {
    case 'off': return 'Off';
    case 'fullAccess': return 'Calendar access granted';
    case 'notDetermined': return 'Calendar access not asked yet. Turn this off and on to ask.';
    case 'unavailable': return 'Calendar access could not be checked';
    case 'googleNotConnected': return 'Google Calendar not connected';
    default: return 'Calendar access not allowed. Recordings keep their usual title.';
  }
}

/** The calendar status, re-read after a change. Shared by the Calendar and
 *  next-meeting sections so both see the same connection. */
function useCalendarStatus(enabled: boolean): { status: CalendarStatus | null; refresh: () => Promise<void> } {
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const refresh = (): Promise<void> => api.permissions.calendar()
    .then(setStatus, () => setStatus({ enabled, state: 'unavailable' }));
  // Also after a Google sign-in or sign-out under Integrations, and when the
  // window regains focus (macOS permission or a browser sign-in).
  useRefreshOnGoogleChange(() => { void refresh(); });
  return { status, refresh };
}

/** True when Google is the source and its calendar cannot be read. */
function googleNotReady(s: Settings, status: CalendarStatus | null): boolean {
  if ((s.calendarSource ?? 'mac') !== 'google') return false;
  return !(status?.google?.calendarGranted ?? false);
}

/** Calendar-aware recording (#253). Off by default. With the Mac as the
 *  source, turning it on is the only thing that asks macOS for calendar
 *  access; with Google, "Connect Google Calendar" asks Google. */
function CalendarAwareSettings({ s, update, status, refresh }: { s: Settings; update: UpdateSetting;
  status: CalendarStatus | null; refresh: () => Promise<void> }): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const source = s.calendarSource ?? 'mac';
  const google = source === 'google' ? status?.google : undefined;
  const denied = source === 'mac' && status && ['denied', 'restricted', 'writeOnly'].includes(status.state);
  const on = s.calendarAware ?? false;
  function change(apply: () => Promise<unknown>): void {
    setBusy(true);
    void apply().finally(() => { setBusy(false); void refresh(); });
  }
  async function connect(): Promise<void> {
    setConnecting(true); setConnectError(null);
    try {
      const result = await api.google.calendarConnect();
      if (!result.calendarGranted) setConnectError('Calendar access was not allowed on Google’s screen. Connect again and tick the calendar box.');
    } catch (e) {
      setConnectError((e as Error).message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
    } finally {
      setConnecting(false);
      // Refreshes this card and the Integrations card.
      window.dispatchEvent(new Event(GOOGLE_AUTH_CHANGED));
    }
  }
  return (
    <section className="border-t border-surface-border pt-5 space-y-2">
      <div className="settings-section-title text-ink-muted font-semibold">Calendar</div>
      <label className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" className="mt-0.5" checked={on} disabled={busy}
          onChange={(e) => { const next = e.target.checked; change(() => update('calendarAware', next)); }} />
        <div className="flex-1">
          <div className="text-sm text-ink">Use my calendar to title recordings and suggest speaker names</div>
          <div className="text-xs text-ink-muted mt-0.5">
            A recording that starts during a calendar event is named after it, and the people invited are offered when you name voices.{' '}
            {source === 'google'
              ? 'Read only. MeetingNotes asks Google for the events around the time you record; nothing else is sent.'
              : 'Read only; nothing leaves this Mac.'}
          </div>
        </div>
      </label>
      <fieldset className="ml-7 space-y-1.5" disabled={busy || connecting}>
        <legend className="text-xs text-ink-muted mb-1">Read events from</legend>
        <label className="flex items-start gap-2 text-sm cursor-pointer">
          <input type="radio" name="calendar-source" className="mt-1" checked={source === 'mac'}
            onChange={() => change(() => update('calendarSource', 'mac'))} />
          <span>Mac Calendar <span className="text-xs text-ink-muted">(includes accounts added in System Settings → Internet Accounts)</span></span>
        </label>
        <label className="flex items-start gap-2 text-sm cursor-pointer">
          <input type="radio" name="calendar-source" className="mt-1" checked={source === 'google'}
            onChange={() => change(() => update('calendarSource', 'google'))} />
          <span>Google Calendar <span className="text-xs text-ink-muted">(connects to Google directly)</span></span>
        </label>
      </fieldset>
      <div className="ml-7 text-xs flex flex-wrap items-center gap-2" role="status">
        {source === 'mac' && <>
          <span className={status?.state === 'fullAccess' ? 'text-status-ok font-semibold' : 'text-ink-muted'}>{busy ? 'Waiting for your answer…' : calendarStateText(status)}</span>
          {denied && <button type="button" className="btn-secondary"
            onClick={() => void api.onboarding.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars')}>Open System Settings</button>}
        </>}
        {source === 'google' && (connecting ? <span className="text-ink-muted">Waiting for your browser…</span>
          : !status || busy ? <span className="text-ink-muted">Checking…</span>
          : !google?.hasCredentials ? <>
            <span className="text-ink-muted">Google account not set up — add your client ID in Settings → Integrations.</span>
            <button type="button" className="btn-secondary"
              onClick={() => window.dispatchEvent(new CustomEvent('meetingnotes:settings-section', { detail: 'Integrations' }))}>Open Integrations</button>
          </>
          : google.calendarGranted ? <span className="text-status-ok font-semibold">
            Connected as {google.email ?? 'your Google account'} — reading your primary calendar
          </span>
          : <>
            <span className="text-ink-muted">{google.signedIn ? `Signed in as ${google.email ?? 'your Google account'}, without calendar access.` : 'Google Calendar not connected.'}</span>
            <button type="button" className="btn-secondary" onClick={() => void connect()}>Connect Google Calendar</button>
          </>)}
      </div>
      {source === 'google' && connectError && <div className="ml-7 text-xs text-danger" role="alert">{connectError}</div>}
      {on && status?.state === 'fullAccess' && !busy && <CalendarCheck source={source} />}
    </section>
  );
}

type CalendarCheckResult = Awaited<ReturnType<typeof api.permissions.calendarCheck>>;
type CalendarCheckEvent = NonNullable<Extract<CalendarCheckResult, { ok: true }>['now']>;

/** Why "Check calendar now" could not read the calendar, in plain words. */
function calendarCheckFailureText(reason: string, source: 'mac' | 'google'): string {
  switch (reason) {
    case 'off': return 'Calendar is turned off above.';
    case 'no-access': return 'MeetingNotes cannot read this calendar yet; see above.';
    case 'api-not-enabled': return 'Google says the Google Calendar API is not enabled in your Google Cloud project. Enable it under APIs & Services → Library, wait a minute, then check again.';
    case 'insufficient-scope': return 'Google says calendar access was not granted. Click Connect Google Calendar and tick the calendar box.';
    case 'signed-out': case 'unauthorized': case 'token-failed': return 'The Google sign-in did not work. Connect Google Calendar again.';
    case 'timeout': return source === 'google' ? 'Google did not answer in time. Check your connection and try again.' : 'The Mac calendar did not answer in time. Try again.';
    case 'network': return 'Could not reach Google. Check your connection and try again.';
    case 'rate-limited': return 'Google is limiting requests right now. Try again in a minute.';
    case 'forbidden': return 'Google refused to share this calendar. Your organization may block this app.';
    default: return `The calendar could not be read (${reason}).`;
  }
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "10:00–10:30 AM", with the weekday when it is not today. */
function eventTimes(e: CalendarCheckEvent): string {
  const start = new Date(e.start), end = new Date(e.end);
  const time = (d: Date): string => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = sameDay(start, new Date()) ? '' : `${start.toLocaleDateString([], { weekday: 'short' })} `;
  return `${day}${time(start)}–${time(end)}`;
}

function CheckedEvent({ label, event }: { label: string; event: CalendarCheckEvent }): React.JSX.Element {
  const shown = event.attendees.slice(0, 6);
  const more = event.attendees.length - shown.length;
  return (
    <div>
      <span>{label} </span>
      <strong className="text-ink">{event.title || '(untitled event)'}</strong>
      <span> · {eventTimes(event)}</span>
      <div className="text-ink-muted">
        {event.attendees.length === 0 ? 'No attendee names to suggest.'
          : `Suggested speakers: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}`}
      </div>
    </div>
  );
}

/** "Check calendar now": reads the calendar once, the way a recording
 *  would, so you can see it works without recording during a meeting. */
function CalendarCheck({ source }: { source: 'mac' | 'google' }): React.JSX.Element {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<CalendarCheckResult | null>(null);
  useEffect(() => { setResult(null); }, [source]);
  async function run(): Promise<void> {
    setChecking(true);
    try { setResult(await api.permissions.calendarCheck()); }
    catch { setResult({ ok: false, source, state: 'unavailable', reason: 'failed' }); }
    finally { setChecking(false); }
  }
  return (
    <div className="ml-7 space-y-2">
      <button type="button" className="btn-secondary" disabled={checking} onClick={() => void run()}>
        {checking ? 'Checking…' : 'Check calendar now'}
      </button>
      {result && (result.ok ? (
        <div className="text-xs text-ink-muted space-y-1.5 bg-surface-sunken/50 rounded-lg p-3" role="status">
          {result.now ? <CheckedEvent label="A recording started now would be titled" event={result.now} />
            : <div>No meeting right now, so a recording started now keeps its usual title.</div>}
          {result.next ? <CheckedEvent label="Next:" event={result.next} />
            : <div>No other meetings in the next 24 hours.</div>}
        </div>
      ) : (
        <div className="text-xs text-danger" role="alert">{calendarCheckFailureText(result.reason, result.source)}</div>
      ))}
    </div>
  );
}

export function MenuBarShortcutSettings({ s, update }: { s: Settings; update: UpdateSetting }): React.JSX.Element {
  return (
      <section className="border-t border-surface-border pt-5 space-y-3">
        <div className="settings-section-title text-ink-muted font-semibold">Menu bar and shortcut</div>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" checked={s.showMenuBarIcon ?? true} onChange={e => void update('showMenuBarIcon', e.target.checked)} />
          <span>Show MeetingNotes in the menu bar
            <span className="block text-xs text-ink-muted mt-1">Shows recording time and lets you start or stop a recording without opening the window. MeetingNotes keeps running there when the window is closed.</span>
          </span>
        </label>
        <Field label="Start/stop shortcut (works in any app)">
          <ShortcutRecorder value={s.recordShortcut ?? ''} onChange={(accelerator) => void update('recordShortcut', accelerator)} />
          <div className="text-xs text-ink-muted mt-1">
            Starts recording all system audio with your microphone, or stops the current recording. A combination that cannot be registered, usually because another app uses it, is refused.
          </div>
        </Field>
      </section>
  );
}

export function PermissionsSettings({ perms, recheckPerms }: { perms: AudioPerms | null; recheckPerms: () => Promise<void> }): React.JSX.Element {
  return (
      <section className="border-t border-surface-border pt-5">
        <div className="flex items-center gap-2 mb-2">
          <div className="settings-section-title text-ink-muted font-semibold flex-1">Permissions</div>
          <button
            onClick={recheckPerms}
            className="text-xs font-semibold text-brand-indigo hover:underline"
          >
            Recheck
          </button>
        </div>
        {perms === null ? (
          <div className="text-sm text-ink-muted">Checking…</div>
        ) : (
          <div className="space-y-1">
            <PermRow label="Microphone" state={perms.mic} action={perms.mic === 'granted' ? null : perms.mic === 'not-determined'
              ? <button type="button" className="btn-secondary" onClick={() => void api.permissions.requestMic().then(recheckPerms, recheckPerms)}>Request access</button>
              : <button type="button" className="btn-secondary" onClick={() => void api.onboarding.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone')}>Open System Settings</button>} />
            <PermRow label="System audio" state={perms.audioCapture} action={perms.audioCapture === 'granted' ? null
              : <button type="button" className="btn-secondary" onClick={() => void api.onboarding.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')}>Open System Settings</button>} />
            <div className="text-xs text-ink-muted mt-2">
              Both must be granted for the built-in recorder to capture meeting audio. System audio is only fully confirmed by a recording: use Test recording under Setup &amp; health. After changing a permission in System Settings, choose Recheck.
            </div>
          </div>
        )}
      </section>
  );
}

function PermRow({ label, state, action }: { label: string; state: PermState; action?: ReactNode }): React.JSX.Element {
  const cls = state === 'granted'
    ? 'text-status-ok'
    : state === 'denied'
      ? 'text-danger'
      : 'text-ink-muted';
  const txt = state === 'granted' ? <IconLabel icon="check">Granted</IconLabel>
    : state === 'denied' ? <IconLabel icon="x">Denied</IconLabel>
      : state === 'not-determined' ? 'Not granted yet'
        : 'Unknown';
  return (
    <div className="flex items-center gap-3 text-sm">
      <span className="flex-1">{label}</span>
      <span className={`font-semibold ${cls}`}>{txt}</span>
      {action}
    </div>
  );
}

/** Records a global shortcut by pressing it, instead of hand-typing an
 *  Electron accelerator string (#299). Click Record, press the combination;
 *  Escape cancels. Clear removes the shortcut. */
function ShortcutRecorder({ value, onChange }: { value: string; onChange: (accelerator: string) => void }): React.JSX.Element {
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState('');
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" aria-label={recording ? 'Press the key combination to use' : value ? `Shortcut ${value}. Record a different one` : 'Record a shortcut'}
        onClick={() => { setRecording(true); setHint(''); }}
        onBlur={() => setRecording(false)}
        onKeyDown={(event) => {
          if (!recording) return;
          // Tab must keep moving focus so the field is never a trap.
          if (event.key === 'Tab') { setRecording(false); return; }
          event.preventDefault(); event.stopPropagation();
          if (event.key === 'Escape') { setRecording(false); setHint(''); return; }
          const accelerator = acceleratorFromEvent(event);
          if (accelerator) { setRecording(false); setHint(''); onChange(accelerator); }
          else if (!['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) setHint('Add Control, Option or Command to the key.');
        }}
        className={`input !w-auto min-w-[12rem] text-left font-mono text-xs ${recording ? 'ring-2 ring-brand-indigo/50 border-brand-indigo' : ''}`}>
        {recording ? 'Press a key combination…' : value ? `${formatAccelerator(value)}  (${value})` : 'None'}
      </button>
      {!recording && <button type="button" className="btn-secondary" onClick={() => { setRecording(true); setHint(''); }}>{value ? 'Change' : 'Record shortcut'}</button>}
      {value && !recording && <button type="button" className="btn-secondary" onClick={() => onChange('')}>Clear</button>}
      <span role="status" aria-live="polite" className="text-xs text-ink-muted">{recording ? (hint || 'Esc cancels.') : ''}</span>
    </div>
  );
}
