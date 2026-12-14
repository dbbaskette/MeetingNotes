import { useEffect, useState } from 'react';
import { api } from '../ipc/client';

import { OwnerField } from './OwnerField';
export function QuickAction({ onAdded, onClose }: { onAdded: () => void; onClose: () => void }) {
  const [picked, setPicked] = useState<string>();
  const [list, setList] = useState<{ id: string; title: string; startedAt: string | null }[]>([]);
  const [meeting, setMeeting] = useState(''),
    [text, setText] = useState(''),
    [owner, setOwner] = useState(''),
    [date, setDate] = useState('');
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void api.meetings
      .listPage({ filter: 'done', sort: 'newest', pageSize: 100 })
      .then((page) => {
        if (live) {
          setList(page.items);
          if (!page.items.length) setError('Complete a meeting to add an action.');
        }
      })
      .catch(() => setError('Unable to load recent meetings.'));
    return () => {
      live = false;
    };
  }, []);
  async function submit() {
    setBusy(true);
    try {
      await api.actionItems.create(meeting, {
        text: text.trim(),
        ...(picked ? { ownerSpeakerId: picked } : {}),
        ownerName: owner.trim() || null,
        dueDate: date || null,
      });
      onAdded();
    } catch {
      setError('Could not add this action. Check the meeting and try again.');
      setBusy(false);
    }
  }
  return (
    <form
      className="flex flex-wrap gap-2 mb-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) onClose();
      }}
    >
      <input
        className="input flex-1 min-w-44"
        aria-label="New action"
        placeholder="What needs to happen?"
        maxLength={2000}
        autoFocus
        required
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <select
        className="input !w-auto max-w-64"
        aria-label="Source meeting"
        value={meeting}
        required
        onChange={(e) => setMeeting(e.target.value)}
      >
        <option value="">Choose a recent meeting…</option>
        {list.map((m) => (
          <option key={m.id} value={m.id}>
            {m.startedAt?.slice(0, 10)} · {m.title}
          </option>
        ))}
      </select>
      <OwnerField
        value={owner}
        disabled={busy}
        onChange={(name, id) => {
          setOwner(name);
          setPicked(id);
        }}
      />
      <input
        className="input-sm"
        type="date"
        aria-label="Deadline"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      <button className="btn-primary" disabled={busy || !text.trim() || !meeting}>
        Add
      </button>
      <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>
        Cancel
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
