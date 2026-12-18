import type { RecordingDisposition, RecordingStopResult } from '../../shared/recording-stop.js';

/** Only runtime-finalized native captures enter this path. Watcher discovery,
 * imports, recovery and launch backfill deliberately do not call it. */
export class AutoProcessRecordings {
  private readonly handled = new Set<string>();
  constructor(private readonly deps: {
    enabled: () => boolean;
    catalog: (audioPath: string) => Promise<{ meeting: { id: string; status: string; durationS: number | null } }>;
    verify?: (audioPath: string) => Promise<{ durationS: number }>;
    discard: (id: string, audioPath: string) => void;
    enqueue: (id: string) => void;
    queued: (id: string) => void;
    failed: (sessionId: string, error: unknown) => void;
  }) {}

  async finalized(sessionId: string, audioPath: string, choice?: RecordingDisposition): Promise<RecordingStopResult | undefined> {
    if (this.handled.has(sessionId)) return;
    this.handled.add(sessionId);
    try {
      const disposition = choice ?? (this.deps.enabled() ? 'process' : 'keep');
      // Even discarded captures need a library row so Recently deleted can
      // restore the original audio, stems, title and group together.
      const { meeting } = await this.deps.catalog(audioPath);
      if (meeting.status !== 'pending') return;
      const result = { disposition, meetingId: meeting.id };
      if (disposition === 'keep') return result;
      if (disposition === 'discard') {
        this.deps.discard(meeting.id, audioPath);
        return result;
      }
      if (!meeting.durationS || meeting.durationS <= 0) return;
      if (this.deps.verify && (await this.deps.verify(audioPath)).durationS <= 0) return;
      this.deps.queued(meeting.id);
      this.deps.enqueue(meeting.id); // existing queue owns pause/cancel/gates
      return result;
    } catch (error) { this.deps.failed(sessionId, error); }
  }
}
