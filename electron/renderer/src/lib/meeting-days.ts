// Day dividers add height only at a local calendar boundary. Cache positions
// with the page, then locate visible rows by binary search on scroll.
export const DAY_HEADER = 30;
const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' });

export function meetingDays(rows: readonly { startedAt: string | null }[], stride: number, today = new Date()) {
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const yesterday = new Date(midnight);
  yesterday.setDate(yesterday.getDate() - 1);
  const week = new Date(midnight);
  week.setDate(week.getDate() - 6);
  let previous: string | undefined, height = 0;
  const slots = rows.map(row => {
    const date = row.startedAt ? new Date(row.startedAt) : null;
    const key = date?.toDateString() ?? 'Unknown';
    let label = '';
    if (key !== previous) {
      label = !date || Number.isNaN(date.getTime()) ? 'Unknown date'
        : key === midnight.toDateString() ? 'Today'
        : key === yesterday.toDateString() ? 'Yesterday'
        : date >= week && date < yesterday ? weekday.format(date) : dayFormat.format(date);
      previous = key;
      height += DAY_HEADER;
    }
    const top = height;
    height += stride;
    return { top, label };
  });
  function firstAfter(pixel: number) {
    let lo = 0, hi = slots.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (slots[mid]!.top + stride <= pixel) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  return {
    slots,
    visible(top: number, size: number, overscan: number) {
      if (size <= 0 || top + size <= 0 || top >= height) return { start: 0, end: 0, totalHeight: height };
      return {
        start: Math.max(0, firstAfter(top) - overscan),
        end: Math.min(rows.length, firstAfter(top + size) + 1 + overscan),
        totalHeight: height,
      };
    },
  };
}
