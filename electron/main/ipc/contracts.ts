import { z } from 'zod';
import { FacetsSchema } from '../../shared/search-facets.js';

/** Weekly payloads cross the main/renderer boundary unchanged. Keep their
 * shape here instead of maintaining copies in both processes. */
export interface WeeklyTheme {
  title: string;
  detail: string;
  meetings: string[];
}
export interface WeeklyMeeting {
  id: string;
  title: string;
  startedAt: string;
  durationS: number | null;
  highlight: string | null;
  speakerCount: number | null;
}
export interface WeeklyActionItem {
  ownerName?: string | null;
  sourceQuote?: string | null;
  id: string;
  meetingId: string;
  meetingTitle: string;
  text: string;
  ownerLabel: string | null;
  isYou: boolean;
  status: string;
  dueDate: string | null;
  meetingStartedAt: string;
}
export interface WeeklyOwnerGroup {
  ownerLabel: string;
  isYou: boolean;
  items: WeeklyActionItem[];
}
export interface WeeklyStructured {
  isoYear: number;
  isoWeek: number;
  rangeStart: string;
  rangeEnd: string;
  totalDurationS: number;
  meetings: WeeklyMeeting[];
  openActionGroups: WeeklyOwnerGroup[];
  openActionCount: number;
  inProgress: boolean;
  /** Compatibility name: true when a saved report exists, independent of source changes. */
  hasFreshCache: boolean;
  /** Present for an immutable saved report; absent for a live rollup. */
  savedAt?: string;
  /** Older versions saved only the narrative, not the structured sections. */
  legacySnapshot?: boolean;
  /** The model used excerpts after the complete weekly input exceeded its context. */
  usedExcerpts?: boolean;
  /** Snapshot date can differ from generation date for upgraded legacy rows. */
  capturedAt?: string;
}
export type WeeklySnapshot = Omit<WeeklyStructured, 'hasFreshCache' | 'savedAt'>;
export interface WeeklyNarrative {
  narrative: string;
  themes: WeeklyTheme[];
  decisions: string[];
  generatedAt: string;
  fromCache: boolean;
  /** The structured sections saved atomically with this narrative. */
  snapshot?: WeeklySnapshot;
}
export interface WeeklyData extends Omit<WeeklyStructured, 'hasFreshCache'> {
  narrative: string;
  themes: WeeklyTheme[];
  decisions: string[];
  generatedAt: string;
}

export const MeetingSpeakerSchema = z.object({
  localLabel: z.string(),
  rosterId: z.string().nullable(),
  displayName: z.string().nullable(),
  confidence: z.number().nullable(),
  assignmentSource: z.enum(['automatic', 'manual']).nullable().optional(),
});

export const MeetingSummarySchema = z.object({
  createdAt: z.string().optional(),
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  groupId: z.string().nullable(),
  groupName: z.string().nullable(),
  startedAt: z.string().nullable(),
  durationS: z.number().nullable(),
  pipelineStage: z.string(),
  stageStartedAt: z.string().nullable(),
  status: z.string(),
  /** When status === 'failed', the error string from the stage that threw
   *  (e.g. "speech engine: not ready ..."). Null otherwise. Powers the failure
   *  banner + Retry affordance in the detail view. */
  errorMessage: z.string().nullable(),
  unidentifiedCount: z.number(),
  actionItemsCount: z.number(),
  preview: z.string().optional(),
  /** Learned estimate (ms) for the meeting's CURRENT stage, or null on a cold
   *  start / non-work stage. The renderer shows it next to elapsed time
   *  ("summarize — 1m 40s · ~3m"). Median of recent same-size samples on this
   *  machine; see stage-eta.ts. */
  stageEtaMs: z.number().nullable(),
  /** True when stageEtaMs was derived from fewer than 3 samples, so the UI
   *  hedges it ("~3m (rough)"). Always false when stageEtaMs is null. */
  stageEtaRough: z.boolean(),
  skipSpeakerId: z.boolean(),
  speakers: z.array(MeetingSpeakerSchema),
});
export type MeetingSummary = z.infer<typeof MeetingSummarySchema>;

export const MeetingListFilterSchema = z.enum(['all', 'pending', 'processing', 'done', 'failed']);
/** meetings:list-ids also accepts `unnamedVoices` (finished meetings with
 *  voices left to name). This optional lookup is independent of the inbox. */
export const MeetingIdsFilterSchema = z.enum([...MeetingListFilterSchema.options, 'unnamedVoices']);
export const MeetingListSortSchema = z.enum(['newest', 'oldest', 'longest', 'title']);
export const GroupIdSchema = z.string().uuid();
export const OptionalGroupScopeSchema = GroupIdSchema.nullable().optional();
/** What `search:ask` answers over (#254): one meeting, or the library
 *  narrowed by the same facets `search:query` accepts. */
export const AskScopeSchema = z.object({
  meetingIds: z.array(z.string().min(1).max(200)).min(1).max(100).optional(),
  meetingId: z.string().min(1).max(200).optional(),
  facets: FacetsSchema.optional(),
}).strict().refine((scope) => !(scope.meetingId && (scope.facets || scope.meetingIds)), 'Ask inside one meeting or across filtered meetings, not both');
export const GroupNameSchema = z.string().trim().min(1).max(80);
export const AssignGroupSchema = z.object({
  ids: z.array(z.string().min(1)).max(1000).transform((ids) => [...new Set(ids)]),
  groupId: GroupIdSchema.nullable(),
  expectedGroupId: GroupIdSchema.nullable().optional(),
});
export type MeetingListFilter = z.infer<typeof MeetingListFilterSchema>;
export type MeetingIdsFilter = z.infer<typeof MeetingIdsFilterSchema>;
export type MeetingListSort = z.infer<typeof MeetingListSortSchema>;

const MeetingCursorSchema = z.object({
  v: z.literal(1),
  scope: z.string().optional(),
  statusRank: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(9)]),
  id: z.string().min(1),
  sortValue: z.discriminatedUnion('sort', [
    z.object({ sort: z.literal('newest'), values: z.tuple([z.string().nullable()]) }),
    z.object({ sort: z.literal('oldest'), values: z.tuple([z.string().nullable()]) }),
    z.object({ sort: z.literal('longest'), values: z.tuple([z.number().finite().nullable(), z.string().nullable()]) }),
    z.object({ sort: z.literal('title'), values: z.tuple([z.string(), z.string().nullable()]) }),
  ]),
});

/** Validate the complete opaque cursor before repository work. The repository
 * also validates direct callers; neither path interpolates cursor values. */
export const MeetingListQuerySchema = z.object({
  filter: MeetingListFilterSchema,
  sort: MeetingListSortSchema,
  pageSize: z.number().int().positive().default(50).transform((size) => Math.min(size, 100)),
  cursor: z.string().min(1).optional(),
  groupId: OptionalGroupScopeSchema,
}).superRefine((query, ctx) => {
  if (query.cursor === undefined) return;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(query.cursor)) throw new Error();
    const bytes = Buffer.from(query.cursor, 'base64url');
    if (bytes.toString('base64url') !== query.cursor) throw new Error();
    const cursor = MeetingCursorSchema.parse(JSON.parse(bytes.toString('utf8')));
    const scope = query.groupId === undefined ? 'all' : query.groupId === null ? 'ungrouped' : `group:${query.groupId}`;
    if (cursor.sortValue.sort !== query.sort || (cursor.scope ?? 'all') !== scope) throw new Error();
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['cursor'], message: 'Invalid meeting cursor' });
  }
});
export type MeetingListQuery = z.input<typeof MeetingListQuerySchema>;

/** Cap the raw input before deduplicating; large selections must batch. */
export const MeetingIdsSchema = z.array(z.string().min(1)).max(1000)
  .transform((ids) => [...new Set(ids)]);
export interface MeetingStartManyResult { startedIds: string[]; failedIds: string[] }
export const MeetingCountsSchema = z.object({
  all: z.number(), pending: z.number(), processing: z.number(), done: z.number(), failed: z.number(),
});
export type MeetingCounts = z.infer<typeof MeetingCountsSchema>;
export const MeetingSummaryPageSchema = z.object({
  items: z.array(MeetingSummarySchema), nextCursor: z.string().nullable(),
  total: z.number(), counts: MeetingCountsSchema,
});
export type MeetingSummaryPage = z.infer<typeof MeetingSummaryPageSchema>;

export const ReviewedSpeakerSchema = MeetingSpeakerSchema.extend({
  state: z.enum(['unknown', 'probable', 'confirmed', 'automatic']),
  needsReview: z.boolean(),
  segmentCount: z.number(),
  durationS: z.number(),
  lineCount: z.number(),
});
export type ReviewedSpeaker = z.infer<typeof ReviewedSpeakerSchema>;

/** Lightweight detail shell. Transcript and speaker-review artifacts are
 * intentionally absent; load them from their dedicated endpoints on demand. */
export const MeetingDetailSchema = MeetingSummarySchema.extend({
  summaryMd: z.string().nullable(),
  pendingProvider: z.enum(['codex', 'claude']).optional(),
  audioPath: z.string(),
  /** True when the user has set Settings → "You are…" (userSpeakerId).
   *  Task-app exports (Reminders, Google Tasks) require it. */
  userIdentified: z.boolean(),
  actionItems: z.array(z.object({
    id: z.string(),
    text: z.string(),
    ownerName: z.string().nullable(),
    dueDate: z.string().nullable(),
    status: z.string(),
    exportedTo: z.array(z.string()),
    /** True when this item is owned by the user (by roster id or owner
     *  name). Drives the task-app export modal, which lists only my items. */
    isMine: z.boolean(),
  })),
  models: z.object({ stt: z.string().optional(), llm: z.string().optional() }),
});
export type MeetingDetail = z.infer<typeof MeetingDetailSchema>;

export const IPC_CHANNELS = {
  obsidianStatus: 'obsidian:status',
  obsidianChoose: 'obsidian:choose',
  obsidianPreview: 'obsidian:preview',
  obsidianEnable: 'obsidian:enable',
  obsidianDisable: 'obsidian:disable',
  obsidianRetry: 'obsidian:retry',
  obsidianOpen: 'obsidian:open',
  obsidianCompare: 'obsidian:compare',
  obsidianReplace: 'obsidian:replace',
  obsidianRepair: 'obsidian:repair',
  obsidianExportComparison: 'obsidian:export-comparison',
  terminologyList: 'terminology:list',
  terminologySave: 'terminology:save',
  terminologyDelete: 'terminology:delete',
  terminologyOffers: 'terminology:offers',
  terminologyPreview: 'terminology:preview',
  terminologyCommit: 'terminology:commit',
  terminologyUndo: 'terminology:undo',
  meetingsListPage: 'meetings:list-page',
  meetingsGetMany: 'meetings:get-many',
  meetingsListIds: 'meetings:list-ids',
  meetingsGet: 'meetings:get',
  meetingsGetTranscript: 'meetings:get-transcript',
  meetingsGetSpeakerReview: 'meetings:get-speaker-review',
  /** Light status poll for the detail view while a meeting is processing.
   *  Returns only the DB-backed live fields (stage/status/error/eta/counts)
   *  — never the transcript/summary markdown that meetings:get reads off
   *  disk, so the 2s poll doesn't ship hundreds of KB per tick. */
  meetingsGetStatus: 'meetings:get-status',
  meetingsRename: 'meetings:rename',
  meetingsDelete: 'meetings:delete',
  meetingsUndoDelete: 'meetings:undo-delete',
  /** List soft-deleted meetings still inside the trash retention window
   *  (id, title, deletedAt — newest first). Purges expired entries before
   *  answering so the "Recently deleted" UI never shows a meeting whose
   *  files are already gone. Restore goes through meetings:undo-delete. */
  trashList: 'trash:list',
  meetingsRerun: 'meetings:rerun',
  /** Split recording…: suggested split points, the "may hold two meetings"
   *  flag and transcript lines around each point (SplitPreview). */
  meetingsSplitSuggestions: 'meetings:split-suggestions',
  /** The banner's cheap check (looksLikeTwo + best point), cached in main
   *  per meeting by diarization.json mtime (SplitHint). */
  meetingsSplitHint: 'meetings:split-hint',
  /** Transcript lines within ±90 s of any time the user types (SplitContext). */
  meetingsSplitContext: 'meetings:split-context',
  /** Split one meeting into two at `atS` seconds; the original moves to Trash. */
  meetingsSplit: 'meetings:split',
  subscriptionStatus: 'subscriptions:status',
  subscriptionSummarize: 'subscriptions:summarize',
  meetingsStart: 'meetings:start',
  meetingsStartManyDetailed: 'meetings:start-many-detailed',
  meetingsSetSkipSpeakerId: 'meetings:set-skip-speaker-id',
  meetingsContinueFromSpeakerId: 'meetings:continue-from-speaker-id',
  journalRead: 'journal:read',
  journalEdit: 'journal:edit',
  journalWave: 'journal:wave',
  journalSeries: 'journal:series',
  journalSeriesBrief: 'journal:series-brief',
  journalCompare: 'journal:compare',
  journalSaveBrief: 'journal:save-brief',
  journalMemory: 'journal:memory',
  journalContinue: 'journal:continue',
  journalPending: 'journal:pending',
  journalRecent: 'journal:recent',
  journalPrivate: 'journal:private',
  meetingsSaveDraft: 'meetings:save-draft',
  meetingsSavePersonalNotes: 'meetings:save-personal-notes',
  meetingsSaveSummary: 'meetings:save-summary',
  groupsList: 'groups:list',
  groupsPin: 'groups:pin',
  groupsBrief: 'groups:brief',
  actionsList: 'actions:list',
  groupsCreate: 'groups:create',
  groupsRename: 'groups:rename',
  groupsDelete: 'groups:delete',
  groupsAssign: 'groups:assign',
  groupsUndo: 'groups:undo',
  searchCancel: 'search:cancel',
  searchAsk: 'search:ask',
  searchAskCancel: 'search:ask-cancel',
  actionItemsUndoDelete: 'action-items:undo-delete',
  appUndoEdit: 'app:undo-edit',
  backupStatus: 'backup:status',
  backupPreview: 'backup:preview',
  backupRun: 'backup:run',
  recordingMeeting: 'recording:meeting',
  recordingListSources: 'recording:list-sources',
  recordingStart: 'recording:start',
  recordingStop: 'recording:stop',
  recordingState: 'recording:state',
  recordingTest: 'recording:test',
  recordingActive: 'recording:active',
  /** Answer the silence prompt with Continue (#305). Arg: sessionId. */
  recordingContinueSilence: 'recording:continue-silence',
  /** The pending silence prompt `{ sessionId, silentForMs, autoStopAtMs }`,
   *  or null. Lets a window that opens mid-countdown show it. */
  recordingSilenceState: 'recording:silence-state',
  /** The pending next-meeting prompt `{ sessionId, kind, nextTitle,
   *  autoActionAtMs }`, or null. Lets a window that opens mid-prompt show it. */
  recordingBoundaryState: 'recording:boundary-state',
  /** Answer the next-meeting prompt. Args: sessionId, 'split' | 'keep' | 'stop'. */
  recordingBoundaryRespond: 'recording:boundary-respond',
  setupHealth: 'setup:health',
  recordingLevelEvent: 'recording:level',
  recordingStateEvent: 'recording:state-change',
  /** Push channel: every audio source has been silent for the prompt window.
   *  Recording continues; it stops at `autoStopAtMs` (epoch ms) unless the
   *  user continues, stops, or audio returns. */
  recordingSilencePromptEvent: 'recording:silence-prompt',
  /** Push channel: the silence prompt is over. `reason` is 'audio-resumed',
   *  'continued', 'stopped' or 'auto-stopped'. */
  recordingSilenceClearedEvent: 'recording:silence-cleared',
  /** Push channel: the recording may have moved on to another meeting.
   *  `kind` 'calendar' (the next calendar event started; a new recording
   *  starts at `autoActionAtMs` unless answered, or never when null) or
   *  'reminder' (the recording has run a long time; nothing automatic). */
  recordingBoundaryPromptEvent: 'recording:boundary-prompt',
  /** Push channel: the next-meeting prompt is over. `reason` is 'split',
   *  'kept', 'stopped', 'recording-ended' or 'superseded'. */
  recordingBoundaryClearedEvent: 'recording:boundary-cleared',
  recoveryList: 'recovery:list',
  recoveryItem: 'recovery:item',
  recoveryRecover: 'recovery:recover',
  recoveryTrim: 'recovery:trim',
  recoveryPreview: 'recovery:preview',
  recoveryReveal: 'recovery:reveal',
  recoveryDismiss: 'recovery:dismiss',
  recoveryDiscard: 'recovery:discard',
  permissionsAudioGet: 'permissions:audio-get',
  permissionsRequestMic: 'permissions:request-mic',
  permissionsMicStatus: 'permissions:mic-status',
  /** Calendar-aware recording (#253): `{ enabled, state, source, google? }`,
   *  where state is 'off' (setting off, nothing asked), a macOS access
   *  state, 'unavailable', or 'googleNotConnected'; `google` (Google source
   *  only) is `{ hasCredentials, signedIn, email, calendarGranted }`. Never
   *  shows a permission dialog and never fetches. */
  calendarStatus: 'calendar:status',
  /** Settings' "Check calendar now": `{ ok: true, source, now, next }` with the
   *  event a recording started now would take and the next one (titles,
   *  times, attendee names), or `{ ok: false, source, state, reason }`. Reads
   *  the calendar once; never shows a permission dialog. */
  calendarCheck: 'calendar:check',
  speakersList: 'speakers:list',
  speakersRename: 'speakers:rename',
  /** Merge one roster speaker into another (duplicate cleanup). All meeting
   *  links + action-item ownership move source → target, the source roster
   *  row is deleted, and every affected meeting's transcript.md is re-merged
   *  so the surviving name appears in the output. */
  speakersMerge: 'speakers:merge',
  speakersSample: 'speakers:sample',
  speakersAssign: 'speakers:assign',
  speakersAssignBulk: 'speakers:assign-bulk',
  speakersReview: 'speakers:review',
  speakersProfiles: 'speakers:profiles',
  speakersUndoProfile: 'speakers:undo-profile',
  speakersUnlink: 'speakers:unlink',
  actionItemsSetStatus: 'action-items:set-status',
  actionItemsUpdate: 'action-items:update',
  actionItemsDelete: 'action-items:delete',
  actionItemsCreate: 'action-items:create',
  /** Re-run ONLY the extract step against the current on-disk summary.md and
   *  replace the meeting's action items. Does NOT touch pipeline state — a
   *  'done' meeting stays 'done'. Used by the Action Items panel's Re-extract
   *  button after the user edits + saves the summary. Returns { count }. */
  actionItemsReextract: 'action-items:reextract',
  actionItemsApplyReview: 'action-items:apply-review',
  exportRun: 'export:run',
  taskDeliveryHistory: 'export:task-delivery-history',
  dialogSave: 'dialog:save',
  settingsGet: 'settings:get',
  nativeSpeechStatus: 'native-speech:status',
  nativeSpeechPrepare: 'native-speech:prepare',
  nativeSpeechCancel: 'native-speech:cancel',
  settingsSet: 'settings:set',
  settingsChooseFolder: 'settings:choose-folder',
  notesHistoryList: 'notes-history:list',
  notesHistoryCompare: 'notes-history:compare',
  notesHistoryRestore: 'notes-history:restore',
  /** Reveal a storage location in Finder. Arg is a StorageLocationKey
   *  ('library'|'models'|'logs'|'hfCache'); main resolves the path via
   *  storageLocations(), mkdir -p's it, and shell.showItemInFolder()s it. */
  settingsRevealStorage: 'settings:reveal-storage',
  modelsList: 'models:list',
  meetingDetectedEvent: 'meeting-detector:detected',
  meetingDetectorDismiss: 'meeting-detector:dismiss',
  onboardingOpenExternal: 'onboarding:open-external',
  searchQuery: 'search:query',
  weeklyGetStructured: 'weekly:get-structured',
  weeklyGetNarrative: 'weekly:get-narrative',
  weeklyExportMarkdown: 'weekly:export-markdown',
  llmDetectProviders: 'llm:detect-providers',
  /** Probe a custom LLM URL for /v1/models. Returns the loaded
   *  model ids, or an error string. Same Settings "Test" button. */
  llmProbe: 'llm:probe',
  /** Fire one cheap canary extraction prompt at a model through the real
   *  chat path and report whether it answered ('ok') or looped without
   *  output ('loops'). Lets Settings warn at model-selection time. */
  llmHealthCheckModel: 'llm:health-check-model',
  /** Drag-and-drop import: copies the given absolute file paths
   *  into audioWatchPath (the chokidar-watched folder), where the
   *  existing watcher picks them up as new pending meetings.
   *  Returns the number imported and any per-file errors. */
  meetingsImportDropped: 'meetings:import-dropped',
  /** Save a pre-rendered transcript export to disk. Renderer formats
   *  the content (so the active per-line/grouped view choice flows
   *  through), main does the dialog + file write so we don't ship
   *  raw fs access into the renderer. */
  transcriptExport: 'transcript:export',
  /** Pause the queue runner — current meeting finishes; nothing new
   *  starts until resume. Idempotent. */
  pipelinePause: 'pipeline:pause',
  pipelineCancel: 'pipeline:cancel',
  /** Resume the queue runner. Idempotent. */
  pipelineResume: 'pipeline:resume',
  /** Drop all queued (not-yet-started) meetings. Returns the IDs that
   *  were cleared so the renderer can flip their status back to
   *  'pending' for the user. */
  pipelineClear: 'pipeline:clear',
  /** Snapshot of paused / currentId / queueLength. Renderer polls this
   *  alongside its meetings refresh. */
  pipelineStatus: 'pipeline:status',
  /** Push channel: main broadcasts a new PipelineStatus on every queue
   *  state change (enqueue, dequeue, pause, resume, clear). */
  pipelineStatusEvent: 'pipeline:status-change',
  meetingStageEvent: 'meeting:stage-change',
  /** Push channel: main broadcasts {id} when the library watcher inserts
   *  a brand-new meeting row (e.g. just after a recording stops and the
   *  .m4a goes stable on disk). Renderer uses it to refresh the Library
   *  immediately instead of waiting for the next 3s poll tick — which
   *  doesn't fire when hasMotion is false, leaving the list visibly
   *  stale until a remount. */
  meetingsAddedEvent: 'meetings:added',
  appGetVersion: 'app:get-version',
  /** Read the tail of the app log as parsed JSON-lines entries for the
   *  in-app Diagnostics view. Bounded read — never loads the whole file. */
  logsTail: 'logs:tail',
  /** Reveal the app log file in Finder. */
  logsReveal: 'logs:reveal',
  /** Renderer → main: a caught render/window error for the app log (#251).
   *  Validated, truncated and rate-limited in main. */
  logsRendererError: 'logs:renderer-error',
  /** Summary templates (#254): built-in list plus each group's default. */
  summaryTemplatesList: 'summary-templates:list',
  /** A meeting's own template, its group's default and the effective one. */
  summaryTemplatesForMeeting: 'summary-templates:for-meeting',
  summaryTemplatesSetMeeting: 'summary-templates:set-meeting',
  summaryTemplatesSetGroup: 'summary-templates:set-group',
  /** Begin the Google OAuth sign-in flow (opens the system browser). Resolves
   *  with the connected account email. */
  googleAuthStart: 'google:auth-start',
  /** Connect Google Calendar: the same sign-in, asking only for read-only
   *  calendar access (plus identity). Resolves with `{ email,
   *  calendarGranted }`; the user may untick calendar on Google's screen. */
  googleCalendarConnect: 'google:calendar-connect',
  /** { email, hasCredentials, signedIn, tasksGranted, docsGranted,
   *  calendarGranted } snapshot for the Settings card. */
  googleAuthStatus: 'google:auth-status',
  /** Disconnect the Google account (clears stored tokens). */
  googleSignOut: 'google:sign-out',
  /** Fire a synthetic meeting.completed payload at the configured
   *  webhook URL. Used by the Settings "Send test payload" button so
   *  the user can verify their endpoint before a real meeting runs.
   *  Returns the delivery result so the UI can display status. (#79) */
  webhookTestSend: 'webhook:test-send',
} as const;
