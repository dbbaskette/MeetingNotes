import { useEffect, useState } from 'react';
import { api } from '../ipc/client';
import { ModalShell } from './ModalShell';
import { ReadingList } from './ReadingList';
import { requestNavigation } from '../lib/deep-link';
import type { PrivateMatch } from '../../../shared/journal';
import type { ActionPage } from '../../../shared/productivity';

const parts = [
  'Schedule',
  'My overdue tasks',
  'Waiting on others',
  'Review queue',
  'Decisions',
  'Open questions',
] as const;
type Part = (typeof parts)[number];
const preference = 'mn:today-sections';
function load(): Part[] {
  try {
    const saved = JSON.parse(localStorage.getItem(preference) ?? 'null');
    if (Array.isArray(saved)) return parts.filter((p) => saved.includes(p));
  } catch {
    /* optional */
  }
  return [...parts];
}
function Schedule() {
  const [events, setEvents] = useState<{ start: string; title: string }[]>([]);
  const [hint, setHint] = useState('Checking calendar…');
  useEffect(() => {
    let live = true;
    async function calendar() {
      const status = await api.permissions.calendar();
      if (!live) return;
      if (!status.enabled) {
        setHint('Enable calendar-aware recording in Settings to see upcoming meetings.');
        return;
      }
      const result = await api.permissions.calendarCheck();
      if (!live) return;
      if (!result.ok) {
        setHint(result.reason);
        return;
      }
      const items = [result.now, result.next].filter((item) => item !== null);
      setEvents(items);
      setHint(items.length ? '' : 'No current or upcoming meeting found.');
    }
    void calendar().catch(() => {
      if (live) setHint('Calendar unavailable.');
    });
    return () => {
      live = false;
    };
  }, []);
  return (
    <>
      <h3>Up next</h3>
      {hint && <p className="mn-help">{hint}</p>}
      {events.map((item) => (
        <div className="mn-line" key={item.start + item.title}>
          <time>
            {new Date(item.start).toLocaleString(undefined, {
              weekday: 'short',
              hour: 'numeric',
              minute: '2-digit',
            })}
          </time>
          {item.title}
        </div>
      ))}
    </>
  );
}
function Commitments({ waiting, onClose }: { waiting: boolean; onClose: () => void }) {
  const [page, setPage] = useState<ActionPage>();
  const [offset, setOffset] = useState(0);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    let live = true;
    void api.actionItems
      .list(waiting ? { owner: 'all', waiting: true, offset } : { owner: 'mine', due: 'overdue', offset })
      .then((p) => {
        if (live) setPage(p);
      })
      .catch(() => {
        if (live) setProblem(true);
      });
    return () => {
      live = false;
    };
  }, [offset, waiting]);
  return (
    <>
      <h3>
        {waiting ? 'Waiting on others' : 'My overdue tasks'}
        {page?.identified ? ' · ' + page.total : ''}
      </h3>
      {problem ? (
        <p>Could not load actions.</p>
      ) : !page ? (
        <p role="status">Loading…</p>
      ) : !page.identified ? (
        <p className="mn-help">Identify yourself in Settings to separate your tasks from other owners.</p>
      ) : (
        <>
          {!page.total && <p className="mn-help">All caught up.</p>}
          {page.items.map((t) => (
            <button
              key={t.id}
              className="mn-line mn-link w-full"
              onClick={() => {
                onClose();
                requestNavigation({ kind: 'detail', id: t.meetingId, target: 'actions' });
              }}
            >
              <time>{t.dueDate ?? 'No date'}</time>
              <span>
                {t.text}
                <small>
                  {t.ownerName} · {t.meetingTitle}
                </small>
              </span>
            </button>
          ))}
          {offset > 0 && (
            <button className="btn-secondary" onClick={() => setOffset(offset - 100)}>
              Previous
            </button>
          )}
          {offset + page.items.length < page.total && (
            <button className="btn-secondary" onClick={() => setOffset(offset + 100)}>
              Next
            </button>
          )}
        </>
      )}
    </>
  );
}
function SearchNotes({ onClose }: { onClose: () => void }) {
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<PrivateMatch[]>();
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    let live = true;
    setHits(undefined);
    setProblem(false);
    if (!term.trim()) return;
    const timer = setTimeout(
      () =>
        void api.journal
          .personal(term)
          .then((list) => {
            if (live) setHits(list);
          })
          .catch(() => {
            if (live) setProblem(true);
          }),
      240,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term]);
  return (
    <details>
      <summary>Search my private notes</summary>
      <p className="mn-help my-2">
        Searches only saved My notes on this Mac. Results stay out of global search, exports and AI.
      </p>
      <input
        className="input"
        type="search"
        maxLength={200}
        aria-label="Search my private notes"
        placeholder="Find a reminder…"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
      />
      {problem && <p role="alert">Search unavailable.</p>}
      {hits?.length === 0 && <p>No matches</p>}
      {hits?.map((hit) => (
        <button
          key={hit.id}
          className="mn-line mn-link w-full"
          onClick={() => {
            onClose();
            requestNavigation({ kind: 'detail', id: hit.id, target: 'personal' });
          }}
        >
          <span>
            {hit.title}
            <small>{hit.snippet}</small>
          </span>
        </button>
      ))}
    </details>
  );
}
export function Today({
  groups,
  onPrepare,
  onClose,
}: {
  groups: readonly { id: string; name: string }[];
  onPrepare: (id: string) => void;
  onClose: () => void;
}) {
  const [visible, setVisible] = useState(load);
  const [options, setOptions] = useState(false);
  const has = (p: Part) => visible.includes(p);
  function toggle(p: Part) {
    const next = has(p) ? visible.filter((x) => x !== p) : [...visible, p];
    setVisible(next);
    try {
      localStorage.setItem(preference, JSON.stringify(next));
    } catch {
      /* optional */
    }
  }
  return (
    <ModalShell size="lg" className="mn-sheet" labelledBy="mn-today-title" onClose={onClose}>
      <header>
        <div className="flex-1">
          <small>
            {new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
          </small>
          <h2 id="mn-today-title">Today</h2>
        </div>
        <button className="mn-link" aria-expanded={options} onClick={() => setOptions(!options)}>
          Customize
        </button>
        <button className="btn-secondary" onClick={onClose}>
          Close
        </button>
      </header>
      <section>
        {options && (
          <fieldset className="grid grid-cols-2 gap-3 mb-4">
            {parts.map((p) => (
              <label key={p}>
                <input type="checkbox" checked={has(p)} onChange={() => toggle(p)} /> {p}
              </label>
            ))}
          </fieldset>
        )}
        {has('Schedule') && <Schedule />}
        {groups.length > 0 && (
          <select
            className="input my-3"
            value=""
            aria-label="Prepare next meeting"
            onChange={(e) => {
              if (e.target.value) {
                onClose();
                onPrepare(e.target.value);
              }
            }}
          >
            <option value="">Prepare next meeting by group…</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        )}
        <SearchNotes onClose={onClose} />
        {has('My overdue tasks') && <Commitments waiting={false} onClose={onClose} />}
        {has('Waiting on others') && <Commitments waiting onClose={onClose} />}
        {(has('Review queue') || has('Decisions') || has('Open questions')) && (
          <ReadingList
            groupId={null}
            onClose={onClose}
            showReview={has('Review queue')}
            showDecisions={has('Decisions')}
            showQuestions={has('Open questions')}
          />
        )}
      </section>
    </ModalShell>
  );
}
