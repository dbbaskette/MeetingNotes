import { useEffect, useMemo, useState } from 'react';
import { CancelProcessingButton } from '../../components/CancelProcessingButton';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Icon } from '../../components/icons';
import type { useToast } from '../../components/Toasts';
import { api } from '../../ipc/client';
import { stageLabelFor, type PipelineStatusSnapshot, type StatusBarMeeting } from '../../lib/status-bar';
import type { LibraryOpen } from './types';

type QueueProps = {
  status: PipelineStatusSnapshot;
  meetings: readonly StatusBarMeeting[];
  onOpen: LibraryOpen;
  onChanged: () => void;
  toast: ReturnType<typeof useToast>;
};

// The organized Library refreshes its inbox on queue changes. A single run
// can cross several stages without changing queue IDs, so refresh only its
// lightweight row on a stage event. Percentage ticks need no database read.
function useCurrentRun(currentId: string | null, meetings: readonly StatusBarMeeting[]) {
  const [live, setLive] = useState<StatusBarMeeting | null>(null);
  useEffect(() => {
    if (!currentId) return;
    let generation = 0;
    const refresh = (id: string) => {
      if (id !== currentId) return;
      const request = ++generation;
      void api.meetings.getMany([id], { shell: true }).then(([row]) => {
        if (request === generation && row) setLive(row);
      }).catch(() => { /* retain the last stage until the next update */ });
    };
    const off = api.pipeline.onMeetingStageChange(refresh);
    refresh(currentId);
    return () => { generation++; off(); };
  }, [currentId]);
  const cached = useMemo(() => currentId ? meetings.find(m => m.id === currentId) : undefined, [currentId, meetings]);
  return live && live.id === currentId ? { ...live, title: cached?.title ?? live.title } : cached;
}

export function QueueBanner({ status, meetings, onOpen, onChanged, toast }: QueueProps) {
  const [busy, setBusy] = useState(false);
  const { currentId, paused, cancelling, speechWork, queueLength } = status;
  const current = useCurrentRun(currentId, meetings);
  if (!currentId && !queueLength) return null;

  const stage = cancelling ? 'Cancelling…'
    : speechWork?.transcription === 'running' ? 'Transcribing'
      : speechWork?.speakers === 'running' ? 'Analyzing voices' : stageLabelFor(current?.pipelineStage);
  const percent = !cancelling && speechWork?.transcription === 'running' &&
    speechWork.transcriptionFraction !== undefined
    ? Math.floor(speechWork.transcriptionFraction * 100) : null;
  const title = current?.title || 'Current meeting';

  async function togglePause() {
    setBusy(true);
    try {
      if (paused) await api.pipeline.resume();
      else {
        await api.pipeline.pause();
        toast.show({ message: currentId ? 'Queue paused. This meeting will keep processing.' : 'Queue paused.', durationMs: 3500 });
      }
    } catch (error) {
      toast.show({ message: String(error), variant: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Processing queue" className="mb-4 rounded-xl border border-brand-indigo/25 bg-brand-indigo/5 text-ink">
      {currentId && (
        <button type="button" className="group block w-full rounded-t-xl px-3 py-2.5 text-left hover:bg-brand-indigo/5"
          title={title} aria-label={`Open ${title} — ${stage}${percent === null ? '' : `, ${percent}% of audio`}`}
          onClick={() => onOpen(currentId, { title: current?.title, pipelineStage: current?.pipelineStage, status: 'processing' })}>
          <span className="flex items-center gap-2 text-xs font-semibold text-brand-indigo">
            <span className="h-2 w-2 shrink-0 rounded-full bg-brand-indigo motion-safe:animate-pulse" />
            <span>{stage}{percent !== null && <span className="tabular-nums"> · {percent}% of audio</span>}</span>
            <span className="ml-auto inline-flex items-center gap-0.5 group-hover:underline">
              Open <Icon name="chevron-right" className="h-3.5 w-3.5" />
            </span>
          </span>
          <span className="mt-1 line-clamp-2 text-sm font-semibold [overflow-wrap:anywhere]">{title}</span>
          {percent !== null && <span aria-hidden="true" className="mt-2 block h-1 rounded-full bg-brand-indigo/15">
            <span className="block h-full rounded-full bg-brand-indigo" style={{ width: `${percent}%` }} />
          </span>}
        </button>
      )}
      {paused && <p className="px-3 py-2 text-xs font-medium bg-status-warnBg text-status-warnText">
        Queue paused{currentId && !cancelling ? ' · Current meeting will finish' : ''}
      </p>}
      <div className={`flex flex-wrap items-center gap-1 px-2 py-2 ${currentId ? 'border-t border-brand-indigo/15' : ''}`}>
        {queueLength > 0 && <WaitingMeetings status={status} meetings={meetings} onOpen={onOpen} onChanged={onChanged} toast={toast} />}
        <div className="ml-auto flex items-center gap-1.5">
          <button type="button" disabled={busy} onClick={() => void togglePause()}
            title={paused ? 'Resume queued meetings' : 'Pause the queue after the current meeting'}
            className={`text-xs !px-1.5 !py-1.5 ${paused ? 'btn-primary' : 'btn-secondary'}`}>
            {paused ? 'Resume' : currentId ? 'Pause after current' : 'Pause queue'}
          </button>
          {currentId && <CancelProcessingButton key={currentId} meetingId={currentId} title={current?.title}
            cancelling={cancelling} placement="card" />}
        </div>
      </div>
    </section>
  );
}

// The details follow the controls visually so expanding never moves a button
// under the pointer. Keep long queues bounded and avoid extra meeting fetches.
function WaitingMeetings({ status, meetings, onOpen, onChanged, toast }: QueueProps) {
  const [expanded, setExpanded] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { queueLength, queueIds } = status;
  const titles = useMemo(() => expanded ? new Map(meetings.map(m => [m.id, m.title])) : null, [expanded, meetings]);
  const preview = queueIds.slice(0, 3);

  async function clear() {
    setConfirming(null);
    setBusy(true);
    try {
      const { cleared } = await api.pipeline.clear();
      toast.show({ message: `Removed ${cleared.length} from the queue. Recordings are still in the Library.`, durationMs: 4000 });
      onChanged();
    } catch (error) {
      toast.show({ message: String(error), variant: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
      className="flex items-center gap-0.5 py-1.5 text-xs font-medium text-ink-soft hover:text-brand-indigo">
      {queueLength} queued <Icon name={expanded ? 'chevron-down' : 'chevron-right'} className="w-3 h-3" />
    </button>
    {expanded && <div className="order-last min-w-0 basis-full border-t border-brand-indigo/15 pt-2 text-xs">
      <ol className="list-decimal list-inside space-y-1 text-ink-soft">
        {preview.map(id => <li key={id}>
          <button type="button" className="block w-full truncate text-left text-brand-indigo hover:underline"
            title={titles?.get(id)} onClick={() => onOpen(id, { title: titles?.get(id), status: 'processing' })}>
            {titles?.get(id) || 'Queued meeting'}
          </button>
        </li>)}
      </ol>
      <div className="mt-2 flex items-center justify-between">
        <span className="text-ink-muted">{queueLength > preview.length && `+${queueLength - preview.length} more`}</span>
        <button type="button" className="btn-secondary" disabled={busy} aria-haspopup="dialog"
          onClick={() => setConfirming(JSON.stringify(queueIds))}>Clear queue…</button>
      </div>
      <ConfirmDialog open={confirming !== null && confirming === JSON.stringify(queueIds)}
        title="Clear the queue?" destructive confirmLabel="Clear queue" cancelLabel="Keep queued"
        body={`Remove ${queueLength} waiting ${queueLength === 1 ? 'meeting' : 'meetings'} from the queue? The recordings stay in your Library.${status.currentId ? ' The current meeting will keep processing.' : ''}`}
        onCancel={() => setConfirming(null)} onConfirm={() => void clear()} />
    </div>}
  </>;
}
