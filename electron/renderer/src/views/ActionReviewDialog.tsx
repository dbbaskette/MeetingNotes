import { useState } from 'react';
import { ModalShell } from '../components/ModalShell';
import { api } from '../ipc/client';
import type { ActionReview } from '../../../shared/action-review';

export function ActionReviewDialog({
  review,
  id,
  onClose,
  onReload,
}: {
  review: ActionReview;
  id: string;
  onClose: () => void;
  onReload: () => Promise<void>;
}) {
  const [selected, setSelected] = useState(
    () => new Set(review.changes.flatMap((c, i) => (c.kind === 'add' ? [i] : []))),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function apply() {
    if (busy || !selected.size) return;
    setBusy(true);
    try {
      await api.actionItems.applyReview(id, review.token, [...selected]);
      await onReload();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <ModalShell
      size="lg"
      title="Review action items"
      onClose={onClose}
      busy={busy}
      className="p-6 overflow-y-auto"
    >
      <h2 className="text-xl font-semibold">Review action items</h2>
      <p className="my-2 text-sm text-ink-muted">
        Only new tasks are selected. Existing tasks keep their completion and export history. Select an update
        or removal to approve it.
      </p>
      {!review.changes.length && <p>No tasks found in these notes.</p>}
      <div className="max-h-[52vh] overflow-auto my-4">
        {review.changes.map(({ kind, previous, proposed }, i) => (
          <label
            key={previous?.id ?? i}
            className="flex items-start gap-3 py-3 border-t border-surface-border text-sm"
          >
            {kind !== 'keep' && (
              <input
                type="checkbox"
                className="mt-1"
                checked={selected.has(i)}
                disabled={busy}
                onChange={() =>
                  setSelected((old) => {
                    const next = new Set(old);
                    if (next.has(i)) next.delete(i);
                    else next.add(i);
                    return next;
                  })
                }
              />
            )}
            <span className="min-w-0 break-words">
              <strong className={kind === 'remove' ? 'text-danger-text' : 'text-brand-indigo'}>
                {{ add: 'Add', update: 'Update', remove: 'Remove if selected', keep: 'Unchanged' }[kind]}
              </strong>
              {previous && (
                <span className="block">
                  {[
                    previous.text,
                    previous.ownerName,
                    previous.dueDate,
                    previous.status === 'done' ? 'Completed' : '',
                    previous.exportedTo.length ? 'Exported' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              )}
              {proposed && kind !== 'keep' && (
                <span className="block">
                  {previous ? '→ ' : ''}
                  {[proposed.text, proposed.owner, proposed.due_date].filter(Boolean).join(' · ')}
                </span>
              )}
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-danger-text text-sm">
          {error}
        </p>
      )}
      <footer className="flex justify-end gap-2">
        <button className="btn-secondary" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn-primary"
          disabled={busy || !selected.size || !!error}
          onClick={() => void apply()}
        >
          Apply selected ({selected.size})
        </button>
      </footer>
    </ModalShell>
  );
}
