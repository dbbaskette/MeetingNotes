import type { IpcMain, WebContents } from 'electron';
import { z } from 'zod';
import { IPC_CHANNELS } from './contracts.js';
import type { IpcServices } from './handlers.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { planActions, type ActionReview } from '../../shared/action-review.js';
import { proposeActionItems } from '../pipeline/extract-action-items.js';
import { ActionFilterSchema } from '../../shared/productivity.js';
import { meetingFolderPath } from '../storage/meeting-folder.js';
import { validCalendarDate } from '../../shared/calendar-date.js';

export function registerActionsListHandler(ipc: IpcMain, s: IpcServices): void {
  ipc.handle(IPC_CHANNELS.actionsList, (_e, input: unknown) => {
    const id = s.settings.get('userSpeakerId');
    return s.actionItems.live(ActionFilterSchema.parse(input), { id, name: id ? s.speakers.findById(id)?.displayName ?? null : s.settings.get('userName') || null });
  });
}

export function registerActionItemHandlers(ipc: IpcMain, s: IpcServices): void {
  function pickedOwner(patch:object) {
    if(!('ownerSpeakerId' in patch)||patch.ownerSpeakerId===undefined)return {};
    const id=z.string().min(1).max(200).parse(patch.ownerSpeakerId);
    const speaker=s.speakers.findById(id);
    if(!speaker) throw new Error('This person is no longer in your roster.');
    return {ownerSpeakerId:id,ownerName:speaker.displayName};
  }
  const beforeActionMutation=(id:string):void=>{
    const item=s.actionItems.findById(id);if(!item)throw new Error('Action item no longer exists. Refresh this meeting.');
    const meeting=s.meetings.findById(item.meetingId);if(!meeting||meeting.deletedAt||meeting.status==='processing')throw new Error('Wait for processing to finish before editing tasks.');
    s.notesHistory?.capture(item.meetingId,'Before action item changed');
  };
  ipc.handle(IPC_CHANNELS.actionItemsSetStatus, (_e, id: unknown, status: unknown) => {
    if (typeof id !== 'string' || id.length === 0) throw new Error('invalid args');
    if (status !== 'open' && status !== 'done') throw new Error('invalid status');
    beforeActionMutation(id);
    return s.actionItems.setStatus(id, status);
  });

  // Inline edit / create / delete for action items (#44).
  ipc.handle(IPC_CHANNELS.actionItemsUpdate, (_e, id: unknown, patch: unknown) => {
    if (typeof id !== 'string' || !patch || typeof patch !== 'object') throw new Error('invalid args');
    const { text, ownerName, dueDate } = patch as { text?: unknown; ownerName?: unknown; dueDate?: unknown };
    const normalized: { reminderDate?: string | null; text?: string; ownerName?: string | null; dueDate?: string | null } = {};
    const { reminderDate } = patch as { reminderDate?: unknown };
    if (reminderDate !== undefined) {
      if (reminderDate !== null && (typeof reminderDate !== 'string' || !validCalendarDate(reminderDate))) throw new Error('Invalid reminder date');
      normalized.reminderDate = reminderDate;
    }
    if (text !== undefined) {
      if (typeof text !== 'string' || text.trim() === '') throw new Error('text must be a non-empty string');
      normalized.text = text.trim().slice(0, 2000);
    }
    if (ownerName !== undefined) {
      if (ownerName !== null && typeof ownerName !== 'string') throw new Error('ownerName must be string or null');
      normalized.ownerName = ownerName === null ? null : (ownerName as string).trim().slice(0, 200) || null;
    }
    if (dueDate !== undefined) {
      if (dueDate !== null && typeof dueDate !== 'string') throw new Error('dueDate must be string or null');
      if(typeof dueDate==='string'&&dueDate&&!validCalendarDate(dueDate))throw new Error('dueDate must be a valid YYYY-MM-DD date');
      normalized.dueDate = dueDate === null || dueDate === '' ? null : dueDate as string;
    }
    const owner=pickedOwner(patch);
    beforeActionMutation(id);
    s.actionItems.update(id, {...normalized,...owner});
  });

  ipc.handle(IPC_CHANNELS.actionItemsDelete, (_e, id: unknown) => {
    if (typeof id !== 'string' || id.length === 0) throw new Error('invalid args');
    beforeActionMutation(id);
    return s.actionItems.deleteWithUndo(id);
  });
  ipc.handle(IPC_CHANNELS.actionItemsUndoDelete,(_e,token:unknown)=>s.actionItems.undoDelete(z.string().min(1).max(100).parse(token)));

  ipc.handle(IPC_CHANNELS.actionItemsCreate, (_e, meetingId: unknown, patch: unknown) => {
    if (typeof meetingId !== 'string' || !patch || typeof patch !== 'object') throw new Error('invalid args');
    const { text, ownerName, dueDate } = patch as { text?: unknown; ownerName?: unknown; dueDate?: unknown };
    if (typeof text !== 'string' || text.trim() === '') throw new Error('text required');
    if(dueDate!==undefined&&dueDate!==null&&(typeof dueDate!=='string'||dueDate&&!validCalendarDate(dueDate)))throw new Error('dueDate must be a valid YYYY-MM-DD date');
    const meeting=s.meetings.findById(meetingId);if(!meeting||meeting.deletedAt||meeting.status==='processing')throw new Error('Wait for processing to finish before adding tasks.');
    s.notesHistory?.capture(meetingId,'Before action item added');
    s.actionItems.create(meetingId, {
      text: text.trim().slice(0, 2000),
      ownerName: typeof ownerName === 'string' && ownerName.trim() ? ownerName.trim().slice(0, 200) : null,
      dueDate: typeof dueDate === 'string' && dueDate ? dueDate : null,
      ...pickedOwner(patch),
    });
  });

  // Keep proposals in main. A renderer can approve only the reviewed rows,
  // in this meeting and against the exact notes and task revision it saw.
  const pending=new WeakMap<WebContents,ActionReview & {meetingId:string; revision:string; expires:number}>();
  const revisionOf=(id:string)=>{
    const meeting=s.meetings.findById(id);
    if(!meeting || meeting.deletedAt || meeting.status==='processing')throw new Error('Wait for processing to finish before reviewing tasks.');
    return s.notesHistory?.revision(id) ?? JSON.stringify(s.actionItems.listByMeeting(id));
  };
  ipc.handle(IPC_CHANNELS.actionItemsReextract, async (event, meetingId: string) => {
    const revision=revisionOf(meetingId);
    const folder=meetingFolderPath(s.libraryRoot,s.meetings.findById(meetingId)!.slug);
    const items=await proposeActionItems(s,folder,'save your notes before looking for tasks.');
    if(revisionOf(meetingId)!==revision)throw new Error('Meeting changed. Review the latest notes and tasks.');
    const review={token:randomUUID(),changes:planActions(s.actionItems.listByMeeting(meetingId),items)};
    pending.set(event.sender,{...review,meetingId,revision,expires:Date.now()+600_000});
    return review;
  });
  ipc.handle(IPC_CHANNELS.actionItemsApplyReview,(event,id:string,token:string,choices:number[])=>{
    const review=pending.get(event.sender);
    if(!review || review.meetingId!==id || review.token!==token || Date.now()>review.expires || review.revision!==revisionOf(id))
      throw new Error('This review expired or the meeting changed. Review the saved notes again.');
    const selected=[...new Set(choices)].map(i=>review.changes[i]!);
    if(!selected.length || selected.some(row=>!row || row.kind==='keep'))throw new Error('Select changes to apply.');
    const folder=meetingFolderPath(s.libraryRoot,s.meetings.findById(id)!.slug);
    const file=path.join(folder,'action-items.json');
    const temp=file+'.'+token+'.tmp';
    // Keep the raw extraction artifact separate from the reviewed task records.
    fs.writeFileSync(temp,JSON.stringify(review.changes.flatMap(c=>c.proposed?[c.proposed]:[]),null,2));
    try {
      s.notesHistory?.capture(id,'Before action review');
      s.actionItems.applyReview(id,selected,()=>fs.renameSync(temp,file));
      pending.delete(event.sender);
    }finally{fs.rmSync(temp,{force:true});}
  });
}
