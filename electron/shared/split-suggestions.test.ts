import { describe, expect, it } from 'vitest';
import {
  contextAround, formatSplitTime, looksLikeTwoMeetings, parseSplitTime, suggestSplitPoints,
  type SpeechSegment,
} from './split-suggestions';

/** Alternating 9 s turns with 1 s pauses between `from` and `to`. */
function talk(speakers: string[], from: number, to: number): SpeechSegment[] {
  const out: SpeechSegment[] = [];
  let i = 0;
  for (let t = from; t + 9 <= to; t += 10) out.push({ start: t, end: t + 9, speaker: speakers[i++ % speakers.length]! });
  return out;
}

describe('suggestSplitPoints', () => {
  it('finds a clear speaker boundary and snaps it into the pause between the meetings', () => {
    // Meeting A: 0–60 min; a 13 s pause; meeting B with new voices to 100 min.
    const a = talk(['A1', 'A2', 'A3'], 0, 3600);
    const lastA = a[a.length - 1]!.end;
    const b = talk(['B1', 'B2'], 3612, 6000);
    const suggestions = suggestSplitPoints({ segments: [...a, ...b], durationS: 6000 });
    expect(suggestions[0]).toMatchObject({ reason: 'speakers', score: 1, detail: 'speakers change' });
    expect(suggestions[0]!.atS).toBeGreaterThan(lastA);
    expect(suggestions[0]!.atS).toBeLessThan(3612);
    // Without a known start time there is no wall clock, so no banner.
    expect(looksLikeTwoMeetings({ segments: [...a, ...b], durationS: 6000 })).toBe(false);
  });

  it('still only suggests (never decides) when labels drift inside one ordinary meeting', () => {
    // One 52-min meeting whose diarization relabelled the same people halfway.
    const segments = [...talk(['SPEAKER_00', 'SPEAKER_01'], 0, 1560), ...talk(['SPEAKER_02', 'SPEAKER_03'], 1560, 3120)];
    const suggestions = suggestSplitPoints({ segments, durationS: 3120 });
    // The score is as high as a real boundary: this is why the user confirms.
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.every((s) => typeof s.atS === 'number' && s.reason === 'speakers')).toBe(true);
    expect(suggestions.length).toBeLessThanOrEqual(3);
  });

  it('offers nothing when the same voices talk throughout', () => {
    const segments = talk(['A1', 'A2'], 0, 4000);
    expect(suggestSplitPoints({ segments, durationS: 4000 })).toEqual([]);
    expect(looksLikeTwoMeetings({ segments, durationS: 4000 })).toBe(false);
  });

  it('offers nothing for short recordings', () => {
    const segments = [...talk(['A1'], 0, 500), ...talk(['B1'], 500, 1000)];
    expect(suggestSplitPoints({ segments, durationS: 1000 })).toEqual([]);
    expect(suggestSplitPoints({ segments: [], durationS: 90 })).toEqual([]);
    // A strong change in a 30-minute recording is offered but not flagged.
    const thirty = [...talk(['A1', 'A2'], 0, 900), ...talk(['B1', 'B2'], 900, 1800)];
    expect(suggestSplitPoints({ segments: thirty, durationS: 1800 })).toHaveLength(1);
    expect(looksLikeTwoMeetings({ segments: thirty, durationS: 1800 })).toBe(false);
  });

  it('suggests the calendar event end when it falls inside the recording', () => {
    const segments = talk(['A1', 'A2'], 0, 3600);
    const input = {
      segments, durationS: 3600, startedAt: '2026-05-01T10:00:00.000Z',
      calendar: { start: '2026-05-01T10:00:00.000Z', end: '2026-05-01T10:30:00.000Z', title: 'Standup' },
    };
    const suggestions = suggestSplitPoints(input);
    expect(suggestions).toEqual([{ atS: expect.any(Number), reason: 'calendar', detail: 'calendar meeting ended', clockTime: expect.any(String) }]);
    expect(Math.abs(suggestions[0]!.atS - 1800)).toBeLessThanOrEqual(15);
    // A calendar end alone never shows the banner.
    expect(looksLikeTwoMeetings(input)).toBe(false);
    // Not offered when the event ends within 5 min of either edge, or after.
    expect(suggestSplitPoints({ ...input, calendar: { ...input.calendar, end: '2026-05-01T10:57:00.000Z' } })).toEqual([]);
    expect(suggestSplitPoints({ ...input, calendar: { ...input.calendar, end: '2026-05-01T11:30:00.000Z' } })).toEqual([]);
    expect(suggestSplitPoints({ ...input, startedAt: null })).toEqual([]);
  });

  it('banners a strong speaker change only on :00/:30 local time or at the calendar end', () => {
    // Meeting A for 60 min 5 s, then new voices. Started 10:00 in Chicago (CDT, UTC-5).
    const segments = [...talk(['A1', 'A2', 'A3'], 0, 3600), ...talk(['B1', 'B2'], 3612, 6000)];
    const base = { segments, durationS: 6000, timeZone: 'America/Chicago' };
    // Boundary at 11:00 local: banner.
    expect(looksLikeTwoMeetings({ ...base, startedAt: '2026-05-01T15:00:00.000Z' })).toBe(true);
    // Same recording started at 10:14 local: boundary at 11:14, drift-like: no banner.
    expect(looksLikeTwoMeetings({ ...base, startedAt: '2026-05-01T15:14:00.000Z' })).toBe(false);
    // ...unless the calendar event ended there (within 2 min).
    expect(looksLikeTwoMeetings({ ...base, startedAt: '2026-05-01T15:14:00.000Z',
      calendar: { start: '2026-05-01T15:14:00.000Z', end: '2026-05-01T16:15:00.000Z' } })).toBe(true);
    // The time zone matters: 15:00Z is 20:30 in Kolkata (on the half hour), 15:14Z is 20:44.
    expect(looksLikeTwoMeetings({ ...base, timeZone: 'Asia/Kolkata', startedAt: '2026-05-01T15:00:00.000Z' })).toBe(true);
    expect(looksLikeTwoMeetings({ ...base, timeZone: 'Asia/Kathmandu', startedAt: '2026-05-01T15:00:00.000Z' })).toBe(false);
    // Under 35 minutes: never.
    const short = [...talk(['A1', 'A2'], 0, 1020), ...talk(['B1', 'B2'], 1020, 2040)];
    expect(looksLikeTwoMeetings({ segments: short, durationS: 2040, timeZone: 'UTC', startedAt: '2026-05-01T09:43:00.000Z' })).toBe(false);
  });

  it('adds the local clock time and ranks a half-hour point first among near-equal scores', () => {
    const segments = [...talk(['A1', 'A2', 'A3'], 0, 3600), ...talk(['B1', 'B2'], 3612, 6000)];
    const [s] = suggestSplitPoints({ segments, durationS: 6000, timeZone: 'UTC', startedAt: '2026-05-01T10:00:00.000Z' });
    expect(s!.clockTime).toMatch(/11:00/);
    // Two equally strong changes: one at 10:43 local, one at 11:30 local.
    const three = [...talk(['A1', 'A2'], 0, 2580), ...talk(['B1', 'B2'], 2592, 5400), ...talk(['C1', 'C2'], 5412, 8000)];
    const ranked = suggestSplitPoints({ segments: three, durationS: 8000, timeZone: 'UTC', startedAt: '2026-05-01T10:00:00.000Z' });
    expect(ranked.map((r) => r.clockTime)).toEqual([expect.stringMatching(/11:30/), expect.stringMatching(/10:43/)]);
  });

  it('does not banner an overrunning meeting: calendar end + 12 min of the same voices', () => {
    const segments = talk(['A1', 'A2'], 0, 4320);
    expect(looksLikeTwoMeetings({
      segments, durationS: 4320, timeZone: 'UTC', startedAt: '2026-05-01T10:00:00.000Z',
      calendar: { start: '2026-05-01T10:00:00.000Z', end: '2026-05-01T11:00:00.000Z' },
    })).toBe(false);
  });

  it('does not flag a calendar end followed by little speech', () => {
    const segments = talk(['A1', 'A2'], 0, 2100);
    expect(looksLikeTwoMeetings({
      segments, durationS: 3600, startedAt: '2026-05-01T10:00:00.000Z',
      calendar: { start: '2026-05-01T10:00:00.000Z', end: '2026-05-01T10:30:00.000Z' },
    })).toBe(false);
  });
});

describe('split time helpers', () => {
  it('formats and parses h:mm:ss', () => {
    expect(formatSplitTime(5322)).toBe('1:28:42');
    expect(formatSplitTime(245)).toBe('4:05');
    expect(parseSplitTime('1:28:42')).toBe(5322);
    expect(parseSplitTime('4:05')).toBe(245);
    expect(parseSplitTime('90')).toBe(90);
    expect(parseSplitTime('1:75')).toBeNull();
    expect(parseSplitTime('soon')).toBeNull();
  });

  it('returns transcript lines within the window, split at the cut', () => {
    const lines = [0, 50, 100, 140, 160, 200, 300].map((startS) => ({ startS, speaker: 'A', text: `t${startS}` }));
    const ctx = contextAround(lines, 150);
    expect(ctx.before.map((l) => l.startS)).toEqual([100, 140]);
    expect(ctx.after.map((l) => l.startS)).toEqual([160, 200]);
  });
});
