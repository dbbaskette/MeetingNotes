import { describe, it, expect } from 'vitest';
import { briefHtml, compareMeetings, agenda, weeklyFocus, type Snapshot } from './briefing';
const a: Snapshot = {
  id: 'a',
  title: 'A',
  at: '2026-01-01',
  decisions: ['Keep version 1'],
  questions: ['When?'],
  tasks: [{ text: 'Call Taylor', status: 'open', owner: 'Sam', due: '2027-01-03' }],
};
describe('evidence and portable previews', () => {
  it('describes changes without claiming omitted decisions were reversed', () => {
    const b = {
      ...a,
      id: 'b',
      title: 'B',
      decisions: ['Keep version 2'],
      tasks: [{ ...a.tasks[0]!, owner: 'Lee' }],
    };
    const rows = compareMeetings(a, b);
    expect(rows.map((r) => r.topic)).toEqual([
      'Decision · earlier only',
      'Decision · later only',
      'Question · repeated',
      'Task · changed',
    ]);
    expect(rows.at(-1)).toMatchObject({
      meetingId: 'b',
      text: expect.stringMatching(/Sam.*→.*Lee/),
    });
  });
  it('ranks overdue work before questions, keeps sources and avoids repeated questions', () => {
    const m = {
      id: 'a',
      title: 'A',
      startedAt: null,
      questions: ['When?'],
      decisions: [],
      overview: '',
      missingNotes: false,
      prep: [],
    };
    const rows = agenda(
      {
        meetings: [m, { ...m, id: 'b' }],
        openActionCount: 1,
        actions: [
          {
            id: '1',
            meetingId: 'b',
            meetingTitle: 'B',
            text: 'Follow up',
            ownerName: null,
            dueDate: '2026-01-01',
            groupName: null,
            processing: false,
          },
        ],
      },
      '2026-01-02',
    );
    expect(rows.map((r) => [r.topic, r.meetingId])).toEqual([
      ['Overdue', 'b'],
      ['Resolve', 'a'],
    ]);
  });
  it('separates explicit revisions from newly mentioned decisions with original source links', () => {
    const m = { id: 'b', title: 'B', startedAt: '', decisions: ['Ship later', 'Publish notes'],
      questions: [], overview: '', missingNotes: false, prep: [] };
    const rows = agenda({ meetings: [
      { ...m, changes: [{ source: 'Ship today', text: 'Ship later', status: 'Revised' }] },
      { ...m, id: 'a', decisions: ['Discuss timing'] },
    ], actions: [], openActionCount: 0 }, '2026-12-01');
    expect(rows.map(r => [r.topic, r.quote])).toEqual([
      ['Revised decision', 'Ship today'], ['New since last meeting', 'Publish notes'], ['Decision', 'Discuss timing'],
    ]);
  });
  it('uses the supplied report date and excludes finished items', () => {
    const task = {
      isYou: true,
      meetingId: 'a',
      meetingTitle: 'A',
      ownerLabel: 'Lee',
      text: 'Check',
      status: 'open',
      dueDate: '2026-12-14',
    };
    expect(
      weeklyFocus([{ ...task, status: 'done' }, task], '2026-12-14').map((t) => t.topic),
    ).toEqual(['My next steps']);
    expect(weeklyFocus([task], '2026-12-15')[0]?.topic).toBe('My overdue work');
  });
  it('escapes pasted HTML and includes no executable or remote content', () => {
    const html = briefHtml('<script>x</script>\n<img src="https://example.org"> & hi');
    expect(html).not.toMatch(/<script|<img/);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain("default-src 'none'");
  });
});
