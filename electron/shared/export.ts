/** What the user reviewed, checked against fresh records before delivery. */
export interface ExportReview {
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
