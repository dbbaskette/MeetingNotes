import { useState } from 'react';
import { api } from '../ipc/client';
import { ConfirmDialog } from './ConfirmDialog';
import { useToast } from './Toasts';

/** The Library, status bar and detail header all use the same safe default.
 * Key by meeting ID so a queue advance dismisses the old confirmation. */
export function CancelProcessingButton({
  meetingId, title, cancelling, onStopped, placement, queued = false,
}: {
  meetingId: string;
  title?: string | null;
  cancelling?: boolean;
  queued?: boolean;
  onStopped?: () => Promise<void>;
  placement: 'card' | 'bar' | 'detail';
}) {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const label = queued ? 'Remove from queue…' : 'Stop processing…';

  async function stop(): Promise<void> {
    setConfirming(false);
    setBusy(true);
    try {
      await api.pipeline.cancel(meetingId);
      toast.show({ message: queued ? 'Removed from queue. Your recording is saved.' : 'Processing stopped. Your recording is saved.', durationMs: 4000 });
      await onStopped?.();
    } catch (error) {
      toast.show({ message: error instanceof Error ? error.message : String(error), variant: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" data-stop-processing={queued ? undefined : placement} aria-haspopup="dialog" disabled={busy || cancelling}
      className={`shrink-0 rounded-md border border-danger-border bg-surface text-xs font-semibold text-danger-text hover:bg-danger-bg disabled:opacity-50 ${placement === 'bar' ? 'px-2 py-0.5' : 'px-1.5 py-1.5'}`}
      onClick={() => setConfirming(true)}>
      {busy || cancelling ? 'Cancelling…' : label}
    </button>
    <ConfirmDialog open={confirming && !cancelling} title={queued ? 'Remove this meeting from the queue?' : 'Stop processing this meeting?'}
      body={<>
        {title && title !== '…' && <p className="mb-2 font-medium text-ink [overflow-wrap:anywhere]">{title}</p>}
        {queued ? 'This meeting will stay in your Library until you choose to process or delete it. Other meetings are unaffected.'
          : 'The original audio stays in your Library. You can resume processing or delete the meeting later. Other meetings stay in the queue.'}
      </>}
      cancelLabel={queued ? 'Keep queued' : 'Keep processing'} confirmLabel={queued ? 'Remove from queue' : 'Stop processing'} destructive
      onCancel={() => setConfirming(false)} onConfirm={() => void stop()} />
  </>;
}
