export const markKinds = ['Important', 'Decision', 'Follow-up', 'Question', 'Personal note'] as const;
export type MarkKind = (typeof markKinds)[number];
export interface Bookmark {
  id: string;
  seconds: number;
  kind: MarkKind;
  note: string;
}
export type DecisionStatus = 'Pending' | 'Confirmed' | 'Revised' | 'Superseded';
export interface DecisionEvent {
  source: string;
  text: string;
  status: DecisionStatus;
  at: string;
  version: number;
}
export interface Journal {
  resolved: string[];
  marks: Bookmark[];
  reviewed: boolean;
  history: DecisionEvent[];
}
export type JournalEdit =
  | { op: 'mark'; seconds: number; kind: MarkKind; note: string; live: boolean }
  | { op: 'remove'; id: string }
  | { op: 'edit'; id: string; kind: MarkKind; note: string }
  | { op: 'review'; value: boolean }
  | { op: 'decision'; source: string; text: string; status: DecisionStatus; version: number }
  | { op: 'resolve'; source: string; value: boolean };
export interface Reading {
  id: string;
  title: string;
  startedAt: string;
  groupId: string | null;
  groupName: string | null;
  milestones?: string[];
  reviewed: boolean;
  decisions: string[];
  questions: string[];
  history: DecisionEvent[];
}
export interface PrivateMatch {
  id: string;
  title: string;
  snippet: string;
}
