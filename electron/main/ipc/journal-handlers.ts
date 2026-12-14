import type { IpcMain } from 'electron';
import path from 'node:path';
import { dialog } from 'electron';
import { briefHtml } from '../../shared/briefing.js';
import { stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { JournalEdit, Reading } from '../../shared/journal.js';
import { milestones, sections, decisionList } from '../../shared/meeting-insights.js';
import { meetingFolderPath } from '../storage/meeting-folder.js';
import { IPC_CHANNELS } from './contracts.js';
import type { IpcServices } from './handlers.js';

export function registerJournalHandlers(ipc: IpcMain, s: IpcServices) {
  const envelopes = new Map<string, Promise<number[]>>();
  ipc.handle(IPC_CHANNELS.journalSeries, (_, series: string) =>
    s.meetings.journal.seriesGroup(series),
  );
  ipc.handle(IPC_CHANNELS.journalSaveBrief, async (_, text: string) => {
    const result = await dialog.showSaveDialog({
      defaultPath: 'Meeting brief.html',
      filters: [{ name: 'Offline HTML', extensions: ['html'] }],
    });
    if (result.canceled || !result.filePath) return false;
    if (path.extname(result.filePath).toLowerCase() !== '.html')
      throw new Error('Choose an HTML file.');
    await writeFile(result.filePath, briefHtml(text), { encoding: 'utf8', mode: 0o600 });
    return true;
  });
  ipc.handle(IPC_CHANNELS.journalCompare, async (_, ids: string[]) => {
    const snapshots = await Promise.all(
      ids.map(async (id) => {
        const m = s.meetings.findById(id);
        if (!m || m.deletedAt || m.status !== 'done') throw new Error('Meeting unavailable');
        const md = await s.artifactCache.readText(
          path.join(meetingFolderPath(s.libraryRoot, m.slug), 'summary.md'),
        );
        if (!md || s.meetings.findById(id)?.deletedAt !== null)
          throw new Error('Meeting notes unavailable');
        const { decisions, questions } = sections(md);
        const resolved = new Set(s.meetings.journal.resolved(id));
        return {
          id,
          title: m.title,
          at: m.startedAt || m.createdAt,
          decisions: decisionList(decisions, s.meetings.journal.history(id))
            .filter((d) => d.status !== 'Superseded')
            .map((d) => d.text),
          questions: questions.filter((q) => !resolved.has(q)),
          tasks: s.actionItems
            .listByMeeting(id)
            .map((t) => ({ text: t.text, owner: t.ownerName, due: t.dueDate, status: t.status })),
        };
      }),
    );
    return snapshots.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  });
  ipc.handle(IPC_CHANNELS.journalMemory, (_, group: string) => s.meetings.journal.memory(group));
  ipc.handle(
    IPC_CHANNELS.journalContinue,
    (_, group: string, previous: string, current: string, undo: boolean) => {
      const task = s.actionItems.findById(previous);
      if (!task) throw new Error('Task no longer available.');
      s.notesHistory?.capture(task.meetingId, 'Before changing a commitment link');
      s.meetings.journal.continueTask(group, previous, current, undo);
    },
  );
  ipc.handle(IPC_CHANNELS.journalPending, (_, group: string | null, speaker: string | null) =>
    s.meetings.journal.pending(group, speaker),
  );
  ipc.handle(IPC_CHANNELS.journalRead, (_, id: string) => s.meetings.journal.get(id));
  ipc.handle(IPC_CHANNELS.journalEdit, (_, id: string, edit: JournalEdit) =>
    s.meetings.journal.change(id, edit),
  );
  ipc.handle(IPC_CHANNELS.journalPrivate, (_, query: string) =>
    s.meetings.journal.searchPrivate(query),
  );
  ipc.handle(
    IPC_CHANNELS.journalRecent,
    async (
      _,
      group: string | null,
      offset: number,
      speakerId: string | null,
    ): Promise<Reading[]> => {
      const journal = s.meetings.journal;
      return Promise.all(
        journal
          .recent(group, offset, speakerId)
          .map(async ({ slug, reviewed, startedAt, ...row }) => {
            const md = await s.artifactCache.readText(
              path.join(meetingFolderPath(s.libraryRoot, slug), 'summary.md'),
            );
            const { decisions, questions } = sections(md ?? '');
            const resolved = new Set(journal.resolved(row.id));
            return {
              ...row,
              milestones: group ? milestones(md ?? '') : [],
              startedAt: startedAt ?? '',
              reviewed: !!reviewed,
              decisions,
              questions: questions.filter((q) => !resolved.has(q)),
              history: journal.history(row.id),
            };
          }),
      );
    },
  );
  ipc.handle(IPC_CHANNELS.journalWave, async (_, id: string) => {
    const m = s.meetings.findById(id);
    if (!m || m.deletedAt) throw new Error('Meeting unavailable');
    const { mtimeMs, size } = await stat(m.audioPath);
    const key = JSON.stringify([id, mtimeMs, size]);
    if (envelopes.has(key)) return envelopes.get(key);
    if (envelopes.size >= 30) envelopes.delete(envelopes.keys().next().value!);
    const request = promisify(execFile)(s.helperPath, ['--waveform', m.audioPath], {
      timeout: 120000,
      maxBuffer: 8192,
    })
      .then(({ stdout }) => JSON.parse(stdout) as number[])
      .catch((error) => {
        envelopes.delete(key);
        throw error;
      });
    envelopes.set(key, request);
    return request;
  });
}
