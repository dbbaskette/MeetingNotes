import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IpcMain } from 'electron';
import { registerExportHandlers } from './export-handlers.js';
import type { IpcServices } from './handlers.js';
import type { ExportInput } from '../exporters/interface.js';
import { deliverTasks, TaskRejected } from '../exporters/task-delivery.js';
import { checkIpcArgs } from './channel-schemas.js';

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const item = { id: 'a', text: 'Prepare', status: 'open', dueDate: null, ownerName: 'Me' };
const review = { title: 'Demo', items: [item] };
const request = { meetingId: 'm', itemIds: ['a'], exporter: 'reminders', review };

describe('reviewed exports', () => {
  let root: string;
  let file: string;
  let run: (input: unknown) => Promise<unknown>;
  let history: () => unknown;
  const row = { ...item, ownerSpeakerId: 'me', exportedTo: [] as string[] };
  const send = vi.fn(async () => {});
  const write = vi.fn(async () => 'notes.pdf');
  const mark = vi.fn((_id: string, destination: string) => { row.exportedTo.push(destination); });

  function connect(): void {
    const handlers = new Map<string, Handler>();
    const services = {
      libraryRoot: root,
      meetings: { findById: () => ({ id: 'm', slug: 'demo', title: 'Demo' }) },
      speakers: { list: () => [{ id: 'me', displayName: 'Me' }] },
      settings: { get: () => 'me' },
      actionItems: { listByMeeting: () => [row], markExported: mark },
      exporters: { reminders: { export: (input: ExportInput) => deliverTasks(input, send) }, pdf: { export: write } },
    } as unknown as IpcServices;
    registerExportHandlers({ handle: (name: string, fn: Handler) => handlers.set(name, fn) } as unknown as IpcMain, services);
    run = async (input) => {
      expect(checkIpcArgs('export:run', [input])).toBeNull();
      return handlers.get('export:run')!(null, input);
    };
    history = () => handlers.get('export:task-delivery-history')!(null, 'm', 'reminders');
  }

  beforeEach(() => {
    vi.clearAllMocks();
    row.exportedTo = [];
    row.ownerSpeakerId = 'me';
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-export-'));
    file = path.join(root, 'meetings', 'demo', 'summary.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    connect();
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('applies the reviewed preset in the main process and rejects tasks in decisions-only exports', async () => {
    const summary = '## Overview\nInternal\n## Decisions\nProceed';
    fs.writeFileSync(file, summary);
    const doc = { meetingId: 'm', itemIds: [], exporter: 'pdf', review: { title: 'Demo', summary, preset: 'decisions', items: [] } };
    await run(doc);
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ summaryMd: '## Decisions\nProceed', items: [] }));
    await expect(run({ ...doc, itemIds: ['a'], review: { ...doc.review, items: [item] } })).rejects.toThrow(/excludes tasks/);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it('blocks stale meeting content, reassigned tasks and empty filtered documents', async () => {
    fs.writeFileSync(file, 'New summary');
    await expect(run({ ...request, exporter: 'pdf', review: { ...review, summary: 'Old' } })).rejects.toThrow(/changed/);
    fs.writeFileSync(file, '## Action Items\n- Removed');
    await expect(run({ meetingId: 'm', itemIds: [], exporter: 'pdf' })).rejects.toThrow(/Select/);
    expect(write).not.toHaveBeenCalled();
    await expect(run({ ...request, review: { ...review, items: [{ ...item, text: 'Old' }] } })).rejects.toThrow(/changed/);
    row.ownerSpeakerId = 'other';
    await expect(run(request)).rejects.toThrow(/assigned/);
    expect(send).not.toHaveBeenCalled();
  });

  it('blocks concurrent and repeat requests until the user explicitly resends', async () => {
    const first = run(request);
    await expect(run(request)).rejects.toThrow(/in progress/);
    await first;
    await expect(run(request)).rejects.toThrow(/already/);
    expect(history()).toEqual([{ id: 'a', status: 'sent' }]);
    await run({ ...request, review: { ...review, resendIds: ['a'] } });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps a durable guard after a timeout or local receipt failure but allows confirmed rejections to retry', async () => {
    send.mockRejectedValueOnce(new TaskRejected('Rejected'));
    await expect(run(request)).resolves.toMatchObject({ outcomes: [{ id: 'a', status: 'failed' }] });
    expect(history()).toEqual([]);
    send.mockRejectedValueOnce(new Error('timeout'));
    await expect(run(request)).resolves.toMatchObject({ outcomes: [{ id: 'a', status: 'uncertain' }] });
    connect();
    expect(history()).toEqual([{ id: 'a', status: 'uncertain' }]);
    await expect(run(request)).rejects.toThrow(/already/);
    mark.mockImplementationOnce(() => { throw new Error('read only'); });
    await expect(run({ ...request, review: { ...review, resendIds: ['a'] } })).resolves.toMatchObject({
      outcomes: [{ id: 'a', status: 'sent', message: expect.stringMatching(/local/) }],
    });
    connect();
    await expect(run(request)).rejects.toThrow(/already/);
    expect(send).toHaveBeenCalledTimes(3);
  });
});
