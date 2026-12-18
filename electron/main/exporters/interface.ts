import type { TaskDeliveryReport } from '../../shared/export.js';

export interface ExportableItem {
  id: string; text: string; ownerName: string | null; dueDate: string | null; status: string;
  ownerSpeakerId?: string | null;
}
export interface ExportInput {
  items: ExportableItem[];
  meetingTitle: string;
  meetingStartedAt?: string | null;
  meetingDurationS?: number | null;
  meetingFolder: string;
  meetingId?: string;
  meetingSlug?: string;
  ownerIdentity?: { userSpeakerId: string | null; userDisplayName: string | null };
  /** Meeting summary markdown, if available. File-based exporters may include
   *  it; action-only exporters (Apple Reminders) ignore it. */
  summaryMd?: string | null;
  /** Durably reserve each task immediately before contacting its destination.
   * Returns a cleanup callback for confirmed rejection or recorded success. */
  reserveTask?: (id: string) => (sent: boolean) => void;
  /** Called after each item successfully exports. */
  onItemExported?: (id: string) => void;
  /** Destination path override for file-based exporters. Ignored by exporters
   *  that don't write a single file (Apple Reminders, etc.). When omitted,
   *  the exporter picks its own default location. */
  outputPath?: string;
}
export interface Exporter {
  name: string;
  export(input: ExportInput): Promise<string | TaskDeliveryReport>;
}

// AppleScript double-quoted string literals only escape `\` and `"`. Backslash
// MUST be escaped first; otherwise a trailing `\` in user input breaks out.
export function escapeAppleScript(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
