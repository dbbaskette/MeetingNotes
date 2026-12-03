// electron/shared/split-suggestions.ts
//
// "Split recording…" (one recording that holds two meetings). Suggests where
// the second meeting starts. Audio level cannot find the boundary (app audio
// never goes quiet when one call ends and the next begins), but diarization
// can: at the true boundary, almost every voice is heard on only one side.
//
// Labels drift on ordinary meetings too, so a high score is never proof.
// Every suggestion is only offered; the user confirms the time by reading the
// transcript around it before anything is cut.
//
// Pure and synchronous: shared by the main process (IPC) and tests.

export interface SpeechSegment { start: number; end: number; speaker: string }

export interface SplitSuggestion {
  /** Seconds from the start of the recording. */
  atS: number;
  reason: 'speakers' | 'calendar';
  /** 0..1 share of talk time by voices heard on only one side (speakers only). */
  score?: number;
  /** Plain-language reason shown next to the time. */
  detail: string;
  /** Wall-clock time of the point in the local time zone ("12:29 PM"),
   *  when the meeting's start is known. */
  clockTime?: string;
}

export interface SplitInput {
  segments: readonly SpeechSegment[];
  durationS: number;
  /** The calendar event the recording started in, if any. ISO instants. */
  calendar?: { start: string; end: string; title?: string } | null;
  /** The meeting's started_at (ISO instant). Needed for the calendar rule
   *  and for wall-clock times. */
  startedAt?: string | null;
  /** IANA time zone for wall-clock times; defaults to this machine's. */
  timeZone?: string;
}

export interface SplitContextLine { startS: number; speaker: string | null; text: string }
export interface SplitContext { atS: number; before: SplitContextLine[]; after: SplitContextLine[] }

/** What the Split dialog and the meeting-page banner read. */
export interface SplitPreview {
  /** Probed length of the recording file (falls back to the stored one). */
  durationS: number;
  suggestions: SplitSuggestion[];
  looksLikeTwo: boolean;
  /** One entry per suggestion, same order. */
  context: SplitContext[];
  /** False when the meeting has no transcript yet: the dialog then says so. */
  hasTranscript: boolean;
}

export interface SplitResult { firstId: string; secondId: string }

/** Cheap banner check: no transcript, no probe; cached in main. */
export interface SplitHint { looksLikeTwo: boolean; best: SplitSuggestion | null }

export const SPLIT_STEP_S = 30;
/** Each side of a speaker suggestion is at least this long. */
export const SPLIT_MIN_SIDE_S = 600;
/** A voice counts on a side only with at least this much talk there. */
export const SPLIT_HEARD_S = 15;
/** Each side needs this much talk in all. */
export const SPLIT_MIN_TALK_S = 120;
export const SPLIT_MIN_SCORE = 0.6;
/** A calendar end needs this much recording on each side to be offered. */
export const SPLIT_CALENDAR_SIDE_S = 300;
/** The split point itself must leave this much audio on each side. */
export const SPLIT_EDGE_S = 60;
/** The banner needs a recording at least this long. */
export const SPLIT_BANNER_MIN_DURATION_S = 35 * 60;
/** A real meeting change lands this close to :00 or :30 local time... */
export const SPLIT_BANNER_HALF_HOUR_S = 3 * 60;
/** ...or this close to the end of the calendar event. */
export const SPLIT_BANNER_CALENDAR_S = 2 * 60;
/** Context shown around a split point in the dialog. */
export const SPLIT_CONTEXT_S = 90;

const MAX_SUGGESTIONS = 3;

interface Scored { atS: number; score: number; cross: number }

function cleanSegments(segments: readonly SpeechSegment[], durationS: number): SpeechSegment[] {
  return segments
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start && typeof s.speaker === 'string')
    .map((s) => ({ start: Math.max(0, s.start), end: Math.min(durationS, s.end), speaker: s.speaker }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start);
}

/** Score of a cut at `t`: the share of all talk time spoken by voices heard
 *  (≥ 15 s) on only one side, plus `cross`, the talk on the minority side
 *  summed over voices (0 at a perfect boundary; used to break ties). */
function scoreAt(segments: readonly SpeechSegment[], t: number): { score: number; cross: number; before: number; after: number } {
  const per = new Map<string, { before: number; after: number }>();
  let before = 0; let after = 0;
  for (const s of segments) {
    const b = Math.max(0, Math.min(s.end, t) - s.start);
    const a = Math.max(0, s.end - Math.max(s.start, t));
    const row = per.get(s.speaker) ?? { before: 0, after: 0 };
    row.before += b; row.after += a; per.set(s.speaker, row);
    before += b; after += a;
  }
  const total = before + after;
  if (total <= 0) return { score: 0, cross: 0, before, after };
  let oneSided = 0; let cross = 0;
  for (const row of per.values()) {
    const heardBefore = row.before >= SPLIT_HEARD_S;
    const heardAfter = row.after >= SPLIT_HEARD_S;
    if (heardBefore !== heardAfter) oneSided += row.before + row.after;
    cross += Math.min(row.before, row.after);
  }
  return { score: oneSided / total, cross, before, after };
}

/** Silent gaps between speech (union of all segments), as [start, end]. */
function speechGaps(segments: readonly SpeechSegment[], durationS: number): [number, number][] {
  const gaps: [number, number][] = [];
  let cursor = 0;
  for (const s of segments) {
    if (s.start > cursor) gaps.push([cursor, s.start]);
    cursor = Math.max(cursor, s.end);
  }
  if (cursor < durationS) gaps.push([cursor, durationS]);
  return gaps;
}

/** The point inside the nearest silent gap: the gap's middle when `t` is
 *  outside it (short gaps), otherwise `t` itself. Falls back to `t`. */
function snapToGap(t: number, gaps: readonly [number, number][], maxDistanceS = Infinity): number {
  let best: { distance: number; at: number } | null = null;
  for (const [a, b] of gaps) {
    const inside = t >= a && t <= b;
    const distance = inside ? 0 : Math.min(Math.abs(t - a), Math.abs(t - b));
    const at = inside ? t : (a + b) / 2;
    if (distance <= maxDistanceS && (!best || distance < best.distance)) best = { distance, at };
  }
  return best ? best.at : t;
}

function fmt(s: number): string {
  const total = Math.max(0, Math.round(s));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
}

/** "1:28:42" / "4:05". Exported for the dialog and docs examples. */
export function formatSplitTime(s: number): string { return fmt(s); }

/** Parse "h:mm:ss", "mm:ss" or plain seconds. Null when unreadable. */
export function parseSplitTime(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+(?::\d{1,2}){0,2}$/.test(trimmed)) return null;
  const parts = trimmed.split(':').map(Number);
  if (parts.slice(1).some((p) => p > 59)) return null;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

/** Seconds past the hour, in `timeZone` (default: this machine's). */
function secondsPastHour(ms: number, timeZone?: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { minute: 'numeric', second: 'numeric', timeZone }).formatToParts(new Date(ms));
    const minute = Number(parts.find((p) => p.type === 'minute')?.value);
    const second = Number(parts.find((p) => p.type === 'second')?.value);
    return Number.isFinite(minute) && Number.isFinite(second) ? minute * 60 + second : null;
  } catch { return null; }
}

function pointMs(input: SplitInput, atS: number): number | null {
  const start = input.startedAt ? Date.parse(input.startedAt) : NaN;
  return Number.isFinite(start) ? start + atS * 1000 : null;
}

/** True when the point falls within `withinS` of :00 or :30 local time. */
export function nearHalfHour(input: SplitInput, atS: number, withinS = SPLIT_BANNER_HALF_HOUR_S): boolean {
  const ms = pointMs(input, atS);
  if (ms === null) return false;
  const past = secondsPastHour(ms, input.timeZone);
  if (past === null) return false;
  return [0, 1800, 3600].some((mark) => Math.abs(past - mark) <= withinS);
}

/** "12:29 PM" (in the user's locale) for a point, or undefined. */
export function clockTimeAt(input: SplitInput, atS: number): string | undefined {
  const ms = pointMs(input, atS);
  if (ms === null) return undefined;
  try {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: input.timeZone }).format(new Date(ms));
  } catch { return undefined; }
}

function speakerCandidates(segments: readonly SpeechSegment[], durationS: number): SplitSuggestion[] {
  const lo = SPLIT_MIN_SIDE_S;
  const hi = durationS - SPLIT_MIN_SIDE_S;
  if (hi < lo || segments.length === 0) return [];
  const valid = (t: number, r: { before: number; after: number }) =>
    t >= lo && t <= hi && r.before >= SPLIT_MIN_TALK_S && r.after >= SPLIT_MIN_TALK_S;

  // Coarse scan on a 30 s grid.
  const grid: Scored[] = [];
  for (let t = Math.ceil(lo / SPLIT_STEP_S) * SPLIT_STEP_S; t <= hi; t += SPLIT_STEP_S) {
    const r = scoreAt(segments, t);
    grid.push({ atS: t, score: valid(t, r) ? r.score : 0, cross: r.cross });
  }

  // Peaks: plateaus of locally maximal score, best first, at least 5 min apart.
  const peaks: { from: number; to: number; score: number }[] = [];
  for (let i = 0; i < grid.length; i++) {
    const g = grid[i]!;
    if (g.score < SPLIT_MIN_SCORE) continue;
    let j = i;
    while (j + 1 < grid.length && grid[j + 1]!.score === g.score) j++;
    const left = i > 0 ? grid[i - 1]!.score : -1;
    const right = j + 1 < grid.length ? grid[j + 1]!.score : -1;
    if (left < g.score && right < g.score) peaks.push({ from: grid[i]!.atS, to: grid[j]!.atS, score: g.score });
    i = j;
  }
  peaks.sort((a, b) => b.score - a.score);

  const gaps = speechGaps(segments, durationS);
  const out: SplitSuggestion[] = [];
  for (const peak of peaks) {
    // Refine inside the plateau (±one step): try the middle of every silent
    // gap and keep the best score, then the least cross-talk, then the one
    // nearest the plateau's middle.
    const mid = (peak.from + peak.to) / 2;
    const from = Math.max(lo, peak.from - SPLIT_STEP_S);
    const to = Math.min(hi, peak.to + SPLIT_STEP_S);
    let best: Scored | null = null;
    for (const [a, b] of gaps) {
      const t = (a + b) / 2;
      if (t < from || t > to) continue;
      const r = scoreAt(segments, t);
      if (!valid(t, r)) continue;
      const cand = { atS: t, score: r.score, cross: r.cross };
      if (!best || cand.score > best.score + 1e-9
        || (Math.abs(cand.score - best.score) <= 1e-9 && (cand.cross < best.cross - 1e-9
          || (Math.abs(cand.cross - best.cross) <= 1e-9 && Math.abs(t - mid) < Math.abs(best.atS - mid))))) best = cand;
    }
    const atS = best && best.score >= peak.score - 1e-9 ? best.atS : snapToGap(mid, gaps);
    const score = Math.max(peak.score, best?.score ?? 0);
    if (out.some((s) => Math.abs(s.atS - atS) < 300)) continue;
    out.push({ atS: Math.round(atS * 10) / 10, reason: 'speakers', score: Math.round(score * 100) / 100,
      detail: 'speakers change' });
    if (out.length >= 2) break;
  }
  return out;
}

function calendarCandidate(input: SplitInput, segments: readonly SpeechSegment[]): SplitSuggestion | null {
  const cal = input.calendar;
  if (!cal || !input.startedAt) return null;
  const start = Date.parse(input.startedAt);
  const end = Date.parse(cal.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const offset = (end - start) / 1000;
  if (offset < SPLIT_CALENDAR_SIDE_S || offset > input.durationS - SPLIT_CALENDAR_SIDE_S) return null;
  // Nudge into a nearby pause (within 15 s) so the cut does not land mid-word.
  const atS = snapToGap(offset, speechGaps(segments, input.durationS), 15);
  return { atS: Math.round(atS * 10) / 10, reason: 'calendar', detail: 'calendar meeting ended' };
}

/** Up to three suggested split points, best first. Never acts on them. */
export function suggestSplitPoints(input: SplitInput): SplitSuggestion[] {
  const durationS = Number.isFinite(input.durationS) ? input.durationS : 0;
  if (durationS < 2 * SPLIT_EDGE_S) return [];
  const segments = cleanSegments(input.segments, durationS);
  // Within 0.05 of each other, a point on :00 / :30 local time ranks first:
  // meetings start on the half hour, label drift does not.
  const speakers = speakerCandidates(segments, durationS).sort((a, b) => {
    const diff = (b.score ?? 0) - (a.score ?? 0);
    if (Math.abs(diff) <= 0.05) {
      const onA = nearHalfHour(input, a.atS); const onB = nearHalfHour(input, b.atS);
      if (onA !== onB) return onA ? -1 : 1;
    }
    return diff;
  });
  const calendar = calendarCandidate({ ...input, durationS }, segments);
  const strong = speakers.filter((s) => (s.score ?? 0) >= 0.9);
  const weak = speakers.filter((s) => (s.score ?? 0) < 0.9);
  const ordered: SplitSuggestion[] = [...strong];
  if (calendar) {
    const near = speakers.find((s) => Math.abs(s.atS - calendar.atS) <= 60);
    if (near) near.detail = 'speakers change, as the calendar meeting ended';
    else ordered.push(calendar);
  }
  ordered.push(...weak);
  return ordered.filter((s) => s.atS >= SPLIT_EDGE_S && s.atS <= durationS - SPLIT_EDGE_S).slice(0, MAX_SUGGESTIONS)
    .map((s) => {
      const clockTime = clockTimeAt(input, s.atS);
      return clockTime ? { ...s, clockTime } : s;
    });
}

/** True only when the evidence is strong enough to mention unprompted.
 *  On real recordings, true meeting changes land on the half hour (or when
 *  the calendar event ends) while label drift lands anywhere, so it needs:
 *  a speaker change scoring ≥ 0.9 with ≥ 10 min on each side, in a recording
 *  of ≥ 35 min, whose local wall-clock time is within 3 min of :00 or :30 or
 *  within 2 min of the calendar event's end. A calendar end alone (an
 *  overrunning meeting) never counts. */
export function looksLikeTwoMeetings(input: SplitInput): boolean {
  const durationS = Number.isFinite(input.durationS) ? input.durationS : 0;
  if (durationS < SPLIT_BANNER_MIN_DURATION_S) return false;
  const segments = cleanSegments(input.segments, durationS);
  const calendarEnd = input.calendar ? Date.parse(input.calendar.end) : NaN;
  return speakerCandidates(segments, durationS).some((s) => {
    if ((s.score ?? 0) < 0.9 || s.atS < SPLIT_MIN_SIDE_S || durationS - s.atS < SPLIT_MIN_SIDE_S) return false;
    if (nearHalfHour(input, s.atS)) return true;
    const ms = pointMs(input, s.atS);
    return ms !== null && Number.isFinite(calendarEnd) && Math.abs(ms - calendarEnd) <= SPLIT_BANNER_CALENDAR_S * 1000;
  });
}

/** Transcript lines within ±windowS of `atS`, split at the cut. */
export function contextAround(lines: readonly SplitContextLine[], atS: number, windowS = SPLIT_CONTEXT_S): SplitContext {
  const near = lines.filter((l) => l.startS >= atS - windowS && l.startS <= atS + windowS);
  return { atS, before: near.filter((l) => l.startS < atS), after: near.filter((l) => l.startS >= atS) };
}
