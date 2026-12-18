import { useEffect, useState } from 'react';
import { Icon } from './icons';
import { api } from '../ipc/client';
import type { SearchFacets } from '../../../shared/search';
import { useGroupsStore } from '../store/groups';
import { FacetsSchema } from '../../../shared/search-facets';
const storageKey = 'libraryNamedFilters';
export interface SavedFilter {
  id: string;
  name: string;
  query: string;
  facets: SearchFacets;
}
export function readFilters(): SavedFilter[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (entry): entry is SavedFilter =>
          !!entry &&
          typeof entry === 'object' &&
          typeof entry.id === 'string' &&
          entry.id.length <= 100 &&
          typeof entry.name === 'string' &&
          entry.name.length <= 80 &&
          typeof entry.query === 'string' &&
          entry.query.length <= 500 &&
          !!entry.facets &&
          typeof entry.facets === 'object' &&
          FacetsSchema.safeParse(entry.facets).success,
      )
      .slice(0, 30);
  } catch {
    return [];
  }
}
export function SearchFilters({
  facets,
  onChange,
  query,
  onQuery,
  configure,
  savedId,
  saveScope,
  expanded,
  clearLabel = 'Clear filters',
}: {
  saveScope?: SearchFacets;
  expanded?: boolean;
  clearLabel?: string;
  configure?: boolean;
  savedId?: string;
  facets: SearchFacets;
  onChange: (f: SearchFacets) => void;
  query: string;
  onQuery: (q: string) => void;
}): React.JSX.Element {
  const groups = useGroupsStore((s) => s.groups);
  const [disclosed, setOpen] = useState(!!configure),
    [speakers, setSpeakers] = useState<{ id: string; displayName: string }[]>([]);
  const open = expanded ?? disclosed;
  const [saved, setSaved] = useState(readFilters),
    [selected, setSelected] = useState(savedId ?? ''),
    [name, setName] = useState(saved.find((f) => f.id === savedId)?.name ?? ''),
    [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open && !facets.speakerId) return;
    let alive = true;
    void api.speakers
      .list()
      .then((rows) => {
        if (alive) setSpeakers(rows);
      })
      .catch(() => {
        if (alive) setError('Could not load speaker choices. Close and reopen filters to retry.');
      });
    return () => {
      alive = false;
    };
  }, [open, facets.speakerId]);
  function set(key: keyof SearchFacets, value: string | boolean): void {
    const next = { ...facets };
    if (value === '') delete next[key];
    else Object.assign(next, { [key]: value });
    onChange(next);
  }
  useEffect(() => {
    const refresh = () => setSaved(readFilters());
    window.addEventListener('mn:collections', refresh);
    return () => window.removeEventListener('mn:collections', refresh);
  }, []);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  function persist(next: SavedFilter[]): boolean {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      window.dispatchEvent(new Event('mn:collections'));
      setSaved(next);
      setError(null);
      setNotice(
        next.length < saved.length
          ? 'Collection removed. Meetings kept.'
          : 'Collection saved on this Mac.',
      );
      return true;
    } catch {
      setNotice('');
      setError('Could not save filters on this device.');
      return false;
    }
  }
  return (
    <div data-search-filters className="shrink-0 text-xs mb-2">
      <div className="flex flex-wrap gap-2 items-center">
        {expanded === undefined && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="btn-secondary"
          >
            Filters{Object.keys(facets).length ? ` (${Object.keys(facets).length})` : ''}
          </button>
        )}
        {Object.entries(facets).map(([key, value]) => (
          <button
            key={key}
            type="button"
            aria-label={`Remove ${key} filter`}
            onClick={() => set(key as keyof SearchFacets, '')}
            className="rounded-full bg-brand-indigo/10 text-brand-indigo px-2 py-1"
          >
            {key === 'groupId'
              ? value === null
                ? 'Ungrouped'
                : (groups.find((g) => g.id === value)?.name ?? 'Saved group')
              : key === 'speakerId'
                ? `Speaker: ${speakers.find((speaker) => speaker.id === value)?.displayName ?? 'Saved speaker'}`
                : key === 'status'
                  ? `Status: ${{ done: 'Processed', awaiting_user: 'Needs speaker review', pending: 'Pending', processing: 'Processing', failed: 'Failed' }[String(value)] ?? value}`
                  : key === 'actions'
                    ? value === 'mine'
                      ? 'My open actions'
                      : 'Has open actions'
                    : key === 'warning'
                      ? 'Capture recovery warning'
                      : key === 'source'
                        ? value === 'capture'
                          ? 'Built-in recording'
                          : 'Imported'
                        : key === 'content'
                          ? value === 'summary'
                            ? 'Notes only'
                            : 'Transcript only'
                          : `${key === 'from' ? 'From' : key === 'to' ? 'Through' : 'Week'}: ${String(value)}`}
            <Icon name="x" className="inline w-3 h-3 ml-1 align-[-1px]" />
          </button>
        ))}
        {Object.keys(facets).length > 0 && (
          <button className="btn-secondary" type="button" onClick={() => onChange({})}>
            {clearLabel}
          </button>
        )}
      </div>
      {open && (
        <div className="mt-2 rounded-lg bg-surface-sunken border border-surface-border p-3 space-y-2">
          <details open={expanded === undefined ? true : undefined}>
            <summary className="cursor-pointer font-semibold">Dates, speakers and content</summary>
            <div className="flex flex-wrap gap-3 mt-3">
              <label className="inline-flex items-center gap-1.5">
                From{' '}
                <input
                  className="input-sm"
                  type="date"
                  value={facets.from ?? ''}
                  onChange={(e) => set('from', e.target.value)}
                />
              </label>
              <label className="inline-flex items-center gap-1.5">
                Through{' '}
                <input
                  className="input-sm"
                  type="date"
                  value={facets.to ?? ''}
                  onChange={(e) => set('to', e.target.value)}
                />
              </label>
              <label className="inline-flex items-center gap-1.5">
                Week{' '}
                <input
                  className="input-sm"
                  type="week"
                  value={facets.week ?? ''}
                  onChange={(e) => set('week', e.target.value)}
                />
              </label>
              <label className="inline-flex items-center gap-1.5">
                Speaker{' '}
                <select
                  className="input-sm"
                  value={facets.speakerId ?? ''}
                  onChange={(e) => set('speakerId', e.target.value)}
                >
                  <option value="">Anyone</option>
                  {speakers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.displayName}
                    </option>
                  ))}
                </select>
              </label>
              <label className="inline-flex items-center gap-1.5">
                Status{' '}
                <select
                  className="input-sm"
                  value={facets.status ?? ''}
                  onChange={(e) => set('status', e.target.value)}
                >
                  <option value="">Any</option>
                  {['pending', 'processing', 'awaiting_user', 'done', 'failed'].map((status) => (
                    <option key={status} value={status}>
                      {status === 'awaiting_user' ? 'Needs speaker review' : status}
                    </option>
                  ))}
                </select>
              </label>
              <label className="inline-flex items-center gap-1.5">
                Actions{' '}
                <select
                  className="input-sm"
                  value={facets.actions ?? ''}
                  onChange={(e) => set('actions', e.target.value)}
                >
                  <option value="">Any</option>
                  <option value="open">Has open actions</option>
                  <option value="mine">Has my open actions</option>
                </select>
              </label>
              <label className="inline-flex items-center gap-1.5">
                Source{' '}
                <select
                  className="input-sm"
                  value={facets.source ?? ''}
                  onChange={(e) => set('source', e.target.value)}
                >
                  <option value="">Any</option>
                  <option value="capture">Built-in recording</option>
                  <option value="import">Imported</option>
                </select>
              </label>
              <label className="inline-flex items-center gap-1.5">
                Search in{' '}
                <select
                  className="input-sm"
                  value={facets.content ?? ''}
                  onChange={(e) => set('content', e.target.value)}
                >
                  <option value="">Titles, notes & transcript</option>
                  <option value="summary">Notes only</option>
                  <option value="transcript">Transcript only</option>
                </select>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  className="accent-brand-solid"
                  type="checkbox"
                  checked={!!facets.warning}
                  onChange={(e) => set('warning', e.target.checked ? true : '')}
                />{' '}
                Capture recovery warning
              </label>
            </div>
          </details>
          <details
            open={expanded === undefined ? true : undefined}
            className="border-t border-surface-border pt-2"
          >
            <summary className="cursor-pointer font-semibold">Saved collections</summary>
            <div className="mt-3 mb-2 flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5">
                Saved{' '}
                <select
                  className="input-sm"
                  value={selected}
                  onChange={(e) => {
                    setSelected(e.target.value);
                    setName(saved.find((f) => f.id === e.target.value)?.name ?? '');
                  }}
                >
                  <option value="">New collection</option>
                  {saved.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="btn-secondary"
                type="button"
                disabled={!selected}
                onClick={() => {
                  const f = saved.find((f) => f.id === selected);
                  if (f) {
                    onQuery(f.query);
                    onChange(f.facets);
                  }
                }}
              >
                Apply
              </button>
              <input
                aria-label="Saved filter name"
                placeholder="Collection name"
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="input-sm"
              />
              <button
                className="btn-secondary"
                type="button"
                disabled={
                  !name.trim() ||
                  (!selected && saved.length >= 30) ||
                  (query.trim().length < 2 &&
                    (!Object.keys({ ...facets, ...saveScope }).length || !!facets.content))
                }
                onClick={() => {
                  const id = selected || crypto.randomUUID();
                  if (
                    persist([
                      ...saved.filter((f) => f.id !== id),
                      { id, name: name.trim(), query, facets: { ...facets, ...saveScope } },
                    ])
                  )
                    setSelected(id);
                }}
              >
                {selected ? 'Update collection' : 'Save collection'}
              </button>
              <button
                className="btn-secondary"
                type="button"
                disabled={!selected}
                onClick={() => {
                  if (!persist(saved.filter((f) => f.id !== selected))) return;
                  setSelected('');
                  setName('');
                }}
              >
                Delete
              </button>
            </div>
            {notice ? (
              <p role="status" className="text-brand-indigo">
                {notice}
              </p>
            ) : (
              <p className="text-ink-muted">
                {!selected && saved.length >= 30
                  ? 'You have 30 collections. Update or remove one to continue.'
                  : facets.content
                    ? 'Enter at least two characters to search notes or transcripts.'
                    : 'Enter a topic or choose filters, then name your collection. Results update as meetings change.'}
              </p>
            )}
          </details>
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
