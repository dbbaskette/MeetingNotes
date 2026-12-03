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
    expect(looksLikeTwoMeetings({ segments: [...a, ...b], durationS: 6000 })).toBe(true);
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
    expect(suggestions).toEqual([{ atS: expect.any(Number), reason: 'calendar', detail: 'calendar meeting ended' }]);
    expect(Math.abs(suggestions[0]!.atS - 1800)).toBeLessThanOrEqual(15);
    // 30 min of speech after the scheduled end: worth a gentle banner.
    expect(looksLikeTwoMeetings(input)).toBe(true);
    // Not offered when the event ends within 5 min of either edge, or after.
    expect(suggestSplitPoints({ ...input, calendar: { ...input.calendar, end: '2026-05-01T10:57:00.000Z' } })).toEqual([]);
    expect(suggestSplitPoints({ ...input, calendar: { ...input.calendar, end: '2026-05-01T11:30:00.000Z' } })).toEqual([]);
    expect(suggestSplitPoints({ ...input, startedAt: null })).toEqual([]);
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
