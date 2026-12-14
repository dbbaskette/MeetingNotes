import { app } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { WeeklySummariesRepo } from './storage/weekly-summaries-repo.js';
import { WeeklyAggregator } from './weekly/aggregator.js';
import { createNarrativeGenerator } from './weekly/prompt.js';
import { AskIndex } from './ask/ask-index.js';
import { registerIpcHandlers } from './ipc/handlers.js';
import {LibraryBackup} from './storage/library-backup.js';
import {assertNoLibraryMutations} from './storage/backup-gate.js';
import { uniqueOwnerName } from './exporters/owner-filter.js';
import { buildExporterRegistry } from './exporters/registry.js';
import { buildPayloadFromMeeting, type WebhookDeliveryResult } from './exporters/webhook.js';
import { meetingFolderPath } from './storage/meeting-folder.js';
import type { Services } from './services.js';
import type { AppSurfaces } from './app-surfaces.js';

/**
 * Builds the exporters (with the webhook auto-fire), the weekly
 * aggregator and the Library backup, then registers the IPC handlers.
 */
export function registerAppIpc(services: Services, surfaces: AppSurfaces, smokeRoot: string | null): void {
  const {
    settingsDb, settings, secrets, db, libraryRoot, meetings, summaryTemplates, groups, speakers, actionItems,
    stageDurations, logger, artifactCache, terminology, notesHistory, obsidian, guardedIpc, lmStudio,
    llmSupervisor, helperPath, recordingManager, appEnumerator, roster, nativeSpeech, pipeline, gateNotified,
    recordingRecovery, googleAuth, calendar,
  } = services;
  const { meetingDetector, nativeAppDetector, menuBar, recordShortcut } = surfaces;

  // Webhook exporter (#79). Implements the standard Exporter interface so
  // the manual export path keeps working, and exposes an extra
  // deliverPayload() entry point for the pipeline's auto-fire below.
  const exporters = buildExporterRegistry({
    google: googleAuth,
    fetchImpl: globalThis.fetch,
    webhook: {
      getConfig: () => ({
        url: settings.get('webhookUrl'),
        secret: secrets.read('webhookSecret'),
        template: settings.get('webhookTemplate'),
        ownerFilter: settings.get('webhookOwnerFilter'),
      }),
      setLastResult: (r: WebhookDeliveryResult) => settings.set('webhookLastResult', r),
      appVersion: app.getVersion(),
      fetchImpl: globalThis.fetch,
      log: (msg, data) => logger.info(msg, data),
    },
  });
  // Auto-fire: when a meeting reaches status='done', POST the payload
  // to the configured endpoint. Settings gate controls whether anything
  // actually happens; URL validation happens inside deliverPayload so
  // a misconfigured endpoint surfaces in the Settings card without
  // blocking the meeting's completion.
  pipeline.onMeetingComplete(async (meetingId) => {
    if (!settings.get('exporterWebhook')) return;
    const webhook = exporters.webhook;
    if (!webhook || typeof (webhook as { deliverPayload?: unknown }).deliverPayload !== 'function') return;
    const meeting = meetings.findById(meetingId);
    if (!meeting) return;
    const folder = meetingFolderPath(libraryRoot, meeting.slug);
    const summaryPath = path.join(folder, 'summary.md');
    const transcriptPath = path.join(folder, 'transcript.md');
    const summaryMd = fs.existsSync(summaryPath) ? fs.readFileSync(summaryPath, 'utf8') : null;
    const transcriptMd = fs.existsSync(transcriptPath) ? fs.readFileSync(transcriptPath, 'utf8') : null;
    const items = actionItems.listByMeeting(meetingId);
    const attendees = speakers.listForMeeting(meetingId)
      .map((sp) => sp.displayName ?? sp.localLabel);
    const payload = buildPayloadFromMeeting({
      meetingId: meeting.id,
      slug: meeting.slug,
      title: meeting.title,
      startedAt: meeting.startedAt,
      durationS: meeting.durationS,
      audioPath: meeting.audioPath,
      meetingFolder: folder,
      summaryMd,
      transcriptMd,
      attendees,
      actionItems: items.map((ai) => ({
        text: ai.text,
        ownerName: ai.ownerName,
        ownerSpeakerId: ai.ownerSpeakerId,
        dueDate: ai.dueDate,
        status: ai.status,
      })),
      userSpeakerId: settings.get('userSpeakerId'),
      userDisplayName: uniqueOwnerName(speakers.list(),settings.get('userSpeakerId')),
    }, {
      url: settings.get('webhookUrl'),
      secret: secrets.read('webhookSecret'),
      template: settings.get('webhookTemplate'),
      ownerFilter: settings.get('webhookOwnerFilter'),
    });
    const result = await (webhook as unknown as { deliverPayload: (p: typeof payload) => Promise<WebhookDeliveryResult> }).deliverPayload(payload);
    if (result.error) {
      logger.error('webhook:auto-fire-failed', { meetingId, error: result.error });
    }
  });
  // Weekly summary aggregator (#weekly). Builds the per-week digest
  // from the existing meetings + action_items tables, with an LLM-
  // report snapshot backed by the weekly_summaries table.
  const weeklySummaries = new WeeklySummariesRepo(db);
  const weeklyAggregator = new WeeklyAggregator({
    meetings,
    actionItems,
    speakers,
    settings,
    weeklySummaries,
    libraryRoot,
    generateNarrative: createNarrativeGenerator(
      lmStudio,
      () => settings.get('llmModel'),
      () => settings.get('disableThinking'),
      () => settings.get('reasoningEffort'),
    ),
    ensureLLMReady: () => llmSupervisor.ensureReady(),
  });
  const backup=new LibraryBackup({db,settingsDb,root:libraryRoot,version:app.getVersion(),
    assertIdle:()=>{assertNoLibraryMutations();if(recordingManager.active().length||pipeline.getStatus().currentId||obsidian.status().running)throw new Error('Wait for recording, processing, or vault sync to finish before backing up. Nothing was interrupted.');},
    pause:()=>{const paused=pipeline.getStatus().paused;pipeline.pause();return()=>{if(!paused)pipeline.resume();};},
  });
  registerIpcHandlers(guardedIpc, {
    nativeSpeech,
    secrets,
    summaryTemplates,
    ...(smokeRoot ? {} : { menuBar, recordShortcut }),
    backup,
    notesHistory,
    terminology,
    meetings,
    groups,
    speakers,
    actionItems,
    stageDurations,
    settings,
    lmStudio,
    llmSupervisor,
    recordingManager,
    recordingRecovery,
    appEnumerator,
    helperPath,
    roster,
    pipeline,
    exporters,
    libraryRoot,
    meetingDetector,
    nativeAppDetector,
    weeklyAggregator,
    askIndex: new AskIndex(db, libraryRoot),
    logger,
    googleAuth,
    calendar,
    artifactCache,
    gateNotified,
  });
}
