// electron/renderer/src/views/meeting-detail/split-banner.ts
// Per-meeting memory for the "This recording may contain two meetings"
// notice. A preference only: when storage is unavailable the notice simply
// shows again next time.

import { formatSplitTime, type SplitSuggestion } from '../../../../shared/split-suggestions';

const KEY = 'splitBannerDismissed';
const MAX_REMEMBERED = 500;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function read(store: Store): string[] {
  try {
    const parsed = JSON.parse(store.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch { return []; }
}

export function splitBannerDismissed(meetingId: string, store: Store = window.localStorage): boolean {
  try { return read(store).includes(meetingId); } catch { return false; }
}

export function dismissSplitBanner(meetingId: string, store: Store = window.localStorage): void {
  try {
    const ids = read(store).filter((id) => id !== meetingId);
    ids.push(meetingId);
    store.setItem(KEY, JSON.stringify(ids.slice(-MAX_REMEMBERED)));
  } catch { /* preference only */ }
}

/** The notice is for finished meetings (done, or waiting at speaker review). */
export function splitBannerApplies(m: { status: string }): boolean {
  return m.status === 'done' || m.status === 'awaiting_user';
}

/** "1:28:38 in · 12:29 PM — speakers change" (the clock part only when the
 *  meeting's start is known). */
export function splitSuggestionLabel(s: SplitSuggestion): string {
  const offset = `${formatSplitTime(s.atS)} in`;
  return `${s.clockTime ? `${offset} · ${s.clockTime}` : offset} — ${s.detail}`;
}

/** Plain notice after restoring a meeting that was split, or null. */
export function splitRestoreNotice(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const splitInto = (result as { splitInto?: unknown }).splitInto;
  return Array.isArray(splitInto) && splitInto.length > 0
    ? 'The two meetings made from this recording are still in your Library.'
    : null;
}

/** "Split recording…" needs at least two minutes of audio and no processing. */
export function canSplitMeeting(m: { status: string; durationS: number | null; audioPath?: string | null }): boolean {
  return m.status !== 'processing' && (m.durationS ?? 0) >= 120 && !!m.audioPath;
}
