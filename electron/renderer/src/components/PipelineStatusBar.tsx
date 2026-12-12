// electron/renderer/src/components/PipelineStatusBar.tsx
//
// App-wide bottom status bar: shows the in-flight pipeline run from ANY view
// (Library, Weekly, Settings, detail) so progress isn't hidden behind the one
// view that happens to render it. A thin shell over the pure `status-bar`
// module — all the string/visibility logic is unit-tested there.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPipelineHydration } from '../lib/pipeline-hydration';
import { recycleMeetings } from '../lib/meetings-recycle';
import type { MeetingSummary } from '../lib/paged-meetings';
import { useElapsed } from '../lib/useElapsed';
import {
  deriveStatusBar,
  statusBarText,
  pipelineQueueKey,
  type PipelineStatusSnapshot,
} from '../lib/status-bar';
import { api } from '../ipc/client';
import { useToast } from './Toasts';
import { speechWorkText } from '../../../shared/processing-progress';

interface Props {
  onOpenMeeting: (id: string) => void;
}

export function PipelineStatusBar({ onOpenMeeting }: Props): React.JSX.Element {
  const [meetings, setMeetings] = useState<MeetingSummary[]>([]);
  const [status, setStatus] = useState<PipelineStatusSnapshot>({
    paused: false, currentId: null, queueLength: 0, queueIds: [],
  });
  const [version, setVersion] = useState('');
  useEffect(() => { void api.app.getVersion().then(setVersion); }, []);

  // Same pull-then-subscribe pattern LibraryView uses, so the bar is live even
  // from views that don't poll meetings themselves.
  useEffect(() => {
    let cancelled = false;
    let receivedEvent = false;
    void api.pipeline.status().then((snapshot) => {
      if (!cancelled && !receivedEvent) setStatus(snapshot);
    }).catch(() => { /* the next pushed status can recover */ });
    const off = api.pipeline.onStatusChange((s) => {
      receivedEvent = true;
      setStatus(s);
    });
    return () => { cancelled = true; off(); };
  }, []);

  const [hydration] = useState(() => createPipelineHydration(api.meetings.getMany, (rows) => {
    setMeetings((previous) => recycleMeetings(previous, rows));
  }));
  // Re-hydrate when the queue changes, not on every progress tick; the
  // controller's own 3 s timer keeps a running meeting fresh in between.
  const queueKey = pipelineQueueKey(status);
  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(() => { hydration.update(statusRef.current); }, [hydration, queueKey]);
  useEffect(() => () => hydration.stop(), [hydration]);

  // Memoized: useElapsed re-renders this bar every second while processing,
  // and deriveStatusBar scans the whole meetings array each call.
  const model = useMemo(() => deriveStatusBar(meetings, status), [meetings, status]);
  const toast = useToast();

  const elapsed = useElapsed(model?.stageStartedAt ?? null, model?.kind === 'processing');

  // Permanent bar: when nothing is processing, sit idle showing the app version
  // and "Ready" rather than disappearing. When a meeting is in flight it takes
  // over with the live "Summarizing … — 17s · ~3m · 2 queued" status (this is
  // where the elapsed/ETA timers live app-wide).
  const clickable = model?.meetingId != null;
  return (
    <div
      className={`audio-chrome shrink-0 z-[900] border-t border-surface-border bg-surface-sunken/95 px-4 py-1.5 text-xs text-ink-muted flex items-center gap-2 ${
        clickable ? 'cursor-pointer hover:text-ink' : ''
      }`}
      onClick={clickable ? () => onOpenMeeting(model!.meetingId!) : undefined}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onKeyDown={event => { if (clickable && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpenMeeting(model!.meetingId!); } }}
      title={clickable ? 'Open this meeting' : undefined}
    >
      {model?.kind === 'processing' && model.meetingId ? (
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-brand-solid animate-pulse" />
      ) : (
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-status-ok/70" />
      )}
      <span className="truncate flex-1">
        {status.cancelling ? 'Cancelling current meeting…' : status.speechWork ? speechWorkText(status.speechWork) : model ? statusBarText(model, elapsed) : `MeetingNotes${version ? ` v${version}` : ''} · Ready`}
      </span>
      {/* Cancel the meeting in flight from any view (#298); the only Cancel
          used to be on the Library's queue banner. */}
      {status.currentId && !status.cancelling && (
        <button type="button" className="shrink-0 rounded px-1.5 py-0.5 font-semibold text-danger-text hover:bg-danger-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-indigo/40"
          onKeyDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation(); // the bar itself opens the meeting
            const id = status.currentId!;
            void api.pipeline.cancel(id)
              .then(() => toast.show({ message: 'Stopping this meeting only. Original audio is retained.', durationMs: 4000 }))
              .catch((error: unknown) => toast.show({ message: String((error as Error).message ?? error), variant: 'error' }));
          }}>Cancel</button>
      )}
    </div>
  );
}
