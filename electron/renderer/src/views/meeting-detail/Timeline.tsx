import { useEffect, useMemo, useState } from 'react';
import { markKinds, type Bookmark, type JournalEdit, type MarkKind } from '../../../../shared/journal';
import { chapters, stamp } from '../../../../shared/meeting-insights';
import { activeLineIndexAt, type TranscriptLine } from '../../lib/transcript-lines';
import { usePlaybackTime, type PlaybackClock } from '../../lib/playback-clock';
import { api } from '../../ipc/client';

interface Props {
  id: string;
  marks: Bookmark[];
  lines: TranscriptLine[];
  duration: number | null;
  clock: PlaybackClock;
  onJump: (seconds: number) => void;
  change: (edit: JournalEdit) => Promise<boolean>;
}
export function Timeline({ id, marks, lines, duration, clock, onJump, change }: Props) {
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [editing, setEditing] = useState<Bookmark | null>(null);
  const [kind, setKind] = useState<MarkKind>('Important');
  const [note, setNote] = useState('');
  const [remove, setRemove] = useState('');
  const now = usePlaybackTime(clock);
  const span = Math.max(1, duration ?? 0, (lines.at(-1)?.seconds ?? 0) + 1, (marks.at(-1)?.seconds ?? 0) + 1);
  const outline = useMemo(() => chapters(lines), [lines]);
  useEffect(() => {
    let live = true;
    void api.journal
      .wave(id)
      .then((p) => {
        if (live) setPeaks(p);
      })
      .catch(() => {
        if (live) setPeaks([]);
      });
    return () => {
      live = false;
    };
  }, [id]);
  const bands = useMemo(() => {
    const speakers = new Map<string, number>();
    let cursor = -1;
    return Array.from({ length: 256 }, (_, i) => {
      while (lines[cursor + 1] && lines[cursor + 1]!.seconds <= (span * i) / 256) cursor++;
      const name = lines[cursor]?.speaker;
      if (name && !speakers.has(name)) speakers.set(name, speakers.size);
      return name ? speakers.get(name)! % 4 : 0;
    });
  }, [lines, span]);
  function reset() {
    setEditing(null);
    setKind('Important');
    setNote('');
  }
  return (
    <>
      <div className="mn-wave">
        <svg viewBox="0 0 768 80" preserveAspectRatio="none" aria-hidden="true">
          {peaks?.length
            ? bands.map((color, i) => {
                const h = Math.max(2, Math.max(peaks[2 * i] ?? 0, peaks[2 * i + 1] ?? 0) * 0.68);
                return (
                  <rect
                    key={i}
                    x={3 * i}
                    y={40 - h / 2}
                    width="2.2"
                    height={h}
                    rx="1"
                    className={'wave-' + color}
                    opacity={i / 256 <= now / span ? 1 : 0.72}
                  />
                );
              })
            : null}
          {outline.map((c) => (
            <path
              key={c.seconds}
              d={'M' + (c.seconds / span) * 768 + ' 0v80'}
              stroke="currentColor"
              opacity=".32"
              strokeDasharray="3 4"
            />
          ))}
          {marks.map((b) => (
            <path
              key={b.id}
              d={'M' + (b.seconds / span) * 768 + ' 0l6 7h-12zv80'}
              stroke="currentColor"
              fill="currentColor"
            />
          ))}
          <rect x={(now / span) * 768} y="0" width="2" height="80" fill="currentColor" />
        </svg>
        {!peaks?.length && (
          <span className="text-xs text-ink-muted">
            {peaks ? 'Waveform unavailable' : 'Reading local audio…'}
          </span>
        )}
        <input
          type="range"
          aria-label="Jump to recording time"
          min={0}
          max={span}
          value={Math.min(now, span)}
          onChange={(e) => onJump(+e.target.value)}
        />
      </div>
      <div className="flex justify-between text-xs text-ink-muted tabular-nums">
        <span>{stamp(now)}</span>
        <span>{duration ? stamp(duration) : 'Estimated timeline'}</span>
      </div>
      {lines.length > 0 && (
        <div className="flex flex-wrap gap-3 my-2">
          {[...new Set(lines.map((l) => l.speaker))].map((name, i) => (
            <span key={name} className="inline-flex gap-1 items-center text-xs text-ink-muted">
              <svg width="9" height="9" aria-hidden="true">
                <circle cx="4.5" cy="4.5" r="4" className={'wave-' + (i % 4)} />
              </svg>
              {name}
            </span>
          ))}
        </div>
      )}
      <form
        className="flex flex-wrap gap-2 my-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            await change(
              editing
                ? { op: 'edit', id: editing.id, kind, note }
                : { op: 'mark', seconds: Math.floor(now), live: false, kind, note },
            )
          )
            reset();
        }}
      >
        <select
          aria-label="Bookmark type"
          className="input !w-auto"
          value={kind}
          onChange={(e) => setKind(e.target.value as MarkKind)}
        >
          {markKinds.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <input
          aria-label="Bookmark note"
          placeholder="Optional private note"
          className="input flex-1 min-w-32"
          maxLength={1000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button className="btn-primary">{editing ? 'Update bookmark' : 'Mark ' + stamp(now)}</button>
        {editing && (
          <button type="button" className="btn-secondary" onClick={reset}>
            Cancel
          </button>
        )}
      </form>
      <h3>Bookmarks · {marks.length}</h3>
      {!marks.length && (
        <p className="mn-help">
          Press ⌘⇧B during playback or recording to save a moment. Bookmarks stay private.
        </p>
      )}
      {marks.map((b) => {
        const line = lines[activeLineIndexAt(lines, b.seconds)];
        return (
          <div key={b.id} className="mn-line">
            <button className="mn-link flex-1" onClick={() => onJump(b.seconds)}>
              <time>{stamp(b.seconds)}</time>
              <strong>{b.kind}</strong>
              {b.note && ' · ' + b.note}
              {line && (
                <small>
                  {line.speaker} · {line.text.slice(0, 180)}
                </small>
              )}
            </button>
            <button
              className="mn-muted"
              onClick={() => {
                setEditing(b);
                setNote(b.note);
                setKind(b.kind);
                setRemove('');
              }}
            >
              Edit
            </button>
            <button
              className="text-danger-text text-xs"
              onClick={async () => {
                if (remove !== b.id) {
                  setRemove(b.id);
                  return;
                }
                if (await change({ op: 'remove', id: b.id })) {
                  if (editing?.id === b.id) reset();
                  setRemove('');
                }
              }}
            >
              {remove === b.id ? 'Confirm removal' : 'Remove'}
            </button>
          </div>
        );
      })}
      <h3>Chapters · {outline.length}</h3>
      {!outline.length && <p className="mn-help">Chapters appear when a timed transcript is ready.</p>}
      {outline.map((c) => (
        <button className="mn-line mn-link w-full" key={c.seconds} onClick={() => onJump(c.seconds)}>
          <time>{stamp(c.seconds)}</time>
          <span className="flex-1">{c.title}</span>
          <small>{c.speaker}</small>
        </button>
      ))}
    </>
  );
}
