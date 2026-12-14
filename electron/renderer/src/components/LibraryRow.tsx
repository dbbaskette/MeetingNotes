import { libraryChanged } from '../lib/library-changes';
// electron/renderer/src/components/LibraryRow.tsx
//
// One row component for every meeting state — unprocessed, in-flight,
// done, failed. Previously there were two zones with two components
// (InboxRow vs LibraryRow); collapsing to one list with a filter chip
// removed duplicated rendering logic and made search work across every
// state, including pending.
//
// Every row exposes a selection checkbox (for bulk Process / Delete):
// pending rows show it by default and toggle on body
// click; all other rows reveal it on hover (or while a selection is
// active). In-progress / speaker-review rows always open detail; other
// rows toggle while bulk selection is in progress.
//
// The component is memoized: the meetings store recycles unchanged row
// objects across polls (lib/meetings-recycle), so with stable callback
// props from LibraryView only the rows whose meeting actually moved
// re-render on a poll tick. Callbacks therefore take the meeting id as
// an argument instead of closing over it — a per-row arrow function in
// the parent would defeat the memo.
import { memo } from 'react';
import { processingDiagnosis } from '../../../shared/processing-recovery';
import { useElapsed, fmtElapsed } from '../lib/useElapsed';
import { stepIndexFor, TOTAL_USER_STEPS } from '../lib/pipeline-steps';
import { MeetingRowMenu } from './MeetingRowMenu';

interface Meeting {
  reviewed?: boolean;
  preview?: string;
  id: string;
  title: string;
  groupId?: string | null;
  groupName?: string | null;
  startedAt: string | null;
  durationS: number | null;
  pipelineStage: string;
  status: string;
  errorMessage?: string | null;
  stageStartedAt: string | null;
  unidentifiedCount: number;
}

interface Props {
  current?: boolean;
  timeOnly?: boolean;
  meeting: Meeting;
  /** The row passes a skeleton hint built from its own meeting so the
   *  detail view can paint title + stage before the full IPC resolves. */
  onOpen: (id: string, hint: { title: string; pipelineStage: string; status: string }) => void;
  onChanged: () => void;
  /** When present, the row renders a selection checkbox (for bulk
   *  Process / Delete) and toggling it calls `onToggle`. Every row is
   *  selectable — pending rows show the checkbox by default, all others reveal it on hover / while a selection is active. */
  checked?: boolean;
  onToggle?: (id: string) => void;
  /** True while ≥1 row is selected anywhere in the list. Keeps every
   *  row's checkbox visible during a bulk selection (instead of
   *  hover-only) and makes row clicks toggle instead of open. */
  selectionActive?: boolean;
  showGroup?: boolean;
  isNew?: boolean;
  onMove?: (meeting: Meeting) => void;
}

const TIME_FMT = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const DATE_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

function fmtDur(s: number | null): string {
  if (s === null) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (s < 60) return `${Math.floor(s)}s`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function fmtDate(iso: string | null, timeOnly?: boolean): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.valueOf())) return iso.slice(0, 10);
  if (timeOnly) return TIME_FMT.format(d);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const label = d.toDateString() === today.toDateString() ? 'Today'
    : d.toDateString() === yesterday.toDateString() ? 'Yesterday' : DATE_FMT.format(d);
  return `${label} · ${TIME_FMT.format(d)}`;
}

export const LibraryRow = memo(function LibraryRow({
  current, timeOnly, meeting, onOpen, onChanged, checked, onToggle, selectionActive, showGroup, isNew, onMove,
}: Props): React.JSX.Element {
  const status = meeting.status;
  const isPending = status === 'pending';
  // Watching progress / naming voices remains available while another row
  // is selected. The checkbox still supports explicit bulk selection.
  const opensProgress = status === 'processing' || status === 'awaiting_user';
  const togglesOnClick = !!onToggle && !opensProgress && (isPending || !!selectionActive);
  const edge =
    status === 'failed' ? 'before:bg-danger-solid' :
    status === 'processing' ? 'before:bg-brand-solid' :
    status === 'awaiting_user' ? 'before:bg-status-warn' :
    'before:bg-transparent';

  // Pending rows have a subtly muted background so unprocessed items read as
  // "not yet a finished meeting" without looking broken. Everything else
  // sits on standard surface.
  const bg = checked ? 'bg-brand-indigo/10' : isPending ? 'bg-surface-sunken/40' : 'bg-surface';

  function handleRowClick(): void {
    // Pending rows toggle on body click (makes "select 5 and process"
    // fast — there's no detail view worth opening yet). Bulk selection
    // still toggles completed/failed rows, but never blocks progress/review.
    if (onToggle && togglesOnClick) onToggle(meeting.id);
    else onOpen(meeting.id, {
      title: meeting.title,
      pipelineStage: meeting.pipelineStage,
      status: meeting.status,
    });
  }

  return (
    <div
      role="button"
      data-status={status}
      data-selected={!!checked}
      data-selecting={isPending || selectionActive}
      aria-current={current ? 'true' : undefined}
      tabIndex={0}
      aria-label={`${togglesOnClick ? checked ? 'Deselect' : 'Select' : 'Open'} ${meeting.title}`}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const list = e.currentTarget.closest('.library-browser');
          if (!list) return;
          const rows = Array.from(list.querySelectorAll<HTMLElement>('.meeting-row'));
          const next = rows[rows.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)];
          if (!next) return;
          e.preventDefault();
          next.focus({ preventScroll: true });
          next.scrollIntoView({ block: 'nearest' });
          return;
        }
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleRowClick(); }
      }}
      onClick={handleRowClick}
      className={`
        meeting-row group relative ${bg} border border-surface-border rounded-xl
        h-[64px] px-4 py-1 flex items-center gap-4 cursor-pointer transition
        hover:border-brand-indigo/60 hover:shadow-pop
        before:content-[''] before:absolute before:left-0 before:top-2 before:bottom-2
        before:w-[3px] before:rounded-r-full ${edge}
        ${checked ? 'ring-1 ring-brand-indigo/40' : ''}
      `}
    >
      {onToggle && (
        <button
          onClick={(e) => { e.stopPropagation(); onToggle(meeting.id); }}
          role="checkbox"
          aria-checked={!!checked}
          aria-label={`${checked ? 'Deselect' : 'Select'} ${meeting.title}`}
          className={`
            w-[18px] h-[18px] rounded-[5px] border-2 shrink-0 flex items-center justify-center transition
            ${checked
              ? 'bg-brand-solid border-brand-indigo text-white'
              : 'border-ink/20 bg-surface group-hover:border-ink/40'}
            ${isPending || checked || selectionActive
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100'}
          `}
        >
          {checked && (
            <svg viewBox="0 0 16 16" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 8l3.5 3.5L13 5" />
            </svg>
          )}
        </button>
      )}
      <div className="row-copy flex-1 min-w-0">
        <div className="row-time flex items-center justify-between gap-2 text-xs text-ink-muted">
          {showGroup && meeting.preview && meeting.groupName && <span className="row-meta-group truncate">{meeting.groupName}</span>}
          <span className="truncate">{fmtDate(meeting.startedAt, timeOnly)}</span>
          {meeting.durationS !== null && <span className="shrink-0">{fmtDur(meeting.durationS)}</span>}
        </div>
        <div className="row-title font-semibold text-sm truncate" title={meeting.title}>{meeting.title}</div>
        <div className="row-caption flex items-center gap-2 text-xs text-ink-muted">
          {meeting.preview && <span className="row-preview truncate" title={meeting.preview}>{meeting.preview}</span>}
          {showGroup && <span className="row-group truncate">{meeting.groupName ?? 'Ungrouped'}</span>}
          {isNew && <span className="text-brand-indigo">New</span>}
          {status === 'done' && meeting.unidentifiedCount > 0 && (
            <span className="shrink-0" title="You can name voices in the Speakers panel">
              {meeting.unidentifiedCount} unnamed {meeting.unidentifiedCount === 1 ? 'voice' : 'voices'}
            </span>
          )}
          {status === 'done' && meeting.reviewed !== undefined && !meeting.unidentifiedCount &&
            <span className="row-review" title={meeting.reviewed ? 'Reviewed' : 'Awaiting review'}>{meeting.reviewed ? '✓ Reviewed' : 'Review'}</span>}
          <StatusChip meeting={meeting} />
        </div>
      </div>
      {onMove && <button type="button" aria-label={`Move ${meeting.title} to a group`} onClick={event => { event.stopPropagation(); onMove(meeting); }} className="row-move text-xs font-semibold text-brand-indigo rounded px-2 py-1 hover:bg-brand-indigo/10">Move…</button>}
      <MeetingRowMenu meeting={meeting} onChanged={() => {
        onChanged();
        if (current) libraryChanged({ ids: [meeting.id] });
      }} onDeleted={id => libraryChanged({ ids: [id], deleted: true })} />
    </div>
  );
});

// Friendlier stage labels for the row chip — `awaiting_speaker_id` is too
// long to fit, and `summarizing` reads better as a verb in present tense.
// Anything not in this map falls back to the stage name uppercased.
const STAGE_CHIP_LABEL: Record<string, string> = {
  transcribing: 'TRANSCRIBING',
  diarizing: 'DIARIZING',
  merging: 'MERGING',
  identifying: 'IDENTIFYING',
  awaiting_speaker_id: 'NAME VOICES',
  summarizing: 'SUMMARIZING',
  extracting: 'EXTRACTING',
};

// User-facing progress steps come from the shared pipeline-steps model.
// The same model drives the StageTimeline in MeetingDetailView, so a row
// that says "PROCESSING 2/5" matches step 2 of 5 in the detail view.

function StatusChip({ meeting }: { meeting: Meeting }): React.JSX.Element {
  const status = meeting.status;

  if (status === 'pending') {
    // Neutral treatment so pending doesn't read as "error" or "in-flight" —
    // it's just an arrival waiting on a user action.
    return (
      <span className="text-[10px] font-bold tracking-wider px-2 py-0.5 rounded-full bg-surface-sunken text-ink-muted border border-surface-border shrink-0">
        PENDING
      </span>
    );
  }

  if (status === 'failed') {
    return (
      <span title={`${processingDiagnosis(meeting.errorMessage).title}. ${processingDiagnosis(meeting.errorMessage).action}`} className="text-[10px] font-bold tracking-wider px-2 py-0.5 rounded-full bg-danger-bg text-danger-text shrink-0">
        FAILED
      </span>
    );
  }

  if (status === 'processing') {
    return <ProcessingChip meeting={meeting} />;
  }

  // Pipeline is parked waiting on the user. Amber instead of indigo so it
  // visually reads as "needs attention" rather than "still working" — the
  // meeting will sit here forever until someone clicks in.
  if (status === 'awaiting_user') {
    return (
      <span className="text-[10px] font-bold tracking-wider px-2 py-0.5 rounded-full bg-status-warnBg text-status-warnText shrink-0 flex items-center gap-1.5">
        <span className="w-1.5 h-1.5 rounded-full bg-status-warn" />
        {STAGE_CHIP_LABEL[meeting.pipelineStage] ?? meeting.pipelineStage.toUpperCase()}
      </span>
    );
  }

  // Only call it "PROCESSED" when the pipeline actually reached `done`. Any
  // other terminal-looking-but-not-quite state (e.g. a brand-new pending row
  // that wandered into Library) shouldn't masquerade as finished.
  if (status === 'done' && meeting.pipelineStage === 'done') {
    return (
      <span className="sr-only">
        PROCESSED
      </span>
    );
  }

  // Fallback for any unexpected combination — show the raw stage so we can
  // diagnose rather than lying with a green "PROCESSED" badge.
  return (
    <span className="text-[10px] font-bold tracking-wider px-2 py-0.5 rounded-full bg-surface-sunken text-ink-muted shrink-0">
      {STAGE_CHIP_LABEL[meeting.pipelineStage] ?? meeting.pipelineStage.toUpperCase()}
    </span>
  );
}

function ProcessingChip({ meeting }: { meeting: Meeting }): React.JSX.Element {
  const elapsed = useElapsed(meeting.stageStartedAt, meeting.status === 'processing');
  // Show linear progress N/<total> instead of the internal stage name. Users
  // don't want to learn "diarizing" vs "merging" vs "identifying" — they
  // want to know "is this close to done". The detail view's StageTimeline
  // surfaces the same user-step model from lib/pipeline-steps so the
  // numbers agree across both surfaces.
  const idx = stepIndexFor(meeting.pipelineStage);
  const progress = idx >= 0
    ? `${idx + 1}/${TOTAL_USER_STEPS}`
    : STAGE_CHIP_LABEL[meeting.pipelineStage] ?? meeting.pipelineStage.toUpperCase();
  return (
    <span
      className="text-[10px] font-bold tracking-wider px-2 py-0.5 rounded-full bg-status-processingBg text-status-processing shrink-0 flex items-center gap-1.5 tabular-nums"
      title={`${STAGE_CHIP_LABEL[meeting.pipelineStage] ?? meeting.pipelineStage} — ${progress}`}
    >
      <Spinner />
      PROCESSING {progress}
      {elapsed !== null && (
        <span className="text-status-processing/70 font-normal">· {fmtElapsed(elapsed)}</span>
      )}
    </span>
  );
}

function Spinner(): React.JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className="w-3 h-3 animate-spin" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
      <path d="M8 2a6 6 0 1 1-6 6" opacity="0.9" />
    </svg>
  );
}
