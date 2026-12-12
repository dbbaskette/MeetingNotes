import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconLabel } from './icons';
import { ModalShell } from './ModalShell';
import { api } from '../ipc/client';
import { GroupPicker } from './GroupPicker';
import { audioSourceLabel, groupAudioSources, type SourceItem } from '../lib/audio-source-groups';

export interface PickedSource { title?: string; targetPid: number | 'system'; targetLabel: string; groupId?: string | null; }


export function SourcePicker({
  onPick, onCancel, initialGroupId, showGroupPicker = true, align = 'right',
}: { onPick: (src: PickedSource) => void; onCancel: () => void; initialGroupId?: string | null; showGroupPicker?: boolean;
  /** Which edge of the trigger's container the popover lines up with. */
  align?: 'left' | 'right' }): React.JSX.Element {
  // Dismissal and focus (#297): Escape and a click outside close the picker,
  // focus moves into it on open and returns to where it was on close.
  const root = useRef<HTMLDivElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    const el = root.current;
    const previous = document.activeElement as HTMLElement | null;
    // The title field when it is shown; otherwise the first enabled control
    // (Refresh is disabled while the list loads, and cannot take focus).
    (el?.querySelector<HTMLElement>('input:not([type=checkbox]):not(:disabled)') ?? el?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
    // A confirm dialog opened from the picker owns Escape and its own backdrop.
    const modalOpen = (): boolean => document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
    const onDown = (event: MouseEvent): void => {
      const target = event.target as Node;
      // The trigger shares our positioning container; its own click handles toggling.
      if (modalOpen() || el?.parentElement?.contains(target)) return;
      // Menus the picker opens (group list) may render outside it.
      if ((target as Element).closest?.('[role="listbox"],[role="menu"],[role="dialog"]')) return;
      cancel.current();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || modalOpen() || event.defaultPrevented) return;
      event.stopPropagation();
      cancel.current();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      if (el?.contains(document.activeElement) || document.activeElement === document.body) previous?.focus?.();
    };
  }, []);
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

  function pickOrConfirm(s: SourceItem): void {
    if (!s.isRunningOutput && s.isMeetingApp) {
      setConfirmIdle(s);
      return;
    }
    onPick({ targetPid: s.pid, targetLabel: audioSourceLabel(s), groupId, title });
  }

  return (
    <div ref={root} role="dialog" aria-label="Choose what to record" tabIndex={-1}
      className={`material-popover absolute ${align === 'left' ? 'left-0' : 'right-0'} top-full mt-2 z-30 w-80 max-w-[calc(100vw-2rem)] bg-surface border border-surface-border rounded-xl shadow-pop p-2`}>
      <div className="flex items-center justify-between text-xs text-ink-muted px-2 py-1">
        <span>Recording from</span>
        <button type="button" disabled={loading} onClick={() => void refresh()}
          className="rounded px-2 py-1 font-semibold hover:text-ink disabled:opacity-50">{loading ? 'Refreshing…' : 'Refresh'}</button>
      </div>
      {loading && sources.length === 0 && <div role="status" className="px-2 py-3 text-sm text-ink-muted">Looking for audio sources…</div>}
      {error && <div role="alert" className="px-2 py-3 text-xs text-danger">Could not refresh sources. {error} <button type="button" onClick={() => void refresh()} className="underline">Retry</button></div>}
      <label className="block px-2 py-1 text-xs text-ink-muted">Meeting title (optional)
        <input maxLength={200} value={title} onChange={event => setTitle(event.target.value)} placeholder="Use the default title" className="input mt-1" />
      </label>
      <div className="max-h-[45vh] overflow-y-auto">
      {!loading && audible.length === 0 && (
        <div className="px-2 py-2 text-[11px] text-ink-muted italic">
          Nothing is currently playing audio. Start a meeting or play a sound,
          then choose Refresh.
        </div>
      )}
      <SourceRows sources={audible} onPick={pickOrConfirm} />

      {idle.length > 0 && (
        <>
          <div className="border-t border-surface-border my-1" />
          <div className="px-2 pt-1 pb-0.5 text-[10px] font-mono uppercase tracking-wider text-ink-muted/70">
            Idle (not currently audible)
          </div>
          <SourceRows sources={idle} onPick={pickOrConfirm} />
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
          {showBackground && <SourceRows sources={background} onPick={pickOrConfirm} />}
        </>
      )}

      </div>
      <div className="border-t border-surface-border my-1" />
      <button
        onClick={() => onPick({ targetPid: 'system', targetLabel: 'All system audio', groupId, title })}
        className="w-full text-left px-2 py-1.5 rounded-md hover:bg-surface-sunken text-sm"
      >
        All system audio (catch-all)
      </button>
      <div className="border-t border-surface-border my-1" />
      {showGroupPicker && <div className="px-2 py-1">
        <div className="text-[10px] font-mono uppercase tracking-wider text-ink-muted mb-1">Save to group</div>
        <GroupPicker value={groupId} onSelect={(choice) => setGroupId(choice ?? null)} compact />
      </div>}
      <button onClick={onCancel} className="w-full text-left px-2 py-1.5 rounded-md text-sm text-ink-muted hover:text-ink">
        Cancel
      </button>

      {confirmIdle && (
        <IdleConfirmDialog
          source={confirmIdle}
          onClose={() => setConfirmIdle(null)}
          onProceed={() => {
            const s = confirmIdle;
            setConfirmIdle(null);
            onPick({ targetPid: s.pid, targetLabel: audioSourceLabel(s), groupId, title });
          }}
        />
      )}
    </div>
  );
}

function SourceRows({ sources, onPick }: { sources: SourceItem[]; onPick: (source: SourceItem) => void }): React.JSX.Element {
  const row = (source: SourceItem) => <button key={source.pid} type="button" onClick={() => onPick(source)}
    data-source-pid={source.pid} title={audioSourceLabel(source)}
    className="w-full text-left px-2 py-1.5 rounded-md hover:bg-surface-sunken text-sm flex items-center gap-2">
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
