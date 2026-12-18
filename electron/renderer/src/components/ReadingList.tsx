import { useState, useEffect } from 'react';
import { api } from '../ipc/client';
import type { Reading } from '../../../shared/journal';
import { scheduleChanges, recurring } from '../../../shared/meeting-insights';
import { requestNavigation } from '../lib/deep-link';

function date(row: Pick<Reading, 'startedAt'>) {
  return row.startedAt
    ? new Date(row.startedAt).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : 'Undated';
}
export function ReadingList({
  groupId,
  onClose,
  speakerId,
  onRows,
  pendingOnly = false,
  showReview = true,
  showDecisions = true,
  showQuestions = true,
}: {
  groupId: string | null;
  onClose: () => void;
  speakerId?: string;
  onRows?: (rows: Reading[]) => void;
  pendingOnly?: boolean;
  showReview?: boolean;
  showDecisions?: boolean;
  showQuestions?: boolean;
}) {
  const [rows, setRows] = useState<Reading[]>([]);
  const [offset, setOffset] = useState(0);
  const [more, setMore] = useState(false);
  const [problem, setProblem] = useState('');
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState(pendingOnly ? 'Pending' : 'All');
  useEffect(() => {
    let active = true;
    setLoading(true);
    setProblem('');
    void api.journal
      .recent(groupId, offset, speakerId)
      .then((page) => {
        if (!active) return;
        setMore(page.length === 25);
        setRows((current) =>
          offset ? [...new Map([...current, ...page].map((r) => [r.id, r])).values()] : page,
        );
      })
      .catch(() => {
        if (active) setProblem('Could not read saved meeting notes.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [groupId, offset, speakerId]);
  useEffect(() => {
    onRows?.(rows);
  }, [onRows, rows]);
  const { questions, decisions } = recurring(rows);
  const [pending, setPending] = useState<Pick<Reading, 'id' | 'title' | 'startedAt'>[]>([]);
  useEffect(() => {
    if (!showReview) return;
    let active = true;
    void api.journal
      .pending(groupId, speakerId)
      .then((list) => {
        if (active) setPending(list);
      })
      .catch(() => {
        if (active) setProblem('Could not load outstanding reviews.');
      });
    return () => {
      active = false;
    };
  }, [groupId, speakerId, showReview]);
  const open = (m: Pick<Reading, 'id'>, quote?: string) => {
    onClose();
    requestNavigation({
      kind: 'detail',
      id: m.id,
      ...(quote ? { quote } : { target: 'review' as const }),
    });
  };
  const shown = decisions.filter((d) => filter === 'All' || d.entry.status === filter);
  const latest = rows[0],
    previous = rows[1];
  const dates =
    latest && previous ? scheduleChanges(previous.milestones ?? [], latest.milestones ?? []) : [];
  const changes = decisions.filter(
    (d) =>
      (d.meeting === latest && !previous?.decisions.includes(d.entry.source)) ||
      (d.entry.at &&
        previous?.startedAt &&
        Date.parse(d.entry.at) > Date.parse(previous.startedAt) &&
        d.entry.version > 1),
  );
  return (
    <div className="mn-readings">
      {!loading &&
        !problem &&
        showReview &&
        !pending.length &&
        !questions.length &&
        !decisions.length && <p className="mn-help">No outstanding reviews in this view.</p>}
      {problem && <p role="alert">{problem}</p>}
      {speakerId && (
        <>
          <h3>Meetings · {rows.length}</h3>
          {!rows.length && !loading && !problem && (
            <p className="mn-help">No completed meetings linked to this speaker.</p>
          )}
          {rows.map((m) => (
            <button
              key={m.id}
              className="mn-line mn-link w-full"
              onClick={() => requestNavigation({ kind: 'detail', id: m.id })}
            >
              <time>{date(m)}</time>
              <span>
                {m.title}
                <small>{m.groupName}</small>
              </span>
            </button>
          ))}
        </>
      )}
      {groupId && latest && (
        <>
          <h3>Since your last meeting</h3>
          <p className="mn-help">
            {previous ? date(previous) + ' → ' : ''}
            {date(latest)} · {changes.length} new or updated decisions ·{' '}
            {questions.filter((q) => q.sources.length > 1).length} recurring questions
          </p>
          {previous &&
            dates.map((pair) => (
              <div className="mn-decision" key={pair.after}>
                <strong>Changed date reference</strong>
                <button
                  className="mn-line mn-link w-full"
                  onClick={() => open(previous, pair.before)}
                >
                  <time>{date(previous)}</time>
                  {pair.before}
                </button>
                <button className="mn-line mn-link w-full" onClick={() => open(latest, pair.after)}>
                  <time>{date(latest)}</time>
                  {pair.after}
                </button>
              </div>
            ))}
          {decisions
            .filter((d) => d.entry.version > 1)
            .map(({ meeting, entry }) => (
              <details key={'history-' + meeting.id + entry.source}>
                <summary>Decision history · {entry.text}</summary>
                {meeting.history
                  .filter((e) => e.source === entry.source)
                  .sort((a, b) => a.version - b.version)
                  .map((e) => (
                    <button
                      key={e.version}
                      className="mn-line mn-link w-full"
                      onClick={() => open(meeting, e.source)}
                    >
                      <time>{new Date(e.at).toLocaleDateString()}</time>
                      <span>
                        {e.status} · {e.text}
                        <small>{meeting.title}</small>
                      </span>
                    </button>
                  ))}
              </details>
            ))}
          {changes.map(({ entry, meeting }) => (
            <button
              key={meeting.id + entry.source}
              className="mn-line mn-link w-full"
              onClick={() => open(meeting, entry.source)}
            >
              <span className="mn-tag">{entry.status}</span>
              <span>
                {entry.text}
                <small>
                  {meeting.title} · {date(meeting)}
                </small>
              </span>
            </button>
          ))}
        </>
      )}
      {showReview && pending.length > 0 && (
        <>
          <h3>Awaiting review · {pending.length}</h3>
          {(expanded ? pending : pending.slice(0, 4)).map((m) => (
            <button key={m.id} className="mn-line mn-link w-full" onClick={() => open(m)}>
              <time>{date(m)}</time>
              {m.title}
            </button>
          ))}
        </>
      )}
      {showReview && pending.length > 4 && (
        <button className="mn-link my-2" onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show fewer' : 'Show all ' + pending.length}
        </button>
      )}
      {pendingOnly && !shown.length && !loading && !problem && <p className="mn-help">No pending decisions in the loaded meetings.</p>}
      {showDecisions && (pendingOnly ? shown.length : decisions.length) > 0 && (
        <details open={!groupId}>
          <summary>
            {pendingOnly ? 'Pending decisions' : 'Decision log'} · {pendingOnly ? shown.length : decisions.length}
            {more && ' in loaded meetings'}
          </summary>
          {!pendingOnly && <select
            aria-label="Decision status"
            className="input !w-auto my-2"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            {['All', 'Pending', 'Confirmed', 'Revised', 'Superseded'].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>}
          {shown.map(({ meeting, entry }) => (
            <div className="mn-line" key={meeting.id + entry.source}>
              <span className="mn-tag">{entry.status}</span>
              <button
                className="mn-link flex-1"
                title="Open source, with recording time when quoted"
                onClick={() => open(meeting, entry.source)}
              >
                {entry.text}
                <small>
                  {meeting.title} · {date(meeting)}
                </small>
              </button>
              <button className="mn-muted" onClick={() => open(meeting)}>
                Review →
              </button>
            </div>
          ))}
        </details>
      )}
      {showQuestions && questions.length > 0 && (
        <details open>
          <summary>
            Unresolved questions · {questions.length}
            {more && ' in loaded meetings'}
          </summary>
          {questions.map(({ question, sources }) => (
            <div key={question} className="mn-line">
              <div>
                {question}
                <div className="flex gap-x-3 flex-wrap">
                  {sources.map((m) => (
                    <button className="mn-link" key={m.id} onClick={() => open(m, question)}>
                      {m.title} · {date(m)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </details>
      )}
      {loading && (
        <p className="mn-help" role="status">
          Reading saved meetings…
        </p>
      )}
      {more && (showReview || showDecisions || showQuestions || speakerId) && (
        <button
          className="btn-secondary my-3"
          disabled={loading}
          onClick={() => setOffset(offset + 25)}
        >
          Load earlier meetings · {rows.length} shown
        </button>
      )}
    </div>
  );
}
