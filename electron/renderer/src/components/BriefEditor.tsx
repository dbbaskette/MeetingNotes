import { useEffect, useState } from 'react';
import { api } from '../ipc/client';
import { compareMeetings, type BriefLine, type Snapshot } from '../../../shared/briefing';
import { ModalShell } from './ModalShell';
import { requestNavigation } from '../lib/deep-link';

export function BriefEditor({
  title,
  lines,
  open,
}: {
  title: string;
  lines: BriefLine[];
  open: (row: BriefLine) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [chosen, choose] = useState(() => lines.slice(0, 8).map((_, i) => i));
  const [sources, setSources] = useState(false);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  function preview() {
    const entries = chosen.flatMap((i) => (lines[i] ? [lines[i]!] : []));
    setDraft(
      [
        title,
        ...entries.map(
          (l, i) => i + 1 + '. ' + l.topic + ' — ' + l.text + (sources ? '\nFrom ' + l.source : ''),
        ),
      ].join('\n\n'),
    );
    setMessage('');
  }
  async function save(copy: boolean) {
    if (!draft?.trim() || saving) return;
    setSaving(true);
    try {
      if (copy) {
        await navigator.clipboard.writeText(draft);
        setMessage('Brief copied.');
      } else
        setMessage(
          (await api.journal.saveBrief(draft))
            ? 'Saved a self-contained HTML file.'
            : 'Save cancelled.',
        );
    } catch {
      setMessage('Unable to save. Your preview is still here.');
    } finally {
      setSaving(false);
    }
  }
  if (draft !== null)
    return (
      <section className="brief-editor">
        <p>
          Review before sharing. Only the text below is copied or saved. Remove sensitive details
          here.
        </p>
        <textarea
          className="input"
          aria-label="Editable briefing"
          value={draft}
          maxLength={80000}
          rows={10}
          onChange={(e) => {
            setDraft(e.target.value);
            setMessage('');
          }}
        />
        <div className="flex gap-2 flex-wrap">
          <button
            className="btn-primary"
            disabled={saving || !draft.trim() || draft.length > 80000}
            onClick={() => void save(false)}
          >
            Save phone brief…
          </button>
          <button
            className="btn-secondary"
            disabled={saving || !draft.trim()}
            onClick={() => void save(true)}
          >
            Copy text
          </button>
          <button className="mn-link" disabled={saving} onClick={() => setDraft(null)}>
            Discard edits and reselect
          </button>
        </div>
        {draft.length > 80000 && <p role="alert">Shorten to 80,000 characters to save.</p>}
        <p role="status">{message}</p>
      </section>
    );
  if (!lines.length) return <p className="mn-help">No saved items for this brief.</p>;
  return (
    <section className="brief-editor">
      <div className="flex flex-wrap gap-3 items-center">
        <button className="btn-primary" disabled={!chosen.length} onClick={preview}>
          Preview brief · {chosen.length}
        </button>
        <button
          className="mn-link"
          onClick={() => choose(chosen.length ? [] : lines.map((_, i) => i))}
        >
          {chosen.length ? 'Clear selection' : 'Select all'}
        </button>
        <label>
          <input type="checkbox" checked={sources} onChange={(e) => setSources(e.target.checked)} />{' '}
          Include meeting titles
        </label>
      </div>
      <p className="mn-help">Select in agenda order. Edit the wording in Preview.</p>
      <div className="brief-lines">
        {lines.map((row, index) => (
          <div key={index} className="brief-line">
            <label>
              <input
                type="checkbox"
                checked={chosen.includes(index)}
                onChange={(e) =>
                  choose(e.target.checked ? [...chosen, index] : chosen.filter((n) => n !== index))
                }
              />
              <span>
                <small>
                  {chosen.includes(index) ? chosen.indexOf(index) + 1 + ' · ' : ''}
                  {row.topic}
                </small>
                {row.text}
              </span>
            </label>
            {row.meetingId ? (
              <button className="mn-link" onClick={() => open(row)}>
                {row.source} ↗
              </button>
            ) : (
              <span className="mn-help ml-6">{row.source}</span>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export function CompareDialog({ ids, close }: { ids: string[]; close: () => void }) {
  const [pair, setPair] = useState<Snapshot[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api.journal
      .compare(ids)
      .then((result) => {
        if (active) setPair(result);
      })
      .catch(() => {
        if (active) setError('Choose two completed meetings with saved notes.');
      });
    return () => {
      active = false;
    };
  }, [ids]);
  const [a, b] = pair;
  return (
    <ModalShell size="lg" title="Compare meetings" onClose={close} className="p-6 overflow-auto">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Compare meetings</h2>
        <button className="btn-secondary" onClick={close}>
          Close
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {a && b ? (
        <>
          <div className="compare-pair">
            {[a, b].map((m) => (
              <button
                key={m.id}
                className="mn-link"
                onClick={() => {
                  close();
                  requestNavigation({ kind: 'detail', id: m.id });
                }}
              >
                <small>{new Date(m.at).toLocaleDateString()}</small>
                {m.title} ↗
              </button>
            ))}
          </div>
          <p className="mn-help">
            Comparing exact wording in saved decisions, questions and tasks. An omitted item may
            still be open.
          </p>
          <BriefEditor
            title="Meeting comparison"
            lines={compareMeetings(a, b)}
            open={(row) => {
              close();
              requestNavigation({ kind: 'detail', id: row.meetingId, quote: row.quote });
            }}
          />
        </>
      ) : (
        !error && <p role="status">Reading saved meetings…</p>
      )}
    </ModalShell>
  );
}
