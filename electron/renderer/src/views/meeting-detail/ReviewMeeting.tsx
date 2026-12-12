import { useState, useEffect } from 'react';
import { api } from '../../ipc/client';
import { sections, decisionList, stamp, quoteTime } from '../../../../shared/meeting-insights';
import type { Journal, JournalEdit, DecisionEvent } from '../../../../shared/journal';
import type { MeetingDetail } from './types';
import type { TranscriptLine } from '../../lib/transcript-lines';

type Change = (edit: JournalEdit) => Promise<boolean>;
function Decision({
  entry,
  history,
  change,
  seconds,
  jump,
}: {
  entry: DecisionEvent;
  history: DecisionEvent[];
  change: Change;
  seconds?: number;
  jump: (s: number) => void;
}) {
  const [text, setText] = useState(entry.text);
  const [editing, setEditing] = useState(false);
  const update = async (status: DecisionEvent['status']) => {
    if (
      await change({
        op: 'decision',
        source: entry.source,
        text: editing ? text.trim() : entry.text,
        status,
        version: entry.version,
      })
    )
      setEditing(false);
  };
  return (
    <div className="mn-decision">
      <div className="flex items-center gap-2">
        <span className="mn-tag">{entry.status}</span>
        {seconds !== undefined && (
          <button className="mn-link" onClick={() => jump(seconds)}>
            Play {stamp(seconds)}
          </button>
        )}
      </div>
      {editing ? (
        <input
          className="input my-2"
          aria-label="Revised decision"
          value={text}
          maxLength={4000}
          onChange={(e) => setText(e.target.value)}
        />
      ) : (
        <p className="my-2">{entry.text}</p>
      )}
      <div className="flex gap-3 flex-wrap">
        {editing ? (
          <>
            <button
              className="btn-primary"
              disabled={!text.trim() || text.trim() === entry.text}
              onClick={() => void update('Revised')}
            >
              Save revision
            </button>
            <button
              className="mn-muted"
              onClick={() => {
                setText(entry.text);
                setEditing(false);
              }}
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            {entry.status !== 'Confirmed' && (
              <button className="mn-link" onClick={() => void update('Confirmed')}>
                Confirm
              </button>
            )}
            <button className="mn-muted" onClick={() => setEditing(true)}>
              Revise
            </button>
            {entry.status !== 'Superseded' && (
              <button className="mn-muted" onClick={() => void update('Superseded')}>
                Mark superseded
              </button>
            )}
          </>
        )}
      </div>
      {history.length > 0 && (
        <details className="mn-help mt-2">
          <summary>History · {history.length}</summary>
          {history.map((ev) => (
            <p className="py-1" key={ev.version}>
              {new Date(ev.at).toLocaleString()} · {ev.status} · {ev.text}
            </p>
          ))}
          <p>Original · {entry.source}</p>
        </details>
      )}
    </div>
  );
}

export function ReviewMeeting({
  meeting: m,
  journal,
  change,
  lines,
  jump,
  open,
}: {
  meeting: MeetingDetail;
  journal: Journal;
  change: Change;
  lines: TranscriptLine[];
  jump: (s: number) => void;
  open: (target: 'actions' | 'speakers' | 'summary') => void;
}) {
  const [matches, setMatches] = useState<number | null>(null);
  const [custom, setCustom] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    void api.terminology
      .preview({ meetingId: m.id, artifact: 'meeting' })
      .then((result) => {
        if (active) setMatches(result?.matches?.length ?? 0);
      })
      .catch(() => {
        if (active) setMatches(-1);
      });
    return () => {
      active = false;
    };
  }, [m.id]);
  const voices = m.speakers.filter(
    (s) => s.needsReview ?? (!s.displayName || s.state === 'probable' || s.state === 'unknown'),
  );
  const { decisions, questions } = sections(m.summaryMd ?? '');
  const log = decisionList(decisions, journal.history);
  const tasks = m.actionItems.filter((t) => t.status === 'open');
  const missing = tasks.filter((t) => !t.ownerName || !t.dueDate);
  return (
    <>
      <p className="mn-help">
        Review is optional. Use the saved notes to verify decisions and check assignments before you finish.
      </p>
      {voices.length > 0 && (
        <button className="mn-line w-full mn-link" onClick={() => open('speakers')}>
          Review {voices.length} uncertain {voices.length === 1 ? 'voice' : 'voices'} →
        </button>
      )}
      {matches !== null && matches !== 0 && (
        <button className="mn-line w-full mn-link" onClick={() => open('summary')}>
          {matches > 0
            ? matches + ' terminology suggestions · Find & Replace → Suggestions'
            : 'Check terminology in Find & Replace'}{' '}
          →
        </button>
      )}
      {tasks.length > 0 && (
        <>
          <h3>Commitments · {tasks.length}</h3>
          {tasks.map((t) => (
            <button className="mn-line w-full mn-link" key={t.id} onClick={() => open('actions')}>
              <span className="flex-1">
                {t.text}
                <small>
                  {t.ownerName || 'Needs owner'} · {t.dueDate || 'No deadline'}
                </small>
              </span>
              Edit →
            </button>
          ))}
          {missing.length > 0 && <p className="mn-help">{missing.length} missing an owner or deadline</p>}
        </>
      )}
      <h3>Decision log</h3>
      {log.map((e) => (
        <Decision
          key={e.source + ':' + e.version}
          entry={e}
          history={journal.history.filter((h) => h.source === e.source)}
          change={change}
          seconds={quoteTime(lines, e.source)}
          jump={jump}
        />
      ))}
      <form
        className="flex gap-2 my-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!custom.trim()) return;
          if (log.some((l) => l.source === custom.trim())) {
            setNotice('Already in the log');
            return;
          }
          if (
            await change({
              op: 'decision',
              source: custom.trim(),
              text: custom.trim(),
              status: 'Confirmed',
              version: 0,
            })
          ) {
            setCustom('');
            setNotice('');
          }
        }}
      >
        <input
          className="input flex-1"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          maxLength={4000}
          placeholder="Add a decision…"
          aria-label="New decision"
        />
        <button className="btn-secondary" disabled={!custom.trim()}>
          Add decision
        </button>
      </form>
      {notice}
      {!!questions.length && (
        <>
          <h3>Open questions</h3>
          {questions.map((q) => (
            <label key={q} className="mn-line">
              <input
                type="checkbox"
                checked={journal.resolved.includes(q)}
                onChange={(e) => void change({ op: 'resolve', source: q, value: e.target.checked })}
              />
              <span className={journal.resolved.includes(q) ? 'line-through' : ''}>{q}</span>
            </label>
          ))}
        </>
      )}
      <div className="mn-foot">
        <span className="mn-help">
          {journal.reviewed
            ? 'Meeting reviewed'
            : 'Mark reviewed after checking assignments. Decision statuses stay as shown.'}
        </span>
        <button
          className={journal.reviewed ? 'btn-secondary' : 'btn-primary'}
          onClick={() => void change({ op: 'review', value: !journal.reviewed })}
        >
          {journal.reviewed ? 'Reopen review' : 'Mark reviewed'}
        </button>
      </div>
    </>
  );
}
