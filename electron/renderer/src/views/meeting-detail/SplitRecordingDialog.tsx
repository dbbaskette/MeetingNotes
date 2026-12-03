// electron/renderer/src/views/meeting-detail/SplitRecordingDialog.tsx
//
// "Split recording…": the user forgot to stop recording and walked into the
// next meeting. Suggested points (speaker change, calendar end) are offered,
// never applied: the user picks or types a time and confirms it by reading
// the transcript just before and after the cut.
import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../ipc/client';
import { ModalShell } from '../../components/ModalShell';
import {
  formatSplitTime, parseSplitTime, SPLIT_EDGE_S,
  type SplitContext, type SplitContextLine, type SplitPreview, type SplitResult, type SplitSuggestion,
} from '../../../../shared/split-suggestions';

function suggestionLabel(s: SplitSuggestion): string {
  return `${formatSplitTime(s.atS)} — ${s.detail}`;
}

function ContextLines({ lines }: { lines: SplitContextLine[] }): JSX.Element {
  return (
    <>
      {lines.map((l, i) => (
        <li key={`${l.startS}-${i}`} className="py-0.5">
          <span className="text-ink-muted tabular-nums">[{l.speaker ? `${l.speaker} ` : ''}{formatSplitTime(l.startS)}]</span>{' '}
          <span className="text-ink">{l.text}</span>
        </li>
      ))}
    </>
  );
}

export function SplitRecordingDialog({ meetingId, onClose, onSplit }: {
  meetingId: string;
  onClose: () => void;
  onSplit: (result: SplitResult) => void;
}): JSX.Element {
  const headingId = useId();
  const timeId = useId();
  const [preview, setPreview] = useState<SplitPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [atS, setAtS] = useState<number | null>(null);
  const [context, setContext] = useState<SplitContext | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const timeRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let live = true;
    api.meetings.splitSuggestions(meetingId).then((p) => {
      if (!live || !p) return;
      setPreview(p);
      const first = p.suggestions[0];
      if (first) {
        setAtS(first.atS); setText(formatSplitTime(first.atS)); setContext(p.context[0] ?? null);
      } else {
        timeRef.current?.focus();
      }
    }).catch((e: unknown) => { if (live) setLoadError((e as Error).message); });
    return () => { live = false; };
  }, [meetingId]);

  // Context for a typed time (suggested points arrive with theirs).
  useEffect(() => {
    if (atS === null || !preview) return;
    const i = preview.suggestions.findIndex((s) => s.atS === atS);
    if (i >= 0) { setContext(preview.context[i] ?? null); return; }
    let live = true;
    const timer = window.setTimeout(() => {
      api.meetings.splitContext(meetingId, atS)
        .then((c) => { if (live) setContext(c ?? null); })
        .catch(() => { if (live) setContext(null); });
    }, 250);
    return () => { live = false; window.clearTimeout(timer); };
  }, [atS, meetingId, preview]);

  const durationS = preview?.durationS ?? 0;
  const inRange = atS !== null && atS >= SPLIT_EDGE_S && atS <= durationS - SPLIT_EDGE_S;
  const rangeHint = durationS > 0
    ? `Between ${formatSplitTime(SPLIT_EDGE_S)} and ${formatSplitTime(durationS - SPLIT_EDGE_S)}.`
    : '';

  function onType(value: string): void {
    setText(value);
    setErr(null);
    const parsed = parseSplitTime(value);
    setAtS(parsed);
    if (parsed === null) setContext(null);
  }

  async function confirm(): Promise<void> {
    if (atS === null || !inRange) { setErr(`Enter a time as h:mm:ss. ${rangeHint}`); return; }
    setBusy(true); setErr(null);
    try {
      const result = await api.meetings.split(meetingId, atS);
      onSplit(result);
    } catch (e) {
      setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
      setBusy(false);
    }
  }

  return (
    <ModalShell title="Split recording" labelledBy={headingId} busy={busy} onClose={onClose} size="lg">
      <h2 id={headingId} className="text-sm font-semibold mb-1">Split recording into two meetings</h2>
      <p className="text-sm text-ink-muted mb-4">
        Use this when one recording holds two meetings. Two new meetings are created from the
        recording and processed again from the start. The original meeting moves to
        <strong className="text-ink"> Recently deleted</strong>, where you can restore it for 30 days.
      </p>

      {loadError && <div role="alert" className="text-xs text-danger mb-3">{loadError}</div>}
      {!preview && !loadError && <div className="text-sm text-ink-muted mb-3" aria-live="polite">Looking for where the meetings change…</div>}

      {preview && preview.suggestions.length > 0 && (
        <fieldset className="mb-4">
          <legend className="text-xs font-semibold text-ink-muted uppercase tracking-wide mb-1.5">Suggested points</legend>
          <div className="flex flex-col gap-1">
            {preview.suggestions.map((s) => (
              <label key={`${s.reason}-${s.atS}`}
                className="flex items-center gap-2 text-sm rounded-md px-2 py-1 hover:bg-surface-sunken cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-indigo/40">
                <input type="radio" name="split-point" disabled={busy} className="accent-brand-indigo"
                  checked={atS === s.atS}
                  onChange={() => { setAtS(s.atS); setText(formatSplitTime(s.atS)); setErr(null); }} />
                <span className="tabular-nums">{suggestionLabel(s)}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-ink-muted mt-1.5">Suggestions can be wrong. Read the lines around the cut before you split.</p>
        </fieldset>
      )}
      {preview && preview.suggestions.length === 0 && (
        <p className="text-sm text-ink-muted mb-4">No split point stands out. Enter the time the second meeting starts.</p>
      )}

      <label htmlFor={timeId} className="block text-xs font-semibold text-ink-muted uppercase tracking-wide mb-1">Split at (h:mm:ss)</label>
      <input
        id={timeId} ref={timeRef} className="input w-40 tabular-nums" value={text} disabled={busy || !preview}
        placeholder="1:00:00" inputMode="numeric" aria-describedby={`${timeId}-hint`}
        onChange={(e) => onType(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void confirm(); } }}
      />
      <div id={`${timeId}-hint`} className="text-xs text-ink-muted mt-1">
        {rangeHint} {preview ? `The recording is ${formatSplitTime(durationS)} long.` : ''}
      </div>

      <div className="mt-4">
        <div className="text-xs font-semibold text-ink-muted uppercase tracking-wide mb-1">Transcript around the cut</div>
        <div className="max-h-64 overflow-y-auto rounded-lg border border-surface-border bg-surface-sunken px-3 py-2 text-xs" tabIndex={0}
          aria-label="Transcript lines before and after the split point">
          {!preview ? null : !preview.hasTranscript ? (
            <p className="text-ink-muted">This meeting has no transcript yet. Listen to the recording around this time to check the point.</p>
          ) : atS === null || !inRange ? (
            <p className="text-ink-muted">Choose a point to see what was said around it.</p>
          ) : !context ? (
            <p className="text-ink-muted">Loading…</p>
          ) : (
            <ul className="leading-relaxed">
              {context.before.length === 0 && <li className="text-ink-muted py-0.5">Nothing said in the 90 seconds before.</li>}
              <ContextLines lines={context.before} />
              <li role="separator" className="my-1.5 flex items-center gap-2 text-brand-indigo font-semibold">
                <span className="flex-1 border-t border-brand-indigo/60" aria-hidden="true" />
                <span>Cut here — part 2 starts at {formatSplitTime(atS)}</span>
                <span className="flex-1 border-t border-brand-indigo/60" aria-hidden="true" />
              </li>
              <ContextLines lines={context.after} />
              {context.after.length === 0 && <li className="text-ink-muted py-0.5">Nothing said in the 90 seconds after.</li>}
            </ul>
          )}
        </div>
      </div>

      {err && <div role="alert" className="text-xs text-danger mt-3">{err}</div>}
      <div className="flex justify-end gap-2 mt-4">
        <button type="button" onClick={onClose} disabled={busy}
          className="px-3 py-1.5 text-sm text-ink-muted hover:text-ink rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-indigo/40">
          Cancel
        </button>
        <button type="button" onClick={() => void confirm()} disabled={busy || !preview || !inRange}
          className="btn-primary px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-indigo/40 focus-visible:ring-offset-2">
          {busy ? 'Splitting…' : 'Split into two meetings'}
        </button>
      </div>
    </ModalShell>
  );
}
