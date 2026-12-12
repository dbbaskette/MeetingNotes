export type Proposal = {
  text: string;
  owner: string | null;
  due_date: string | null;
  sourceQuote?: string | null;
};
export type ExistingTask = {
  id: string;
  text: string;
  ownerName: string | null;
  dueDate: string | null;
  status: string;
  sourceQuote: string | null;
  exportedTo: string[];
};
export interface TaskChange {
  kind: 'add' | 'update' | 'keep' | 'remove';
  previous?: ExistingTask;
  proposed?: Proposal;
}
export interface ActionReview {
  token: string;
  changes: TaskChange[];
}

const normalized = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

// Never guess from similarity. An ambiguous match needs a human decision.
export function planActions(current: ExistingTask[], proposed: readonly Proposal[]): TaskChange[] {
  const remaining = new Map(current.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const changes: TaskChange[] = [];
  for (const item of proposed) {
    const key = JSON.stringify([normalized(item.text), item.owner, item.due_date]);
    if (seen.has(key)) continue;
    seen.add(key);
    const pool = [...remaining.values()];
    const byText = pool.filter((old) => normalized(old.text) === normalized(item.text));
    const exact = byText.find((old) => old.ownerName === item.owner && old.dueDate === item.due_date);
    const bySource = item.sourceQuote ? pool.filter((old) => old.sourceQuote === item.sourceQuote) : [];
    const previous =
      exact ?? (byText.length === 1 ? byText[0] : bySource.length === 1 ? bySource[0] : undefined);
    if (previous) remaining.delete(previous.id);
    changes.push({ kind: !previous ? 'add' : exact ? 'keep' : 'update', previous, proposed: item });
  }
  for (const previous of remaining.values()) changes.push({ kind: 'remove', previous });
  return changes;
}
