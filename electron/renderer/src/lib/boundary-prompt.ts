// electron/renderer/src/lib/boundary-prompt.ts
//
// Renderer side of the next-meeting prompt. The main process decides when a
// recording has moved on to another meeting (the next calendar event started,
// or the recording has run a long time) and does the split itself; this store
// mirrors the pending prompt so the Library's recording row and the compact
// pill on other views show the same thing, and a view that mounts mid-prompt
// hydrates. Mirrors lib/silence-prompt.ts.
import { useSyncExternalStore } from 'react';
import { api } from '../ipc/client';

/** Hand-kept twins of the BOUNDARY_* reasons in electron/main/recording/
 *  manager.ts (renderer code cannot import main-process modules). They
 *  arrive as the `reason` of the old recording's `idle` state change; a
 *  parity test keeps them in sync. */
export const BOUNDARY_SPLIT_REASON = 'Stopped to start a new recording for the next meeting';
export const BOUNDARY_SPLIT_FAILED_REASON = 'Stopped for the next meeting, but a new recording could not start';
export const BOUNDARY_STOP_REASON = 'Stopped when the meeting ended';

export interface BoundaryPrompt { sessionId: string; kind: 'calendar' | 'reminder'; nextTitle: string | null; autoActionAtMs: number | null }
export type BoundaryClearedReason = 'split' | 'kept' | 'stopped' | 'recording-ended' | 'superseded';
export type BoundaryAction = 'split' | 'keep' | 'stop';

/** The slice of the preload bridge this feature uses. Every member is
 *  optional so UI fixtures (hand-written fake bridges) and an older preload
 *  simply show no prompt instead of throwing on mount. */
export interface BoundaryBridge {
  respondToBoundary?: (sessionId: string, action: BoundaryAction) => Promise<void>;
  boundaryState?: () => Promise<BoundaryPrompt | null>;
  onBoundaryPrompt?: (cb: (prompt: BoundaryPrompt) => void) => () => void;
  onBoundaryCleared?: (cb: (event: { sessionId: string; reason: BoundaryClearedReason }) => void) => () => void;
}

export function createBoundaryPromptStore(bridge: () => BoundaryBridge) {
  let prompt: BoundaryPrompt | null = null;
  let holders = 0;
  let stop: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const set = (next: BoundaryPrompt | null): void => {
    if (next === prompt) return;
    prompt = next;
    for (const listener of [...listeners]) listener();
  };
  function start(): () => void {
    const b = bridge();
    let live = true, sawEvent = false;
    const offPrompt = b.onBoundaryPrompt?.((next) => { sawEvent = true; set(next); });
    const offCleared = b.onBoundaryCleared?.(({ sessionId }) => { sawEvent = true; if (prompt?.sessionId === sessionId) set(null); });
    // A pushed event is newer than the snapshot; never let the snapshot overwrite it.
    void b.boundaryState?.().then((current) => { if (live && !sawEvent) set(current ?? null); }).catch(() => { /* no prompt shown */ });
    return () => { live = false; offPrompt?.(); offCleared?.(); };
  }
  return {
    get: (): BoundaryPrompt | null => prompt,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (holders++ === 0) stop = start();
      return () => {
        listeners.delete(listener);
        if (--holders === 0) { stop?.(); stop = null; }
      };
    },
    /** Answer the prompt. Clears locally once main has acted; main confirms
     *  with a cleared event (and, for a split, the new recording). */
    async respond(sessionId: string, action: BoundaryAction): Promise<void> {
      await bridge().respondToBoundary?.(sessionId, action);
      if (prompt?.sessionId === sessionId) set(null);
    },
  };
}

export const boundaryPrompts = createBoundaryPromptStore(() => api.recording as unknown as BoundaryBridge);

const NOT_RECORDING = (): (() => void) => () => {};

/** The pending prompt for `sessionId`, or null. Listens to the main process
 *  only while there is a recording to ask about. */
export function useBoundaryPrompt(sessionId: string | null | undefined): BoundaryPrompt | null {
  const prompt = useSyncExternalStore(sessionId ? boundaryPrompts.subscribe : NOT_RECORDING, boundaryPrompts.get);
  return prompt && prompt.sessionId === sessionId ? prompt : null;
}

/** The banner's words. `countdown` is what is left of it, formatted. */
export function boundaryPromptText(prompt: BoundaryPrompt, elapsedMinutes: number, countdown: string): string {
  if (prompt.kind === 'reminder') return `Recording for ${Math.max(1, elapsedMinutes)} min. Recording continues until you choose to switch or stop.`;
  const next = prompt.nextTitle ? `“${prompt.nextTitle}”` : 'The next meeting';
  return prompt.autoActionAtMs !== null
    ? `${next} has started — starting a new recording in ${countdown}`
    : `${next} is on your calendar. Your current recording continues.`;
}
