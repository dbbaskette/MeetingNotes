import { useEffect, useState } from 'react';
import { api } from '../ipc/client';
import { APP_SHELL_CLASS } from './AppHeader';
import type { NavTarget } from './AppNav';
import type { SearchSeed } from './SearchPalette';
import { MeetingContinuity } from './MeetingContinuity';
import { GroupBrief } from './GroupBrief';
import { useGroupsStore } from '../store/groups';
import { matchedSeries } from '../../../shared/meeting-insights';
import { ReadingList } from './ReadingList';
import { humanDate } from '../lib/due-date';
import { requestNavigation } from '../lib/deep-link';

import type { ActionPage, GroupBrief as Brief } from '../../../shared/productivity';

const parts = [
  'Schedule',
  'Due today',
  'Reminders',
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
type Group = { id: string; name: string };
function Preparation({ group, event, prepare }: {
  group?: Group; event: { start: string; seriesId?: string }; prepare: (id: string) => void;
}) {
  const [brief, setBrief] = useState<Brief>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const load = async () => {
      if (event.seriesId) return api.journal.seriesBrief(event.seriesId, event.start);
      if (group) return api.groups.brief(group.id);
    };
    void load().then(value => {
      if (live) { setBrief(value); setFailed(false); }
    }).catch(() => { if (live) { setBrief(undefined); setFailed(true); } });
    return () => { live = false; };
  }, [event, group]);
  const latest = brief?.meetings[0];
  if (!group && !latest && !failed) return null;
  return (
    <div className="prep-preview">
      {failed && <p>Couldn’t load previous meetings.</p>}
      {latest && <button className="mn-link" onClick={() => requestNavigation({ kind: 'detail', id: latest.id })}>
        Last meeting · {latest.startedAt ? new Date(latest.startedAt).toLocaleDateString() : latest.title} →
      </button>}
      {latest?.overview && <p className="line-clamp-3">{latest.overview}</p>}
      {brief && <MeetingContinuity brief={brief} />}
      {group && <button className="mn-link" onClick={() => prepare(group.id)}>
        Prepare for {group.name} →
      </button>}
    </div>
  );
}
function Schedule({
  groups,
  prepare,
  history,
}: {
  groups: Group[];
  prepare: (id: string) => void;
  history: Series[];
}) {
  const [events, setEvents] = useState<
    { start: string; title: string; seriesId?: string; linkedGroup?: string | null }[]
  >([]);
  const [hint, setHint] = useState('Checking calendar…');
  useEffect(() => {
    let live = true;
    async function calendar() {
      const status = await api.permissions.calendar();
      if (!live) return;
      if (!status.enabled) {
        setEvents([]);
        setHint('Enable calendar-aware recording in Settings to see upcoming meetings.');
        return;
      }
      const result = await api.permissions.calendarCheck();
      if (!live) return;
      if (!result.ok) {
        setEvents([]);
        setHint(result.reason);
        return;
      }
      const items = result.upcoming ?? [result.now, result.next].filter((item) => item !== null);
      const matches = new Map<string, string | null>();
      await Promise.all(
        [...new Set(items.flatMap((item) => (item.seriesId ? [item.seriesId] : [])))].map(
          async (id) => {
            matches.set(id, await api.journal.series(id).catch(() => null));
          },
        ),
      );
      if (!live) return;
      setEvents(
        items.map((item) => ({
          ...item,
          linkedGroup: item.seriesId ? matches.get(item.seriesId) : undefined,
        })),
      );
      setHint(items.length ? '' : 'No current or upcoming meeting found.');
    }
    const refresh = () =>
      void calendar().catch(() => {
        if (live) {
          setEvents([]);
          setHint('Calendar unavailable.');
        }
      });
    refresh();
    const timer = setInterval(refresh, 120000);
    return () => {
      clearInterval(timer);
      live = false;
    };
  }, []);
  return (
    <>
      <h3>Up next</h3>
      {hint && <p className="mn-help">{hint}</p>}
      {events.map((item, index) => {
        const group = item.seriesId
          ? groups.find((g) => g.id === item.linkedGroup)
          : matchedSeries(item.title, groups, history);
        return (
          <div key={item.start + item.title + index}>
            <div className="mn-line">
              <time>
                {new Date(item.start).toLocaleString(undefined, {
                  weekday: 'short',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </time>
              <strong>
                {item.title}
                {item.linkedGroup && group && <small>Recurring · {group.name}</small>}
              </strong>
            </div>
            {(group || item.seriesId) && <Preparation key={item.seriesId ?? group?.id} event={item} group={group} prepare={prepare} />}
          </div>
        );
      })}
      {groups.length > 0 && (
        <select
          className="input my-3"
          value=""
          aria-label="Prepare next meeting"
          onChange={(e) => {
            if (e.target.value) prepare(e.target.value);
          }}
        >
          <option value="">Prepare a group meeting…</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

export function Commitments({
  kind,
  speakerId,
}: {
  kind: 'waiting' | 'mine' | 'person' | 'unassigned' | 'today' | 'reminders';
  speakerId?: string;
}) {
  const needsIdentity = kind === 'waiting' || kind === 'mine' || kind === 'today';
  const [page, setPage] = useState<ActionPage>();
  const [offset, setOffset] = useState(0);
  const [problem, setProblem] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const changed = () => setRefresh((n) => n + 1);
    const timer = setInterval(() => {
      if (!document.hidden) changed();
    }, 60000);
    window.addEventListener('focus', changed);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', changed);
    };
  }, []);
  useEffect(() => {
    let live = true;
    setProblem(false);
    void api.actionItems
      .list(
        kind === 'person'
          ? { speakerId, offset }
          : kind === 'unassigned'
            ? { unassigned: true, offset }
            : kind === 'waiting'
              ? { owner: 'all', waiting: true, offset }
              : kind === 'reminders'
                ? { owner: 'all', due: 'reminders', offset }
                : { owner: 'mine', due: kind === 'today' ? 'today' : 'overdue', offset },
      )
      .then((p) => {
        if (live) setPage(p);
      })
      .catch(() => {
        if (live) setProblem(true);
      });
    return () => {
      live = false;
    };
  }, [offset, kind, speakerId, refresh]);
  if (
    page &&
    !problem &&
    !offset &&
    !page.total &&
    kind !== 'person' &&
    (!needsIdentity || page.identified || kind !== 'today')
  )
    return null;
  const items = [...(page?.items ?? [])];
  if (kind === 'waiting')
    items.sort((a, b) => (a.ownerName ?? '').localeCompare(b.ownerName ?? ''));
  return (
    <>
      <h3>
        {
          {
            today: 'Due today',
            reminders: 'Reminders',
            waiting: 'Waiting on others',
            mine: 'My overdue tasks',
            person: 'Open commitments',
            unassigned: 'Unassigned tasks',
          }[kind]
        }
        {page && (!needsIdentity || page.identified) ? ' · ' + page.total : ''}
      </h3>
      {problem ? (
        <p>Could not load actions.</p>
      ) : !page ? (
        <p role="status">Loading…</p>
      ) : needsIdentity && !page.identified ? (
        <button
          className="mn-link"
          onClick={() => requestNavigation({ kind: 'settings', section: 'Organization' })}
        >
          Choose your name in Settings →
        </button>
      ) : (
        <>
          {!page.total && <p className="mn-help">All caught up.</p>}
          <div className="commitment-list">
            {items.map((t) => (
              <button
                key={t.id}
                className="mn-line mn-link w-full"
                onClick={() => {
                  requestNavigation({ kind: 'detail', id: t.meetingId, target: 'actions' });
                }}
              >
                <time>
                  {kind === 'reminders' && t.reminderDate
                    ? humanDate(t.reminderDate)
                    : t.dueDate
                      ? humanDate(t.dueDate)
                      : 'No date'}
                </time>
                <span>
                  {t.text}
                  <small>
                    {t.ownerName} · {t.meetingTitle}
                  </small>
                </span>
              </button>
            ))}
          </div>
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
type Series = { title: string; groupId: string | null };
export function Today({
  onNav,
  onSearch,
}: {
  onNav: (target: NavTarget) => void;
  onSearch: (seed: SearchSeed) => void;
}) {
  const groups = useGroupsStore((s) => s.groups);
  const [series, setSeries] = useState<Series[]>([]);
  const [groupId, prepare] = useState<string | null>(null);
  const group = groups.find((g) => g.id === groupId);
  const [visible, setVisible] = useState(load);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision((n) => n + 1);
    const off = api.pipeline.onMeetingStageChange(refresh);
    window.addEventListener('focus', refresh);
    return () => {
      off();
      window.removeEventListener('focus', refresh);
    };
  }, []);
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
    <div className={APP_SHELL_CLASS}>
      <main className="desk today">
        <header className="desk-title">
          <div>
            <p className="mn-help">
              {new Date().toLocaleDateString(undefined, {
                weekday: 'long',
                month: 'long',
                day: 'numeric',
              })}
            </p>
            <h2>Today</h2>
          </div>
          <button className="mn-link" aria-expanded={options} onClick={() => setOptions(!options)}>
            Customize
          </button>
          <button className="btn-secondary" onClick={() => onSearch({ privateNotes: true })}>
            Search my notes
          </button>
          <button className="btn-primary" onClick={() => onSearch({})}>
            Ask my library
          </button>
        </header>
        {options && (
          <fieldset className="grid grid-cols-3 gap-3 my-4">
            {parts.map((p) => (
              <label key={p}>
                <input type="checkbox" checked={has(p)} onChange={() => toggle(p)} /> {p}
              </label>
            ))}
          </fieldset>
        )}
        {!visible.length && <p className="mn-help">Use Customize to choose what appears here.</p>}
        <div className="today-grid">
          {visible.some((x) => parts.slice(0, 5).includes(x)) && (
            <div>
              {has('Schedule') && <Schedule groups={groups} prepare={prepare} history={series} />}
              {has('Due today') && <Commitments kind="today" />}
              {has('Reminders') && <Commitments kind="reminders" />}
              {has('My overdue tasks') && <Commitments kind="mine" />}
              {has('Waiting on others') && <Commitments kind="waiting" />}
              <button className="mn-link my-4" onClick={() => onNav('actions')}>
                Manage actions →
              </button>
            </div>
          )}
          <div>
            {has('Review queue') && (
              <>
                <div className="flex items-baseline justify-between">
                  <h3>Review inbox</h3>
                  <button
                    className="mn-link"
                    onClick={() => onSearch({ facets: { status: 'awaiting_user' } })}
                  >
                    Check speakers →
                  </button>
                </div>
                <button
                  className="mn-link"
                  onClick={() => onSearch({ facets: { status: 'failed' } })}
                >
                  Check failed processing →
                </button>
                <Commitments kind="unassigned" />
              </>
            )}
            {(has('Review queue') ||
              has('Decisions') ||
              has('Open questions') ||
              has('Schedule')) && (
              <ReadingList
                key={revision}
                groupId={null}
                onRows={setSeries}
                onClose={() => {}}
                showReview={has('Review queue')}
                showDecisions={has('Decisions')}
                showQuestions={has('Open questions')}
              />
            )}
          </div>
        </div>
      </main>
      {group && (
        <GroupBrief
          id={group.id}
          name={group.name}
          onOpen={(id) => requestNavigation({ kind: 'detail', id })}
          onClose={() => prepare(null)}
        />
      )}
    </div>
  );
}
