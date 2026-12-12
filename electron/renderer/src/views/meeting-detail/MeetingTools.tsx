import { useEffect, useState, useMemo } from 'react';
import type { MeetingDetail, Tab } from './types';
import type { Bookmark, Journal, JournalEdit } from '../../../../shared/journal';
import { formats, compose, stamp } from '../../../../shared/meeting-insights';
import type { PlaybackClock } from '../../lib/playback-clock';
import { parseTranscript } from '../../lib/transcript-lines';
import { ModalShell } from '../../components/ModalShell';
import { useToast } from '../../components/Toasts';
import { api } from '../../ipc/client';
import { Timeline } from './Timeline';
import { ReviewMeeting } from './ReviewMeeting';

type Props = {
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
  const [format, setFormat] = useState<Format>(formats[0]);
  const [drafts, setDrafts] = useState<Partial<Record<Format, string>>>({});
  const [preview, setPreview] = useState(false);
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
    () => (page && m.transcriptMd ? parseTranscript(m.transcriptMd).lines : []),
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
        toast.show({ message: 'Marked reviewed', durationMs: 2400 });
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
    setPreview(false);
  };
  useEffect(() => {
    if (showReview) setPage('Review');
  }, [showReview]);
  useEffect(() => {
    if (page === 'Timeline' || page === 'Review') loadTranscript();
  }, [page, loadTranscript]);
  const jump = (s: number) => {
    setPage(null);
    onTab('transcript');
    onSeek(s);
  };
  const text =
    page === 'Follow-up' && journal
      ? (drafts[format] ??
        compose(format, m.title, m.summaryMd ?? '', journal.history, m.actionItems, journal.resolved))
      : '';
  return (
    <>
      <div className="mn-tools" aria-label="Meeting tools" role="group">
        <button title="Chapters, bookmarks and waveform" onClick={() => open('Timeline')}>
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
          Timeline{journal?.marks.length ? ' · ' + journal.marks.length : ''}
        </button>
        {m.status === 'done' && (
          <>
            <button onClick={() => open('Review')}>{journal?.reviewed ? '✓ Reviewed' : 'Review'}</button>
            <button onClick={() => open('Follow-up')}>Follow-up</button>
          </>
        )}
        <button className="ml-auto" title="Bookmark this moment (⌘⇧B)" onClick={mark}>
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
          Bookmark
        </button>
      </div>
      {page && (
        <ModalShell size="lg" labelledBy="mn-tools-title" onClose={() => setPage(null)} className="mn-sheet">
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
                      setPreview(false);
                    }}
                  >
                    {formats.map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                  </select>
                </label>
                <p className="mn-help my-3">
                  Built locally from saved notes, decisions and open tasks. Private notes and bookmarks stay
                  out. Edits last until you leave this meeting.
                </p>
                {preview ? (
                  <article className="mn-preview">{text}</article>
                ) : (
                  <textarea
                    className="input w-full resize-y"
                    rows={11}
                    aria-label="Follow-up draft"
                    value={text}
                    onChange={(e) => setDrafts({ ...drafts, [format]: e.target.value })}
                  />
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
        </ModalShell>
      )}
    </>
  );
}
