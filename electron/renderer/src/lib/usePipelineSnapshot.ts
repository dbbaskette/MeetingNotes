import { useEffect, useState } from 'react';
import { api } from '../ipc/client';
import type { PipelineStatusSnapshot } from './status-bar';

// A slow initial read must never replace a newer pushed meeting ID.
export function usePipelineSnapshot(): PipelineStatusSnapshot {
  const [status, setStatus] = useState<PipelineStatusSnapshot>({
    paused: false, currentId: null, queueLength: 0, queueIds: [],
  });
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
  return status;
}
