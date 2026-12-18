import type { IpcMain } from 'electron';
import { BrowserWindow, dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { IPC_CHANNELS } from './contracts.js';
import type { IpcServices } from './handlers.js';
import { meetingFolderPath } from '../storage/meeting-folder.js';
import { uniqueOwnerName, isMyItem, userIsIdentified } from '../exporters/owner-filter.js';
import { notesWithoutActionItems, presetNotes } from '../exporters/document-content.js';
import { TaskHistory } from '../exporters/task-history.js';
import type { ExportReview, TaskDestination } from '../../shared/export.js';
import { exportTarget } from './export-targets.js';

export function registerExportHandlers(ipc: IpcMain, s: IpcServices): void {
  const sending = new Set<string>();
  ipc.handle(IPC_CHANNELS.taskDeliveryHistory, (_e, meetingId: string, exporter: TaskDestination) => {
    const meeting = s.meetings.findById(meetingId);
    if (!meeting || meeting.deletedAt) throw new Error('Meeting no longer exists');
    const history = new TaskHistory(meetingFolderPath(s.libraryRoot, meeting.slug), exporter);
    return history.read(s.actionItems.listByMeeting(meetingId));
  });

  ipc.handle(IPC_CHANNELS.exportRun, async (_e, input: {
    exporter: string;
    review?: ExportReview;
    meetingId: string;
    itemIds?: string[]; // optional subset; omitted = all open items (legacy behavior)
    outputPath?: string; // optional file path for file-based exporters
  }) => {
    if (typeof input?.exporter !== 'string' || typeof input?.meetingId !== 'string') throw new Error('invalid args');
    const meeting = s.meetings.findById(input.meetingId);
    if (!meeting || meeting.deletedAt) throw new Error('Meeting no longer exists');
    const folder = meetingFolderPath(s.libraryRoot, meeting.slug);
    const exporter = s.exporters[input.exporter];
    if (!exporter) throw new Error(`unknown exporter: ${input.exporter}`);
    const target = exportTarget(input.exporter);
    if (!target) throw new Error(`unknown exporter metadata: ${input.exporter}`);
    const rows = s.actionItems.listByMeeting(input.meetingId);
    const ids = input.itemIds && new Set(input.itemIds);
    let selectedRows = ids ? rows.filter((r) => ids.has(r.id)) : rows;
    // Task-app exporters (Reminders, Google Tasks) push into the user's
    // personal to-do list, so they ONLY ever send items assigned to the
    // user — never the whole meeting's action items. Enforced here as
    // defense-in-depth even though the renderer also pre-filters the modal.
    if (target.ownOpenItemsOnly) {
      const userSpeakerId = s.settings.get('userSpeakerId');
      const me = {
        userSpeakerId,
        userDisplayName: userSpeakerId
          ? uniqueOwnerName(s.speakers.list(), userSpeakerId)
          : null,
      };
      if (!userIsIdentified(me)) {
        throw new Error('Set who you are in Settings → "You are…" to export your action items.');
      }
      selectedRows = selectedRows.filter((r) => r.status !== 'done' && isMyItem(r, me));
      if (selectedRows.length === 0) {
        throw new Error("None of this meeting's open action items are assigned to you.");
      }
    }
    const items = selectedRows.map((ai) => ({
      id: ai.id, text: ai.text, ownerName: ai.ownerName, ownerSpeakerId: ai.ownerSpeakerId, dueDate: ai.dueDate, status: ai.status,
    }));
    const summaryPath = path.join(folder, 'summary.md');
    let summaryMd = !target.ownOpenItemsOnly && fs.existsSync(summaryPath) ? fs.readFileSync(summaryPath, 'utf8') : null;
    const { review } = input;
    if (review && (review.title !== meeting.title ||
      (!target.ownOpenItemsOnly && review.summary !== (summaryMd ?? '')) ||
      review.items.length !== items.length ||
      items.some((item, i) => {
        const seen = review.items[i]!;
        return item.id !== seen.id || item.text !== seen.text || item.status !== seen.status ||
          item.ownerName !== seen.ownerName || item.dueDate !== seen.dueDate;
      }))) {
      throw new Error('This meeting changed. Reopen Export and review the latest version.');
    }
    if (review?.preset && (target.kind === 'file' || target.kind === 'document')) {
      if (review.preset === 'decisions' && items.length) throw new Error('Decisions only excludes tasks.');
      summaryMd = presetNotes(summaryMd ?? '', review.preset);
    }
    if (items.length === 0 && !target.allowsEmptySelection) throw new Error('No action items selected');
    if (items.length === 0 && !(target.kind === 'integration' ? summaryMd : notesWithoutActionItems(summaryMd ?? ''))) {
      throw new Error('Select at least one action item or add a summary.');
    }

    const history = input.exporter === 'reminders' || input.exporter === 'google-tasks'
      ? new TaskHistory(folder, input.exporter) : null;
    const resend = new Set(review?.resendIds);
    const key = `${meeting.id}:${input.exporter}`;
    if (history) {
      if (sending.has(key)) throw new Error('A delivery is already in progress.');
      if (history.read(selectedRows).some((row) => !resend.has(row.id))) {
        throw new Error('Some items may have already been sent. Reopen Export to review them.');
      }
      sending.add(key);
    }
    try {
      let receiptFailed = false;
      const result = await exporter.export({
        items, meetingTitle: meeting.title, meetingFolder: folder,
        meetingId: meeting.id, meetingSlug: meeting.slug,
        meetingStartedAt: meeting.startedAt, meetingDurationS: meeting.durationS,
        ownerIdentity: {
          userSpeakerId: s.settings.get('userSpeakerId'),
          userDisplayName: uniqueOwnerName(s.speakers.list(), s.settings.get('userSpeakerId')),
        },
        summaryMd,
        outputPath: input.outputPath,
        reserveTask: history ? (id) => history.reserve(id, resend.has(id)) : undefined,
        onItemExported: (id) => {
          try {
            s.actionItems.markExported(id, input.exporter);
          } catch (error) {
            if (history) throw error; // deliverTasks reports this against the individual item.
            receiptFailed = true;
          }
        },
      });
      if (receiptFailed && typeof result === 'string') {
        return { location: result, warning: 'Export complete, but local delivery history could not be updated.' };
      }
      return result;
    } finally {
      if (history) sending.delete(key);
    }
  });

  ipc.handle(IPC_CHANNELS.dialogSave, async (_e, opts: unknown) => {
    // Thin wrapper over Electron's save dialog so the renderer can prompt
    // the user for a destination before a file-based export runs. We
    // intentionally don't write the file here — the exporter does, using
    // the returned path — so dialog:save stays a pure user-intent query.
    const parsed = (opts ?? {}) as { defaultPath?: unknown; filters?: unknown };
    const defaultPath = typeof parsed.defaultPath === 'string' ? parsed.defaultPath : undefined;
    const filters = Array.isArray(parsed.filters)
      ? (parsed.filters as { name: string; extensions: string[] }[])
      : undefined;
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const result = win
      ? await dialog.showSaveDialog(win, { defaultPath, filters })
      : await dialog.showSaveDialog({ defaultPath, filters });
    if (result.canceled || !result.filePath) return null;
    return result.filePath;
  });
}
