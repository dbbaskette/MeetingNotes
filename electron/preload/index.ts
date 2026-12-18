import type { RecordingDisposition, RecordingStopResult } from '../shared/recording-stop.js';
import type { SubscriptionAvailability, SubscriptionProvider } from '../shared/subscription-summary.js';
import type { DraftKind } from '../shared/meeting-insights.js';
import type {Snapshot} from '../shared/briefing.js';
import type {MemoryTask} from '../shared/memory.js';
import type {Journal, JournalEdit, Reading, PrivateMatch} from '../shared/journal.js';
// Kept as one file on purpose (#256): the preload is compiled as an
// isolated CommonJS bundle that cannot import sibling runtime modules, and
// it holds a hand-copied IPC channel list that contracts-parity.test.ts
// checks against electron/main/ipc/contracts.ts.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ExportReview, ExportResult, TaskDestination, TaskOutcome } from '../shared/export.js';
import type { ActionReview } from '../shared/action-review.js';
import type { ActionFilter, ActionPage, GroupBrief } from '../shared/productivity.js';
import type { SpeechWork } from '../shared/processing-progress.js';
import type { NativeSpeechStatus } from '../shared/native-speech.js';
import type { SearchRequest, SearchResponse } from '../shared/search';
import type { AskResult, AskScope } from '../shared/ask';
import type {BackupPreview,BackupStatus} from '../shared/backup';
import type { NotesVersion, NotesComparison } from '../shared/notes-history';
import type { ObsidianOptions, ObsidianPreview, ObsidianStatus, ObsidianComparison } from '../shared/obsidian.js';
import type { TermScope, TermInput, TermRule, TermPreviewInput, TermCommitInput, TermReview } from '../shared/terminology.js';
import type { SplitContext, SplitHint, SplitPreview, SplitResult } from '../shared/split-suggestions.js';

interface RecoveryItem {
  id: string; targetLabel: string; startedAt: string; outputPath: string;
  status: string; reason: 'not-indexed' | 'microphone-only' | 'system-only' | 'unreadable';
  durationS: number | null; sizeBytes: number; canRecover: boolean; canTrim: boolean;
  files: { name: string; role: 'combined' | 'microphone' | 'app'; sizeBytes: number }[];
}
let recoveryRequest = 0;
type SilencePrompt = { sessionId: string; silentForMs: number; autoStopAtMs: number };
type SilenceCleared = { sessionId: string; reason: 'audio-resumed' | 'continued' | 'stopped' | 'auto-stopped' };
type CalendarCheckEvent = { seriesId?:string; title: string; start: string; end: string; attendees: string[] };
type CalendarCheckResult =
  | { ok: true; source: 'mac' | 'google'; now: CalendarCheckEvent | null; next: CalendarCheckEvent | null; upcoming?: CalendarCheckEvent[] }
  | { ok: false; source: 'mac' | 'google'; state: string; reason: string };
type BoundaryPrompt = { sessionId: string; kind: 'calendar' | 'reminder'; nextTitle: string | null; autoActionAtMs: number | null };
type BoundaryCleared = { sessionId: string; reason: 'split' | 'kept' | 'stopped' | 'recording-ended' | 'superseded' };

// Keep these structural types local: importing main contracts makes the CJS
// compiler emit main-process modules again.
type MeetingListFilter = 'all' | 'pending' | 'processing' | 'done' | 'failed';
/** listIds only: `unnamedVoices` = finished meetings with voices to name (#252). */
type MeetingIdsFilter = MeetingListFilter | 'unnamedVoices';
type MeetingListQuery = {
  filter: MeetingListFilter;
  sort: 'newest' | 'oldest' | 'longest' | 'title';
  cursor?: string;
  pageSize?: number;
  groupId?: string | null;
};
type MeetingSummary = {
  createdAt?: string;
  id: string; slug: string; title: string; startedAt: string | null; durationS: number | null;
  groupId: string | null; groupName: string | null;
  pipelineStage: string; stageStartedAt: string | null; status: string; errorMessage: string | null;
  reviewed?: boolean; unidentifiedCount: number; actionItemsCount: number; stageEtaMs: number | null;
  stageEtaRough: boolean; skipSpeakerId: boolean;
  speakers: { localLabel: string; rosterId: string | null; displayName: string | null; confidence: number | null;
    assignmentSource?: 'automatic' | 'manual' | null }[];
};
type MeetingSummaryPage = {
  items: MeetingSummary[]; nextCursor: string | null; total: number;
  counts: { all: number; pending: number; processing: number; done: number; failed: number };
};

// Inlined to keep the preload (CJS) and main (ESM) builds independent — sharing
// a compiled module across both modes causes the file in dist/ to flip between
// formats depending on tsc invocation order. The constants here MUST match
// electron/main/ipc/contracts.ts; a unit test enforces parity.
const IPC_CHANNELS = {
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
  meetingsGetStatus: 'meetings:get-status',
  meetingsRename: 'meetings:rename',
  meetingsDelete: 'meetings:delete',
  meetingsUndoDelete: 'meetings:undo-delete',
  trashList: 'trash:list',
  meetingsRerun: 'meetings:rerun',
  meetingsSplitSuggestions: 'meetings:split-suggestions',
  meetingsSplitHint: 'meetings:split-hint',
  meetingsSplitContext: 'meetings:split-context',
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
  recordingContinueSilence: 'recording:continue-silence',
  recordingSilenceState: 'recording:silence-state',
  recordingBoundaryState: 'recording:boundary-state',
  recordingBoundaryRespond: 'recording:boundary-respond',
  setupHealth: 'setup:health',
  recordingLevelEvent: 'recording:level',
  recordingStateEvent: 'recording:state-change',
  recordingSilencePromptEvent: 'recording:silence-prompt',
  recordingSilenceClearedEvent: 'recording:silence-cleared',
  recordingBoundaryPromptEvent: 'recording:boundary-prompt',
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
  calendarStatus: 'calendar:status',
  calendarCheck: 'calendar:check',
  speakersList: 'speakers:list',
  speakersRename: 'speakers:rename',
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
  llmProbe: 'llm:probe',
  llmHealthCheckModel: 'llm:health-check-model',
  meetingsImportDropped: 'meetings:import-dropped',
  transcriptExport: 'transcript:export',
  pipelinePause: 'pipeline:pause',
  pipelineCancel: 'pipeline:cancel',
  pipelineResume: 'pipeline:resume',
  pipelineClear: 'pipeline:clear',
  pipelineStatus: 'pipeline:status',
  pipelineStatusEvent: 'pipeline:status-change',
  meetingStageEvent: 'meeting:stage-change',
  meetingsAddedEvent: 'meetings:added',
  appGetVersion: 'app:get-version',
  logsTail: 'logs:tail',
  logsReveal: 'logs:reveal',
  logsRendererError: 'logs:renderer-error',
  summaryTemplatesList: 'summary-templates:list',
  summaryTemplatesForMeeting: 'summary-templates:for-meeting',
  summaryTemplatesSetMeeting: 'summary-templates:set-meeting',
  summaryTemplatesSetGroup: 'summary-templates:set-group',
  googleAuthStart: 'google:auth-start',
  googleCalendarConnect: 'google:calendar-connect',
  googleAuthStatus: 'google:auth-status',
  googleSignOut: 'google:sign-out',
  webhookTestSend: 'webhook:test-send',
} as const;

const api = {
  obsidian: {
    status: (): Promise<ObsidianStatus> => ipcRenderer.invoke(IPC_CHANNELS.obsidianStatus),
    choose: (): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.obsidianChoose),
    preview: (options: ObsidianOptions): Promise<ObsidianPreview> => ipcRenderer.invoke(IPC_CHANNELS.obsidianPreview, options),
    enable: (token: string): Promise<ObsidianStatus> => ipcRenderer.invoke(IPC_CHANNELS.obsidianEnable, token),
    disable: (): Promise<ObsidianStatus> => ipcRenderer.invoke(IPC_CHANNELS.obsidianDisable),
    retry: (recheckAll = false): Promise<ObsidianStatus> => ipcRenderer.invoke(IPC_CHANNELS.obsidianRetry, recheckAll),
    open: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.obsidianOpen),
    compare: (id: string): Promise<ObsidianComparison> => ipcRenderer.invoke(IPC_CHANNELS.obsidianCompare, id),
    replace: (id: string, revision: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.obsidianReplace, id, revision),
    repair: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.obsidianRepair),
    exportComparison: (id: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.obsidianExportComparison, id),
  },
  journal: {
    read:(id:string)=>ipcRenderer.invoke(IPC_CHANNELS.journalRead,id) as Promise<Journal>,
    change:(id:string,edit:JournalEdit)=>ipcRenderer.invoke(IPC_CHANNELS.journalEdit,id,edit) as Promise<Journal|null>,
    wave:(id:string)=>ipcRenderer.invoke(IPC_CHANNELS.journalWave,id) as Promise<number[]>,
    seriesBrief: (series: string, before: string) => ipcRenderer.invoke(IPC_CHANNELS.journalSeriesBrief, series, before) as Promise<GroupBrief>,
    series:(series:string)=>ipcRenderer.invoke(IPC_CHANNELS.journalSeries,series) as Promise<string|null>,
    compare:(ids:string[])=>ipcRenderer.invoke(IPC_CHANNELS.journalCompare,ids) as Promise<Snapshot[]>,
    saveBrief:(text:string)=>ipcRenderer.invoke(IPC_CHANNELS.journalSaveBrief,text) as Promise<boolean>,
    memory:(group:string)=>ipcRenderer.invoke(IPC_CHANNELS.journalMemory,group) as Promise<MemoryTask[]>,
    continueTask:(group:string,previous:string,current:string,undo:boolean)=>ipcRenderer.invoke(IPC_CHANNELS.journalContinue,group,previous,current,undo) as Promise<void>,
    pending:(group:string|null,speaker:string|null=null)=>ipcRenderer.invoke(IPC_CHANNELS.journalPending,group,speaker) as Promise<Pick<Reading,'id'|'title'|'startedAt'>[]>,
    recent:(groupId:string|null,offset=0,speakerId:string|null=null)=>ipcRenderer.invoke(IPC_CHANNELS.journalRecent,groupId,offset,speakerId) as Promise<Reading[]>,
    personal:(query:string)=>ipcRenderer.invoke(IPC_CHANNELS.journalPrivate,query) as Promise<PrivateMatch[]>,
  },
  terminology: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.terminologyList) as Promise<TermRule[]>,
    save: (input: TermInput, id?: string) => ipcRenderer.invoke(IPC_CHANNELS.terminologySave, input, id) as Promise<TermRule>,
    delete: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.terminologyDelete, id) as Promise<void>,
    offers: (enabled?: boolean) => ipcRenderer.invoke(IPC_CHANNELS.terminologyOffers, enabled) as Promise<boolean>,
    preview: (input: TermPreviewInput) => ipcRenderer.invoke(IPC_CHANNELS.terminologyPreview, input) as Promise<TermReview>,
    commit: (input: TermCommitInput) => ipcRenderer.invoke(IPC_CHANNELS.terminologyCommit, input) as Promise<TermReview>,
    undo: (input: {meetingId: string; artifact: TermScope; historyId: string; revision: string}) => ipcRenderer.invoke(IPC_CHANNELS.terminologyUndo, input) as Promise<TermReview>,
  },
  meetings: {
    /** Live keyset page; restart after changing filters/sorts or refreshing. */
    listPage: (query: MeetingListQuery) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsListPage, query) as Promise<MeetingSummaryPage>,
    /** At most 1,000 input IDs; first occurrence wins, missing/deleted IDs omitted. */
    /** At most 1,000 input IDs; first occurrence wins, missing/deleted IDs omitted.
     *  Pass `{ shell: true }` for Needs Attention — skips speaker/action joins. */
    getMany: (ids: string[], opts?: { shell?: boolean }) =>
      opts?.shell
        ? ipcRenderer.invoke(IPC_CHANNELS.meetingsGetMany, ids, opts) as Promise<MeetingSummary[]>
        : ipcRenderer.invoke(IPC_CHANNELS.meetingsGetMany, ids) as Promise<MeetingSummary[]>,
    listIds: (filter: MeetingIdsFilter, groupId?: string | null) =>
      (groupId === undefined
        ? ipcRenderer.invoke(IPC_CHANNELS.meetingsListIds, filter)
        : ipcRenderer.invoke(IPC_CHANNELS.meetingsListIds, filter, groupId)) as Promise<string[]>,
    get: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.meetingsGet, id),
    getTranscript: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsGetTranscript, id) as Promise<{
        transcriptMd: string | null;
        rawTranscriptText: string | null;
      } | null>,
    getSpeakerReview: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsGetSpeakerReview, id) as Promise<{
        speakers: {
          localLabel: string;
          rosterId: string | null;
          displayName: string | null;
          confidence: number | null;
          assignmentSource?: 'automatic' | 'manual' | null;
          state: 'unknown' | 'probable' | 'confirmed' | 'automatic';
          needsReview: boolean;
          segmentCount: number;
          durationS: number;
          lineCount: number;
        }[];
      } | null>,
    /** Light status snapshot for processing polls — DB fields + eta only,
     *  no transcript/summary file reads. The detail view polls this every
     *  2s while processing and only re-fetches the full `get` payload when
     *  stage/status/error actually changed. */
    getStatus: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsGetStatus, id) as Promise<{
        id: string;
        title: string;
        pipelineStage: string;
        status: string;
        errorMessage: string | null;
        stageStartedAt: string | null;
        stageEtaMs: number | null;
        stageEtaRough: boolean;
        skipSpeakerId: boolean;
        unidentifiedCount: number;
        actionItemsCount: number;
      } | null>,
    rename: (id: string, title: string) => ipcRenderer.invoke(IPC_CHANNELS.meetingsRename, id, title),
    /** Soft delete: moves audio files + meeting folder to the trash and
     *  stamps `deleted_at` on the DB row. The row is hidden from listings
     *  but recoverable via `undoDelete` (undo toast or the Library's
     *  "Recently deleted" section) for 30 days. After the retention
     *  window, a periodic purge job in the main process hard-deletes the
     *  files and the row. Returns true only for a new soft deletion; false
     *  means the row was already deleted/missing and must not enter Undo. */
    delete: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.meetingsDelete, id) as Promise<boolean>,
    /** Restore a soft-deleted meeting. Returns true if the files were
     *  moved back and the row's deleted_at cleared; false if the
     *  retention window already expired. A meeting that "Split recording…"
     *  trashed returns `{ restored: true, splitInto }` instead: the two
     *  meetings made from it stay in the Library. */
    undoDelete: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsUndoDelete, id) as Promise<boolean | { restored: true; splitInto: string[] }>,
    rerun: (id: string, fromStage: string) => ipcRenderer.invoke(IPC_CHANNELS.meetingsRerun, id, fromStage),
    /** Split recording…: suggested points (never applied on their own), the
     *  "may hold two meetings" flag and transcript lines around each point. */
    /** Cheap check for the meeting-page banner: looksLikeTwo and the best
     *  point only, cached in main until diarization.json changes. */
    splitHint: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsSplitHint, id) as Promise<SplitHint>,
    splitSuggestions: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsSplitSuggestions, id) as Promise<SplitPreview>,
    /** Transcript lines within ±90 s of `atS` seconds, split at that time. */
    splitContext: (id: string, atS: number) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsSplitContext, id, atS) as Promise<SplitContext>,
    /** Cut the recording (and its stems) at `atS` into two new meetings that
     *  are processed from the start; the original moves to Trash (30 days). */
    split: (id: string, atS: number) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsSplit, id, atS) as Promise<SplitResult>,
    subscriptionStatus: (): Promise<SubscriptionAvailability> =>
      ipcRenderer.invoke(IPC_CHANNELS.subscriptionStatus),
    summarizeWith: (id: string, provider: SubscriptionProvider, confirmed: true): Promise<void> =>
      ipcRenderer.invoke(IPC_CHANNELS.subscriptionSummarize, id, { provider, confirmed }),
    start: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.meetingsStart, id),
    /** Pending-only snapshot operation. At most 1,000 raw IDs per batch;
     * missing, deleted, non-pending, and failed items remain retryable. */
    startManyDetailed: (ids: string[]) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsStartManyDetailed, ids) as Promise<{ startedIds: string[]; failedIds: string[] }>,
    // Toggles the per-meeting speaker-ID gate. When `skip` is true and the
    // meeting is currently parked at `awaiting_speaker_id`, the main process
    // also re-enqueues it so the pipeline sails past the gate immediately.
    setSkipSpeakerId: (id: string, skip: boolean) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsSetSkipSpeakerId, id, skip),
    // Manual "I'm done identifying speakers — continue." Only valid when the
    // meeting is at `awaiting_speaker_id`; otherwise no-ops.
    continueFromSpeakerId: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsContinueFromSpeakerId, id),
    // Overwrite summary.md on disk with user-edited markdown. The renderer
    // owns the editing UX; the main process just writes bytes. Returns the
    // saved markdown so the caller can confirm round-trip without needing
    // an extra meetings.get fetch.
    savePersonalNotes: (id: string, expected: string, text: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsSavePersonalNotes, id, expected, text) as Promise<{ saved: boolean; text: string }>,
    saveDraft:(id:string,kind:DraftKind,draft:{baseline:string;body:string}|null)=>ipcRenderer.invoke(IPC_CHANNELS.meetingsSaveDraft,id,kind,draft) as Promise<number>,
    saveSummary: (id: string, markdown: string, expected:string) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsSaveSummary, id, markdown,expected) as Promise<{saved:boolean;text:string}>,
    /** Import audio files dropped into the window. Copies them into
     *  audioWatchPath; the chokidar watcher picks them up as new
     *  pending meetings. Returns counts so the renderer can toast
     *  "Imported 3 of 5 (2 unsupported)." */
    /** Absolute path of a file dropped onto the window. `File.path` no
     *  longer exists in Electron; this is its replacement. Empty when the
     *  file has no path on disk. */
    pathForDroppedFile: (file: File): string => webUtils.getPathForFile(file),
    importDropped: (paths: string[]) =>
      ipcRenderer.invoke(IPC_CHANNELS.meetingsImportDropped, paths) as Promise<{
        imported: number;
        skipped: { path: string; reason: string }[];
      }>,
    /** Save a pre-rendered transcript export. The renderer formats the
     *  content (per-line vs grouped) then hands the string off; main
     *  shows the native save dialog and writes the file. Returns the
     *  chosen path or null if the user cancelled. */
    exportTranscript: (input: {
      content: string;
      defaultName: string;
      format: 'md' | 'txt';
    }) => ipcRenderer.invoke(IPC_CHANNELS.transcriptExport, input) as Promise<{
      path: string | null;
    }>,
    /** Push channel: main fires {id} as soon as the library watcher
     *  catalogs a freshly arrived recording (i.e. just after Stop, once
     *  the .m4a goes stable on disk). Renderer uses it to refresh the
     *  Library immediately so the new row appears without needing a
     *  remount or the next 3s poll tick. */
    onAdded: (cb: (e: { id: string }) => void) => {
      const wrapped = (_e: unknown, payload: { id: string }): void => cb(payload);
      ipcRenderer.on(IPC_CHANNELS.meetingsAddedEvent, wrapped);
      return () => ipcRenderer.off(IPC_CHANNELS.meetingsAddedEvent, wrapped);
    },
  },
  groups: {
    pin: (id: string, pinned: boolean) => ipcRenderer.invoke(IPC_CHANNELS.groupsPin, id, pinned) as Promise<void>,
    brief: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.groupsBrief, id) as Promise<GroupBrief>,
    list: () => ipcRenderer.invoke(IPC_CHANNELS.groupsList) as Promise<{
      groups: { id: string; name: string; count: number; createdAt: string; updatedAt: string; pinned?: boolean; statusCounts?: {pending:number;processing:number;failed:number} }[];
      allCount: number; ungroupedCount: number; ungroupedStatus?: {pending:number;processing:number;failed:number};
    }>,
    create: (name: string) => ipcRenderer.invoke(IPC_CHANNELS.groupsCreate, name) as Promise<{
      id: string; name: string; count: number; createdAt: string; updatedAt: string;
    }>,
    rename: (id: string, name: string) => ipcRenderer.invoke(IPC_CHANNELS.groupsRename, id, name) as Promise<void>,
    delete: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.groupsDelete, id) as Promise<boolean>,
    assign: (ids: string[], groupId: string | null, expectedGroupId?: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.groupsAssign, { ids, groupId, expectedGroupId }) as Promise<{
        moved: { id: string; previousGroupId: string | null; revision?: number }[]; failedIds: string[];
      }>,
    undo: (items: { id: string; previousGroupId: string | null; revision: number }[]) =>
      ipcRenderer.invoke(IPC_CHANNELS.groupsUndo, items) as Promise<{ moved: { id: string; previousGroupId: string | null; revision?: number }[]; failedIds: string[] }>,
  },
  trash: {
    /** Soft-deleted meetings still inside the retention window, newest
     *  first. The main process purges expired entries before answering,
     *  so every returned entry is restorable via meetings.undoDelete. */
    list: () =>
      ipcRenderer.invoke(IPC_CHANNELS.trashList) as Promise<{
        id: string;
        title: string;
        deletedAt: string;
      }[]>,
  },
  recording: {
    meeting: (sessionId:string)=>ipcRenderer.invoke(IPC_CHANNELS.recordingMeeting,sessionId) as Promise<{id:string;title:string}|null>,
    active: () => ipcRenderer.invoke(IPC_CHANNELS.recordingActive) as Promise<{
      sessionId: string; state: string; label: string; startedAt: string;
      startInput: { targetPid: number | 'system'; targetLabel: string; mic: boolean; title?: string; groupId?: string | null };
      disposable: boolean; outputPath: string;
    }[]>,
    test: (input: { targetPid: number | 'system'; targetLabel: string; mic: boolean }) => ipcRenderer.invoke(IPC_CHANNELS.recordingTest, input) as Promise<{
      durationS: number | null; streams: Record<string, { peakDb: number | null; playable: boolean }>; message: string;
    }>,
    listSources: () => ipcRenderer.invoke(IPC_CHANNELS.recordingListSources),
    start: (input: { targetPid: number | 'system'; targetLabel: string; mic: boolean; title?: string; groupId?: string | null }) =>
      ipcRenderer.invoke(IPC_CHANNELS.recordingStart, input),
    stop: (sessionId: string, disposition?: RecordingDisposition): Promise<RecordingStopResult | undefined> =>
      disposition === undefined ? ipcRenderer.invoke(IPC_CHANNELS.recordingStop, sessionId)
        : ipcRenderer.invoke(IPC_CHANNELS.recordingStop, sessionId, disposition),
    state: (sessionId: string) => ipcRenderer.invoke(IPC_CHANNELS.recordingState, sessionId),
    onLevel: (cb: (e: { sessionId: string; source: 'mic' | 'system' | 'mixed'; peakDb: number }) => void) => {
      const wrapped = (_e: unknown, payload: { sessionId: string; source: 'mic' | 'system' | 'mixed'; peakDb: number }): void => cb(payload);
      ipcRenderer.on(IPC_CHANNELS.recordingLevelEvent, wrapped);
      return () => ipcRenderer.off(IPC_CHANNELS.recordingLevelEvent, wrapped);
    },
    onStateChange: (cb: (e: { sessionId: string; state: string; reason?: string }) => void) => {
      const wrapped = (_e: unknown, payload: { sessionId: string; state: string; reason?: string }): void => cb(payload);
      ipcRenderer.on(IPC_CHANNELS.recordingStateEvent, wrapped);
      return () => ipcRenderer.off(IPC_CHANNELS.recordingStateEvent, wrapped);
    },
    /** Answer the silence prompt with Continue: recording carries on and the
     *  next prompt waits longer. Harmless when no prompt is pending. */
    continueSilence: (sessionId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.recordingContinueSilence, sessionId) as Promise<void>,
    /** The silence prompt that is waiting for an answer, or null. Call on
     *  mount: a window opened mid-countdown missed the push event. */
    silenceState: () => ipcRenderer.invoke(IPC_CHANNELS.recordingSilenceState) as Promise<SilencePrompt | null>,
    /** Every audio source has gone silent. Recording continues until
     *  `autoStopAtMs` (epoch ms) unless the user continues or stops. */
    onSilencePrompt: (cb: (e: SilencePrompt) => void) => {
      const wrapped = (_e: unknown, payload: SilencePrompt): void => cb(payload);
      ipcRenderer.on(IPC_CHANNELS.recordingSilencePromptEvent, wrapped);
      return () => ipcRenderer.off(IPC_CHANNELS.recordingSilencePromptEvent, wrapped);
    },
    /** The silence prompt ended, and why. After 'auto-stopped' the recording
     *  is stopping; its `idle` state change carries the reason text. */
    onSilenceCleared: (cb: (e: SilenceCleared) => void) => {
      const wrapped = (_e: unknown, payload: SilenceCleared): void => cb(payload);
      ipcRenderer.on(IPC_CHANNELS.recordingSilenceClearedEvent, wrapped);
      return () => ipcRenderer.off(IPC_CHANNELS.recordingSilenceClearedEvent, wrapped);
    },
    /** The next-meeting prompt that is waiting for an answer, or null. Call
     *  on mount: a window opened mid-prompt missed the push event. */
    boundaryState: () => ipcRenderer.invoke(IPC_CHANNELS.recordingBoundaryState) as Promise<BoundaryPrompt | null>,
    /** Answer the next-meeting prompt: 'split' starts a new recording (the
     *  current one is saved first), 'keep' keeps one recording, 'stop'
     *  stops. Harmless when no prompt is pending. */
    respondToBoundary: (sessionId: string, action: 'split' | 'keep' | 'stop') =>
      ipcRenderer.invoke(IPC_CHANNELS.recordingBoundaryRespond, sessionId, action) as Promise<void>,
    /** The recording may have moved on to another meeting. */
    onBoundaryPrompt: (cb: (e: BoundaryPrompt) => void) => {
      const wrapped = (_e: unknown, payload: BoundaryPrompt): void => cb(payload);
      ipcRenderer.on(IPC_CHANNELS.recordingBoundaryPromptEvent, wrapped);
      return () => ipcRenderer.off(IPC_CHANNELS.recordingBoundaryPromptEvent, wrapped);
    },
    /** The next-meeting prompt ended, and why. */
    onBoundaryCleared: (cb: (e: BoundaryCleared) => void) => {
      const wrapped = (_e: unknown, payload: BoundaryCleared): void => cb(payload);
      ipcRenderer.on(IPC_CHANNELS.recordingBoundaryClearedEvent, wrapped);
      return () => ipcRenderer.off(IPC_CHANNELS.recordingBoundaryClearedEvent, wrapped);
    },
  },
  recovery: {
    list: async (onProgress?: (items: RecoveryItem[]) => void): Promise<RecoveryItem[]> => {
      const requestId = String(++recoveryRequest);
      const items: RecoveryItem[] = [];
      const listener = (_event: unknown, update: { requestId: string; item: RecoveryItem; index: number }): void => {
        if (update.requestId !== requestId) return;
        items[update.index] = update.item;
        onProgress?.(items.filter(Boolean));
      };
      if (onProgress) ipcRenderer.on(IPC_CHANNELS.recoveryItem, listener);
      try {
        return await ipcRenderer.invoke(IPC_CHANNELS.recoveryList, onProgress ? requestId : undefined);
      } finally {
        if (onProgress) ipcRenderer.off(IPC_CHANNELS.recoveryItem, listener);
      }
    },
    recover: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.recoveryRecover, id) as Promise<{ meetingId: string }>,
    trim: (id: string, endSeconds: number, startSeconds = 0) =>
      ipcRenderer.invoke(IPC_CHANNELS.recoveryTrim, { id, endSeconds, startSeconds }) as Promise<{ meetingId: string }>,
    preview: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.recoveryPreview, id) as Promise<{ url: string; durationS: number }>,
    reveal: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.recoveryReveal, id) as Promise<void>,
    dismiss: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.recoveryDismiss, id) as Promise<void>,
    /** Move the recording's files to the macOS Trash and drop it from the list. */
    discard: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.recoveryDiscard, id) as Promise<{ trashed: number }>,
  },
  speakers: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.speakersList),
    review: (meetingId: string) => ipcRenderer.invoke(IPC_CHANNELS.speakersReview, meetingId) as Promise<{ label: string; reason?: string; suggestions: { id: string; displayName: string; confidence: number; scoreKind?: 'similarity' }[];
      /** Attendee names from the calendar invite (#253): suggestions only, never assigned automatically. */
      calendarSuggestions?: { displayName: string; rosterId: string | null }[] }[]>,
    profiles: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.speakersProfiles, id) as Promise<{ space: string; confirmedAt?: string; source?: string; canUndo: boolean }[]>,
    undoProfile: (id: string, space: string) => ipcRenderer.invoke(IPC_CHANNELS.speakersUndoProfile, id, space) as Promise<void>,
    rename: (id: string, name: string) => ipcRenderer.invoke(IPC_CHANNELS.speakersRename, id, name),
    /** Merge the source roster speaker into the target. Meeting links and
     *  action items move to the target, the source is deleted, and every
     *  affected meeting's transcript is rewritten with the surviving name. */
    merge: (sourceId: string, targetId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.speakersMerge, sourceId, targetId) as Promise<{
        affectedMeetingIds: string[];
      }>,
    // Returns the sample clip for a diarized speaker as a data URI so the
    // renderer can play it with <audio src={dataUri}> without any custom
    // protocol / webSecurity juggling.
    sample: (meetingId: string, localLabel: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.speakersSample, meetingId, localLabel) as Promise<{
        dataUri: string;
        startS: number;
        endS: number;
      } | null>,
    // Unified assign endpoint — covers "link to an existing roster entry",
    // "create a new roster entry from this voice", and "update the display
    // name of the linked roster entry" in a single call.
    assign: (input: {
      meetingId: string;
      localLabel: string;
      mode: 'existing' | 'new';
      rosterId?: string;
      displayName?: string;
    }) => ipcRenderer.invoke(IPC_CHANNELS.speakersAssign, input) as Promise<string>,
    assignBulk: (input: { meetingId: string; localLabels: string[]; rosterId: string }) =>
      ipcRenderer.invoke(IPC_CHANNELS.speakersAssignBulk, input) as Promise<{ assigned: number; impactedLines: number }>,
    unlink: (meetingId: string, localLabel: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.speakersUnlink, meetingId, localLabel),
  },
  actionItems: {
    list: (filter: ActionFilter) => ipcRenderer.invoke(IPC_CHANNELS.actionsList, filter) as Promise<ActionPage>,
    setStatus: (id: string, status: string) => ipcRenderer.invoke(IPC_CHANNELS.actionItemsSetStatus, id, status),
    /** Inline-edit a single field of an existing item (#44). Pass undefined
     *  for fields you want to leave unchanged, null to clear. */
    update: (id: string, patch: { ownerSpeakerId?: string; reminderDate?: string | null; text?: string; ownerName?: string | null; dueDate?: string | null }) =>
      ipcRenderer.invoke(IPC_CHANNELS.actionItemsUpdate, id, patch) as Promise<void>,
    undoDelete: (token:string) => ipcRenderer.invoke(IPC_CHANNELS.actionItemsUndoDelete,token) as Promise<boolean>,
    /** Delete with a short-lived identity-preserving Undo token. */
    delete: (id: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.actionItemsDelete, id) as Promise<string|null>,
    /** Create a single action item for the "Add item" button. */
    create: (meetingId: string, patch: { ownerSpeakerId?: string; text: string; ownerName?: string | null; dueDate?: string | null }) =>
      ipcRenderer.invoke(IPC_CHANNELS.actionItemsCreate, meetingId, patch) as Promise<void>,
    reextract: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.actionItemsReextract,id) as Promise<ActionReview>,
    applyReview: (id:string, token:string, choices:number[]) => ipcRenderer.invoke(IPC_CHANNELS.actionItemsApplyReview,id,token,choices) as Promise<void>,
  },
  export: {
    // `itemIds` is optional — omitting it falls back to exporting every
    // open action item (the pre-modal behavior), so old callers still work.
    run: (exporter: string, meetingId: string, itemIds?: string[], outputPath?: string, review?: ExportReview) =>
      ipcRenderer.invoke(IPC_CHANNELS.exportRun, { exporter, meetingId, itemIds, outputPath, review }) as Promise<ExportResult>,
    taskDeliveryHistory: (meetingId: string, exporter: TaskDestination) =>
      ipcRenderer.invoke(IPC_CHANNELS.taskDeliveryHistory, meetingId, exporter) as Promise<TaskOutcome[]>,
  },
  dialog: {
    // Prompts the user with a native "Save As…" sheet. Returns the chosen
    // absolute path, or null if the user cancelled.
    save: (opts: { defaultPath?: string; filters?: { name: string; extensions: string[] }[] }) =>
      ipcRenderer.invoke(IPC_CHANNELS.dialogSave, opts) as Promise<string | null>,
  },
  settings: {
    chooseFolder: (): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.settingsChooseFolder),
    getAll: () => ipcRenderer.invoke(IPC_CHANNELS.settingsGet),
    set: (key: string, value: unknown) => ipcRenderer.invoke(IPC_CHANNELS.settingsSet, key, value),
    /** Reveal a storage location in Finder. `key` is one of
     *  'library' | 'models' | 'logs' | 'hfCache'; main creates the folder if
     *  missing and shows it in Finder. */
    revealStorage: (key: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.settingsRevealStorage, key) as Promise<void>,
  },
  nativeSpeech: {
    status: (): Promise<NativeSpeechStatus> => ipcRenderer.invoke(IPC_CHANNELS.nativeSpeechStatus),
    prepare: (): Promise<NativeSpeechStatus> => ipcRenderer.invoke(IPC_CHANNELS.nativeSpeechPrepare),
    cancel: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.nativeSpeechCancel),
  },
  notesHistory: {
    list: (id: string): Promise<Omit<NotesVersion, 'summary' | 'items'>[]> => ipcRenderer.invoke(IPC_CHANNELS.notesHistoryList, id),
    compare: (id: string, version: string): Promise<NotesComparison> => ipcRenderer.invoke(IPC_CHANNELS.notesHistoryCompare, id, version),
    restore: (id: string, version: string, revision: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.notesHistoryRestore, id, version, revision),
  },
  models: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.modelsList),
  },
  meetingDetector: {
    // Push channel: main sends either a browser-tab or native-app payload
    // when a meeting is observed. Renderer switches on `source`.
    //  • browser-tab — frontmost browser tab matches a known meeting URL (#12)
    //  • native-app — Zoom/Teams/etc. started producing sustained audio (#78)
    onDetected: (cb: (m:
      | { source: 'browser-tab'; platform: string; url: string; title: string | null; browserPid: number; browserLabel: string }
      | { source: 'native-app'; appName: string; bundleId: string; pid: number }
    ) => void) => {
      const wrapped = (_e: unknown, payload: Parameters<typeof cb>[0]): void => cb(payload);
      ipcRenderer.on(IPC_CHANNELS.meetingDetectedEvent, wrapped);
      return () => ipcRenderer.off(IPC_CHANNELS.meetingDetectedEvent, wrapped);
    },
    /** Suppress a detection trigger. Pass `{ kind: 'browser-tab', url }` to
     *  silence a specific browser URL until the user navigates away and
     *  back, or `{ kind: 'native-app', bundleId }` to silence that app
     *  for 15 minutes. */
    dismiss: (input:
      | { kind: 'browser-tab'; url: string }
      | { kind: 'native-app'; bundleId: string }
    ) => ipcRenderer.invoke(IPC_CHANNELS.meetingDetectorDismiss, input),
  },
  onboarding: {
    openExternal: (url: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.onboardingOpenExternal, url) as Promise<void>,
  },
  search: {
    run: (q:string, limit:number, groupId:string|null|undefined, request:SearchRequest) =>
      ipcRenderer.invoke(IPC_CHANNELS.searchQuery,q,limit,groupId,request) as Promise<SearchResponse>,
    cancel: (clientId:string, requestId:number) => ipcRenderer.invoke(IPC_CHANNELS.searchCancel,{clientId,requestId}) as Promise<void>,
    /** Answer a question from meetings' notes and transcripts, with numbered
     *  sources: the whole library, the meetings `scope.facets` allow (the
     *  same filters as `run`), or the one meeting `scope.meetingId` names.
     *  Runs the summary model, so it can take a while; a new question or
     *  `cancelAsk` stops the one in flight. */
    ask: (question: string, scope?: AskScope) => ipcRenderer.invoke(IPC_CHANNELS.searchAsk, question, scope) as Promise<AskResult>,
    cancelAsk: () => ipcRenderer.invoke(IPC_CHANNELS.searchAskCancel) as Promise<void>,
  },
  weekly: {
    /** Fast path: structured data only (meetings + action items +
     *  range info). No LLM call — returns within tens of ms. Used
     *  by the WeeklyView to paint the page before the narrative
     *  finishes drafting. */
    getStructured: (year: number, week: number) =>
      ipcRenderer.invoke(IPC_CHANNELS.weeklyGetStructured, year, week) as Promise<unknown>,
    /** Slow path: returns the cached narrative if the input hash
     *  matches, otherwise triggers an LLM call (10–60 s typical).
     *  Pass force=true to bypass the cache (used by the Regenerate
     *  button). */
    getNarrative: (year: number, week: number, force = false) =>
      ipcRenderer.invoke(IPC_CHANNELS.weeklyGetNarrative, year, week, force) as Promise<unknown>,
    /** Save the rendered Markdown to disk via a Save dialog.
     *  Returns { path: null, markdown } when the user cancels;
     *  the markdown is still useful for clipboard fallbacks. */
    exportMarkdown: (year: number, week: number) =>
      ipcRenderer.invoke(IPC_CHANNELS.weeklyExportMarkdown, year, week) as Promise<{
        path: string | null;
        markdown: string;
      }>,
  },
  pipeline: {
    cancel: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.pipelineCancel, id) as Promise<void>,
    /** Snapshot of current queue state. Cheap; safe to call every
     *  few seconds alongside the library refresh. */
    status: () => ipcRenderer.invoke(IPC_CHANNELS.pipelineStatus) as Promise<{
      speechWork?: SpeechWork; cancelling?: boolean;
      paused: boolean;
      currentId: string | null;
      queueLength: number;
      queueIds: string[];
    }>,
    pause: () => ipcRenderer.invoke(IPC_CHANNELS.pipelinePause) as Promise<void>,
    resume: () => ipcRenderer.invoke(IPC_CHANNELS.pipelineResume) as Promise<void>,
    /** Drop everything that hasn't started yet. Returns the IDs that
     *  were cleared so the caller can flip their DB rows back to
     *  'pending' (the IPC handler does that for us). */
    clear: () => ipcRenderer.invoke(IPC_CHANNELS.pipelineClear) as Promise<{
      cleared: string[];
    }>,
    /** Subscribe to push notifications for queue state changes.
     *  Avoids polling — the LibraryView refreshes the moment a
     *  meeting moves from queue to current, finishes, etc. */
    onStatusChange: (cb: (s: {
      speechWork?: SpeechWork; cancelling?: boolean;
      paused: boolean;
      currentId: string | null;
      queueLength: number;
      queueIds: string[];
    }) => void) => {
      const wrapped = (_e: unknown, payload: {
        speechWork?: SpeechWork; cancelling?: boolean;
        paused: boolean;
        currentId: string | null;
        queueLength: number;
        queueIds: string[];
      }): void => cb(payload);
      ipcRenderer.on(IPC_CHANNELS.pipelineStatusEvent, wrapped);
      return () => { ipcRenderer.off(IPC_CHANNELS.pipelineStatusEvent, wrapped); };
    },
    onMeetingStageChange: (cb: (meetingId: string) => void) => {
      const wrapped = (_e: unknown, meetingId: string): void => cb(meetingId);
      ipcRenderer.on(IPC_CHANNELS.meetingStageEvent, wrapped);
      return () => { ipcRenderer.off(IPC_CHANNELS.meetingStageEvent, wrapped); };
    },
  },
  llm: {
    /** Probe whether `lms` and `ollama` CLIs are installed and
     *  whether their default ports already have something listening.
     *  Used by the Settings UI to dim unavailable provider options. */
    detectProviders: () =>
      ipcRenderer.invoke(IPC_CHANNELS.llmDetectProviders) as Promise<{
        lmStudio: { binary: boolean; running: boolean };
        ollama: { binary: boolean; running: boolean };
      }>,
    /** Probe a chat-completions endpoint. Returns ok with the loaded
     *  model ids, or err with a human-readable message. */
    probe: (url: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.llmProbe, url) as Promise<
        | { ok: true; models: string[] }
        | { ok: false; error: string; code?: string }
      >,
    /** Fire one cheap canary extraction prompt through the real LM Studio
     *  chat path and report whether the model answered normally or hit the
     *  "burned its whole token budget thinking" failure — lets a user learn
     *  this at model-selection time instead of on a real meeting. */
    healthCheckModel: (modelId: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.llmHealthCheckModel, modelId) as Promise<{
        verdict: 'ok' | 'loops';
        checkedAt: string;
      }>,
  },
  permissions: {
    setupHealth: () => ipcRenderer.invoke(IPC_CHANNELS.setupHealth) as Promise<{ label: string; state: string; detail: string; section: string }[]>,
    audio: () => ipcRenderer.invoke(IPC_CHANNELS.permissionsAudioGet) as Promise<{
      mic: 'granted' | 'denied' | 'not-determined' | 'unknown';
      audioCapture: 'granted' | 'denied' | 'not-determined' | 'unknown';
    }>,
    requestMic: () => ipcRenderer.invoke(IPC_CHANNELS.permissionsRequestMic) as Promise<boolean>,
    micStatus: () => ipcRenderer.invoke(IPC_CHANNELS.permissionsMicStatus) as Promise<'granted' | 'denied' | 'not-determined' | 'unknown'>,
    /** Calendar-aware recording (#253). Never shows a permission dialog:
     *  turning the setting on (settings.set) is what asks. */
    calendar: () => ipcRenderer.invoke(IPC_CHANNELS.calendarStatus) as Promise<{
      enabled: boolean;
      state: 'off' | 'unavailable' | 'notDetermined' | 'denied' | 'restricted' | 'fullAccess' | 'writeOnly' | 'googleNotConnected';
      /** Where events come from (the `calendarSource` setting). */
      source?: 'mac' | 'google';
      /** Google source only: the connection, read without any network request. */
      google?: { hasCredentials: boolean; signedIn: boolean; email: string | null; calendarGranted: boolean };
    }>,
    /** Reads the calendar once and says which event a recording started now
     *  would take, and the next one. Never shows a permission dialog. */
    calendarCheck: () => ipcRenderer.invoke(IPC_CHANNELS.calendarCheck) as Promise<CalendarCheckResult>,
  },
  app: {
    undoEdit: () => ipcRenderer.invoke(IPC_CHANNELS.appUndoEdit) as Promise<void>,
    getVersion: () => ipcRenderer.invoke(IPC_CHANNELS.appGetVersion) as Promise<string>,
  },
  backup: {
    preview:()=>ipcRenderer.invoke(IPC_CHANNELS.backupPreview) as Promise<BackupPreview|null>,
    run:(destination:string)=>ipcRenderer.invoke(IPC_CHANNELS.backupRun,destination) as Promise<BackupStatus>,
    status:()=>ipcRenderer.invoke(IPC_CHANNELS.backupStatus) as Promise<BackupStatus>,
  },
  google: {
    /** Start interactive sign-in (opens the system browser). Resolves with
     *  the connected account email. */
    authStart: () => ipcRenderer.invoke(IPC_CHANNELS.googleAuthStart) as Promise<{ email: string | null }>,
    /** Connect Google Calendar (read-only) for calendar-aware recording.
     *  Opens the system browser; earlier grants are kept. */
    calendarConnect: () => ipcRenderer.invoke(IPC_CHANNELS.googleCalendarConnect) as Promise<{ email: string | null; calendarGranted: boolean }>,
    /** Snapshot for the Settings card. The `*Granted` flags say which
     *  features the granted scopes allow (absent from older fakes). */
    authStatus: () => ipcRenderer.invoke(IPC_CHANNELS.googleAuthStatus) as Promise<{
      email: string | null; hasCredentials: boolean; signedIn: boolean;
      tasksGranted?: boolean; docsGranted?: boolean; calendarGranted?: boolean;
    }>,
    signOut: () => ipcRenderer.invoke(IPC_CHANNELS.googleSignOut) as Promise<void>,
  },
  summaryTemplates: {
    /** Built-in templates and each group's default template id. */
    list: () => ipcRenderer.invoke(IPC_CHANNELS.summaryTemplatesList) as Promise<{
      templates: { id: string; name: string; description: string }[];
      groupDefaults: Record<string, string>;
    }>,
    forMeeting: (meetingId: string) => ipcRenderer.invoke(IPC_CHANNELS.summaryTemplatesForMeeting, meetingId) as Promise<{
      own: string | null; group: string | null; effective: string;
    } | null>,
    /** `null` clears the override so the meeting inherits again. Takes effect
     *  the next time notes are generated; existing notes are not changed. */
    setForMeeting: (meetingId: string, templateId: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.summaryTemplatesSetMeeting, meetingId, templateId) as Promise<void>,
    setForGroup: (groupId: string, templateId: string | null) =>
      ipcRenderer.invoke(IPC_CHANNELS.summaryTemplatesSetGroup, groupId, templateId) as Promise<void>,
  },
  logs: {
    /** Tail the app log as parsed JSON-lines entries (oldest-first) for the
     *  Diagnostics view. `maxEntries` is clamped to 2000 in main. */
    tail: (maxEntries?: number) =>
      ipcRenderer.invoke(IPC_CHANNELS.logsTail, maxEntries) as Promise<{
        path: string;
        entries: Array<{
          ts: string | null;
          level: string;
          msg: string;
          data?: Record<string, unknown>;
        }>;
      }>,
    /** Reveal the log file in Finder. */
    reveal: () => ipcRenderer.invoke(IPC_CHANNELS.logsReveal) as Promise<void>,
    /** Record a caught renderer error in the app log. Main validates,
     *  truncates and rate-limits; send no meeting content. */
    reportError: (report: {
      source: 'boundary' | 'window' | 'promise';
      scope: string;
      message: string;
      stack?: string;
      componentStack?: string;
    }) => ipcRenderer.invoke(IPC_CHANNELS.logsRendererError, report) as Promise<void>,
  },
  webhook: {
    /** POSTs a synthetic meeting.completed payload to the configured
     *  endpoint using the active template + secret. Returns the same
     *  delivery result shape that auto-fire writes to
     *  settings.webhookLastResult, so the UI can show identical
     *  feedback. (#79) */
    testSend: () => ipcRenderer.invoke(IPC_CHANNELS.webhookTestSend) as Promise<{
      ts: string;
      status: number | null;
      error: string | null;
    }>,
  },
  on: (channel: string, handler: (...args: unknown[]) => void) => {
    const wrapped = (_e: unknown, ...args: unknown[]) => handler(...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.off(channel, wrapped);
  },
  /** Subscribe to custom application-menu actions. The main process
   *  emits action names like 'toggle-record', 'view-library',
   *  'open-search', etc. on the 'mn:menu-action' channel. Returns
   *  an unsubscribe callback. */
  onMenuAction: (cb: (action: string) => void) => {
    const wrapped = (_e: unknown, action: string): void => cb(action);
    ipcRenderer.on('mn:menu-action', wrapped);
    return () => ipcRenderer.off('mn:menu-action', wrapped);
  },
  /** Subscribe to meetingnotes://open?id=… events emitted by the
   *  URL-scheme dispatcher (#77). The renderer is expected to navigate
   *  to the detail view for the given meeting id. */
  onOpenMeeting: (cb: (meetingId: string) => void) => {
    const wrapped = (_e: unknown, id: string): void => cb(id);
    ipcRenderer.on('mn:open-meeting', wrapped);
    return () => ipcRenderer.off('mn:open-meeting', wrapped);
  },
  /** Subscribe to "main process auto-started a recording" events. Fired
   *  when the native-app detector matches Zoom (or any future
   *  auto-record bundle) and settings.autoRecordZoom is on. Renderer
   *  routes the payload into its LiveRecording state so the in-progress
   *  card appears without a manual click. (#78 follow-up) */
  onAutoRecordingStarted: (cb: (info: { sessionId: string; label: string; startedAt: string; startInput?: { targetPid: number | 'system'; targetLabel: string; mic: boolean; title?: string; groupId?: string | null } }) => void) => {
    const wrapped = (_e: unknown, payload: { sessionId: string; label: string; startedAt: string }): void => cb(payload);
    ipcRenderer.on('mn:auto-recording-started', wrapped);
    return () => ipcRenderer.off('mn:auto-recording-started', wrapped);
  },
};

contextBridge.exposeInMainWorld('api', api);
export type MeetingNotesApi = typeof api;
