/** Tier used to style an action item's due-date chip in the Weekly view.
 *  `overdue` is judged against the real current date (`now`), independent
 *  of which week is being browsed — an item from three weeks ago is
 *  overdue even if the user is looking at last week's rollup. */
export type DueTier = 'overdue' | 'this-week' | 'later' | 'none';

/** Advance the later of today and the existing deadline by a calendar week. */
export function postpone(due: string | null, now = new Date()): string {
  return new Date(Math.max(dateOnly(now), due ? Date.parse(due) || 0 : 0) + 7 * 86400000).toISOString().slice(0,10);
}

export function humanDate(value: string, now = new Date()) {
  const date=new Date(value);
  const days=(date.getTime()-dateOnly(now))/86400000;
  if (days===0) return 'Today';
  if (days===1) return 'Tomorrow';
  if (days===-1) return 'Yesterday';
  if (!Number.isFinite(days)) return value;
  return date.toLocaleDateString(undefined,{timeZone:'UTC',...(days>1 && days<7 ? {weekday:'long'} : {day:'numeric',month:'short',year:date.getUTCFullYear()!==now.getFullYear()?'numeric':undefined})});
}

export interface DueLabel {
  label: string;
  tier: DueTier;
}

/** Truncate to a date-only ISO string so same-day comparisons don't get
 *  tripped up by time-of-day (a task due "today" should not read as
 *  overdue just because it's already 3pm). */
function dateOnly(d: Date): number {
  return Date.UTC(d.getFullYear(),d.getMonth(),d.getDate());
}

export function fmtDueLabel(due: string | null, rangeEnd: string, now: Date = new Date()): DueLabel {
  if (!due) return { label: 'No due date', tier: 'none' };
  const dueT = new Date(due).getTime();
  const endT = rangeEnd.length===10 ? Date.parse(rangeEnd) : dateOnly(new Date(rangeEnd));
  const todayT = dateOnly(now);
  const tier: DueTier = dueT < todayT ? 'overdue' : dueT <= endT ? 'this-week' : 'later';
  const fmtDate = (): string =>
    new Date(due).toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC',
    });
  const label = tier === 'overdue' ? `Overdue — was due ${fmtDate()}` : `Due ${fmtDate()}`;
  return { label, tier };
}
