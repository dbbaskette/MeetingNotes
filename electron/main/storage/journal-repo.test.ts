import { describe, it, expect, afterEach } from 'vitest';
import { possibleCarryovers } from '../../shared/memory.js';
import { openDb } from './db.js';
import { MeetingsRepo } from './meetings-repo.js';
import { ActionItemsRepo } from './action-items-repo.js';
import { RecordingSessionsRepo } from './recording-sessions-repo.js';
import {
  matchedSeries,
  scheduleChanges,
  milestones,
  sections,
  decisionList,
  recurring,
  chapters,
  stamp,
  compose, followUpSources,
  quoteTime,
  formats,
} from '../../shared/meeting-insights.js';
import type { Reading } from '../../shared/journal.js';

function setup() {
  const db = openDb(':memory:');
  const meetings = new MeetingsRepo(db);
  const insert = (id: string) =>
    meetings.insert({
      id,
      slug: id,
      title: 'Test ' + id,
      startedAt: null,
      durationS: 30,
      audioPath: '/audio/' + id,
      status: 'done',
      pipelineStage: 'done',
    });
  const journal = meetings.journal;
  return {
    db,
    insert,
    journal,
    meetings,
    actions: new ActionItemsRepo(db),
    sessions: new RecordingSessionsRepo(db),
  };
}
let app: ReturnType<typeof setup>;
afterEach(() => {
  if (app?.db.open) app.db.close();
});
describe('meeting journal', () => {
  it('counts unreviewed meetings before paging and matches manual owners only when unique', () => {
    app=setup();
    const {insert,db,actions,journal}=app;
    insert('z');
    for(let i=0;i<25;i++){insert(String(i));journal.change(String(i),{op:'review',value:true});}
    expect(journal.pending(null,null).map(m=>m.id)).toEqual(['z']);
    for (const id of ['a','b']) {
      db.prepare("INSERT INTO speakers(id,display_name,created_at) VALUES (?,'Sam','2026')").run(id);
      db.prepare("INSERT INTO meeting_speakers(meeting_id,local_label,roster_speaker_id) VALUES ('z',?,?)").run(id,id);
      expect(actions.create('z',{text:id,ownerName:'Sam'}).ownerSpeakerId).toBe(id==='a'?'a':null);
    }
    expect(actions.live({owner:'mine'},{id:'a',name:'Sam'}).total).toBe(1);
    expect(actions.live({speakerId:'b'},{id:'b',name:'Sam'}).total).toBe(0);
  });
  it('keeps in-app reminders independent of deadlines',()=>{
    app=setup();app.insert('m');
    const task=app.actions.create('m',{text:'Check',dueDate:'2030-01-01'});
    app.actions.update(task.id,{reminderDate:'2020-01-01'});
    expect(app.actions.live({owner:'all',due:'reminders'},{id:null,name:null}).items[0]?.dueDate).toBe('2030-01-01');
    app.actions.update(task.id,{reminderDate:null});
    expect(app.actions.live({owner:'all',due:'reminders'},{id:null,name:null}).total).toBe(0);
  });
  it('finds repeated open commitments across meetings before deadline filtering', () => {
    app = setup();
    const { insert, actions, db } = app;
    insert('one');
    insert('two');
    const me = { id: null, name: null };
    const repeated = () => actions.live({ repeated: true, owner: 'all' }, me);
    actions.create('one', { text: 'Send proposal', ownerName: 'Jo' });
    actions.create('one', { text: 'Send proposal', ownerName: 'Jo' });
    actions.create('two', { text: 'Send proposal', ownerName: 'Sam' });
    expect(repeated().total).toBe(0);
    const again = actions.create('two', { text: 'Send PROPOSAL', ownerName: 'Jo' });
    actions.update(again.id, { dueDate: '2000-01-01' });
    expect(repeated().total).toBe(3);
    expect(actions.live({ repeated: true, owner: 'all', due: 'overdue' }, me).total).toBe(1);
    expect(actions.live({ owner: 'all' }, me, ['one']).total).toBe(2);
    actions.setStatus(again.id, 'done');
    expect(repeated().total).toBe(0);
    actions.setStatus(again.id, 'open');
    db.exec("UPDATE meetings SET deleted_at='2026-12-08' WHERE id='two'");
    expect(repeated().total).toBe(0);
  });
  it('links only on approval, preserves revisions, scopes recurring meetings and purges deleted history',()=>{
    app=setup();
    const {insert,db,journal,actions,meetings}=app;
    db.exec("INSERT INTO groups(id,name,name_key,created_at,updated_at) VALUES ('g','Sales','sales','a','a'),('h','Design','design','b','b')");
    for(const id of ['01','02']){
      insert(id);
      db.prepare("UPDATE meetings SET group_id='g',started_at=? WHERE id=?").run('2026-12-'+id,id);
      meetings.setCalendarEvent(id,{seriesId:'series',start:'2026',end:'2026',title:'Same series',attendees:[]});
    }
    expect(journal.seriesGroup('series')).toBe('g');
    expect(journal.seriesMeetings('series', '2026-12-02T00:00:00Z').map(row => row.id)).toEqual(['01']);
    expect(journal.seriesMeetings('other', '2026-12-03T00:00:00Z')).toEqual([]);
    const prior=actions.create('01',{text:'Send pricing proposal',ownerName:'Pat'});
    const current=actions.create('02',{text:'Send pricing proposal',ownerName:'Lee'});
    actions.update(current.id,{dueDate:'2027-01-15'});
    expect(possibleCarryovers(journal.memory('g'))).toHaveLength(1);
    expect(()=>journal.continueTask('h',prior.id,current.id,false)).toThrow();
    expect(actions.findById(prior.id)?.status).toBe('open');
    journal.continueTask('g',prior.id,current.id,false);
    expect(journal.memory('g')[0]).toMatchObject({previous:prior.id,history:[{deadline:null}]});
    expect(actions.findById(prior.id)?.status).toBe('done');
    journal.continueTask('g',prior.id,current.id,true);
    expect(actions.findById(prior.id)?.status).toBe('open');
    db.exec("UPDATE meetings SET group_id='h' WHERE id='01'");
    expect(journal.seriesGroup('series')).toBeNull();
    meetings.hardDelete('02');
    expect(db.prepare('SELECT * FROM task_revisions WHERE task_id=?').all(current.id)).toEqual([]);
  });
  it('only prepares a unique exact series match', () => {
    const groups = [
      { id: 'a', name: 'Design' },
      { id: 'b', name: 'Product' },
    ];
    const history = [{ title: 'Weekly review', groupId: 'a' }];
    expect(matchedSeries(' weekly   REVIEW ', groups, history)).toBe(groups[0]);
    expect(matchedSeries('Product', groups, history)).toBe(groups[1]);
    expect(matchedSeries('Weekly', groups, history)).toBeUndefined();
    expect(matchedSeries('Design', groups, [{ title: 'Design', groupId: 'b' }])).toBeUndefined();
  });
  it('scopes shared meetings and assigned tasks by speaker identity and hides deleted meetings', () => {
    app = setup();
    const { db, insert, journal, actions } = app;
    const me = { id: null, name: null };
    for (const id of ['a', 'b']) {
      insert(id);
      db.prepare("INSERT INTO speakers(id,display_name,created_at) VALUES (?,'Sam','2026')").run(
        id,
      );
      db.prepare(
        "INSERT INTO meeting_speakers(meeting_id,local_label,roster_speaker_id) VALUES (?,'SPEAKER_00',?)",
      ).run(id, id);
      db.prepare(
        "INSERT INTO action_items(id,meeting_id,text,owner_speaker_id,created_at) VALUES (?,?,'Check',?,'2026')",
      ).run(id, id, id);
    }
    db.prepare(
      "INSERT INTO action_items(id,meeting_id,text,created_at) VALUES ('u','a','Unassigned','2026')",
    ).run();
    expect(journal.recent(null, 0, 'a').map((m) => m.id)).toEqual(['a']);
    expect(actions.live({ speakerId: 'a' }, me).items.map((i) => i.id)).toEqual(['a']);
    expect(actions.live({ unassigned: true }, me).items.map((i) => i.id)).toEqual(['u']);
    db.prepare("UPDATE meetings SET deleted_at='2026' WHERE id='a'").run();
    expect(journal.recent(null, 0, 'a')).toEqual([]);
    expect(actions.live({ speakerId: 'a' }, me).total).toBe(0);
    expect(actions.live({ unassigned: true }, me).total).toBe(0);
  });
  it('links live marks on ingestion, preserves edits and isolates deleted meetings', () => {
    app = setup();
    const { sessions, insert, journal, meetings } = app;
    sessions.insert({
      id: 'session',
      helperPid: 1,
      targetPid: null,
      targetLabel: 'Test',
      outputPath: '/audio/a',
    });
    const edit = { op: 'mark', kind: 'Question', live: true, note: 'Ask', seconds: 15 } as const;
    journal.change('session', edit);
    sessions.finalize('session');
    expect(() => journal.change('session', edit)).toThrow();
    insert('b');
    insert('a');
    const mark = journal.get('a').marks[0]!;
    expect(mark).toMatchObject({ kind: 'Question', note: 'Ask', seconds: 15 });
    expect(() => journal.change('b', { op: 'remove', id: mark.id })).toThrow();
    journal.change('a', { op: 'edit', id: mark.id, kind: 'Decision', note: 'Agreed' });
    expect(journal.get('a').marks[0]?.kind).toBe('Decision');
    meetings.savePersonalNotes('a', '', 'private reminder');
    expect(journal.searchPrivate('REMINDER')[0]?.id).toBe('a');
    expect(JSON.stringify(journal.recent(null, 0))).not.toContain('private reminder');
    meetings.softDelete('a');
    expect(journal.searchPrivate('reminder')).toEqual([]);
    expect(() => journal.get('a')).toThrow();
  });
  it('keeps decision history, rejects stale versions and reopens review on changes', () => {
    app = setup();
    const { insert, journal, actions } = app;
    insert('a');
    const edit = {
      op: 'decision',
      status: 'Confirmed',
      source: 'Release Friday',
      text: 'Release Friday',
      version: 0,
    } as const;
    journal.change('a', edit);
    journal.change('a', { op: 'review', value: true });
    expect(journal.get('a').reviewed).toBe(true);
    expect(() => journal.change('a', edit)).toThrow();
    journal.change('a', { ...edit, status: 'Revised', text: 'Release Monday', version: 1 });
    const record = journal.get('a');
    expect(record.reviewed).toBe(false);
    expect(record.history).toHaveLength(2);
    expect(decisionList(['Release Friday'], record.history)[0]?.text).toBe('Release Monday');
    journal.change('a', { op: 'review', value: true });
    actions.create('a', { text: 'Call', ownerName: 'Al' });
    expect(journal.get('a').reviewed).toBe(false);
    actions.create('a', { text: 'Ship', ownerName: 'Jo' });
    actions.create('a', { text: 'Unassigned' });
    expect(
      actions.live({ waiting: true }, { id: null, name: 'Al' }).items.map((t) => t.text),
    ).toEqual(['Ship']);
    journal.change('a', { op: 'resolve', source: 'Why?', value: true });
    expect(journal.resolved('a')).toEqual(['Why?']);
  });
  it('extracts sections, groups repeated questions and composes shareable drafts', () => {
    const md =
      '## Overview\nPlanning\n## Decisions\n- Ship Friday\n## Open questions\n- What next?';
    const { decisions, questions } = sections(md);
    expect(decisions).toEqual(['Ship Friday']);
    const reading: Reading = {
      decisions,
      questions,
      history: [],
      title: 'Test',
      startedAt: '',
      id: 'a',
      groupId: null,
      groupName: null,
      reviewed: false,
    };
    expect(recurring([reading, { ...reading, id: 'b' }]).questions[0]?.sources).toHaveLength(2);
    for (const format of formats) {
      const text = compose(
        format,
        'Test',
        md,
        [],
        [
          { text: 'Open task', status: 'open', dueDate: null, ownerName: 'Jo' },
          { text: 'Done task', status: 'done', dueDate: null, ownerName: null },
        ],
      );
      expect(text).toContain('Open task');
      expect(text).not.toContain('Done task');
    }
  });
  it('marks missing details and anchors only exact follow-up sources, including time zero', () => {
    const md = '## Decisions\n- Release today\n- Review later';
    const tasks = [{ text: 'Send recap', ownerName: null, dueDate: null, status: 'open', sourceQuote: 'I will email it' }];
    const sources = followUpSources(md, [], tasks, [
      { seconds: 0, text: 'Release today.', speaker: 'A' },
      { seconds: 75, text: 'I will email it.', speaker: 'B' },
    ]);
    expect(sources.map(r => r.seconds)).toEqual([0, undefined, 75]);
    const draft = compose('Attendee email', 'Review', md, [], tasks, [], sources);
    expect(draft).toContain('Release today (pending review) [00:00]');
    expect(draft).toContain('Send recap · Owner needed · Date needed [01:15]');
    expect(draft).not.toContain('I will email it');
  });
  it('compares changed dates in matching statements without joining different topics', () => {
    const before = milestones('## Decisions\n- Launch is January 12\n- Billing resumes January 12');
    expect(scheduleChanges(before, milestones('Launch is January 19'))).toEqual([
      { before: 'Launch is January 12', after: 'Launch is January 19' },
    ]);
    expect(scheduleChanges(before, milestones('Hiring begins January 19'))).toEqual([]);
  });
  it('anchors chapters at timed boundaries and matches only exact source quotations', () => {
    const lines = [
      { seconds: 0, text: 'Release is ready', speaker: 'A' },
      { seconds: 120, text: 'Moving on to pricing.', speaker: 'B' },
    ];
    expect(chapters(lines).map((c) => c.seconds)).toEqual([0, 120]);
    expect(stamp(3661)).toBe('01:01:01');
    expect(quoteTime(lines, 'moving on to pricing')).toBe(120);
    expect(quoteTime(lines, 'New pricing')).toBeUndefined();
  });
});
