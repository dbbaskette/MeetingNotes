import { describe, it, expect } from 'vitest';
import { buildMenuBarItems, formatElapsed, menuBarBoundaryStatus, menuBarSilenceStatus, menuBarStatus, menuBarTitle, type MenuBarState } from './model.js';

const idle: MenuBarState = { recording: null, processingTitle: null, queued: 0, paused: false };
const enabled = (state: MenuBarState): Record<string, boolean> =>
  Object.fromEntries(buildMenuBarItems(state, 0).flatMap((item) => (item.type === 'action' ? [[item.action, item.enabled]] : [])));

describe('formatElapsed', () => {
  it('formats minutes and hours', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(65_000)).toBe('1:05');
    expect(formatElapsed(3_725_000)).toBe('1:02:05');
    expect(formatElapsed(-500)).toBe('0:00');
  });
});

describe('menu-bar title and status', () => {
  it('is quiet when idle', () => {
    expect(menuBarTitle(idle, 1000)).toBe('');
    expect(menuBarStatus(idle, 1000)).toBe('Ready');
  });

  it('shows elapsed time while recording', () => {
    const state = { ...idle, recording: { label: 'Zoom', startedAt: 1_000 } };
    expect(menuBarTitle(state, 126_000)).toBe(' 2:05');
    expect(menuBarStatus(state, 126_000)).toBe('Recording Zoom · 2:05');
  });

  it('prefers recording over processing, then shows the queue', () => {
    const processing = { ...idle, processingTitle: 'Quarterly planning review', queued: 2 };
    expect(menuBarStatus(processing, 0)).toBe('Processing “Quarterly planning review” · 2 queued');
    expect(menuBarStatus({ ...processing, recording: { label: 'Zoom', startedAt: 0 } }, 5000)).toMatch(/^Recording Zoom/);
    expect(menuBarStatus({ ...idle, paused: true, queued: 3 }, 0)).toBe('Queue paused · 3 waiting');
  });

  it('clips long titles', () => {
    const status = menuBarStatus({ ...idle, processingTitle: 'x'.repeat(200) }, 0);
    expect(status.length).toBeLessThan(60);
    expect(status).toContain('…');
  });
});

describe('buildMenuBarItems', () => {
  it('offers start actions only when idle and stop only when recording', () => {
    expect(enabled(idle)).toMatchObject({ 'record-system': true, 'record-choose': true, stop: false });
    expect(enabled({ ...idle, recording: { label: 'Zoom', startedAt: 0 } }))
      .toMatchObject({ 'record-system': false, 'record-choose': false, stop: true });
  });

  it('labels the queue toggle by its effect', () => {
    const label = (state: MenuBarState): string | undefined =>
      buildMenuBarItems(state, 0).flatMap((i) => (i.type === 'action' && i.action === 'toggle-queue' ? [i.label] : []))[0];
    expect(label(idle)).toBe('Pause Processing');
    expect(label({ ...idle, paused: true })).toBe('Resume Processing');
  });

  it('while audio is silent, shows the pending stop and puts Continue and Stop now first', () => {
    const state: MenuBarState = { ...idle, recording: { label: 'Zoom', startedAt: 0 }, silencePrompt: { autoStopAt: 345_000 } };
    const items = buildMenuBarItems(state, 300_000);
    expect(items.slice(0, 5)).toEqual([
      { type: 'status', label: 'Recording Zoom · 5:00' },
      { type: 'status', label: 'Audio stopped — auto-stop in 0:45' },
      { type: 'action', action: 'continue-silence', label: 'Continue recording', enabled: true },
      { type: 'action', action: 'stop', label: 'Stop now', enabled: true },
      { type: 'separator' },
    ]);
    // One way to stop, not two.
    expect(items.filter((item) => item.type === 'action' && item.action === 'stop')).toHaveLength(1);
    expect(enabled(state)).toMatchObject({ 'record-system': false, 'record-choose': false, 'open-window': true });
    // The title is redrawn every second, so it carries the live countdown.
    expect(menuBarTitle(state, 300_000)).toBe(' 5:00 · stops in 0:45');
    expect(menuBarTitle(state, 344_000)).toBe(' 5:44 · stops in 0:01');
    expect(menuBarTitle(state, 400_000)).toBe(' 6:40 · stops in 0:00');
  });

  it('offers no silence answers without a pending prompt or without a recording', () => {
    const recording: MenuBarState = { ...idle, recording: { label: 'Zoom', startedAt: 0 } };
    for (const state of [idle, recording, { ...recording, silencePrompt: null }, { ...idle, silencePrompt: { autoStopAt: 9_000 } }]) {
      expect(menuBarSilenceStatus(state, 0)).toBeNull();
      expect(enabled(state)).not.toHaveProperty('continue-silence');
      expect(buildMenuBarItems(state, 0).some((item) => item.type === 'action' && item.label === 'Stop Recording')).toBe(true);
    }
    expect(menuBarTitle(recording, 65_000)).toBe(' 1:05');
    expect(menuBarTitle({ ...idle, silencePrompt: { autoStopAt: 9_000 } }, 0)).toBe('');
  });

  it('while the next meeting has started, shows the countdown and puts the three answers first', () => {
    const state: MenuBarState = { ...idle, recording: { label: 'Zoom', startedAt: 0 },
      boundaryPrompt: { kind: 'calendar', nextTitle: 'Weekly sync', autoSplitAt: 1_890_000 } };
    const items = buildMenuBarItems(state, 1_800_000);
    expect(items.slice(0, 6)).toEqual([
      { type: 'status', label: 'Recording Zoom · 30:00' },
      { type: 'status', label: '“Weekly sync” has started — new recording in 1:30' },
      { type: 'action', action: 'boundary-keep', label: 'Keep Recording', enabled: true },
      { type: 'action', action: 'boundary-split', label: 'Switch Meetings', enabled: true },
      { type: 'action', action: 'stop', label: 'Stop now', enabled: true },
      { type: 'separator' },
    ]);
    expect(items.filter((item) => item.type === 'action' && item.action === 'stop')).toHaveLength(1);
    expect(menuBarTitle(state, 1_800_000)).toBe(' 30:00 · new recording in 1:30');
    // No automatic split: no countdown.
    const asking: MenuBarState = { ...state, boundaryPrompt: { kind: 'calendar', nextTitle: null, autoSplitAt: null } };
    expect(menuBarBoundaryStatus(asking, 1_800_000)).toBe('The next meeting on calendar · recording continues');
    expect(menuBarTitle(asking, 1_800_000)).toBe(' 30:00 · still recording');
    const reminder: MenuBarState = { ...state, boundaryPrompt: { kind: 'reminder', nextTitle: null, autoSplitAt: null } };
    expect(menuBarBoundaryStatus(reminder, 3_600_000)).toBe('Recording for 60 min — still the same meeting?');
    // The silence prompt wins.
    expect(menuBarBoundaryStatus({ ...state, silencePrompt: { autoStopAt: 1_900_000 } }, 1_800_000)).toBeNull();
    expect(menuBarBoundaryStatus({ ...state, recording: null }, 1_800_000)).toBeNull();
  });

  it('always offers the window and quit', () => {
    expect(enabled({ ...idle, recording: { label: 'Zoom', startedAt: 0 } })).toMatchObject({ 'open-window': true, quit: true });
  });
});
