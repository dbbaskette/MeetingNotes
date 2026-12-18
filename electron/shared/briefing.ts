import type { GroupBrief } from './productivity';

export type BriefLine = {
  topic: string;
  text: string;
  meetingId: string;
  source: string;
  quote?: string;
};
export type Snapshot = {
  id: string;
  title: string;
  at: string;
  decisions: string[];
  questions: string[];
  tasks: { text: string; owner: string | null; due: string | null; status: string }[];
};
const normalize = (s: string) => s.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
const assignment = (task: Snapshot['tasks'][number]) =>
  [task.owner || 'Unassigned', task.due || 'No deadline', task.status].join(' · ');

export function compareMeetings(older: Snapshot, newer: Snapshot) {
  const rows: BriefLine[] = [];
  const add = (m: Snapshot, topic: string, text: string, quote = text) =>
    rows.push({ topic, text, source: m.title, meetingId: m.id, quote });
  for (const field of ['decisions', 'questions'] as const) {
    const noun = field === 'decisions' ? 'Decision' : 'Question';
    for (const [left, right] of [
      [older, newer],
      [newer, older],
    ] as const) {
      const other = new Set(right[field].map(normalize));
      for (const item of left[field]) {
        if (!other.has(normalize(item)))
          add(left, noun + (left === older ? ' · earlier only' : ' · later only'), item);
        else if (left === newer) add(left, noun + ' · repeated', item);
      }
    }
  }
  for (const [left, right] of [
    [newer, older],
    [older, newer],
  ] as const) {
    for (const task of left.tasks) {
      const matches = right.tasks.filter((t) => normalize(t.text) === normalize(task.text));
      if (
        matches.length === 1 &&
        left.tasks.filter((t) => normalize(t.text) === normalize(task.text)).length === 1
      ) {
        if (left === older) continue;
        const before = assignment(matches[0]!),
          after = assignment(task);
        add(
          left,
          before === after ? 'Task · repeated' : 'Task · changed',
          task.text + ' — ' + (before === after ? after : before + ' → ' + after),
          task.text,
        );
      } else
        add(
          left,
          matches.length
            ? 'Task · check duplicates'
            : left === older
              ? 'Task · earlier only'
              : 'Task · later only',
          task.text + ' — ' + assignment(task),
          task.text,
        );
    }
  }
  return rows;
}

export function agenda(data: GroupBrief, today: string) {
  const rows: BriefLine[] = [];
  const actions = data.actions.filter((t) => !t.processing);
  const tasks = (overdue: boolean) =>
    actions
      .filter((a) => !!(a.dueDate && a.dueDate < today) === overdue)
      .forEach((a) =>
        rows.push({
          topic: overdue ? 'Overdue' : 'Follow up',
          text: [a.text, a.ownerName || 'Needs owner', a.dueDate].filter(Boolean).join(' · '),
          meetingId: a.meetingId,
          source: a.meetingTitle,
          quote: a.sourceQuote ?? a.text,
        }),
      );
  tasks(true);
  for (const m of data.meetings) {
    for (const change of m.changes ?? []) {
      rows.push({
        topic: change.status + ' decision',
        text: change.text === change.source ? change.text : change.source + ' → ' + change.text,
        meetingId: m.id, source: m.title, quote: change.source,
      });
    }
  }
  const [latest, previous] = data.meetings;
  if (latest && previous && !previous.missingNotes) {
    const known = new Set(previous.decisions.map(normalize));
    for (const text of latest.decisions) {
      if (!known.has(normalize(text)) && !latest.changes?.some(c => c.text === text))
        rows.push({ topic: 'New since last meeting', text, meetingId: latest.id, source: latest.title, quote: text });
    }
  }
  for (const m of data.meetings)
    for (const text of m.questions)
      rows.push({ topic: 'Resolve', text, meetingId: m.id, source: m.title, quote: text });
  for (const m of data.meetings)
    for (const section of m.prep)
      for (const text of section.items)
        rows.push({ topic: section.heading, text, meetingId: m.id, source: m.title, quote: text });
  tasks(false);
  for (const m of data.meetings)
    for (const text of m.decisions)
      if (!m.changes?.some(c => c.text === text)) rows.push({ topic: 'Decision', text, meetingId: m.id, source: m.title, quote: text });
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = normalize(row.text);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function weeklyFocus(
  tasks: {
    isYou: boolean;
    status: string;
    meetingId: string;
    meetingTitle: string;
    ownerLabel: string | null;
    text: string;
    dueDate: string | null;
  }[],
  today: string,
) {
  const groups = ['My overdue work', 'My next steps', 'Waiting on others', 'Needs an owner'];
  return tasks
    .filter((t) => t.status === 'open')
    .map((t) => {
      const rank = t.isYou ? (t.dueDate && t.dueDate < today ? 0 : 1) : t.ownerLabel ? 2 : 3;
      return {
        rank,
        date: t.dueDate || '9999',
        topic: groups[rank]!,
        text: [t.text, !t.isYou && t.ownerLabel, t.dueDate].filter(Boolean).join(' · '),
        source: t.meetingTitle,
        meetingId: t.meetingId,
        quote: t.text,
      };
    })
    .sort((a, b) => a.rank - b.rank || a.date.localeCompare(b.date));
}

/** Portable output only contains what was visible in the final editable preview. */
export function briefHtml(text: string) {
  const safe = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const [title, ...lines] = safe.split('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Meeting brief</title><style>body{margin:0 auto;padding:clamp(20px,6vw,48px);max-width:38rem;font:17px/1.55 system-ui;overflow-wrap:anywhere;color:#222434;background:#fcfcff}h1{font:2rem/1.12 Georgia,serif;letter-spacing:-.035em;border-top:4px solid #5743bb;padding-top:24px}main{white-space:pre-wrap}@media(prefers-color-scheme:dark){body{background:#161c28;color:#eef1ff}}</style></head><body><h1>${title}</h1><main>${lines.join('\n')}</main></body></html>`;
}
