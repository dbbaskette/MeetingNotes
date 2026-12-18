export const presetIds = ['internal', 'executive', 'customer', 'decisions'] as const;
export type DocumentPreset = typeof presetIds[number];
export const presets = {
  internal: { title: 'Internal meeting notes', includes: 'Full summary and selected tasks' },
  executive: { title: 'Executive briefing', includes: 'Overview, decisions and open questions' },
  customer: { title: 'Customer recap', includes: 'Overview and decisions' },
  decisions: { title: 'Decisions only', includes: 'Decision sections only, without tasks' },
} as const;

/** What the user reviewed, checked against fresh records before delivery. */
export interface ExportReview {
  preset?: DocumentPreset;
  title: string;
  summary?: string;
  items: {
    id: string;
    text: string;
    ownerName: string | null;
    dueDate: string | null;
    status: string;
  }[];
  resendIds?: string[];
}

export interface TaskOutcome {
  id: string;
  status: 'sent' | 'failed' | 'uncertain';
  message?: string;
}

export interface TaskDeliveryReport {
  outcomes: TaskOutcome[];
}

export type TaskDestination = 'reminders' | 'google-tasks';

export type ExportResult = string | TaskDeliveryReport | { location: string; warning: string };
