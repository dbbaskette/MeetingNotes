// electron/main/pipeline/pipeline.ts
import type { SubscriptionProvider } from '../../shared/subscription-summary.js';
import type { PipelineContext, StageHandler, StageInput } from './context.js';
import { processingDiagnosis } from '../../shared/processing-recovery.js';
import path from 'node:path';
import os from 'node:os';
import { sequentialSpeech } from './speech-scheduling.js';
import type { SpeechWork } from '../../shared/processing-progress.js';
import { STAGES, previousCompletedOnCrash, type Stage } from '../lib/stage-machine.js';
import { bucketForChars } from '../lib/stage-eta.js';
import { transcriptChars } from './transcript-chars.js';
import { meetingFolderPath } from '../storage/meeting-folder.js';
import { buildSpeakerReviewMetadata } from '../speakers/review-metadata.js';
import type { DiarizationSegment } from '../speakers/sample-extractor.js';
import { selectSpeech } from '../speech/selection.js';

const LINEAR_STAGES = STAGES.slice(
  STAGES.indexOf('merging'),
  STAGES.indexOf('done'),
) as readonly Exclude<Stage, 'discovered' | 'transcribing' | 'diarizing' | 'done'>[];

// Stages that have a worker — i.e. the pipeline invokes a handler for them.
// `awaiting_speaker_id` is intentionally absent: it's a user-gate, not work.
type WorkStage = Exclude<Stage, 'discovered' | 'done' | 'awaiting_speaker_id'>;

export interface PipelineDeps {
  ctx: PipelineContext;
  stages: Record<WorkStage, StageHandler>;
}

/** Reported queue state for the renderer's pause/resume/clear UI. */
export interface PipelineStatus {
  /** True when pause() has been called and tick() is refusing to pull
   *  the next item. The currently-in-flight meeting still finishes. */
  paused: boolean;
  /** ID of the meeting currently being worked on, or null if idle. */
  currentId: string | null;
  /** Number of meetings sitting in the queue, not yet started. */
  queueLength: number;
  /** IDs of queued (not-yet-started) meetings, in order. */
  queueIds: string[];
  speechWork?: SpeechWork;
  cancelling?: boolean;
}

export type PipelineStatusListener = (s: PipelineStatus) => void;
export type MeetingStageListener = (meetingId: string) => void;
/** Fires when a meeting reaches status='done'. Async listeners are awaited
 *  but their errors are isolated — webhook delivery failures must not
 *  poison the next meeting's run. Issue #79. */
export type MeetingCompleteListener = (meetingId: string) => void | Promise<void>;
/** Fires the instant a meeting enters the `awaiting_speaker_id` gate — the one
 *  place the pipeline stops and waits on the user. The wiring in index.ts uses
 *  it to raise a native notification. Errors thrown by listeners are isolated
 *  so a bad listener can't wedge the pipeline. */
export type SpeakerGateListener = (meetingId: string) => void;

export class Pipeline {
  private queue: string[] = [];
  private running = false;
  private draining = false;
  private paused = false;
  private currentId: string | null = null;
  private controller?: AbortController;
  private activeProvider?: SubscriptionProvider;
  private speechWork?: SpeechWork;
  private readonly statusListeners: Set<PipelineStatusListener> = new Set();
  private readonly stageListeners: Set<MeetingStageListener> = new Set();
  private readonly completeListeners: Set<MeetingCompleteListener> = new Set();
  private readonly gateListeners: Set<SpeakerGateListener> = new Set();

  constructor(private readonly deps: PipelineDeps) {}

  // Consent exists only for a queued run or one parked at speaker review.
  private readonly choices = new Map<string, SubscriptionProvider>();

  subscriptionStatus() {
    if (!this.deps.ctx.subscriptions) throw new Error('Subscription clients unavailable');
    return this.deps.ctx.subscriptions.status();
  }

  pendingProvider(id: string) { return this.choices.get(id); }
  forgetProvider(id: string) { this.choices.delete(id); }

  enqueue(meetingId: string, provider?: SubscriptionProvider): void {
    // A repeated Start while a worker is winding down must not restart it.
    if (this.draining || this.currentId === meetingId) return;
    if (this.queue.includes(meetingId)) return;
    if (provider) this.choices.set(meetingId, provider);
    else this.forgetProvider(meetingId);
    this.queue.push(meetingId);
    this.notify();
    void this.tick();
  }

  async run(meetingId: string): Promise<void> {
    await this.process(meetingId);
  }

  /** Quit discards outstanding consent and waits for any detached CLI
   *  to stop before Electron exits. Other workers retain normal shutdown. */
  async drain(): Promise<void> {
    this.draining = true;
    this.choices.clear();
    this.queue = [];
    this.notify();
    if (this.activeProvider && this.currentId && this.deps.ctx.meetings.findById(this.currentId)?.status === 'processing') {
      await this.cancelCurrent(this.currentId);
    }
  }

  /** Tell the runner to stop pulling new items off the queue. The
   *  currently in-flight meeting keeps going to completion (or failure)
   *  — we deliberately don't try to abort mid-stage so that long
   *  transcription and speaker-detection passes aren't wasted. */
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.notify();
  }

  /** Resume processing the queue from where pause() left it. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.notify();
    void this.tick();
  }

  /** Drop all queued (not-yet-started) meetings. Their status stays
   *  'processing' on disk if they had it — caller can flip them back
   *  to 'pending' via the IPC layer (which also handles the audit
   *  trail). Returns the IDs that were cleared so the caller can
   *  emit a single targeted status update.
   *
   *  The currently in-flight meeting is NOT touched. */
  clearQueue(): string[] {
    const dropped = this.queue.slice();
    for (const id of dropped) this.forgetProvider(id);
    this.queue = [];
    if (dropped.length > 0) this.notify();
    return dropped;
  }

  /** Remove a single queued (not-yet-running) meeting from the queue. */
  removeQueued(meetingId: string): boolean {
    const index = this.queue.indexOf(meetingId);
    if (index < 0) return false;
    this.deps.ctx.meetings.updateStatus(meetingId, 'pending');
    this.forgetProvider(meetingId);
    this.queue.splice(index, 1);
    this.notifyMeeting(meetingId);
    this.notify();
    return true;
  }

  /** Resolve only once all workers have released the meeting, so the caller
   *  can safely move its files to Recently deleted immediately afterwards. */
  cancelCurrent(meetingId: string): Promise<void> {
    if (this.currentId !== meetingId || !this.controller || this.deps.ctx.meetings.findById(meetingId)?.status !== 'processing') {
      throw new Error('That meeting is no longer processing.');
    }
    const stopped = new Promise<void>(resolve => {
      const unsubscribe = this.onStatusChange(status => {
        if (status.currentId === meetingId) return;
        unsubscribe();
        resolve();
      });
    });
    this.controller.abort(new Error('Processing cancelled by you.'));
    this.notify();
    return stopped.then(() => {
      if (this.deps.ctx.meetings.findById(meetingId)?.status !== 'pending') {
        throw new Error('Could not confirm that processing stopped.');
      }
    });
  }

  getStatus(): PipelineStatus {
    return {
      paused: this.paused,
      currentId: this.currentId,
      queueLength: this.queue.length,
      queueIds: this.queue.slice(),
      ...(this.speechWork ? { speechWork: { ...this.speechWork } } : {}),
      ...(this.controller?.signal.aborted ? { cancelling: true } : {}),
    };
  }

  /** Subscribe to queue-state changes. Called every time the queue,
   *  pause flag, or current-meeting pointer changes. */
  onStatusChange(cb: PipelineStatusListener): () => void {
    this.statusListeners.add(cb);
    return () => { this.statusListeners.delete(cb); };
  }

  /** Emits after a persisted stage/status change, including failure. */
  onMeetingStageChange(cb: MeetingStageListener): () => void {
    this.stageListeners.add(cb);
    return () => { this.stageListeners.delete(cb); };
  }

  private notifyMeeting(meetingId: string): void {
    for (const cb of this.stageListeners) {
      try { cb(meetingId); } catch { /* observer failures are isolated */ }
    }
  }

  /** Subscribe to meeting completions. Fires after the meeting flips to
   *  status='done'. Errors thrown by listeners are logged but don't roll
   *  back the completion. Used by the webhook exporter to push the
   *  meeting.completed payload (#79). */
  onMeetingComplete(cb: MeetingCompleteListener): () => void {
    this.completeListeners.add(cb);
    return () => { this.completeListeners.delete(cb); };
  }

  /** Subscribe to gate entries. Fires once each time a meeting reaches
   *  `awaiting_speaker_id`. Returns an unsubscribe fn. */
  onAwaitingSpeakerId(cb: SpeakerGateListener): () => void {
    this.gateListeners.add(cb);
    return () => { this.gateListeners.delete(cb); };
  }

  private notify(): void {
    const status = this.getStatus();
    for (const cb of this.statusListeners) {
      try { cb(status); } catch { /* listener errors must not break the pipeline */ }
    }
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length > 0) {
        if (this.paused) break;
        const id = this.queue.shift()!;
        this.currentId = id;
        this.controller = new AbortController();
        this.activeProvider = this.pendingProvider(id);
        this.forgetProvider(id);
        this.notify();
        try {
          await this.process(id, this.activeProvider);
        } catch (e) {
          // Cancellation and failure both need a safe re-entry point.
          const cancelled = this.controller.signal.aborted;
          const m = this.deps.ctx.meetings.findById(id);
          if (m) {
            const safe = previousCompletedOnCrash(m.pipelineStage as Stage);
            if (safe !== m.pipelineStage) this.deps.ctx.meetings.updateStage(id, safe);
            if (cancelled) this.deps.ctx.meetings.updateStatus(id, 'pending');
            else this.deps.ctx.meetings.recordFailure(id, String(e));
            this.notifyMeeting(id);
          }
          if (cancelled) this.deps.ctx.logger.info('pipeline:cancelled', { id });
          else this.deps.ctx.logger.error('pipeline:failure', { id, err: String(e), ...processingDiagnosis(String(e)) });
        } finally {
          this.activeProvider = undefined;
          this.currentId = null;
          this.controller = undefined;
          this.speechWork = undefined;
          this.notify();
        }
      }
    } finally {
      this.running = false;
      this.notify();
    }
  }

  private async process(meetingId: string, subscriptionProvider?: SubscriptionProvider): Promise<void> {
    const input: StageInput = { meetingId };
    const m = this.deps.ctx.meetings.findById(meetingId);
    if (!m || m.deletedAt) return;

    // Re-runs / recovery may put status back to 'processing' before enqueueing.
    if (m.status === 'failed') {
      this.deps.ctx.meetings.updateStatus(meetingId, 'processing');
      this.notifyMeeting(meetingId);
    }

    let stage = m.pipelineStage as Stage;
    const ctx: PipelineContext = { ...this.deps.ctx, subscriptionProvider, signal: this.controller?.signal };

    // Parallel block: transcribing + diarizing. Treat any of these as a single
    // entry point so a rerun-from-transcribing still produces diarization.
    if (stage === 'discovered' || stage === 'transcribing' || stage === 'diarizing') {
      if (ctx.nativeSpeech) ctx.speechSelection = selectSpeech(meetingFolderPath(ctx.libraryRoot, m.slug), ctx.settings);
      this.deps.ctx.meetings.updateStage(meetingId, 'transcribing');
      this.notifyMeeting(meetingId);
      const sequential = sequentialSpeech(m.durationS, os.freemem());
      this.speechWork = { transcription: 'waiting', speakers: 'waiting', sequential };
      ctx.onTranscriptionProgress = fraction => {
        if (!this.speechWork || ctx.signal?.aborted) return;
        const bounded = Math.min(1, Math.max(0, fraction));
        if (Math.floor(bounded * 100) === Math.floor((this.speechWork.transcriptionFraction ?? -1) * 100)) return;
        this.speechWork.transcriptionFraction = bounded; this.notify();
      };
      const speech = async (work: 'transcribing' | 'diarizing'): Promise<void> => {
        ctx.signal?.throwIfAborted();
        const key = work === 'transcribing' ? 'transcription' : 'speakers';
        this.speechWork![key] = 'running'; this.notify();
        await this.timeStage(work, input, m.slug, ctx);
        ctx.signal?.throwIfAborted();
        this.speechWork![key] = 'complete'; this.notify();
      };
      ctx.logger.info('speech:scheduling', { meetingId, durationS: m.durationS, sequential });
      if (sequential) { await speech('transcribing'); await speech('diarizing'); }
      else {
        const parallel = await Promise.allSettled([speech('transcribing'), speech('diarizing')]);
        const failed = parallel.find(result => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
      }
      this.speechWork = undefined; this.notify();
      stage = 'merging';
    }

    const startIdx = LINEAR_STAGES.indexOf(stage as (typeof LINEAR_STAGES)[number]);
    if (startIdx >= 0) {
      for (let i = startIdx; i < LINEAR_STAGES.length; i++) {
        const s = LINEAR_STAGES[i]!;
        // Subscription summaries include structured tasks in the same response.
        if (s === 'extracting' && subscriptionProvider) continue;
        ctx.signal?.throwIfAborted();
        // Speaker-ID gate: after `identifying` completes, the next entry in
        // LINEAR_STAGES is `awaiting_speaker_id`. It has no handler — this is
        // where we stop so the user can label unknown voices in the UI. When
        // they're done (or flip the per-meeting skip flag), calling
        // `continueFromSpeakerId` in the IPC handlers re-enqueues the meeting
        // with stage='summarizing', which re-enters this loop past the gate.
        if (s === 'awaiting_speaker_id') {
          const fresh = this.deps.ctx.meetings.findById(meetingId);
          // Match the Speakers panel's review policy, not merely linkage:
          // a linked voice can still be low-confidence or have too little
          // evidence. Clear matches and zero-voice meetings flow through.
          const needsReview = !ctx.settings?.get('notesFirst') && !fresh?.skipSpeakerId
            && await this.needsSpeakerReview(meetingId, m.slug);
          ctx.signal?.throwIfAborted();
          // Respect a user override made while the artifact read was pending.
          if (needsReview && !this.deps.ctx.meetings.findById(meetingId)?.skipSpeakerId) {
            this.deps.ctx.meetings.updateStage(meetingId, s);
            this.deps.ctx.meetings.updateStatus(meetingId, 'awaiting_user');
            if (subscriptionProvider && !this.draining) this.choices.set(meetingId, subscriptionProvider);
            this.notifyMeeting(meetingId);
            // Notify subscribers that this meeting is now blocked on the user.
            // Per-listener isolation matches notify()/complete-listener loops:
            // a throwing listener must not stop us returning to park the gate.
            for (const cb of this.gateListeners) {
              try { cb(meetingId); } catch { /* listener errors must not break the pipeline */ }
            }
            return; // stop; user action re-enqueues
          }
          // Review is unnecessary or explicitly skipped. Before summarize reads
          // transcript.md, re-run merging so any roster matches the
          // `identifying` stage auto-made replace SPEAKER_00 with real
          // names in the written transcript. Cheap (no network) and
          // idempotent, safe to run on every exit from the gate.
          await this.deps.stages.merging(input, ctx);
          continue;
        }
        this.deps.ctx.meetings.updateStage(meetingId, s);
        this.notifyMeeting(meetingId);
        await this.timeStage(s as WorkStage, input, m.slug, ctx);
      }
    }
    ctx.signal?.throwIfAborted();
    this.deps.ctx.meetings.updateStage(meetingId, 'done');
    this.deps.ctx.meetings.updateStatus(meetingId, 'done');
    this.notifyMeeting(meetingId);
    for (const cb of this.completeListeners) {
      try {
        await cb(meetingId);
      } catch (e) {
        this.deps.ctx.logger.error('pipeline:complete-listener-error', { id: meetingId, err: String(e) });
      }
    }
  }

  private async needsSpeakerReview(meetingId: string, slug: string): Promise<boolean> {
    const links = this.deps.ctx.speakers.listForMeeting(meetingId);
    if (links.length === 0) return false;
    const folder = meetingFolderPath(this.deps.ctx.libraryRoot, slug);
    const diar = await this.deps.ctx.artifactCache.readJson<{ segments?: DiarizationSegment[] }>(
      path.join(folder, 'diarization.json'),
    );
    const review = buildSpeakerReviewMetadata({
      // Assignments may have changed while the evidence was loading.
      links: this.deps.ctx.speakers.listForMeeting(meetingId)
        .map((link) => ({ ...link, rosterId: link.rosterSpeakerId })),
      diarization: diar?.segments ?? [],
      // Line counts are presentation-only; the gate needs no transcript read.
      transcript: [],
    });
    return Array.from(review.values()).some((speaker) => speaker.needsReview);
  }

  /** Run a stage handler and record its wall-clock duration as an ETA sample,
   *  bucketed by the meeting's transcript size. Timing must never break a real
   *  run: a failing stage records nothing (its time isn't representative), and
   *  a failing telemetry write is logged and swallowed. */
  private async timeStage(stage: WorkStage, input: StageInput, slug: string, ctx = this.deps.ctx): Promise<void> {
    const start = performance.now();
    await this.deps.stages[stage](input, ctx);
    const durationMs = performance.now() - start;
    try {
      const bucket = bucketForChars(transcriptChars(this.deps.ctx.libraryRoot, slug));
      this.deps.ctx.stageDurations.record(stage, bucket, durationMs);
    } catch (e) {
      this.deps.ctx.logger.error('pipeline:eta-record-failed', { stage, err: String(e) });
    }
  }
}
