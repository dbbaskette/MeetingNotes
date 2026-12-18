import { ReadingList } from '../components/ReadingList';
import { useCallback, useEffect, useState } from 'react';
import { OwnerField } from '../components/OwnerField';
import { QuickAction } from '../components/QuickAction';
import { humanDate, postpone } from '../lib/due-date';
import { api } from '../ipc/client';
import type { NavTarget } from '../components/AppNav';
import { APP_SHELL_CLASS } from '../components/AppHeader';
import { Icon } from '../components/icons';
import { useToast } from '../components/Toasts';
import { requestNavigation } from '../lib/deep-link';
import type { ActionFilter, ActionPage, LiveAction } from '../../../shared/productivity';

const UNGROUPED = '__ungrouped__';
const stripIpc = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    '',
  );

/** Local date as YYYY-MM-DD, `days` from today. */
function localDate(days = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function ActionsView({
  onNav,
  onOpen,
  initialGroupId,
}: {
  onNav: (target: NavTarget) => void;
  onOpen: (id: string) => void;
  /** Deep link from "Prepare next meeting": start filtered to this group and to everyone's actions. */
  initialGroupId?: string | null;
}): React.JSX.Element {
  const [filter, setFilter] = useState<ActionFilter>(() =>
    initialGroupId
      ? { owner: 'all', due: 'all', offset: 0, groupId: initialGroupId }
      : { owner: 'mine', due: 'all', offset: 0 },
  );
  const [showPending, setShowPending] = useState(false);
  const [data, setData] = useState<ActionPage | null>(null),
    [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState(''),
    [refreshing, setRefreshing] = useState(true),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [groupBy, setGroupBy] = useState<'none' | 'ownerName' | 'meetingTitle' | 'groupName'>(
    'none',
  );
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [batchDate, setBatchDate] = useState('');
  const rows = [...(data?.items ?? [])];
  if (groupBy !== 'none') rows.sort((a, b) => (a[groupBy] ?? '').localeCompare(b[groupBy] ?? ''));
  async function bulk(date?: string) {
    const selected = rows.filter((item) => picked.includes(item.id) && !item.processing);
    if (!selected.length) return;
    setBusy('batch');
    const failed: string[] = [];
    for (const item of selected) {
      try {
        if (date) await api.actionItems.update(item.id, { dueDate: date });
        else await api.actionItems.setStatus(item.id, 'done');
      } catch {
        failed.push(item.id);
      }
    }
    setPicked(failed);
    setBusy(null);
    setSelecting(!!failed.length);
    reload();
    toast.show({
      message: failed.length
        ? failed.length + ' actions could not be updated. Review your selection.'
        : selected.length + ' actions updated',
      variant: failed.length ? 'error' : 'default',
    });
  }
  useEffect(() => {
    const add = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key === 'Enter' &&
        !event.defaultPrevented &&
        !(event.target as HTMLElement)?.closest('form,input,textarea,[contenteditable=true]')
      ) {
        event.preventDefault();
        setAdding(true);
      }
    };
    window.addEventListener('keydown', add);
    return () => window.removeEventListener('keydown', add);
  }, []);
  const loadingInitial = refreshing && data === null;
  const reload = useCallback((): void => setRevision((value) => value + 1), []);
  useEffect(() => {
    void api.groups
      .list()
      .then((result) => setGroups(result.groups))
      .catch((error) => setError(stripIpc(error)));
  }, []);
  useEffect(() => {
    const off = api.pipeline.onMeetingStageChange(reload);
    const timer = window.setInterval(() => {
      if (!document.hidden) reload();
    }, 15000);
    return () => {
      off();
      window.clearInterval(timer);
    };
  }, [reload]);
  useEffect(() => {
    let alive = true;
    setRefreshing(true);
    setError('');
    void api.actionItems
      .list(filter)
      .then((value) => {
        if (alive) setData(value);
      })
      .catch((error) => {
        if (alive) setError(stripIpc(error));
      })
      .finally(() => {
        if (alive) setRefreshing(false);
      });
    return () => {
      alive = false;
    };
  }, [filter, revision]);
  // The previous page stays on screen while the next loads, so the owner list
  // (and the selected owner) never blank out between filter changes.
  function change(patch: Partial<ActionFilter>): void {
    setPicked([]);
    setEditing(null);
    setFilter((current) => ({ ...current, ...patch, offset: 0 }));
  }

  /** Complete a task. It leaves the open list at once, so offer Undo (#298). */
  async function complete(item: LiveAction): Promise<void> {
    setBusy(item.id);
    setError('');
    try {
      await api.actionItems.setStatus(item.id, 'done');
      setData(
        (current) =>
          current && {
            ...current,
            items: current.items.filter((row) => row.id !== item.id),
            total: Math.max(0, current.total - 1),
          },
      );
      toast.show({
        message: `Completed: ${item.text.slice(0, 60)}${item.text.length > 60 ? '…' : ''}`,
        durationMs: 8000,
        action: {
          label: 'Undo',
          onClick: async () => {
            try {
              await api.actionItems.setStatus(item.id, 'open');
              reload();
            } catch (cause) {
              toast.show({ message: `Could not undo: ${stripIpc(cause)}`, variant: 'error' });
            }
          },
        },
      });
      reload();
    } catch (cause) {
      setError(stripIpc(cause));
    } finally {
      setBusy(null);
    }
  }
  async function update(
    item: LiveAction,
    patch: {
      reminderDate?: string | null;
      text?: string;
      ownerName?: string | null;
      dueDate?: string | null;
    },
    done?: string,
  ): Promise<boolean> {
    setBusy(item.id);
    setError('');
    try {
      await api.actionItems.update(item.id, patch);
      if (done) toast.show({ message: done, durationMs: 3000 });
      reload();
      return true;
    } catch (cause) {
      setError(stripIpc(cause));
      return false;
    } finally {
      setBusy(null);
    }
  }
  async function remove(item: LiveAction): Promise<void> {
    setBusy(item.id);
    setError('');
    try {
      const token = await api.actionItems.delete(item.id);
      setEditing(null);
      reload();
      toast.show({
        message: 'Action deleted',
        durationMs: 8000,
        ...(token
          ? {
              action: {
                label: 'Undo',
                onClick: async () => {
                  try {
                    if (!(await api.actionItems.undoDelete(token)))
                      throw new Error('Undo expired or the meeting changed.');
                    reload();
                  } catch (cause) {
                    toast.show({ message: `Could not undo: ${stripIpc(cause)}`, variant: 'error' });
                  }
                },
              },
            }
          : {}),
      });
    } catch (cause) {
      setError(stripIpc(cause));
    } finally {
      setBusy(null);
    }
  }

  const today = localDate();
  const groupValue = filter.ungrouped ? UNGROUPED : (filter.groupId ?? '');
  return (
    <div className={APP_SHELL_CLASS}>
      <div className="action-controls shrink-0 pb-3 border-b border-surface-border">
        <div className="desk-title">
          <div>
            <h2>Actions</h2>
            <p className="mn-help" role="status">
              {data
                ? data.total + ' open action' + (data.total === 1 ? '' : 's')
                : 'Across all meeting dates'}
            </p>
          </div>
          <button
            className="btn-primary"
            title="Add action (⌘ Enter)"
            onClick={() => setAdding(true)}
          >
            + Add action
          </button>
          <button
            className="btn-secondary"
            disabled={!!busy}
            onClick={() => {
              setSelecting(!selecting);
              setPicked([]);
            }}
          >
            {selecting ? 'Cancel selection' : 'Select'}
          </button>
          <button type="button" className="btn-secondary" onClick={reload} disabled={refreshing}>
            Refresh
          </button>
        </div>
        {adding && (
          <QuickAction
            onClose={() => setAdding(false)}
            onAdded={() => {
              setAdding(false);
              change({ owner: 'all', groupId: undefined, ungrouped: false, due: 'all', repeated: false });
              reload();
              toast.show({ message: 'Action added' });
            }}
          />
        )}
        {selecting && (
          <div className="flex flex-wrap items-center gap-2 mb-3 text-sm">
            <button
              className="mn-link"
              onClick={() => setPicked(rows.filter((row) => !row.processing).map((row) => row.id))}
            >
              Select page
            </button>
            <button
              className="btn-secondary"
              disabled={!!busy || !picked.length}
              onClick={() => void bulk()}
            >
              Complete selected ({picked.length})
            </button>
            <input
              aria-label="New deadline"
              className="input-sm"
              type="date"
              value={batchDate}
              onChange={(event) => setBatchDate(event.target.value)}
            />
            <button
              className="btn-secondary"
              disabled={!batchDate || !!busy || !picked.length}
              onClick={() => void bulk(batchDate)}
            >
              Set deadline
            </button>
          </div>
        )}
        <div className="flex flex-wrap gap-3 text-sm">
          <label>
            Owner{' '}
            <select
              className="input !w-auto"
              value={filter.owner}
              onChange={(event) => change({ owner: event.target.value })}
            >
              <option value="mine">My actions</option>
              <option value="all">Everyone</option>
              {/* Keep a selected owner listed even if their last open action was just completed. */}
              {[
                ...new Set([
                  ...(data?.owners ?? []),
                  ...(filter.owner && filter.owner !== 'mine' && filter.owner !== 'all'
                    ? [filter.owner]
                    : []),
                ]),
              ].map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Group{' '}
            <select
              className="input !w-auto"
              value={groupValue}
              onChange={(event) =>
                change(
                  event.target.value === UNGROUPED
                    ? { groupId: undefined, ungrouped: true }
                    : { groupId: event.target.value || undefined, ungrouped: undefined },
                )
              }
            >
              <option value="">All groups</option>
              <option value={UNGROUPED}>Ungrouped</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Arrange{' '}
            <select
              className="input !w-auto"
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value as typeof groupBy)}
            >
              <option value="none">Deadline</option>
              <option value="ownerName">Owner</option>
              <option value="groupName">Group</option>
              <option value="meetingTitle">Meeting</option>
            </select>
          </label>
          <div role="group" aria-label="Due date" className="scope-switch">
            {(['all', 'today', 'overdue', 'soon', 'undated', 'reminders'] as const).map((due) => (
              <button key={due} aria-pressed={filter.due === due} onClick={() => change({ due })}>
                {
                  {
                    all: 'Any date',
                    today: 'Today',
                    reminders: 'Reminders',
                    overdue: 'Overdue',
                    soon: 'Next 7 days',
                    undated: 'No due date',
                  }[due]
                }
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto py-2" aria-busy={loadingInitial}>
        <div className="flex items-center flex-wrap gap-4 mb-2 text-sm">
          <div className="scope-switch" role="group" aria-label="Commitment frequency">
            <button aria-pressed={!filter.repeated} onClick={() => change({ repeated: false })}>All commitments</button>
            <button aria-pressed={!!filter.repeated} onClick={() => change({ repeated: true })}>Repeated commitments</button>
          </div>
          <button className="mn-link" aria-expanded={showPending} onClick={() => setShowPending(!showPending)}>
            Pending decisions · All meetings {showPending ? '▴' : '▾'}
          </button>
        </div>
        {filter.repeated && <p className="mn-help">Same task and owner in two or more meetings. Each task stays separate.</p>}
        {showPending && <ReadingList groupId={null} onClose={() => setShowPending(false)}
          pendingOnly showReview={false} showQuestions={false} />}
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-text"
          >
            {error}{' '}
            <button type="button" className="underline font-semibold" onClick={reload}>
              Retry
            </button>
          </p>
        )}
        {loadingInitial && (
          <p role="status" className="text-sm text-ink-muted">
            Loading actions…
          </p>
        )}
        {data && !data.identified && filter.owner === 'mine' && (
          <p className="text-sm text-ink-muted">
            <button
              type="button"
              className="font-semibold text-brand-indigo underline"
              onClick={() => requestNavigation({ kind: 'settings', section: 'Organization' })}
            >
              Choose yourself in Settings → Organization
            </button>{' '}
            to see your actions, or select Everyone.
          </p>
        )}
        {data && !data.items.length && !refreshing && !error && (
          <div className="empty-actions">
            <h3>
              {filter.owner === 'all' && !groupValue && !filter.repeated && filter.due === 'all'
                ? 'All caught up'
                : 'No open actions in this view'}
            </h3>
            {filter.owner !== 'all' || groupValue || filter.repeated || filter.due !== 'all' ? (
              <button
                className="mn-link"
                onClick={() =>
                  change({ owner: 'all', groupId: undefined, ungrouped: false, due: 'all', repeated: false })
                }
              >
                Show everyone across all dates and groups →
              </button>
            ) : (
              <button className="mn-link" onClick={() => onNav('library')}>
                Review meetings in Library →
              </button>
            )}
          </div>
        )}
        {rows.map((item, index) => {
          const overdue = !!item.dueDate && item.dueDate < today;
          const locked = busy !== null || item.processing;
          return (
            <div key={item.id}>
              {groupBy !== 'none' && (!index || item[groupBy] !== rows[index - 1]?.[groupBy]) && (
                <h3 className="task-section">
                  {item[groupBy] || (groupBy === 'ownerName' ? 'Unassigned' : 'Ungrouped')}
                </h3>
              )}
              <div className="task-row">
                <div className="flex gap-3">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 accent-brand-solid"
                    aria-label={(selecting ? 'Select: ' : 'Mark done: ') + item.text}
                    disabled={locked}
                    checked={selecting && picked.includes(item.id)}
                    onChange={() =>
                      selecting
                        ? setPicked((ids) =>
                            ids.includes(item.id)
                              ? ids.filter((id) => id !== item.id)
                              : [...ids, item.id],
                          )
                        : void complete(item)
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <p className="task-name break-words">{item.text}</p>
                    <p className="text-xs text-ink-muted mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
                      <span>{item.ownerName ?? 'Unassigned'}</span>
                      <span aria-hidden="true">·</span>
                      {overdue ? (
                        <span className="rounded-full bg-danger-bg px-2 py-0.5 font-semibold text-danger-text">
                          Overdue · {humanDate(item.dueDate!)}
                        </span>
                      ) : (
                        <span>
                          {item.dueDate ? `Due ${humanDate(item.dueDate)}` : 'No due date'}
                        </span>
                      )}
                      {item.reminderDate && (
                        <button
                          className="mn-link"
                          title="Dismiss reminder"
                          disabled={locked}
                          onClick={() =>
                            void update(item, { reminderDate: null }, 'Reminder dismissed')
                          }
                        >
                          Reminder · {humanDate(item.reminderDate)} ×
                        </button>
                      )}
                      {item.groupName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{item.groupName}</span>
                        </>
                      )}
                      {item.processing && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Processing — editing paused</span>
                        </>
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={() => onOpen(item.meetingId)}
                      className="text-xs text-brand-indigo text-left mt-1 hover:underline"
                    >
                      {item.meetingTitle}
                      <Icon name="arrow-up-right" className="inline w-3 h-3 ml-0.5 align-[-1px]" />
                    </button>
                    {item.sourceQuote && (
                      <details className="text-xs mt-1 text-ink-muted">
                        <summary className="cursor-pointer">Source note</summary>
                        <blockquote className="py-2">{item.sourceQuote}</blockquote>
                        <button
                          className="mn-link"
                          onClick={() =>
                            requestNavigation({
                              kind: 'detail',
                              id: item.meetingId,
                              quote: item.sourceQuote!,
                            })
                          }
                        >
                          Open at source →
                        </button>
                      </details>
                    )}
                  </div>
                  <div className="shrink-0 flex flex-wrap justify-end max-w-48 items-start gap-1.5">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={locked}
                      title={'Move deadline to ' + postpone(item.dueDate)}
                      onClick={() =>
                        void update(
                          item,
                          { dueDate: postpone(item.dueDate) },
                          'Due ' + postpone(item.dueDate),
                        )
                      }
                    >
                      Extend 1 week
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={locked}
                      aria-expanded={editing === item.id}
                      onClick={() =>
                        setEditing((current) => (current === item.id ? null : item.id))
                      }
                    >
                      {editing === item.id ? 'Close' : 'Edit'}
                    </button>
                  </div>
                </div>
                {editing === item.id && (
                  <ActionEditor
                    item={item}
                    busy={busy === item.id}
                    onSave={async (patch) => {
                      if (await update(item, patch, 'Action updated')) setEditing(null);
                    }}
                    onDelete={() => void remove(item)}
                    onCancel={() => setEditing(null)}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      {data && (data.total > 100 || !!filter.offset) && (
        <footer className="shrink-0 flex items-center gap-4 py-3 text-sm border-t border-surface-border">
          <span>{data.total} open actions</span>
          <button
            type="button"
            className="btn-secondary"
            disabled={loadingInitial || !(filter.offset ?? 0)}
            onClick={() => {
              setPicked([]);
              setFilter((current) => ({
                ...current,
                offset: Math.max(0, (current.offset ?? 0) - 100),
              }));
            }}
          >
            Previous
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={loadingInitial || (filter.offset ?? 0) + 100 >= data.total}
            onClick={() => {
              setPicked([]);
              setFilter((current) => ({ ...current, offset: (current.offset ?? 0) + 100 }));
            }}
          >
            Next
          </button>
        </footer>
      )}
    </div>
  );
}

/** Inline editor for one action: text, owner and due date, plus delete. */
function ActionEditor({
  item,
  busy,
  onSave,
  onDelete,
  onCancel,
}: {
  item: LiveAction;
  busy: boolean;
  onSave: (patch: {
    reminderDate?: string | null;
    text?: string;
    ownerName?: string | null;
    dueDate?: string | null;
  }) => void | Promise<void>;
  onDelete: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [text, setText] = useState(item.text),
    [owner, setOwner] = useState(item.ownerName ?? ''),
    [due, setDue] = useState(item.dueDate ?? '');
  const [picked,setPicked]=useState<string>();
  const [reminder, setReminder] = useState(item.reminderDate ?? '');
  const patch = {
    ...(reminder !== (item.reminderDate ?? '') ? { reminderDate: reminder || null } : {}),
    ...(text.trim() !== item.text ? { text: text.trim() } : {}),
    ...(picked?{ownerSpeakerId:picked}:{}),
    ...(owner.trim() !== (item.ownerName ?? '') ? { ownerName: owner.trim() || null } : {}),
    ...(due !== (item.dueDate ?? '') ? { dueDate: due || null } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  return (
    <form
      className="mt-2 ml-7 rounded-lg border border-surface-border bg-surface-sunken/60 p-3 space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty && text.trim()) void onSave(patch);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <textarea
        aria-label="Action item"
        className="input"
        rows={2}
        maxLength={2000}
        value={text}
        disabled={busy}
        onChange={(event) => setText(event.target.value)}
        autoFocus
      />
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <OwnerField value={owner} disabled={busy} onChange={(name,id)=>{setOwner(name);setPicked(id);}}/>
        <label className="inline-flex items-center gap-1.5">
          Due{' '}
          <input
            className="input-sm"
            type="date"
            value={due}
            disabled={busy}
            onChange={(event) => setDue(event.target.value)}
          />
        </label>
        <label className="inline-flex items-center gap-1.5">
          In-app reminder{' '}
          <input
            className="input-sm"
            type="date"
            value={reminder}
            disabled={busy}
            onChange={(event) => setReminder(event.target.value)}
          />
        </label>
        {due && (
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => setDue('')}
          >
            Clear date
          </button>
        )}
        <span className="flex-1" />
        <button
          type="button"
          className="text-xs font-semibold text-danger-text hover:underline disabled:opacity-50"
          disabled={busy}
          onClick={onDelete}
        >
          Delete
        </button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="btn-primary px-2.5 py-1 text-xs"
          disabled={busy || !dirty || !text.trim()}
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}
