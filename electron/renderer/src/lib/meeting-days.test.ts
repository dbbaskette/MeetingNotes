import { expect, it } from 'vitest';
import { meetingDays } from './meeting-days';

it('keeps local day headings aligned with virtual rows across a year boundary', () => {
  const days = meetingDays(['2026-01-01T12:00', '2026-01-01T00:00', '2025-12-31T23:59', null]
    .map(startedAt => ({ startedAt })), 72, new Date(2026, 0, 1));
  expect(days.slots.map(slot => slot.label)).toEqual(['Today', '', 'Yesterday', 'Unknown date']);
  expect(days.slots.map(slot => slot.top)).toEqual([30, 102, 204, 306]);
  expect(days.visible(175, 20, 0)).toEqual({ start: 2, end: 3, totalHeight: 378 });
  expect(days.visible(378, 100, 5).end).toBe(0);
  expect(days.visible(-450, 90, 5).end).toBe(0);
});
