import type { RecordingDisposition, RecordingStopResult } from '../../../shared/recording-stop';

export type StopOutcome =
  | { stopped: true; message?: string; result?: RecordingStopResult }
  | { stopped: false; message: string };

/** A failed invoke is not proof that capture ended. Reconcile independently;
 * terminal state permits clearing, unknown/active state keeps controls. */
export async function stopRecording(sessionId: string, recording: {
  stop: (id: string, choice?: RecordingDisposition) => Promise<RecordingStopResult | void>;
  state: (id: string) => Promise<string>;
}, choice?: RecordingDisposition): Promise<StopOutcome> {
  try {
    if (!choice) {
      await recording.stop(sessionId);
      return { stopped: true };
    }
    const result = await recording.stop(sessionId, choice);
    if (!result) return {
      stopped: true,
      message: choice === 'discard'
        ? 'Recording stopped. Discard could not be confirmed. Check Library and Recently deleted.'
        : 'Recording stopped. Check Library or Needs attention before processing.',
    };
    return { stopped: true, result };
  } catch {
    try {
      const state = await recording.state(sessionId);
      if (state === 'idle' || state === 'error') return {
        stopped: true, message: 'The recorder is no longer active. Check Library or Needs attention for usable audio.',
      };
    } catch { /* unknown outcome: keep controls */ }
    return { stopped: false, message: 'Could not confirm Stop. Recording may still be active. Retry Stop before starting another capture.' };
  }
}
