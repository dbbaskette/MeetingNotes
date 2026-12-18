import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconLabel } from './icons';
import { shortcutMod } from '../lib/shortcut';
import type { RecordingStartFeedback } from '../lib/recording-start-feedback';
import { ModalShell } from './ModalShell';
import { api } from '../ipc/client';
import { GroupPicker } from './GroupPicker';
import { audioSourceLabel, groupAudioSources, type SourceItem } from '../lib/audio-source-groups';

export interface PickedSource {
  title?: string;
  targetPid: number | 'system';
  targetLabel: string;
  groupId?: string | null;
  mic: boolean;
}

// Only a successful setup can be reused in this window. Never carry forward
// an old meeting title or silently change the current group.
export type CapturePreset = Pick<PickedSource, 'targetPid' | 'targetLabel' | 'mic'>;

export function SourcePicker({
  onPick, onCancel, initialGroupId, showGroupPicker = true, busy = false, feedback, permission, preset,
}: {
  onPick: (src: PickedSource) => void;
  onCancel: () => void;
  initialGroupId?: string | null;
  showGroupPicker?: boolean;
  busy?: boolean;
  preset?: CapturePreset;
  feedback?: RecordingStartFeedback | null;
  permission?: 'Microphone' | 'ScreenCapture' | null;
}): React.JSX.Element {
  const [mic, setMic] = useState(preset?.mic ?? true);
  const [selection, setSelection] = useState<Pick<PickedSource, 'targetPid' | 'targetLabel'> | undefined>(preset);
  const [micStatus, setMicStatus] = useState<Awaited<ReturnType<typeof api.permissions.micStatus>>>('unknown');
  useEffect(() => {
    if (!showGroupPicker || !mic) return;
    let current = true;
    // Checking TCC state never requests permission or opens a stream.
    const check = (): void => {
      void api.permissions?.micStatus?.().then(status => {
        if (current) setMicStatus(status);
      }).catch(() => { /* Start retries the authoritative check */ });
    };
    check();
    window.addEventListener('focus', check);
    return () => { current = false; window.removeEventListener('focus', check); };
  }, [showGroupPicker, mic]);
  const [title, setTitle] = useState('');
  const [groupId, setGroupId] = useState<string | null>(initialGroupId ?? null);
  const [sources, setSources] = useState<SourceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // When the user clicks a visibly-idle meeting app we intercept and show
  // a confirm dialog first — attaching a Process Tap to an idle Zoom/Teams
  // can hang its meeting-join device negotiation (issue #33).
  const [confirmIdle, setConfirmIdle] = useState<SourceItem | null>(null);

  const request = useRef(0);
  const refresh = useCallback(async () => {
    const token = ++request.current;
    setLoading(true); setError(null);
    try {
      const list = (await api.recording.listSources()) as SourceItem[];
      if (token === request.current) setSources(list);
    } catch (e) {
      if (token === request.current) setError((e as Error).message);
    } finally {
      if (token === request.current) setLoading(false);
    }
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the ref is a request counter; cleanup must read its latest value
  useEffect(() => { void refresh(); return () => { request.current++; }; }, [refresh]);

  // Daemons and unattributed helpers (isUserApp === false) hide behind a
  // disclosure — the default list reads like System Settings → Sound: real
  // apps only. Older helper binaries don't emit isUserApp; treat those
  // sources as apps so nothing disappears after an app-only update.
  const [showBackground, setShowBackground] = useState(false);

  // Two groups:
  //   audible  — meeting apps first (flagged by bundle id), then everything
  //              else CoreAudio says is actively writing to an output.
  //   idle     — registered with the audio daemon but not currently emitting.
  //              Greyed out; clicking a meeting app in this group opens a
  //              confirm modal warning about #33.
  const { audible, idle, background } = useMemo(() => {
    const sortByMeetingFirst = (a: SourceItem, b: SourceItem) =>
      Number(b.isMeetingApp) - Number(a.isMeetingApp);
    const apps = sources.filter((s) => s.isUserApp !== false);
    return {
      audible: [...apps.filter((s) => s.isRunningOutput)].sort(sortByMeetingFirst),
      idle: [...apps.filter((s) => !s.isRunningOutput)].sort(sortByMeetingFirst),
      background: sources.filter((s) => s.isUserApp === false),
    };
  }, [sources]);

  const selected = selection?.targetPid === 'system' ? 'system'
    : sources.find(s => s.pid === selection?.targetPid && audioSourceLabel(s) === selection.targetLabel);
  const selectedPid = selected === 'system' ? 'system' : selected?.pid ?? null;
  const selectedLabel = selected === 'system' ? 'All system audio' : selected && audioSourceLabel(selected);

  function submit(source: SourceItem | 'system', allowIdle = false): void {
    if (busy) return;
    if (source !== 'system' && !allowIdle && !source.isRunningOutput && source.isMeetingApp) {
      setConfirmIdle(source);
      return;
    }
    onPick({
      targetPid: source === 'system' ? 'system' : source.pid,
      targetLabel: source === 'system' ? 'All system audio' : audioSourceLabel(source),
      groupId, title, mic,
    });
  }

  function choose(source: SourceItem | 'system'): void {
    // Setup's disposable test has a separate review and confirmation step.
    if (!showGroupPicker) { submit(source); return; }
    setSelection(source === 'system' ? { targetPid: 'system', targetLabel: 'All system audio' }
      : { targetPid: source.pid, targetLabel: audioSourceLabel(source) });
  }

  return (
    <ModalShell title="Choose what to record" onClose={onCancel} busy={busy} className="material-popover p-5">
      <fieldset disabled={busy} className="min-w-0" onKeyDown={event => {
        if (event.defaultPrevented || event.repeat || confirmIdle || !selected || loading || busy) return;
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          submit(selected);
        }
      }}>
      <h2 className="mb-3 text-lg font-semibold">{showGroupPicker ? 'Record a meeting' : 'Choose a test source'}</h2>
      {showGroupPicker && <label className="block text-xs text-ink-muted">Meeting title (optional)
        <input data-dialog-initial-focus maxLength={200} value={title} onChange={event => setTitle(event.target.value)}
          placeholder="Use the default title" className="input mt-1 w-full" />
      </label>}
      <div className="flex items-center justify-between text-xs text-ink-muted mt-3 mb-1">
        <span>Recording from</span>
        <button type="button" disabled={loading} onClick={() => void refresh()}
          className="rounded px-2 py-1 font-semibold hover:text-ink disabled:opacity-50">{loading ? 'Refreshing…' : 'Refresh'}</button>
      </div>
      {loading && sources.length === 0 && <div role="status" className="px-2 py-3 text-sm text-ink-muted">Looking for audio sources…</div>}
      {error && <div role="alert" className="px-2 py-3 text-xs text-danger">Could not refresh sources. {error} <button type="button" onClick={() => void refresh()} className="underline">Retry</button></div>}
      <div className="max-h-[min(30dvh,15rem)] overflow-y-auto rounded-lg bg-surface p-1 border border-surface-border">
      {!loading && audible.length === 0 && (
        <div className="px-2 py-2 text-[11px] text-ink-muted italic">
          Nothing is currently playing audio. Start a meeting or play a sound,
          then choose Refresh.
        </div>
      )}
      <SourceRows sources={audible} onPick={choose} selectedPid={selectedPid} />

      {idle.length > 0 && (
        <>
          <div className="border-t border-surface-border my-1" />
          <div className="px-2 pt-1 pb-0.5 text-[10px] font-mono uppercase tracking-wider text-ink-muted/70">
            Idle (not currently audible)
          </div>
          <SourceRows sources={idle} onPick={choose} selectedPid={selectedPid} />
        </>
      )}

      {background.length > 0 && (
        <>
          <div className="border-t border-surface-border my-1" />
          <button
            onClick={() => setShowBackground((v) => !v)}
            className="w-full text-left px-2 py-1 rounded-md text-[11px] font-mono uppercase tracking-wider text-ink-muted/70 hover:text-ink-muted"
            aria-expanded={showBackground}
          >
            <IconLabel icon={showBackground ? 'chevron-down' : 'chevron-right'}>Background processes ({background.length})</IconLabel>
          </button>
          {showBackground && <SourceRows sources={background} onPick={choose} selectedPid={selectedPid} />}
        </>
      )}

      </div>
      <button type="button" aria-pressed={selectedPid === 'system'} onClick={() => choose('system')}
        className="w-full text-left px-2 py-2 mt-1 rounded-md hover:bg-surface-sunken text-sm aria-pressed:bg-surface-sunken aria-pressed:font-semibold aria-pressed:ring-1 aria-pressed:ring-brand-indigo">
        All system audio (catch-all)
      </button>
      {showGroupPicker && <>
        <div className="flex flex-wrap items-end justify-between gap-3 border-t border-surface-border mt-3 pt-3">
          <div className="min-w-0 max-w-full">
            <div className="text-xs text-ink-muted mb-1">Save to group</div>
            <GroupPicker value={groupId} onSelect={(choice) => setGroupId(choice ?? null)} compact />
          </div>
          <label className="inline-flex items-center gap-2 py-1 text-sm">
            <input type="checkbox" checked={mic} onChange={event => setMic(event.target.checked)} />
            Include microphone
          </label>
        </div>
        <p className="mt-3 text-xs text-ink-muted break-words" role="status">
          {selected && selected !== 'system'
            ? `${selectedLabel} · ${selected.isRunningOutput ? 'Playing audio' : 'Idle'}`
            : selected === 'system' ? 'All system audio · Every audible app'
              : 'Select an app or all system audio to start.'}
          {selected && (mic ? micStatus === 'granted' ? ' · Microphone on'
            : micStatus === 'denied' ? ' · Microphone blocked' : ' · Microphone access on start'
            : ' · Microphone off')}
        </p>
        {feedback && (permission !== 'Microphone' || mic) && <div role={feedback.kind === 'info' ? 'status' : 'alert'}
          className={`mt-2 text-sm ${feedback.kind === 'info' ? 'text-ink-muted' : 'text-danger'}`}>
          {feedback.message}
          {permission && <button type="button" className="block font-semibold underline mt-1"
            onClick={() => void api.onboarding.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${permission}`)}>Open System Settings</button>}
        </div>}
      </>}
      <div className="flex flex-wrap items-center justify-end gap-2 mt-4">
        {showGroupPicker && selected && <kbd aria-hidden="true" className="mr-auto text-xs text-ink-muted">{shortcutMod()}↩</kbd>}
        <button type="button" onClick={onCancel} className="btn-secondary">Cancel</button>
        {showGroupPicker && <button type="button" className="btn-primary px-3 py-2 text-sm"
          title={`Start recording (${shortcutMod()}+Enter)`} disabled={!selected || loading || busy}
          onClick={() => selected && submit(selected)}>
          {busy ? 'Starting…' : 'Start recording'}
        </button>}
      </div>
      </fieldset>
      {confirmIdle && <IdleConfirmDialog source={confirmIdle} onClose={() => setConfirmIdle(null)}
        onProceed={() => { setConfirmIdle(null); submit(confirmIdle, true); }} />}
    </ModalShell>
  );
}

function SourceRows({ sources, onPick, selectedPid }: { sources: SourceItem[]; onPick: (source: SourceItem) => void; selectedPid: PickedSource['targetPid'] | null }): React.JSX.Element {
  const row = (source: SourceItem) => <button key={source.pid} type="button" onClick={() => onPick(source)}
    data-source-pid={source.pid} aria-pressed={selectedPid === source.pid} title={audioSourceLabel(source)}
    className="w-full text-left px-2 py-1.5 rounded-md hover:bg-surface-sunken aria-pressed:bg-surface-sunken aria-pressed:font-semibold aria-pressed:ring-1 aria-pressed:ring-brand-indigo text-sm flex items-center gap-2">
    <span title={source.isRunningOutput ? 'Currently audible' : 'Not currently playing audio'} aria-label={source.isRunningOutput ? 'Currently audible' : 'Not currently playing audio'}
      className={`w-1.5 h-1.5 rounded-full shrink-0 ${source.isRunningOutput ? 'bg-status-ok' : 'bg-ink-muted/40'}`} />
    <span className="flex-1 min-w-0 truncate">{audioSourceLabel(source)}</span>
    {source.isMeetingApp && <span className="text-[10px] text-brand-indigo font-semibold">MEETING</span>}
  </button>;
  return <>{groupAudioSources(sources).map(group => group.sources.length === 1 ? row(group.sources[0]!) :
    <details key={group.key} open>
      <summary className="px-2 py-1 text-xs font-semibold cursor-pointer">{group.name} · {group.sources.length} audio streams</summary>
      <div className="pl-2">{group.sources.map(row)}</div>
      <p className="px-2 text-[10px] text-ink-muted">Each stream records separately. Use All system audio to capture every stream.</p>
    </details>)}</>;
}

function IdleConfirmDialog({
  source, onClose, onProceed,
}: {
  source: SourceItem;
  onClose: () => void;
  onProceed: () => void;
}): React.JSX.Element {
  const displayName = audioSourceLabel(source);
  return (
    <ModalShell title="Record an idle source?" onClose={onClose}>
      <div>
        <div className="text-sm font-semibold mb-2">
          {displayName} isn&apos;t currently playing audio
        </div>
        <div className="text-sm text-ink-muted mb-4 leading-relaxed">
          Attaching the recorder to an idle meeting app can disrupt its
          audio setup when it later tries to go live — you may end up with
          {' '}<span className="font-mono text-ink">{displayName}</span> hanging on meeting join and a broken mic until you restart it.
          <br /><br />
          <span className="text-ink">Recommended:</span> cancel, join your meeting first, then click Record again — {displayName} will appear in the audible list.
        </div>
        <div className="flex justify-end gap-2">
          <button
            onClick={onProceed}
            className="px-3 py-1.5 text-sm text-ink-muted hover:text-ink rounded-lg"
          >
            Start anyway
          </button>
          <button
            data-dialog-initial-focus onClick={onClose}
            className="btn-primary px-3 py-1.5 text-sm"
          >
            Cancel
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
