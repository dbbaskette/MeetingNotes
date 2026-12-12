import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from './db.js';
import { MeetingsRepo } from './meetings-repo.js';
import { ActionItemsRepo } from './action-items-repo.js';
import { SpeakersRepo } from './speakers-repo.js';
import { isMyItem } from '../exporters/owner-filter.js';

let repo: ActionItemsRepo;
let meetings: MeetingsRepo;
let speakers: SpeakersRepo;
let meetingId: string;

beforeEach(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-ai-'));
  const db = openDb(path.join(dir, 'db.sqlite'));
  meetings = new MeetingsRepo(db);
  repo = new ActionItemsRepo(db);
  speakers = new SpeakersRepo(db);
  meetingId = 'm1';
  meetings.insert({ id: meetingId, slug: 's', title: 't', startedAt: null, durationS: null, audioPath: '/a', status: 'done', pipelineStage: 'done' });
});

describe('ActionItemsRepo', () => {
  it('rolls back review changes when publishing the extraction fails', () => {
    const manual = repo.create(meetingId, {text:'Call Pat'});
    expect(() => repo.applyReview(meetingId, [{kind:'remove', previous:manual}], () => {
      throw new Error('Snapshot unavailable');
    })).toThrow('Snapshot unavailable');
    expect(repo.listByMeeting(meetingId)).toEqual([manual]);
  });

  it('retains completed, exported, edited and manual tasks across reprocessing',()=>{
    const row={text:'Send slides',owner:'Alice',due_date:null};
    repo.replaceForMeeting(meetingId,[row]);
    const task=repo.listByMeeting(meetingId)[0]!;
    repo.setStatus(task.id,'done');
    repo.markExported(task.id,'sample');
    repo.update(task.id,{dueDate:'2027-01-01'});
    const manual=repo.create(meetingId,{text:'Call Pat'});
    const before=repo.listByMeeting(meetingId);
    repo.replaceForMeeting(meetingId,[row,{...row,text:'Send announcement'}]);
    expect(repo.listByMeeting(meetingId)).toHaveLength(3);
    expect(repo.listByMeeting(meetingId)).toEqual(expect.arrayContaining(before));
    repo.applyReview(meetingId,[{kind:'remove',previous:manual},{kind:'update',previous:task,proposed:row}]);
    expect(repo.findById(manual.id)).toBeNull();
    expect(repo.findById(task.id)).toMatchObject({status:'done',exportedTo:['sample'],dueDate:null});
  });
  it('counts only requested meetings across batches without duplicate counts', () => {
    for (const id of ['last', 'outside']) meetings.insert({ id, slug: id, title: id, startedAt: null,
      durationS: null, audioPath: `/${id}`, status: 'done', pipelineStage: 'done' });
    repo.create(meetingId, { text: 'One' });
    repo.create(meetingId, { text: 'Two' });
    repo.create('last', { text: 'Last' });
    repo.create('outside', { text: 'Excluded' });
    const ids = [meetingId, ...Array.from({ length: 900 }, (_, i) => `missing-${i}`), 'last', meetingId];
    expect(repo.countsForMeetings(ids)).toEqual(new Map([[meetingId, 2], ['last', 1]]));
    expect(repo.countsForMeetings([])).toEqual(new Map());
  });

  it('replace + listByMeeting persists owner_name and links matching meeting speakers', () => {
    const danId = speakers.create({ displayName: 'Dan' });
    speakers.linkToMeeting(meetingId, 'SPEAKER_00', danId, 1);
    repo.replaceForMeeting(meetingId, [
      { text: 'a', owner: null, due_date: null },
      { text: 'b', owner: '  Dan  ', due_date: '2026-04-22' },
      { text: 'c', owner: 'SPEAKER_01', due_date: null },
    ]);
    const all = repo.listByMeeting(meetingId);
    expect(all).toHaveLength(3);
    expect(all[0]!.text).toBe('a');
    expect(all[0]!.ownerName).toBeNull();
    expect(all[0]!.ownerSpeakerId).toBeNull();
    expect(all[1]!.ownerName).toBe('Dan');
    expect(all[1]!.ownerSpeakerId).toBe(danId);
    expect(all[2]!.ownerName).toBe('SPEAKER_01');
    expect(all[2]!.ownerSpeakerId).toBeNull();

    // Notes-first speaker resolution updates persisted SPEAKER_01 owners too.
    repo.resolveLabels(meetingId, { SPEAKER_01: 'Maya' });
    expect(repo.listByMeeting(meetingId)[2]!.ownerName).toBe('Maya');
  });

  it('resolveLabels links the owner to the roster speaker the label now maps to (#252)', () => {
    const mayaId = speakers.create({ displayName: 'Maya' });
    repo.replaceForMeeting(meetingId, [{ text: 'SPEAKER_01 sends the plan', owner: 'SPEAKER_01', due_date: null }]);
    expect(repo.listByMeeting(meetingId)[0]!.ownerSpeakerId).toBeNull();
    speakers.linkToMeeting(meetingId, 'SPEAKER_01', mayaId, 1);
    repo.resolveLabels(meetingId, { SPEAKER_01: 'Maya' });
    const [item] = repo.listByMeeting(meetingId);
    expect(item).toMatchObject({ text: 'Maya sends the plan', ownerName: 'Maya', ownerSpeakerId: mayaId });
  });

  it('resolveLabels never overwrites an owner link that is already set', () => {
    const danId = speakers.create({ displayName: 'Dan' });
    const mayaId = speakers.create({ displayName: 'Maya' });
    speakers.linkToMeeting(meetingId, 'SPEAKER_00', danId, 1);
    repo.replaceForMeeting(meetingId, [{ text: 'x', owner: 'Dan', due_date: null }]);
    expect(repo.listByMeeting(meetingId)[0]!.ownerSpeakerId).toBe(danId);
    // A later label resolution that maps the owner text elsewhere keeps the link.
    speakers.linkToMeeting(meetingId, 'SPEAKER_01', mayaId, 1);
    repo.resolveLabels(meetingId, { SPEAKER_01: 'Maya', Dan: 'Maya' });
    expect(repo.listByMeeting(meetingId)[0]!.ownerSpeakerId).toBe(danId);
  });

  it('a task whose owner label resolves to the user becomes "mine" (#252)', () => {
    const meId = speakers.create({ displayName: 'Dan' });
    repo.replaceForMeeting(meetingId, [{ text: 'Draft the memo', owner: 'SPEAKER_00', due_date: null }]);
    const me = { userSpeakerId: meId, userDisplayName: null };
    expect(isMyItem(repo.listByMeeting(meetingId)[0]!, me)).toBe(false);
    expect(repo.live({ owner: 'mine' }, { id: meId, name: null }).total).toBe(0);
    speakers.linkToMeeting(meetingId, 'SPEAKER_00', meId, 1);
    repo.resolveLabels(meetingId, { SPEAKER_00: 'Dan' });
    expect(isMyItem(repo.listByMeeting(meetingId)[0]!, me)).toBe(true);
    // The link survives the user renaming themselves later.
    speakers.rename(meId, 'Daniel');
    expect(repo.live({ owner: 'mine' }, { id: meId, name: 'Daniel' }).total).toBe(1);
  });

  it('setStatus', () => {
    repo.replaceForMeeting(meetingId, [{ text: 'x', owner: null, due_date: null }]);
    const [item] = repo.listByMeeting(meetingId);
    repo.setStatus(item!.id, 'done');
    expect(repo.listByMeeting(meetingId)[0]!.status).toBe('done');
  });

  it('markExported appends to exported_to JSON', () => {
    repo.replaceForMeeting(meetingId, [{ text: 'x', owner: null, due_date: null }]);
    const [item] = repo.listByMeeting(meetingId);
    repo.markExported(item!.id, 'reminders');
    expect(repo.listByMeeting(meetingId)[0]!.exportedTo).toEqual(['reminders']);
  });

  it('round-trips source_quote through replaceForMeeting + listByMeeting', () => {
    repo.replaceForMeeting(meetingId, [
      { text: 'Ship v2', owner: 'Dan', due_date: null, sourceQuote: '- Ship the v2 API — Dan' },
      { text: 'No source', owner: null, due_date: null },
    ]);
    const all = repo.listByMeeting(meetingId);
    expect(all[0]!.sourceQuote).toBe('- Ship the v2 API — Dan');
    // An item with no sourceQuote (hand-added shape) reads back null.
    expect(all[1]!.sourceQuote).toBeNull();
  });

  it('create() leaves source_quote null', () => {
    const created = repo.create(meetingId, { text: 'hand-added' });
    expect(created.sourceQuote).toBeNull();
    expect(repo.listByMeeting(meetingId)[0]!.sourceQuote).toBeNull();
  });

  it('countByMeeting and listForMeetings batch accurately', () => {
    meetings.insert({ id: 'm2', slug: 's2', title: 't2', startedAt: null, durationS: null, audioPath: '/a2', status: 'done', pipelineStage: 'done' });
    repo.create(meetingId, { text: 'one' });
    repo.create(meetingId, { text: 'two' });
    repo.create('m2', { text: 'three' });
    expect(repo.countByMeeting(meetingId)).toBe(2);
    expect(repo.countByMeeting('missing')).toBe(0);
    const grouped = repo.listForMeetings([meetingId, 'm2', 'missing']);
    expect(grouped.get(meetingId)?.map((r) => r.text)).toEqual(['one', 'two']);
    expect(grouped.get('m2')?.map((r) => r.text)).toEqual(['three']);
    expect(grouped.has('missing')).toBe(false);
  });
});
