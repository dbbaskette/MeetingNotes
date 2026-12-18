import { describe, expect, it, vi } from 'vitest';
vi.mock('../ipc/client', () => ({ api: { recording: {} } }));
import {
  BOUNDARY_SPLIT_FAILED_REASON, BOUNDARY_SPLIT_REASON, BOUNDARY_STOP_REASON, boundaryPromptText, createBoundaryPromptStore,
  type BoundaryBridge, type BoundaryClearedReason, type BoundaryPrompt,
} from './boundary-prompt';
import * as main from '../../../main/recording/manager.js';

function harness(initial: BoundaryPrompt | null = null) {
  let onPrompt: (p: BoundaryPrompt) => void = () => {};
  let onCleared: (e: { sessionId: string; reason: BoundaryClearedReason }) => void = () => {};
  const bridge: Required<BoundaryBridge> = {
    respondToBoundary: vi.fn(async () => {}),
    boundaryState: vi.fn(async () => initial),
    onBoundaryPrompt: (cb) => { onPrompt = cb; return () => { onPrompt = () => {}; }; },
    onBoundaryCleared: (cb) => { onCleared = cb; return () => { onCleared = () => {}; }; },
  };
  const store = createBoundaryPromptStore(() => bridge);
  return { store, bridge, prompt: (p: BoundaryPrompt) => onPrompt(p), cleared: (sessionId: string) => onCleared({ sessionId, reason: 'kept' }) };
}
const P: BoundaryPrompt = { sessionId: 's1', kind: 'calendar', nextTitle: 'Weekly sync', autoActionAtMs: 90_000 };

describe('next-meeting prompt store', () => {
  it('shows a pushed prompt and clears it', () => {
    const h = harness();
    const seen: (BoundaryPrompt | null)[] = [];
    h.store.subscribe(() => seen.push(h.store.get()));
    h.prompt(P);
    h.cleared('s1');
    expect(seen).toEqual([P, null]);
  });

  it('hydrates a pending prompt, but never over a newer pushed event', async () => {
    const h = harness(P);
    h.store.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.store.get()).toEqual(P);
    const late = harness(P);
    late.store.subscribe(() => {});
    late.prompt(P); late.cleared('s1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(late.store.get()).toBeNull();
  });

  it('ignores a cleared event for another session', () => {
    const h = harness();
    h.store.subscribe(() => {});
    h.prompt(P); h.cleared('other');
    expect(h.store.get()).toEqual(P);
  });

  it('answers through main and clears the prompt', async () => {
    const h = harness();
    h.store.subscribe(() => {});
    h.prompt(P);
    await h.store.respond('s1', 'keep');
    expect(h.bridge.respondToBoundary).toHaveBeenCalledWith('s1', 'keep');
    expect(h.store.get()).toBeNull();
  });

  it('shows nothing, and does not throw, when the bridge lacks the feature', async () => {
    const store = createBoundaryPromptStore(() => ({}));
    const off = store.subscribe(() => {});
    await store.respond('s1', 'split');
    expect(store.get()).toBeNull();
    off();
  });

  it('words the banner for each kind', () => {
    expect(boundaryPromptText(P, 30, '1:30')).toBe('“Weekly sync” has started — starting a new recording in 1:30');
    expect(boundaryPromptText({ ...P, nextTitle: null, autoActionAtMs: null }, 30, '0:00')).toBe('The next meeting is on your calendar. Your current recording continues.');
    expect(boundaryPromptText({ ...P, kind: 'reminder', nextTitle: null, autoActionAtMs: null }, 60, '0:00')).toBe('Recording for 60 min. Recording continues until you choose to switch or stop.');
  });

  it('matches the reasons the main process sends', () => {
    expect(BOUNDARY_SPLIT_REASON).toBe(main.BOUNDARY_SPLIT_REASON);
    expect(BOUNDARY_SPLIT_FAILED_REASON).toBe(main.BOUNDARY_SPLIT_FAILED_REASON);
    expect(BOUNDARY_STOP_REASON).toBe(main.BOUNDARY_STOP_REASON);
  });
});
