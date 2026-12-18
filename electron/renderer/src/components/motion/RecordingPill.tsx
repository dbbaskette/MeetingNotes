// Persistent recording controls in the title-bar strip.
import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { m } from 'motion/react';
import { Icon } from '../icons';
import { LiveRecordingRow } from '../LiveRecordingRow';
import { useElapsed, fmtElapsed } from '../../lib/useElapsed';
import { SPRING } from './spring';
import { liveCapture, useCapturePeaks } from '../../lib/live-capture';
import { fmtCountdown, useCountdownSeconds, useSilencePrompt } from '../../lib/silence-prompt';
import { useBoundaryPrompt } from '../../lib/boundary-prompt';

const BARS = [0.15, 0.45, 0.75];

export function RecordingPill(props: ComponentProps<typeof LiveRecordingRow>): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [stopOpen, setStopOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [warning, setWarning] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const elapsed = useElapsed(props.startedAt, true);
  const { sessionId } = props;
  // Levels come from the shared store the expanded row reads too, so there is
  // one subscription and the bars and the meter always agree.
  const peaks = useCapturePeaks();
  const level = liveCapture.sessionId() === sessionId ? Math.min(1, Math.max(0, (peaks.mixed + 60) / 60)) : 0;
  // A pending "all audio stopped" prompt must be seen from any view (#305):
  // open the controls and show the countdown on the pill itself.
  const silence = useSilencePrompt(sessionId);
  const silenceSeconds = useCountdownSeconds(silence?.autoStopAtMs ?? null);
  const silencePending = silence !== null;
  useEffect(() => { if (silencePending) setOpen(true); }, [silencePending]);
  // Likewise the next-meeting prompt: its answers live in the expanded row.
  // Silence takes precedence when both are pending.
  const boundary = useBoundaryPrompt(sessionId);
  const boundarySeconds = useCountdownSeconds(boundary?.autoActionAtMs ?? null);
  const boundaryPending = boundary !== null && !silencePending;
  useEffect(() => { if (boundaryPending && boundary?.autoActionAtMs != null) setOpen(true); }, [boundaryPending, boundary?.autoActionAtMs]);
  const time = elapsed !== null ? fmtElapsed(elapsed) : '0s';
  const boundaryLabel = !boundary ? ''
    : boundary.kind === 'reminder' ? `${time} · Still recording`
      : boundary.autoActionAtMs !== null ? `Next meeting · new in ${fmtCountdown(boundarySeconds)}` : `${time} · Calendar`;

  useEffect(() => {
    if (!open) return;
    // A dialog opened from the controls (restart confirmation) owns Esc and
    // its own backdrop clicks; the pill stays open underneath it.
    const modalOpen = (): boolean => document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
    const onDown = (event: MouseEvent): void => {
      if (!modalOpen() && !root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !modalOpen()) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <div ref={root} className="fixed top-0.5 left-1/2 z-[950] -translate-x-1/2">
      <div className="flex items-center gap-1 max-w-[min(252px,calc(100vw-180px))]">
      <button type="button" aria-expanded={open} aria-controls={panelId}
        aria-label={silencePending
          ? `Recording, ${time}. All audio stopped, stopping in ${fmtCountdown(silenceSeconds)}. ${open ? 'Hide' : 'Show'} controls`
          : boundaryPending
            ? `Recording. ${boundaryLabel}. ${open ? 'Hide' : 'Show'} controls`
            : `Recording ${props.label}, ${time}, microphone ${props.micEnabled === false ? 'off' : 'on'}. ${warning ?? ''} ${open ? 'Hide' : 'Show'} controls`}
        title={warning ?? `Recording: ${props.label}`}
        onClick={() => setOpen((value) => !value)}
        className={`flex min-w-0 h-6 items-center gap-2 rounded-full px-3 text-xs font-semibold tabular-nums shadow-card transition hover:opacity-90 ${silencePending || boundary?.autoActionAtMs != null || warning ? 'bg-status-warnSolid text-white' : 'bg-ink text-surface'}`}>
        {warning && !silencePending && !boundaryPending
          ? <Icon name="alert-triangle" className="w-3.5 h-3.5 shrink-0" />
          : <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-danger-solid" />}
        {!silencePending && !boundaryPending && <span className="truncate" title={props.label}>{props.label}</span>}
        <span className={silencePending || boundaryPending ? 'truncate' : 'shrink-0'}>{silencePending ? `Silent · stopping in ${fmtCountdown(silenceSeconds)}` : boundaryPending ? boundaryLabel : time}</span>
        {!silencePending && !boundaryPending && <span className="shrink-0 text-[10px]">{props.micEnabled === false ? 'Mic off' : 'Mic on'}</span>}
        <span aria-hidden="true" className="flex h-3 items-end gap-0.5">
          {BARS.map((threshold, index) => (
            <span key={threshold} style={{ height: `${40 + index * 30}%` }}
              className={`w-0.5 rounded-full transition-opacity bg-current ${level >= threshold ? 'opacity-100' : 'opacity-30'}`} />
          ))}
        </span>
      </button>
      <button type="button" disabled={stopping} onClick={() => { setOpen(true); setStopOpen(true); }}
        className="btn-danger h-6 rounded-full px-3 text-xs shrink-0">{stopping ? 'Stopping…' : 'Stop'}</button>
      </div>
      {/* Stays mounted while collapsed so the row keeps its capture-health
          history; hidden visibility takes it out of tab order and the
          accessibility tree. */}
      {/* The positioning box never takes clicks itself, or it would cover the
          header underneath while the panel is hidden. */}
      <div className="pointer-events-none absolute left-1/2 top-full mt-2 w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2">
        <m.div id={panelId} initial={false} transition={SPRING} style={{ transformOrigin: 'top center', pointerEvents: 'auto' }}
          animate={open
            ? { opacity: 1, scale: 1, y: 0, visibility: 'visible' }
            : { opacity: 0, scale: 0.96, y: -6, transitionEnd: { visibility: 'hidden' } }}
          className="material-dialog rounded-xl bg-surface max-h-[calc(100dvh-3rem)] overflow-y-auto">
          <LiveRecordingRow {...props} pillStop={{ open: stopOpen, close: () => setStopOpen(false), onBusy: setStopping, onWarning: setWarning }} />
        </m.div>
      </div>
    </div>
  );
}
