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
}

export interface SplitInput {
  segments: readonly SpeechSegment[];
  durationS: number;
  /** The calendar event the recording started in, if any. ISO instants. */
  calendar?: { start: string; end: string; title?: string } | null;
  /** The meeting's started_at (ISO instant). Needed for the calendar rule. */
  startedAt?: string | null;
}

export interface SplitContextLine { startS: number; speaker: string | null; text: string }
export interface SplitContext { atS: number; before: SplitContextLine[]; after: SplitContextLine[] }

/** What the Split dialog and the meeting-page banner read. */
export interface SplitPreview {
  durationS: number;
  suggestions: SplitSuggestion[];
  looksLikeTwo: boolean;
  /** One entry per suggestion, same order. */
  context: SplitContext[];
  /** False when the meeting has no transcript yet: the dialog then says so. */
  hasTranscript: boolean;
}

export interface SplitResult { firstId: string; secondId: string }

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
  const speakers = speakerCandidates(segments, durationS);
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
  return ordered.filter((s) => s.atS >= SPLIT_EDGE_S && s.atS <= durationS - SPLIT_EDGE_S).slice(0, MAX_SUGGESTIONS);
}

/** True only when the evidence is strong enough to mention unprompted: a
 *  speaker change scoring ≥ 0.9 in a recording of ≥ 40 min with ≥ 10 min on
 *  each side, or a calendar end followed by ≥ 10 min of speech. */
export function looksLikeTwoMeetings(input: SplitInput): boolean {
  const durationS = Number.isFinite(input.durationS) ? input.durationS : 0;
  const segments = cleanSegments(input.segments, durationS);
  if (durationS >= 2400) {
    const strong = speakerCandidates(segments, durationS).some((s) => (s.score ?? 0) >= 0.9
      && s.atS >= SPLIT_MIN_SIDE_S && durationS - s.atS >= SPLIT_MIN_SIDE_S);
    if (strong) return true;
  }
  const cal = calendarCandidate({ ...input, durationS }, segments);
  if (!cal) return false;
  const speechAfter = segments.reduce((sum, s) => sum + Math.max(0, s.end - Math.max(s.start, cal.atS)), 0);
  return speechAfter >= SPLIT_MIN_SIDE_S;
}

/** Transcript lines within ±windowS of `atS`, split at the cut. */
export function contextAround(lines: readonly SplitContextLine[], atS: number, windowS = SPLIT_CONTEXT_S): SplitContext {
  const near = lines.filter((l) => l.startS >= atS - windowS && l.startS <= atS + windowS);
  return { atS, before: near.filter((l) => l.startS < atS), after: near.filter((l) => l.startS >= atS) };
}
