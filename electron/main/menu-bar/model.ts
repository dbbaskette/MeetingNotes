// electron/main/menu-bar/model.ts
//
// What the menu-bar item shows, as plain data (#253). Electron-free so the
// labels and enabled states are unit-testable; controller.ts turns this into
// a real Tray.

export interface MenuBarState {
  /** The open capture, if any. `startedAt` is epoch milliseconds. */
  recording: { label: string; startedAt: number } | null;
  /** Set while the recorder is asking whether to stop because every audio
   *  source went silent (#305). `autoStopAt` is epoch milliseconds. */
  silencePrompt?: { autoStopAt: number } | null;
  /** Set while the recorder is asking whether the recording has moved on to
   *  another meeting. `autoSplitAt` (epoch ms) is when a new recording
   *  starts by itself; null = only when answered. */
  boundaryPrompt?: { kind: 'calendar' | 'reminder'; nextTitle: string | null; autoSplitAt: number | null } | null;
  /** Title of the meeting being processed, if any. */
  processingTitle: string | null;
  queued: number;
  paused: boolean;
}

export type MenuBarAction =
  | 'record-system'
  | 'record-choose'
  | 'stop'
  | 'continue-silence'
  | 'boundary-split'
  | 'boundary-keep'
  | 'open-window'
  | 'toggle-queue'
  | 'quit';

export type MenuBarItem =
  | { type: 'separator' }
  | { type: 'status'; label: string }
  | { type: 'action'; action: MenuBarAction; label: string; enabled: boolean };

/** `m:ss` under an hour, `h:mm:ss` beyond. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Text beside the icon. Empty when idle so the item stays small. */
export function menuBarTitle(state: MenuBarState, now: number): string {
  if (!state.recording) return '';
  const elapsed = ` ${formatElapsed(now - state.recording.startedAt)}`;
  // The title is redrawn every second while recording, so this counts down.
  if (state.silencePrompt) return `${elapsed} · stops in ${formatElapsed(state.silencePrompt.autoStopAt - now)}`;
  const boundary = state.boundaryPrompt;
  if (boundary?.autoSplitAt != null) return `${elapsed} · new recording in ${formatElapsed(boundary.autoSplitAt - now)}`;
  if (boundary) return `${elapsed} · still recording`;
  return elapsed;
}

/** The pending next-meeting question, or null. The silence prompt wins
 *  when both are set (the recorder never shows both). */
export function menuBarBoundaryStatus(state: MenuBarState, now: number): string | null {
  const boundary = state.boundaryPrompt;
  if (!state.recording || !boundary || state.silencePrompt) return null;
  if (boundary.kind === 'reminder') return `Recording for ${Math.max(1, Math.round((now - state.recording.startedAt) / 60_000))} min — still the same meeting?`;
  const next = boundary.nextTitle ? `“${clip(boundary.nextTitle, 32)}”` : 'The next meeting';
  return boundary.autoSplitAt != null
    ? `${next} has started — new recording in ${formatElapsed(boundary.autoSplitAt - now)}`
    : `${next} on calendar · recording continues`;
}

/** The pending automatic stop, or null. The menu is built when it opens, so
 *  the time is right at that moment and does not tick while the menu is up. */
export function menuBarSilenceStatus(state: MenuBarState, now: number): string | null {
  if (!state.recording || !state.silencePrompt) return null;
  return `Audio stopped — auto-stop in ${formatElapsed(state.silencePrompt.autoStopAt - now)}`;
}

function clip(text: string, max = 48): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function menuBarStatus(state: MenuBarState, now: number): string {
  if (state.recording) return `Recording ${clip(state.recording.label, 32)} · ${formatElapsed(now - state.recording.startedAt)}`;
  if (state.processingTitle) {
    const more = state.queued > 0 ? ` · ${state.queued} queued` : '';
    return `Processing “${clip(state.processingTitle, 32)}”${more}`;
  }
  if (state.paused && state.queued > 0) return `Queue paused · ${state.queued} waiting`;
  return 'Ready';
}

export function buildMenuBarItems(state: MenuBarState, now: number): MenuBarItem[] {
  const recording = state.recording !== null;
  const silence = menuBarSilenceStatus(state, now);
  const boundary = menuBarBoundaryStatus(state, now);
  return [
    { type: 'status', label: menuBarStatus(state, now) },
    // While the recorder is waiting for an answer, the answer comes first.
    ...(silence ? [
      { type: 'status', label: silence },
      { type: 'action', action: 'continue-silence', label: 'Continue recording', enabled: true },
      { type: 'action', action: 'stop', label: 'Stop now', enabled: true },
    ] satisfies MenuBarItem[] : []),
    ...(boundary ? [
      { type: 'status', label: boundary },
      { type: 'action', action: 'boundary-keep', label: 'Keep Recording', enabled: true },
      { type: 'action', action: 'boundary-split', label: 'Switch Meetings', enabled: true },
      { type: 'action', action: 'stop', label: 'Stop now', enabled: true },
    ] satisfies MenuBarItem[] : []),
    { type: 'separator' },
    // Starting while a capture is open is refused by the recorder with its own
    // guidance; disabling here just avoids offering it.
    { type: 'action', action: 'record-system', label: 'Record All System Audio', enabled: !recording },
    { type: 'action', action: 'record-choose', label: 'Choose What to Record…', enabled: !recording },
    ...(silence || boundary ? [] : [{ type: 'action', action: 'stop', label: 'Stop Recording', enabled: recording }] satisfies MenuBarItem[]),
    { type: 'separator' },
    { type: 'action', action: 'toggle-queue', label: state.paused ? 'Resume Processing' : 'Pause Processing', enabled: true },
    { type: 'action', action: 'open-window', label: 'Open MeetingNotes', enabled: true },
    { type: 'separator' },
    { type: 'action', action: 'quit', label: 'Quit MeetingNotes', enabled: true },
  ];
}
