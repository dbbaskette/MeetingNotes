import { presetIds } from '../../shared/export.js';
import { recordingDispositions } from '../../shared/recording-stop.js';
import { subscriptionProviders } from '../../shared/subscription-summary.js';
import { formats } from '../../shared/meeting-insights.js';
// electron/main/ipc/channel-schemas.ts
//
// One argument schema per invokable IPC channel (#256). `validateIpc` wraps
// ipcMain so every handler's arguments are checked against this table before
// the handler runs, and a handler cannot be registered without an entry.
//
// The table fixes each channel's arity and the type of every primitive
// argument. Structured payloads that already have a dedicated schema next to
// their handler are marked `handlerValidated`: they stay `unknown` here so the
// two definitions cannot drift, and the handler remains the authority for
// their shape. Handlers that had no validation of their own get a full schema
// here.

import { markKinds } from '../../shared/journal.js';
import type { IpcMain } from 'electron';
import { z } from 'zod';
import { AskScopeSchema, IPC_CHANNELS } from './contracts.js';

const C = IPC_CHANNELS;

/** Meeting, speaker, session, rule and similar identifiers. */
const Id = z.string().min(1).max(200);
const Label = z.string().min(1).max(200);
/** Free text the handler bounds further where it matters. */
const Text = z.string().max(100_000);
/** Notes and transcripts. */
const Document = z.string().max(20_000_000);
const handlerValidated = z.unknown();
const none = z.tuple([]);
/** A time in a recording, in seconds (at most 48 hours). */
const SplitSeconds = z.number().finite().min(0).max(48 * 3600);

const WeekArgs = [z.number().int(), z.number().int()] as const;

const DialogSaveOptions = z.object({
  defaultPath: z.string().max(4096).optional(),
  filters: z.array(z.object({ name: z.string().max(100), extensions: z.array(z.string().max(20)).max(20) })).max(20).optional(),
}).optional();

const ExportRunInput = z.object({
  exporter: z.string().min(1).max(100),
  meetingId: Id,
  itemIds: z.array(Id).max(5000).optional(),
  outputPath: z.string().max(4096).optional(),
  review: z.object({
    preset: z.enum(presetIds).optional(),
    title: Text,
    summary: Document.optional(),
    items: z.array(z.object({
      id: Id, text: Text, ownerName: Text.nullable(), dueDate: Text.nullable(), status: Label,
    })).max(5000),
    resendIds: z.array(Id).max(5000).optional(),
  }).optional(),
});

const TranscriptExportInput = z.object({
  content: Document,
  defaultName: z.string().max(500).optional(),
  format: z.enum(['md', 'txt']).optional(),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous tuples share no narrower common type
type ArgSchema = z.ZodTuple<any, any>;

export const IPC_ARG_SCHEMAS: Record<string, ArgSchema> = {
  // App, logs, backup
  [C.appGetVersion]: none,
  [C.appUndoEdit]: none,
  [C.logsTail]: z.tuple([z.number().optional()]),
  [C.logsReveal]: none,
  [C.logsRendererError]: z.tuple([handlerValidated]),
  [C.backupStatus]: none,
  [C.backupPreview]: none,
  [C.backupRun]: z.tuple([z.string().min(1).max(4000)]),
  [C.setupHealth]: none,
  [C.dialogSave]: z.tuple([DialogSaveOptions]),

  // Meetings
  [C.meetingsListPage]: z.tuple([handlerValidated]),
  [C.meetingsGetMany]: z.tuple([handlerValidated, z.object({ shell: z.boolean().optional() }).optional()]),
  [C.meetingsListIds]: z.tuple([handlerValidated, Id.nullable().optional()]),
  [C.meetingsGet]: z.tuple([Id]),
  [C.meetingsGetTranscript]: z.tuple([Id]),
  [C.meetingsGetSpeakerReview]: z.tuple([Id]),
  [C.meetingsGetStatus]: z.tuple([Id]),
  [C.meetingsRename]: z.tuple([Id, Text]),
  [C.meetingsDelete]: z.tuple([Id]),
  [C.meetingsUndoDelete]: z.tuple([Id]),
  [C.meetingsRerun]: z.tuple([Id, z.string().min(1).max(100)]),
  [C.meetingsSplitSuggestions]: z.tuple([Id]),
  [C.meetingsSplitHint]: z.tuple([Id]),
  [C.meetingsSplitContext]: z.tuple([Id, SplitSeconds]),
  [C.meetingsSplit]: z.tuple([Id, SplitSeconds]),
  [C.subscriptionStatus]: none,
  [C.subscriptionSummarize]: z.tuple([Id, z.object({ provider: z.enum(subscriptionProviders), confirmed: z.literal(true) }).strict()]),
  [C.meetingsStart]: z.tuple([Id]),
  [C.meetingsStartManyDetailed]: z.tuple([handlerValidated]),
  [C.meetingsSetSkipSpeakerId]: z.tuple([Id, z.boolean()]),
  [C.meetingsContinueFromSpeakerId]: z.tuple([Id]),
  [C.meetingsSavePersonalNotes]: z.tuple([Id, Text, Text]),
  [C.meetingsSaveSummary]: z.tuple([Id, Document,Document]),
  [C.journalRead]:z.tuple([Id]),
  [C.journalEdit]:z.tuple([Id,z.discriminatedUnion('op',[
    z.object({op:z.literal('mark'), seconds:z.number().int().min(0).max(604800),kind:z.enum(markKinds),note:z.string().max(1000),live:z.boolean()}),
    z.object({op:z.literal('edit'),id:Id,kind:z.enum(markKinds),note:z.string().max(1000)}),
    z.object({op:z.literal('remove'),id:Id}),
    z.object({op:z.literal('review'),value:z.boolean()}),
    z.object({op:z.literal('decision'),source:z.string().trim().min(1).max(4000),text:z.string().trim().min(1).max(4000),status:z.enum(['Pending','Confirmed','Revised','Superseded']),version:z.number().int().min(0)}),
    z.object({op:z.literal('resolve'),source:z.string().min(1).max(4000),value:z.boolean()})
  ])]),
  [C.journalWave]:z.tuple([Id]),
  [C.journalSeriesBrief]: z.tuple([z.string().min(1).max(500), z.string().datetime({ offset: true })]),
  [C.journalSeries]:z.tuple([z.string().min(1).max(500)]),
  [C.journalCompare]:z.tuple([z.array(Id).length(2).refine(ids=>ids[0]!==ids[1])]),
  [C.journalSaveBrief]:z.tuple([z.string().min(1).max(80000)]),
  [C.journalMemory]:z.tuple([Id]),
  [C.journalContinue]:z.tuple([Id,Id,Id,z.boolean()]),
  [C.journalPending]:z.tuple([Id.nullable(),Id.nullable()]),
  [C.journalRecent]:z.tuple([Id.nullable(),z.number().int().min(0).max(1000000),Id.nullable()]),
  [C.journalPrivate]:z.tuple([z.string().trim().min(1).max(200)]),
  [C.meetingsSaveDraft]: z.tuple([Id,z.enum(['summary','personal',...formats]),z.object({baseline:Document,body:Document}).nullable()]),
  [C.meetingsImportDropped]: z.tuple([handlerValidated]),
  [C.transcriptExport]: z.tuple([TranscriptExportInput]),
  [C.trashList]: none,
  [C.notesHistoryList]: z.tuple([Id]),
  [C.notesHistoryCompare]: z.tuple([Id, handlerValidated]),
  [C.notesHistoryRestore]: z.tuple([Id, handlerValidated, handlerValidated]),

  // Groups
  [C.groupsList]: none,
  [C.groupsPin]: z.tuple([Id, z.boolean()]),
  [C.groupsBrief]: z.tuple([Id]),
  [C.actionsList]: z.tuple([handlerValidated]),
  [C.groupsCreate]: z.tuple([handlerValidated]),
  [C.groupsRename]: z.tuple([Id, handlerValidated]),
  [C.groupsDelete]: z.tuple([Id]),
  [C.groupsAssign]: z.tuple([handlerValidated]),
  [C.groupsUndo]: z.tuple([handlerValidated]),

  // Recording and recovery
  [C.recordingListSources]: none,
  [C.recordingStart]: z.tuple([handlerValidated]),
  [C.recordingStop]: z.tuple([Id, z.enum(recordingDispositions).optional()]),
  [C.recordingState]: z.tuple([Id]),
  [C.recordingActive]: none,
  [C.recordingContinueSilence]: z.tuple([Id]),
  [C.recordingSilenceState]: none,
  [C.recordingBoundaryState]: none,
  [C.recordingBoundaryRespond]: z.tuple([Id, z.enum(['split', 'keep', 'stop'])]),
  [C.recordingMeeting]: z.tuple([Id]),
  [C.recordingTest]: z.tuple([handlerValidated]),
  [C.recoveryList]: z.tuple([z.string().max(100).optional()]),
  [C.recoveryRecover]: z.tuple([Id]),
  [C.recoveryTrim]: z.tuple([handlerValidated]),
  [C.recoveryPreview]: z.tuple([Id]),
  [C.recoveryReveal]: z.tuple([Id]),
  [C.recoveryDismiss]: z.tuple([Id]),
  [C.recoveryDiscard]: z.tuple([Id]),
  [C.meetingDetectorDismiss]: z.tuple([handlerValidated]),
  [C.permissionsAudioGet]: none,
  [C.permissionsMicStatus]: none,
  [C.permissionsRequestMic]: none,
  [C.calendarStatus]: none,
  [C.calendarCheck]: none,

  // Speakers and action items
  [C.speakersList]: none,
  [C.speakersRename]: z.tuple([Id, Label]),
  [C.speakersMerge]: z.tuple([Id, Id]),
  [C.speakersSample]: z.tuple([Id, Label]),
  [C.speakersAssign]: z.tuple([handlerValidated]),
  [C.speakersAssignBulk]: z.tuple([handlerValidated]),
  [C.speakersReview]: z.tuple([Id]),
  [C.speakersProfiles]: z.tuple([Id]),
  [C.speakersUndoProfile]: z.tuple([Id, z.string().min(1).max(500)]),
  [C.speakersUnlink]: z.tuple([Id, Label]),
  [C.actionItemsSetStatus]: z.tuple([Id, handlerValidated]),
  [C.actionItemsUpdate]: z.tuple([Id, handlerValidated]),
  [C.actionItemsDelete]: z.tuple([Id]),
  [C.actionItemsUndoDelete]: z.tuple([z.string().min(1).max(100)]),
  [C.actionItemsCreate]: z.tuple([Id, handlerValidated]),
  [C.actionItemsReextract]: z.tuple([Id]),
  [C.actionItemsApplyReview]: z.tuple([Id, z.string().uuid(), z.array(z.number().int().nonnegative()).max(10000)]),

  // Search, pipeline, models
  [C.searchQuery]: z.tuple([Text, z.number().optional(), Id.nullable().optional(), handlerValidated]),
  [C.searchCancel]: z.tuple([handlerValidated]),
  [C.searchAsk]: z.tuple([z.string().min(1).max(2000), AskScopeSchema.optional()]),
  [C.searchAskCancel]: none,
  [C.pipelineStatus]: none,
  [C.pipelineCancel]: z.tuple([Id]),
  [C.pipelinePause]: none,
  [C.pipelineResume]: none,
  [C.pipelineClear]: none,
  [C.modelsList]: none,
  [C.llmDetectProviders]: none,
  [C.llmProbe]: z.tuple([z.string().max(4096).optional()]),
  [C.llmHealthCheckModel]: z.tuple([z.string().min(1).max(500)]),

  // Exports and integrations
  [C.exportRun]: z.tuple([ExportRunInput]),
  [C.taskDeliveryHistory]: z.tuple([Id, z.enum(['reminders', 'google-tasks'])]),
  [C.webhookTestSend]: none,
  [C.googleAuthStart]: none,
  [C.googleCalendarConnect]: none,
  [C.googleAuthStatus]: none,
  [C.googleSignOut]: none,
  [C.obsidianStatus]: none,
  [C.obsidianChoose]: none,
  [C.obsidianPreview]: z.tuple([handlerValidated]),
  [C.obsidianEnable]: z.tuple([z.string().uuid()]),
  [C.obsidianDisable]: none,
  [C.obsidianOpen]: none,
  [C.obsidianRepair]: none,
  [C.obsidianRetry]: z.tuple([z.boolean().optional()]),
  [C.obsidianCompare]: z.tuple([Id]),
  [C.obsidianExportComparison]: z.tuple([Id]),
  [C.obsidianReplace]: z.tuple([Id, handlerValidated]),

  // Summary templates
  [C.summaryTemplatesList]: none,
  [C.summaryTemplatesForMeeting]: z.tuple([Id]),
  [C.summaryTemplatesSetMeeting]: z.tuple([Id, z.string().min(1).max(100).nullable()]),
  [C.summaryTemplatesSetGroup]: z.tuple([Id, z.string().min(1).max(100).nullable()]),

  // Weekly
  [C.weeklyGetStructured]: z.tuple([...WeekArgs]),
  [C.weeklyGetNarrative]: z.tuple([...WeekArgs, z.boolean().optional()]),
  [C.weeklyExportMarkdown]: z.tuple([...WeekArgs]),

  // Settings, onboarding, terminology
  [C.settingsGet]: none,
  [C.nativeSpeechStatus]: none,
  [C.nativeSpeechPrepare]: none,
  [C.nativeSpeechCancel]: none,
  [C.settingsSet]: z.tuple([z.string().min(1).max(100), handlerValidated]),
  [C.settingsChooseFolder]: none,
  [C.settingsRevealStorage]: z.tuple([z.string().min(1).max(100)]),
  [C.onboardingOpenExternal]: z.tuple([z.string().min(1).max(4096)]),
  [C.terminologyList]: none,
  [C.terminologySave]: z.tuple([handlerValidated, Id.optional()]),
  [C.terminologyDelete]: z.tuple([Id]),
  [C.terminologyOffers]: z.tuple([z.boolean().optional()]),
  [C.terminologyPreview]: z.tuple([handlerValidated]),
  [C.terminologyCommit]: z.tuple([handlerValidated]),
  [C.terminologyUndo]: z.tuple([handlerValidated]),
};

/** Checks `args` for `channel`. Returns null when valid, else a message that
 *  names the argument position and problem but never echoes a value. */
export function checkIpcArgs(channel: string, args: unknown[]): string | null {
  const schema = IPC_ARG_SCHEMAS[channel];
  if (!schema) return `No argument schema for ${channel}`;
  // A trailing optional argument may be omitted entirely by the caller.
  const expected = schema.def.items.length;
  const padded = args.length < expected ? [...args, ...new Array<undefined>(expected - args.length).fill(undefined)] : args;
  const result = schema.safeParse(padded);
  if (result.success) return null;
  const issue = result.error.issues[0];
  const where = issue && issue.path.length ? `argument ${issue.path.join('.')}` : 'arguments';
  return `Invalid ${where} for ${channel}: ${issue?.message ?? 'malformed'}`;
}

/** Wraps ipcMain so every handler validates its arguments first. Registering
 *  a channel with no schema throws immediately, so a new handler cannot ship
 *  unvalidated. Handlers receive the original arguments unchanged. */
export function validateIpc(ipc: IpcMain): IpcMain {
  return new Proxy(ipc, {
    get(target, key) {
      if (key !== 'handle') {
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (channel: string, listener: Parameters<IpcMain['handle']>[1]): void => {
        if (!IPC_ARG_SCHEMAS[channel]) throw new Error(`No argument schema for IPC channel ${channel}; add one to channel-schemas.ts`);
        target.handle(channel, (event, ...args) => {
          const problem = checkIpcArgs(channel, args);
          if (problem) throw new Error(problem);
          return listener(event, ...args);
        });
      };
    },
  });
}
