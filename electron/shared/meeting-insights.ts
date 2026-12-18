import type { DecisionEvent, Reading } from './journal.js';
import { briefSection } from './productivity.js';

type Line = { seconds: number; text: string; speaker: string };
const plain = (line: string) => line.replace(/\*\*|__|^(\d+[.)]\s+)|^[-*]\s+/g, '').trim();
function items(md: string, heads: string[]) {
  return [
    ...new Set(
      heads
        .flatMap((h) => briefSection(md, h))
        .map(plain)
        .filter(
          (line) =>
            line.length > 0 &&
            line.length <= 4000 &&
            !/^(none\b|n\/a\b|no (?:open |key )?(?:decisions|questions)\b|nothing\b|not discussed\b)/i.test(
              line,
            ),
        ),
    ),
  ];
}
export function sections(md: string) {
  return {
    decisions: items(md, ['Decisions', 'Key decisions', 'Decisions made', 'Decision']),
    questions: items(md, ['Open questions', 'Unanswered questions', 'Outstanding questions']),
    overview: items(md, ['Overview', 'Summary', 'Executive summary']).join(' '),
  };
}
export function decisionList(decisions: string[], history: DecisionEvent[]) {
  const latest = new Map<string, DecisionEvent>();
  for (const event of history)
    if ((latest.get(event.source)?.version ?? 0) < event.version) latest.set(event.source, event);
  return [...new Set([...decisions, ...latest.keys()])].map(
    (source) =>
      latest.get(source) ?? {
        source,
        text: source,
        status: 'Pending' as const,
        at: '',
        version: 0,
      },
  );
}
export function stamp(seconds: number) {
  const n = Math.max(0, Math.floor(seconds));
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
    .slice(n >= 3600 ? 0 : 1)
    .map((v) => String(v).padStart(2, '0'))
    .join(':');
}
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const topics = (s: string) =>
  new Set(
    words(s).filter(
      (w) =>
        w.length >= 4 &&
        !/^(this|that|with|from|what|will|have|your|then|they|just|about|here|like|there|would|some|also|okay|really|going|because|should|could|which|been|when|than|want|think|need)$/.test(
          w,
        ),
    ),
  );
// Only exact quotations get a recording timestamp. A paraphrase remains
// linked to the source meeting without claiming a specific time.
// Normalize once for a whole document, so rendering several decisions never
// tokenizes every line again for each bullet.
export function quoteFinder(lines: Line[]) {
  const index = lines.map((line) => ({
    seconds: line.seconds,
    text: ' ' + words(line.text).join(' ') + ' ',
  }));
  return (source: string) => {
    const key = words(source).join(' ');
    return key ? index.find((line) => line.text.includes(' ' + key + ' '))?.seconds : undefined;
  };
}
export function quoteTime(lines: Line[], source: string) {
  const key = words(source).join(' ');
  if (!key) return;
  return lines.find((l) => (' ' + words(l.text).join(' ') + ' ').includes(' ' + key + ' '))
    ?.seconds;
}
export function chapters(lines: Line[]) {
  if (!lines.length) return [];
  const starts = [0];
  let start = 0;
  let vocabulary = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!,
      age = line.seconds - lines[start]!.seconds;
    const terms = topics(line.text);
    const shift = terms.size >= 3 && ![...terms].some((t) => vocabulary.has(t));
    const signal =
      /^(?:next (?:up|topic)|moving on|turning to|let.s (?:move|talk|switch)|on (?:the|another) topic)/i.test(
        line.text,
      );
    if (
      i > 0 &&
      (age >= 480 ||
        (age >= 60 && (signal || line.seconds - lines[i - 1]!.seconds > 40)) ||
        (age >= 210 && shift))
    ) {
      starts.push(i);
      start = i;
      vocabulary = new Set();
    }
    terms.forEach((t) => vocabulary.add(t));
  }
  return starts.map((i, n) => {
    const part = lines.slice(i, starts[n + 1]);
    const freq = new Map<string, number>();
    for (const l of part) for (const t of topics(l.text)) freq.set(t, (freq.get(t) ?? 0) + 1);
    const label = [...freq]
      .sort((a, b) => b[1] - a[1])
      .filter(([, count]) => count > 1)
      .slice(0, 3)
      .map(([t]) => t[0]!.toUpperCase() + t.slice(1))
      .join(' · ');
    const first = part.find((l) => l.text.trim().length > 15) ?? part[0]!;
    return {
      seconds: part[0]!.seconds,
      title: label || first.text.slice(0, 74),
      speaker: part[0]!.speaker,
    };
  });
}
const key = (s: string) => words(s).join(' ');
export function recurring(readings: Reading[]) {
  const questions = new Map<string, { question: string; sources: Reading[] }>();
  const decisions = readings.flatMap((meeting) =>
    decisionList(meeting.decisions, meeting.history).map((entry) => ({ meeting, entry })),
  );
  for (const r of readings)
    for (const q of r.questions) {
      const item = questions.get(key(q)) ?? { question: q, sources: [] };
      if (!item.sources.includes(r)) item.sources.push(r);
      questions.set(key(q), item);
    }
  return {
    decisions,
    questions: [...questions.values()].sort((a, b) => b.sources.length - a.sources.length),
  };
}

export const formats = [
  'Executive recap',
  'Attendee email',
  'Slack or Teams',
  'Decisions and commitments',
  'Next meeting agenda',
] as const;
export type DraftKind = 'summary' | 'personal' | (typeof formats)[number];
type Commitment = { text: string; ownerName: string | null; dueDate: string | null; status: string; sourceQuote?: string | null };
export function followUpSources(summary: string, history: DecisionEvent[], tasks: Commitment[], lines: Line[]) {
  const find = quoteFinder(lines);
  return [
    ...decisionList(sections(summary).decisions, history)
      .filter(d => d.status !== 'Superseded')
      .map(d => ({ text: d.text, seconds: find(d.source), missing: '' })),
    ...tasks.filter(t => t.status === 'open').map(t => ({
      text: t.text,
      seconds: find(t.sourceQuote || t.text),
      missing: [!t.ownerName?.trim() && 'Owner needed', !t.dueDate && 'Date needed'].filter(Boolean).join(' · '),
    })),
  ];
}
export function compose(
  format: (typeof formats)[number],
  title: string,
  summary: string,
  history: DecisionEvent[],
  tasks: Commitment[],
  resolved: string[] = [],
  sources = followUpSources(summary, history, tasks, []),
) {
  const time = (i: number) => {
    const seconds = sources[i]?.seconds;
    return seconds === undefined ? '' : ` [${stamp(seconds)}]`;
  };
  const { decisions, questions, overview } = sections(summary);
  const choices = decisionList(decisions, history)
    .filter((d) => d.status !== 'Superseded')
    .map((d, i) => d.text + (d.status === 'Pending' ? ' (pending review)' : '') + time(i));
  const open = tasks
    .filter((t) => t.status === 'open')
    .map((t, i) =>
      [t.text, t.ownerName?.trim() || 'Owner needed', t.dueDate ? 'Due ' + t.dueDate : 'Date needed'].join(' · ') + time(choices.length + i),
    );
  const block = (name: string, rows: string[]) =>
    rows.length ? name + '\n' + rows.map((t) => '• ' + t).join('\n') : '';
  const join = (...parts: string[]) => parts.filter(Boolean).join('\n\n');
  const todo = block('Next steps', open),
    log = block('Decisions', choices),
    ask = block(
      'Open questions',
      questions.filter((q) => !resolved.includes(q)),
    );
  const intro =
    overview ||
    summary
      .split('\n')
      .map(plain)
      .find((s) => s && !s.startsWith('#')) ||
    '';
  switch (format) {
    case 'Executive recap':
      return join(title, intro, log, todo);
    case 'Attendee email':
      return join(
        'Subject: ' + title + ' — follow-up',
        'Hi everyone,',
        'Thanks for joining. Here’s a recap of our discussion.',
        intro,
        log,
        todo,
        ask,
        'Please reply with any corrections or updates.',
      );
    case 'Slack or Teams':
      return join(
        '*' + title + '*',
        intro.slice(0, 320),
        block('Highlights', choices.slice(0, 3)),
        todo,
      );
    case 'Decisions and commitments':
      return join(title, log, todo);
    case 'Next meeting agenda':
      return join(
        'Agenda · ' + title,
        block('Check progress', open),
        ask,
        block('Decisions to revisit', choices),
        'Wrap up with owners and due dates.',
      );
  }
}

// Compare like-for-like statements only. A new date in an unrelated topic
// must never be presented as a reschedule.
const datePattern =
  /\b(?:\d{4}-\d\d-\d\d|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)\b/i;
export function milestones(md: string) {
  return [
    ...new Set(
      md
        .split(/\r?\n/)
        .map(plain)
        .filter((s) => s.length <= 400 && !s.startsWith('#') && datePattern.test(s)),
    ),
  ].slice(0, 40);
}
export function scheduleChanges(earlier: string[], recent: string[]) {
  const subject = (s: string) => key(s.replace(datePattern, ''));
  return recent.flatMap((after) => {
    const label = subject(after);
    const candidates = earlier.filter((line) => subject(line) === label);
    if (
      label.length < 6 ||
      candidates.length !== 1 ||
      recent.filter((line) => subject(line) === label).length !== 1
    )
      return [];
    const before = candidates[0]!;
    return key(before) !== key(after) ? [{ before, after }] : [];
  });
}

/** Only use a unique exact title, never a partial match or a guessed attendee. */
export function matchedSeries<T extends { id: string; name: string }>(
  title: string,
  groups: readonly T[],
  history: readonly { title: string; groupId: string | null }[],
): T | undefined {
  const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const key = normalize(title);
  if (!key) return;
  const ids = new Set(groups.filter((g) => normalize(g.name) === key).map((g) => g.id));
  for (const row of history) if (row.groupId && normalize(row.title) === key) ids.add(row.groupId);
  if (ids.size === 1) return groups.find((g) => ids.has(g.id));
}
