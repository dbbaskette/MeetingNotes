import { useEffect, useState, useMemo, useRef, type ReactNode } from 'react';
import type { MeetingDetail, Tab } from './types';
import type { Bookmark, Journal, JournalEdit } from '../../../../shared/journal';
import { formats, compose, stamp, followUpSources } from '../../../../shared/meeting-insights';
import type { PlaybackClock } from '../../lib/playback-clock';
import { parseTranscript } from '../../lib/transcript-lines';
import { createPortal } from 'react-dom';
import { useToast } from '../../components/Toasts';
import { api } from '../../ipc/client';
import { Timeline } from './Timeline';
import { ReviewMeeting } from './ReviewMeeting';

type Props = {
  dock: HTMLDivElement | null;
  actions: HTMLDivElement | null;
  player: ReactNode;
  onReload: () => Promise<void>;
  onMarks: (marks: Bookmark[]) => void;
  showReview: boolean;
  meeting: MeetingDetail;
  clock: PlaybackClock;
  onSeek: (s: number) => void;
  onTab: (tab: Tab) => void;
  onSpeakers: () => void;
  loadTranscript: () => void;
};
type Page = 'Timeline' | 'Review' | 'Follow-up';
type Format = (typeof formats)[number];
export function MeetingTools({
  dock,
  actions,
  player,
  onReload,
  onMarks,
  showReview,
  meeting: m,
  clock,
  onSeek,
  onTab,
  onSpeakers,
  loadTranscript,
}: Props) {
  const [page, setPage] = useState<Page | null>(null);
  const [journal, setJournal] = useState<Journal | null>(null);
  const [error, setError] = useState('');
  const [format, setFormat] = useState<Format>('Attendee email');
  const [drafts, setDrafts] = useState<MeetingDetail['drafts']>(() => m.drafts ?? {});
  const [saveState, setSaveState] = useState<Partial<Record<Format, string>>>({});
  const writes = useRef(new Map<Format, number>());
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!page) return;
    const anchor = document.activeElement;
    const region = panel.current;
    region?.focus({ preventScroll: true });
    return () => {
      if (
        anchor instanceof HTMLElement &&
        (region?.contains(document.activeElement) || document.activeElement === document.body)
      )
        anchor.focus({ preventScroll: true });
    };
  }, [page]);

  const [preview, setPreview] = useState(false);
  const [resetting, setResetting] = useState(false);
  const toast = useToast();
  useEffect(() => {
    let live = true;
    if (api.journal?.read)
      void api.journal
        .read(m.id)
        .then((record) => {
          if (live) setJournal(record);
        })
        .catch(() => {
          if (live) setError('Unable to read meeting history.');
        });
    return () => {
      live = false;
    };
  }, [m.id, m.status, m.summaryMd, m.actionItems]);
  useEffect(() => {
    if (journal) onMarks(journal.marks);
  }, [journal, onMarks]);
  const lines = useMemo(
    () =>
      (page !== null) && m.transcriptMd
        ? parseTranscript(m.transcriptMd).lines
        : [],
    [page, m.transcriptMd],
  );
  async function change(edit: JournalEdit) {
    setError('');
    try {
      const current = await api.journal.change(m.id, edit);
      if (current) setJournal(current);
      if (edit.op === 'mark') toast.show({ message: 'Bookmarked ' + stamp(edit.seconds), durationMs: 2300 });
      if (edit.op === 'review' && edit.value) {
        setPage(null);
        toast.show({ message: 'Marked reviewed', durationMs: 9000, action: { label: 'Draft follow-up', onClick: () => open('Follow-up') } });
      }
      return true;
    } catch (e) {
      const message = String(e);
      setError(message);
      if (!page) toast.show({ message, variant: 'error' });
      return false;
    }
  }
  const mark = () =>
    void change({ op: 'mark', live: false, seconds: Math.floor(clock.get()), kind: 'Important', note: '' });
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.code === 'KeyB' &&
        !e.repeat &&
        !document.querySelector('[aria-modal=true]')
      ) {
        e.preventDefault();
        mark();
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const open = (p: Page) => {
    setError('');
    setPage(p);
    setResetting(false);
    setPreview(false);
  };
  useEffect(() => {
    if (showReview) setPage('Review');
  }, [showReview]);
  useEffect(() => {
    if (page !== null) loadTranscript();
  }, [page, loadTranscript]);
  const jump = (s: number) => {
    onTab('transcript');
    onSeek(s);
  };
  const sources = useMemo(() => page === 'Follow-up' && journal
    ? followUpSources(m.summaryMd ?? '', journal.history, m.actionItems, lines)
    : [], [page, m.summaryMd, m.actionItems, journal, lines]);
  const generated = useMemo(
    () =>
      page === 'Follow-up' && journal
        ? compose(format, m.title, m.summaryMd ?? '', journal.history, m.actionItems, journal.resolved, sources)
        : '',
    [page, format, m.title, m.summaryMd, m.actionItems, journal, sources],
  );
  const missing = sources.filter(row => row.missing).length;
  const draft = drafts?.[format];
  const text = draft?.body ?? generated;
  // Queue the write before the user can navigate away. Ignore late acknowledgements.
  function save(body: string | null) {
    const next = body === null ? null : { body, baseline: draft?.baseline ?? generated };
    setDrafts((prev) => ({ ...prev, [format]: next ?? undefined }));
    const revision = (writes.current.get(format) ?? 0) + 1;
    writes.current.set(format, revision);
    function status(value: string) {
      if (writes.current.get(format) === revision) setSaveState((prev) => ({ ...prev, [format]: value }));
    }
    status('Saving…');
    void api.meetings
      .saveDraft(m.id, format, next)
      .then((count) => {
        if (!count && next) throw Error('Meeting unavailable');
        status(next ? 'Saved on this Mac' : '');
      })
      .catch(() => {
        if (writes.current.get(format) !== revision) return;
        status('Save failed');
        toast.show({
          message: 'Could not save follow-up. Copy your draft before leaving.',
          variant: 'error',
        });
      });
  }
  return (
    <>
      {actions &&
        m.status === 'done' &&
        createPortal(
          <div className="mn-tools reader-workflow" role="group" aria-label="Meeting workflow">
            <button
              aria-expanded={page === 'Review'}
              onClick={() => (page === 'Review' ? setPage(null) : open('Review'))}
            >
              {journal?.reviewed ? '✓ Reviewed' : 'Review'}
            </button>
            <button
              aria-expanded={page === 'Follow-up'}
              onClick={() => (page === 'Follow-up' ? setPage(null) : open('Follow-up'))}
            >
              Follow-up
            </button>
          </div>,
          actions,
        )}
      <div className="mn-tools audio-chrome" aria-label="Playback and bookmarks" role="group">
        {player}
        <button
          aria-label="Recording timeline"
          className="timeline-toggle"
          aria-expanded={page === 'Timeline'}
          title="Chapters, bookmarks and waveform"
          onClick={() => (page === 'Timeline' ? setPage(null) : open('Timeline'))}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M2 7v2m3-6v10m3-8v6m3-10v14m3-9v4" />
          </svg>
          <span>Timeline{journal?.marks.length ? ' · ' + journal.marks.length : ''}</span>
        </button>
        <button
          className="mark-toggle"
          aria-label="Bookmark this moment"
          title="Bookmark this moment (⌘⇧B)"
          onClick={mark}
        >
          <svg
            width="14"
            height="16"
            viewBox="0 0 14 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            aria-hidden="true"
          >
            <path d="M2 2h10v12L7 11l-5 3Z" />
          </svg>
          <span>Bookmark</span>
        </button>
      </div>
      {page &&
        dock &&
        createPortal(
          <aside
            key={page}
            ref={panel}
            tabIndex={-1}
            aria-labelledby="mn-tools-title"
            className="mn-sheet reader-panel"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.defaultPrevented) {
                e.preventDefault();
                e.stopPropagation();
                setPage(null);
              }
            }}
          >
            <header>
              <div className="min-w-0">
                <small className="block truncate">{m.title}</small>
                <h2 id="mn-tools-title">
                  {page === 'Review'
                    ? 'Meeting review'
                    : page === 'Follow-up'
                      ? 'Compose follow-up'
                      : 'Recording timeline'}
                </h2>
              </div>
              <button className="btn-secondary" onClick={() => setPage(null)}>
                Close
              </button>
            </header>
            <section>
              {error && (
                <p role="alert" className="text-danger-text">
                  {error}
                </p>
              )}
              {!journal && !error && <p role="status">Loading…</p>}
              {journal && page === 'Timeline' && (
                <Timeline
                  id={m.id}
                  marks={journal.marks}
                  lines={lines}
                  duration={m.durationS}
                  clock={clock}
                  onJump={jump}
                  change={change}
                />
              )}
              {journal && page === 'Review' && (
                <ReviewMeeting
                  meeting={m}
                  journal={journal}
                  lines={lines}
                  change={change}
                  jump={jump}
                  onReload={onReload}
                  onDraft={() => open('Follow-up')}
                  open={(target) => {
                    setPage(null);
                    if (target === 'speakers') onSpeakers();
                    else {
                      onTab(target);
                      if (target === 'summary')
                        requestAnimationFrame(() => window.dispatchEvent(new Event('mn:review-suggestions')));
                    }
                  }}
                />
              )}
              {journal && page === 'Follow-up' && (
                <>
                  <label className="block text-sm">
                    Format
                    <select
                      className="input mt-1"
                      value={format}
                      onChange={(e) => {
                        setFormat(e.target.value as Format);
                        setResetting(false);
                        setPreview(false);
                      }}
                    >
                      {formats.map((f) => (
                        <option key={f}>{f}</option>
                      ))}
                    </select>
                  </label>
                  <p className="mn-help my-3">
                    Only saved notes, decisions and tasks are included. Private notes and bookmarks stay
                    private.
                  </p>
                  {sources.length > 0 && <details className="mb-3 text-sm">
                    <summary className="cursor-pointer">Check sources{missing > 0 && ` · ${missing} ${missing === 1 ? 'task' : 'tasks'} missing details`}</summary>
                    {sources.map((row, index) => <div key={index} className="py-1.5 break-words">
                      {row.seconds !== undefined && <button className="mn-link mr-2" onClick={() => { setPage(null); jump(row.seconds!); }}>{stamp(row.seconds)}</button>}
                      {row.text} {row.missing && <strong className="text-status-warnText">{row.missing}</strong>}
                    </div>)}
                  </details>}
                  {preview ? (
                    <article className="mn-preview">{text}</article>
                  ) : (
                    <textarea
                      className="input w-full resize-y"
                      rows={11}
                      aria-label="Follow-up draft"
                      value={text}
                      onChange={(e) => {
                        setResetting(false);
                        save(e.target.value);
                      }}
                    />
                  )}
                  <div className="draft-state">
                    <span role="status">{saveState[format] ?? (draft ? 'Saved on this Mac' : '')}</span>
                    {saveState[format] === 'Save failed' && (
                      <button className="mn-link" onClick={() => save(draft?.body ?? null)}>
                        Retry
                      </button>
                    )}
                    {draft && !resetting && (
                      <button className="mn-link" onClick={() => setResetting(true)}>
                        Reset draft…
                      </button>
                    )}
                    {draft && resetting && (
                      <div>
                        <p>Replace your edits with the latest meeting notes?</p>
                        <button className="btn-secondary" onClick={() => setResetting(false)}>
                          Cancel
                        </button>
                        <button
                          className="mn-link"
                          onClick={() => {
                            save(null);
                            setResetting(false);
                            setPreview(false);
                          }}
                        >
                          Reset draft
                        </button>
                      </div>
                    )}
                  </div>
                  {draft && draft.baseline !== generated && (
                    <p className="mn-help">
                      The meeting changed. Your edits are preserved. Reset to use the latest notes.
                    </p>
                  )}
                  <div className="mn-foot">
                    {preview ? (
                      <>
                        <button className="btn-secondary" onClick={() => setPreview(false)}>
                          Edit draft
                        </button>
                        <button
                          className="btn-primary"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(text);
                              toast.show({ message: 'Copied to clipboard. Nothing sent.', durationMs: 3500 });
                              setPage(null);
                            } catch {
                              setError('Clipboard unavailable. Select the preview to copy.');
                            }
                          }}
                        >
                          Approve and copy
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="mn-help">Nothing is sent automatically.</span>
                        <button
                          className="btn-primary"
                          disabled={!text.trim()}
                          onClick={() => setPreview(true)}
                        >
                          Preview
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </section>
          </aside>,
          dock,
        )}
    </>
  );
}
