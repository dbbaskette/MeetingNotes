import { useState, useEffect } from 'react';
import { api } from '../ipc/client';
import { markKinds, type MarkKind } from '../../../shared/journal';
import { stamp } from '../../../shared/meeting-insights';

export function LiveBookmark({
  sessionId,
  startedAt,
  disabled,
}: {
  sessionId: string;
  startedAt: string;
  disabled: boolean;
}) {
  const [kind, setKind] = useState<MarkKind>('Important');
  const [feedback, setFeedback] = useState('');
  async function mark() {
    const seconds = Math.floor(Math.max(0, Date.now() - Date.parse(startedAt)) / 1000);
    try {
      await api.journal.change(sessionId, { op: 'mark', seconds, kind, note: '', live: true });
      setFeedback('Saved ' + stamp(seconds));
    } catch {
      setFeedback('Couldn’t bookmark');
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.code === 'KeyB' &&
        !e.repeat &&
        !disabled &&
        !document.querySelector('[aria-modal=true]')
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        void mark();
      }
    }
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  useEffect(() => {
    const timer = setTimeout(() => setFeedback(''), 2600);
    return () => clearTimeout(timer);
  }, [feedback]);
  return (
    <div className="inline-flex items-center gap-1 text-xs">
      <button
        type="button"
        title="Bookmark now (⌘⇧B)"
        aria-label="Bookmark now"
        disabled={disabled}
        className="btn-secondary"
        onClick={() => void mark()}
      >
        <span role="status">{feedback || 'Bookmark'}</span>
      </button>
      <select
        aria-label="Bookmark category"
        value={kind}
        className="bg-surface text-ink rounded-md py-1"
        onChange={(e) => setKind(e.target.value as MarkKind)}
      >
        {markKinds.map((k) => (
          <option key={k}>{k}</option>
        ))}
      </select>
    </div>
  );
}
