// electron/renderer/src/components/SearchPalette.tsx
//
// Cmd+K global search across meeting titles, summaries, and transcripts
// (#45). Query flows through the main-process file-grep handler at
// `search:query`. Results are keyboard-navigable; Enter opens the
// meeting, Cmd+Enter opens and jumps to the transcript timestamp if
// the hit was on a transcript line (building on #42).

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SearchFilters } from './SearchFilters';
import type { SearchFacets } from '../../../shared/search';
import { api } from '../ipc/client';
import { useDialogSurface } from '../lib/dialog-surface';
import { shortcutMod } from '../lib/shortcut';
import { paletteSearchView } from '../lib/palette-search';
import { TABS, type NavTarget } from './AppNav';
import { requestNavigation } from '../lib/deep-link';
import { AskAnswer } from './AskAnswer';

export interface PaletteTarget {
  meetingId: string;
  /** Title from the search hit — used as a hint so the detail view's
   *  skeleton can render with the right title before meetings:get
   *  resolves. */
  title?: string;
  /** Optional — when present, open the meeting + seek the audio to
   *  this timestamp (the Cmd+Enter path). */
  seekSeconds?: number;
}

export interface SearchSeed {
  query?: string;
  facets?: SearchFacets;
  privateNotes?: boolean;
  configure?: boolean;
  savedId?: string;
}

interface SearchResult {
  meetingId: string;
  title: string;
  groupName?: string | null;
  source: 'title' | 'summary' | 'transcript' | 'private';
  snippet: string;
  seconds?: number;
}

export function SearchPalette({
  open,
  onClose,
  onOpenMeeting,
  seed,
  onNav,
}: {
  seed: SearchSeed;
  onNav: (target: NavTarget) => void;
  open: boolean;
  onClose: () => void;
  onOpenMeeting: (t: PaletteTarget) => void;
}): React.JSX.Element | null {
  const [facets, setFacets] = useState<SearchFacets>(seed.facets ?? {});
  const [personal, setPersonal] = useState(!!seed.privateNotes);
  const [clientId] = useState(() => `palette-${crypto.randomUUID()}`);
  const requestId = useRef(0);
  const [completion, setCompletion] = useState<string | null>(null);
  const [q, setQ] = useState(seed.query ?? '');
  const [response, setResponse] = useState<{
    query: string;
    facets: SearchFacets;
    hits: SearchResult[];
  } | null>(null);
  const results = response?.query === q && response.facets === facets ? response.hits : [];
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  // The question being answered, when the palette is in Ask mode.
  const [subset, setSubset] = useState<string[] | null>(null);
  const [question, setQuestion] = useState('');
  const candidates = Array.from(new Map(results.map((hit) => [hit.meetingId, hit.title])));
  const [asking, setAsking] = useState<string | null>(null);
  const canAsk =
    !personal &&
    (subset
      ? subset.length > 0 && question.trim().length >= 3
      : q.trim().length >= 3 && !(seed.savedId && seed.query));
  const ask = (): void => {
    if (canAsk) setAsking(subset ? question.trim() : q.trim());
  };
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogSurface(dialogRef, { active: open, onClose });
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Focus the input on the next
  // frame so the focus trap doesn't fight the browser's default.
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [open]);

  // Debounced search — 150ms is tight enough to feel live, wide enough
  // that each keystroke doesn't fire an IPC on a big library.
  useEffect(() => {
    if (!open) return;
    setCompletion(null);
    if (q.trim().length < 2 && Object.keys(facets).length === 0) {
      setResponse(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false,
      dispatched = false;
    const id = ++requestId.current;
    setLoading(true);
    const t = window.setTimeout(async () => {
      try {
        if (personal) {
          const hits = await api.journal.personal(q);
          if (!cancelled) {
            setResponse({
              query: q,
              facets,
              hits: hits.map((hit) => ({
                meetingId: hit.id,
                title: hit.title,
                snippet: hit.snippet,
                source: 'private',
              })),
            });
            setSelected(0);
            setError(null);
          }
          return;
        }
        dispatched = true;
        const r = await api.search.run(q, 20, undefined, {
          clientId,
          requestId: id,
          facets,
        });
        if (!cancelled) {
          setResponse({ query: q, facets, hits: r.hits });
          setSelected(0);
          setError(r.status === 'failed' ? (r.message ?? 'Search failed') : null);
          setCompletion(r.status === 'complete' ? null : (r.message ?? r.status));
        }
      } catch (caught) {
        if (!cancelled) {
          setResponse(null);
          setError(caught instanceof Error ? caught.message : String(caught));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
      if (dispatched) void api.search.cancel(clientId, id);
    };
  }, [q, open, retryToken, facets, personal, clientId]);

  function openResult(r: SearchResult, withTimestamp: boolean): void {
    if (r.source === 'private') {
      onClose();
      requestNavigation({ kind: 'detail', id: r.meetingId, target: 'personal' });
      return;
    }
    onOpenMeeting({
      meetingId: r.meetingId,
      title: r.title,
      ...(withTimestamp && r.seconds !== undefined ? { seekSeconds: r.seconds } : {}),
    });
    onClose();
  }

  function onKey(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.target !== inputRef.current) return;
    // Shift+Enter asks the question; plain Enter still opens a result.
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      ask();
      return;
    }
    if (asking !== null) return;
    if (subset || results.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelected((s) => Math.min(s + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelected((s) => Math.max(s - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const r = results[selected];
      if (r) openResult(r, e.metaKey || e.ctrlKey);
    }
  }

  if (!open) return null;

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Search meetings"
      tabIndex={-1}
      onClick={onClose}
      className="fixed inset-0 z-[1050] bg-black/30 flex items-start justify-center pt-[8vh] px-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
        className="material-dialog w-full max-w-2xl bg-surface rounded-xl shadow-pop border border-surface-border max-h-[84vh] overflow-y-auto"
      >
        <div className="px-4 py-3 border-b border-surface-border flex items-center gap-3">
          <svg
            viewBox="0 0 24 24"
            className="w-4 h-4 text-ink-muted shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded={true}
            aria-controls="meeting-search-results"
            aria-activedescendant={
              results[selected] ? `meeting-search-result-${selected}` : undefined
            }
            aria-label={personal ? 'Search my private notes' : 'Search or ask my library'}
            maxLength={personal ? 200 : 500}
            readOnly={!!subset}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setAsking(null);
            }}
            placeholder={
              personal
                ? 'Find a private reminder…'
                : Object.keys(facets).length
                  ? 'Search or ask within these filters…'
                  : 'Search or ask across all meetings…'
            }
            className="flex-1 bg-transparent text-sm focus:outline-none"
          />
          {loading && asking === null && (
            <span className="text-[11px] text-ink-muted italic">Searching…</span>
          )}
          {!personal && !subset && !(seed.savedId && seed.query) && (
            <button
              type="button"
              disabled={!canAsk || asking !== null}
              onClick={ask}
              title="Answer this question from your meetings (Shift+Enter)"
              className="shrink-0 rounded-md bg-brand-solid px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-40"
            >
              Ask
            </button>
          )}
          <kbd className="text-[10px] font-mono tracking-wider uppercase text-ink-muted/80 bg-surface-sunken border border-surface-border rounded px-1.5 py-0.5">
            Esc
          </kbd>
        </div>
        {asking === null && (
          <div className="px-4 pt-3">
            {!personal && !subset && candidates.length > 0 && (
              <button
                className="mn-link mb-2"
                onClick={() => setSubset(candidates.map(([id]) => id))}
              >
                {candidates.length === 1 ? 'Ask this meeting…' : `Ask these ${candidates.length} matching meetings…`}
              </button>
            )}
            {subset && (
              <div className="space-y-2 mb-3">
                <div className="flex justify-between">
                  <strong>Ask within {subset.length} selected</strong>
                  <button
                    className="mn-link"
                    onClick={() => {
                      setSubset(null);
                      setQuestion('');
                    }}
                  >
                    Change search
                  </button>
                </div>
                <div className="max-h-28 overflow-auto">
                  {candidates.map(([id, title]) => (
                    <label className="flex gap-2 items-center py-1" key={id}>
                      <input
                        type="checkbox"
                        checked={subset.includes(id)}
                        onChange={(e) =>
                          setSubset(
                            e.target.checked ? [...subset, id] : subset.filter((x) => x !== id),
                          )
                        }
                      />
                      {title}
                    </label>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    className="input"
                    autoFocus
                    maxLength={500}
                    aria-label="Question for selected meetings"
                    placeholder="What changed?"
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') ask();
                    }}
                  />
                  <button className="btn-primary" disabled={!canAsk} onClick={ask}>
                    Ask
                  </button>
                </div>
              </div>
            )}
            <div hidden={!!subset}>
              <div className="scope-switch" role="group" aria-label="Search in">
                {(['all', 'summary', 'transcript', 'private'] as const).map((value) => (
                  <button
                    key={value}
                    aria-pressed={
                      personal ? value === 'private' : value === (facets.content ?? 'all')
                    }
                    onClick={() => {
                      const next = { ...facets };
                      if (value === 'private' || personal) {
                        setQ('');
                        setResponse(null);
                        setError(null);
                      }
                      setPersonal(value === 'private');
                      if (value === 'transcript' || value === 'summary') next.content = value;
                      else delete next.content;
                      setFacets(value === 'private' ? {} : next);
                      inputRef.current?.focus();
                    }}
                  >
                    {
                      {
                        all: 'All content',
                        summary: 'Meeting notes',
                        transcript: 'Transcript',
                        private: 'My notes',
                      }[value]
                    }
                  </button>
                ))}
              </div>
              {personal ? (
                <p className="mn-help my-3">
                  Private search on this Mac. My notes stay out of Ask and shared results.
                </p>
              ) : (
                <>
                {!subset && Object.keys(facets).length > 0 && <button type="button" className="mn-link mb-2" onClick={() => setFacets({})}>Search everywhere</button>}
                <SearchFilters
                  facets={facets}
                  onChange={setFacets}
                  query={q}
                  onQuery={setQ}
                  configure={seed.configure}
                  savedId={seed.savedId}
                />
                </>
              )}
            </div>
            {completion && (
              <p role="status" className="text-xs text-status-warnText">
                {completion}
              </p>
            )}
            {!personal && !q && !Object.keys(facets).length && (
              <nav className="palette-links" aria-label="Go to">
                {TABS.map((t) => (
                  <button
                    key={t.target}
                    onClick={() => {
                      onClose();
                      onNav(t.target);
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </nav>
            )}
          </div>
        )}
        {/* Ask honours the same filters as the results list (#254). */}
        {asking !== null && (
          <AskAnswer
            question={asking}
            {...(subset
              ? { scope: { meetingIds: subset, facets } }
              : Object.keys(facets).length
                ? { scope: { facets } }
                : {})}
            onBack={() => {
              setSubset(null);
              setQuestion('');
              setAsking(null);
              inputRef.current?.focus();
            }}
            onOpen={(source) => {
              onOpenMeeting({
                meetingId: source.meetingId,
                title: source.title,
                ...(source.startS !== null ? { seekSeconds: source.startS } : {}),
              });
              onClose();
            }}
          />
        )}
        {/* Announce result counts: the listbox updates silently for screen readers. */}
        <p role="status" aria-live="polite" className="sr-only">
          {asking !== null || !q.trim()
            ? ''
            : loading
              ? 'Searching…'
              : error
                ? 'Search failed.'
                : `${results.length} ${results.length === 1 ? 'meeting' : 'meetings'} found.`}
        </p>
        <div
          id="meeting-search-results"
          role="listbox"
          aria-label="Matching meetings"
          hidden={asking !== null}
          className="max-h-[60vh] overflow-y-auto"
        >
          {(() => {
            const view = paletteSearchView({
              query: q || (Object.keys(facets).length ? 'filtered meetings' : ''),
              loading,
              error,
              results,
            });
            if (view.kind === 'hint') {
              return (
                <div className="px-4 py-6 text-xs text-ink-muted">
                  {personal ? (
                    'Enter at least two characters to search your saved notes.'
                  ) : (
                    <>
                      Enter opens a meeting. {shortcutMod()}+Enter plays a timestamp. Shift+Enter
                      asks a question with sources.
                    </>
                  )}
                </div>
              );
            }
            if (view.kind === 'error') {
              return (
                <div role="alert" className="px-4 py-6 text-sm text-ink-muted">
                  Couldn&apos;t search: <span className="text-ink">{view.message}</span>{' '}
                  <button
                    type="button"
                    className="font-semibold text-brand-indigo underline"
                    onClick={() => setRetryToken((token) => token + 1)}
                  >
                    Retry
                  </button>
                </div>
              );
            }
            if (view.kind === 'empty') {
              return (
                <div className="px-4 py-6 text-sm text-ink-muted italic">
                  {completion
                    ? 'Search incomplete; no matches found so far for '
                    : 'No matches for '}
                  <span className="text-ink font-semibold">“{view.query}”</span>.
                  {completion && (
                    <button
                      onClick={() => setRetryToken((token) => token + 1)}
                      className="ml-2 underline"
                    >
                      Retry
                    </button>
                  )}
                </div>
              );
            }
            if (view.kind === 'loading' && results.length === 0) return null;
            return results.map((r, i) => (
              <ResultRow
                id={`meeting-search-result-${i}`}
                key={`${r.meetingId}-${r.source}-${i}`}
                result={r}
                query={q}
                active={i === selected}
                onHover={() => setSelected(i)}
                onClick={(e) => openResult(r, e.metaKey || e.ctrlKey)}
              />
            ));
          })()}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function ResultRow({
  result,
  query,
  active,
  onHover,
  onClick,
  id,
}: {
  id: string;
  result: SearchResult;
  query: string;
  active: boolean;
  onHover: () => void;
  onClick: (e: React.MouseEvent) => void;
}): React.JSX.Element {
  const highlighted = useMemo(() => highlight(result.snippet, query), [result.snippet, query]);
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) rowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return (
    <div
      ref={rowRef}
      id={id}
      role="option"
      aria-selected={active}
      // Scrolling the list under a resting cursor also fires mousemove (with
      // zero movement); only a real pointer move may take the selection from
      // the arrow keys (#298).
      onMouseMove={(event) => {
        if (event.movementX !== 0 || event.movementY !== 0) onHover();
      }}
      onClick={onClick}
      className={`px-4 py-3 cursor-pointer border-b border-surface-border/50 last:border-0
        ${active ? 'bg-brand-indigo/5' : 'hover:bg-surface-sunken'}`}
    >
      <div className="flex items-center gap-2 text-xs text-ink-muted">
        <span className="font-semibold">{result.title}</span>
        {result.groupName && (
          <span
            className="truncate max-w-36 text-[10px] text-brand-indigo"
            title={result.groupName}
          >
            in {result.groupName}
          </span>
        )}
        <span className="opacity-60">·</span>
        <span className="font-mono text-[10px] tracking-wider uppercase">{result.source}</span>
        {result.seconds !== undefined && (
          <>
            <span className="opacity-60">·</span>
            <span className="font-mono tabular-nums">{fmtSnippetTimestamp(result.seconds)}</span>
            <span className="opacity-50 text-[10px]">
              <kbd className="font-mono">{shortcutMod()}+Enter</kbd> to jump
            </span>
          </>
        )}
      </div>
      <div className="text-sm mt-0.5">{highlighted}</div>
    </div>
  );
}

// Wrap matches of `query` in a highlighted span. Case-insensitive; splits
// the snippet on the lowercased query and rebuilds with the original casing
// preserved in the matched segments.
function highlight(snippet: string, query: string): React.ReactNode[] {
  if (!query) return [snippet];
  const lower = snippet.toLowerCase();
  const q = query.toLowerCase();
  const out: React.ReactNode[] = [];
  let cursor = 0;
  while (cursor < snippet.length) {
    const idx = lower.indexOf(q, cursor);
    if (idx < 0) {
      out.push(snippet.slice(cursor));
      break;
    }
    if (idx > cursor) out.push(snippet.slice(cursor, idx));
    out.push(
      <mark key={idx} className="bg-status-warnBg text-ink rounded px-0.5">
        {snippet.slice(idx, idx + q.length)}
      </mark>,
    );
    cursor = idx + q.length;
  }
  return out;
}

function fmtSnippetTimestamp(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60)
    .toString()
    .padStart(2, '0');
  return `${m}:${s}`;
}
