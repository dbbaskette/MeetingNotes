import type { ExportReview, TaskOutcome } from '../../../shared/export';
import type { MeetingDetail } from './meeting-detail/types';

type Item = MeetingDetail['actionItems'][number];

export function eligibleItems(items: Item[], personal: boolean): Item[] {
  return personal ? items.filter((item) => item.isMine && item.status !== 'done') : items;
}

export function initialSelection(items: Item[], history: Map<string, TaskOutcome>): Set<string> {
  return new Set(items.filter((item) => item.status !== 'done' && !history.has(item.id)).map((item) => item.id));
}

export function exportReview(title: string, summary: string | undefined, selected: Item[], history: Map<string, TaskOutcome>): ExportReview {
  return {
    title, summary,
    items: selected.map(({ id, text, status, ownerName, dueDate }) => ({ id, text, status, ownerName, dueDate })),
    resendIds: selected.filter((item) => history.has(item.id)).map((item) => item.id),
  };
}

export function retrySelection(results: TaskOutcome[], history: Map<string, TaskOutcome>): Set<string> {
  // A failed explicit resend may still have a previous copy at the destination.
  return new Set(results.filter((item) => item.status === 'failed' && !history.has(item.id)).map((item) => item.id));
}
