export interface TaskRevision {
  at: string;
  text: string;
  owner: string | null;
  deadline: string | null;
  status: string;
}
export interface MemoryTask extends Omit<TaskRevision, 'at'> {
  id: string;
  meetingId: string;
  meeting: string;
  startedAt: string;
  previous: string | null;
  history: TaskRevision[];
}

export function similarTasks(a: MemoryTask, b: MemoryTask) {
  if (
    !(Date.parse(a.startedAt) > Date.parse(b.startedAt)) ||
    a.meetingId === b.meetingId ||
    a.status !== 'open' ||
    b.status !== 'open' ||
    a.previous ||
    b.previous === a.id
  )
    return false;
  const terms = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu)
        ?.filter((w) => w.length > 2 && !['and', 'the', 'for', 'with'].includes(w)),
    );
  const left = terms(a.text),
    right = terms(b.text);
  const common = [...left].filter((w) => right.has(w)).length;
  return common >= 2 && common / Math.max(left.size, right.size) >= 0.75;
}

/** Compare adjacent meetings only, newest first. A human confirms every link. */
export function possibleCarryovers(tasks: MemoryTask[]) {
  const dates = [...new Set(tasks.map((t) => t.meetingId))];
  const recent = tasks.filter((t) => t.meetingId === dates[0]);
  const earlier = tasks.filter((t) => t.meetingId === dates[1]);
  return recent.flatMap((current) => {
    const matches = earlier.filter((old) => similarTasks(current, old));
    return matches.length === 1 ? [{ current, previous: matches[0]! }] : [];
  });
}
