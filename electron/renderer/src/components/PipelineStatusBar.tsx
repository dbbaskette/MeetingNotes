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
import { usePipelineSnapshot } from '../lib/usePipelineSnapshot';
import { useElapsed } from '../lib/useElapsed';
import {
  deriveStatusBar,
  statusBarText,
  pipelineQueueKey,
} from '../lib/status-bar';
import { api } from '../ipc/client';
import { CancelProcessingButton } from './CancelProcessingButton';
import { speechWorkText } from '../../../shared/processing-progress';

interface Props {
  onOpenMeeting: (id: string) => void;
}

export function PipelineStatusBar({ onOpenMeeting }: Props): React.JSX.Element {
  const [meetings, setMeetings] = useState<MeetingSummary[]>([]);
  const status = usePipelineSnapshot();
  const [version, setVersion] = useState('');
  useEffect(() => { void api.app.getVersion().then(setVersion); }, []);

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

  const elapsed = useElapsed(model?.stageStartedAt ?? null, model?.kind === 'processing');

  // Permanent bar: when nothing is processing, sit idle showing the app version
  // and "Ready" rather than disappearing. When a meeting is in flight it takes
  // over with the live "Summarizing … — 17s · ~3m · 2 queued" status (this is
  // where the elapsed/ETA timers live app-wide).
  const id = status.currentId;
  const text = status.cancelling ? 'Cancelling current meeting…'
    : status.speechWork ? speechWorkText(status.speechWork)
      : model ? statusBarText(model, elapsed) : `MeetingNotes${version ? ` v${version}` : ''} · Ready`;
  return (
    <div className="shrink-0 z-[900] border-t border-surface-border bg-surface-sunken/95 px-4 py-1.5 text-xs text-ink-muted flex items-center gap-2">
      {id ? <>
        <button type="button" title="Open this meeting" onClick={() => onOpenMeeting(id)}
          className="flex flex-1 min-w-0 items-center gap-2 text-left hover:text-ink">
          <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-brand-indigo motion-safe:animate-pulse" />
          <span className="truncate">{text}</span>
        </button>
        <CancelProcessingButton key={id} meetingId={id} title={model?.title}
          cancelling={status.cancelling} placement="bar" />
      </> : <>
        <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-status-ok/70" />
        <span className="truncate">{text}</span>
      </>}
    </div>
  );
}
