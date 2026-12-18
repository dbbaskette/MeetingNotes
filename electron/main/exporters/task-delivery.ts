import type { TaskDeliveryReport } from '../../shared/export.js';
import type { ExportableItem, ExportInput } from './interface.js';

/** Only a definitive rejection can be retried without checking the remote app. */
export class TaskRejected extends Error {}

export async function deliverTasks(
  input: ExportInput, send: (item: ExportableItem) => Promise<void>,
): Promise<TaskDeliveryReport> {
  const report: TaskDeliveryReport = { outcomes: [] };
  for (const item of input.items) {
    if (item.status === 'done') continue;
    const { id } = item;
    let release: ((sent: boolean) => void) | undefined;
    try {
      release = input.reserveTask?.(id);
    } catch {
      report.outcomes.push({ id, status: 'failed', message: 'Could not record this attempt locally. Nothing sent.' });
      continue;
    }
    try {
      await send(item);
    } catch (error) {
      if (error instanceof TaskRejected) {
        try {
          release?.(false);
          report.outcomes.push({ id, status: 'failed', message: error.message });
          continue;
        } catch { /* Keep the reservation until the user verifies delivery. */ }
      }
      report.outcomes.push({ id, status: 'uncertain', message: 'Could not confirm delivery. Check the destination before resending.' });
      continue;
    }
    // Once acknowledged, bookkeeping failure must never offer a blind retry.
    try {
      input.onItemExported?.(id);
      release?.(true);
      report.outcomes.push({ id, status: 'sent' });
    } catch {
      report.outcomes.push({ id, status: 'sent', message: 'Sent, but local delivery history could not be updated.' });
    }
  }
  return report;
}
