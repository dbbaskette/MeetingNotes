import { useState, useEffect } from 'react';
import { api } from '../ipc/client';
import { possibleCarryovers, type MemoryTask, type TaskRevision } from '../../../shared/memory';
import { humanDate } from '../lib/due-date';

function label(t: Omit<TaskRevision, 'at'>) {
  return [
    t.text,
    t.owner || 'Needs owner',
    t.deadline ? humanDate(t.deadline) : 'No deadline',
    t.status === 'done' ? 'Closed' : 'Open',
  ].join(' · ');
}

export function TaskMemory({
  groupId,
  open,
  reload,
}: {
  groupId: string;
  open: (id: string) => void;
  reload: () => void;
}) {
  const [tasks, setTasks] = useState<MemoryTask[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void api.journal
      .memory(groupId)
      .then((rows) => {
        if (live) setTasks(rows);
      })
      .catch(() => {
        if (live) setError('Task history unavailable.');
      });
    return () => {
      live = false;
    };
  }, [groupId]);
  const links = possibleCarryovers(tasks);
  const changed = tasks.filter((task) => task.history.length || task.previous);
  async function connect(previous: string, current: string, undo = false) {
    setBusy(true);
    try {
      await api.journal.continueTask(groupId, previous, current, undo);
      reload();
    } catch {
      setError('Could not change this link. Reopen preparation to check the current tasks.');
      setBusy(false);
    }
  }
  if (!error && !links.length && !changed.length) return null;
  return (
    <section className="task-memory">
      <h3>Commitment history</h3>
      {error && <p role="alert">{error}</p>}
      {links.map(({ current, previous }) => (
        <div className="carryover" key={current.id}>
          <strong>Same commitment?</strong>
          {[previous, current].map((t) => (
            <button key={t.id} className="mn-line mn-link w-full" onClick={() => open(t.meetingId)}>
              <time>{new Date(t.startedAt).toLocaleDateString()}</time>
              <span>
                {label(t)}
                <small>{t.meeting}</small>
              </span>
            </button>
          ))}
          <button
            className="btn-secondary"
            disabled={busy}
            onClick={() => void connect(previous.id, current.id)}
          >
            Link and close older task
          </button>
        </div>
      ))}
      {changed.length > 0 && (
        <details>
          <summary>Changes and linked tasks · {changed.length}</summary>
          {changed.map((t) => {
            const prior = tasks.find((p) => p.id === t.previous);
            return (
              <article key={t.id} className="border-b border-surface-border py-3 space-y-2">
                <button className="mn-link block text-left" onClick={() => open(t.meetingId)}>
                  {label(t)} · {t.meeting} ↗
                </button>
                {prior && (
                  <button className="mn-link block text-left" onClick={() => open(prior.meetingId)}>
                    Continues {prior.meeting} · {label(prior)} ↗
                  </button>
                )}
                {t.previous && (
                  <button
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => void connect(t.previous!, t.id, true)}
                  >
                    Unlink and reopen older task
                  </button>
                )}
                {t.history.map((h, i) => (
                  <p key={i} className="mn-help">
                    Before {new Date(h.at).toLocaleString()} · {label(h)}
                  </p>
                ))}
              </article>
            );
          })}
        </details>
      )}
    </section>
  );
}
