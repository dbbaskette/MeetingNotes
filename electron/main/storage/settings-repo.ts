import type Database from 'better-sqlite3';
import os from 'node:os';
import path from 'node:path';
import type { ObsidianConfig } from '../../shared/obsidian.js';
import type { TranscriptionEngine } from '../../shared/native-speech.js';
import type { ReasoningEffort } from '../lm-studio/client.js';

export interface Settings {
  obsidian: ObsidianConfig | null;
  lmStudioUrl: string;
  llmModel: string;
  libraryPath: string;
  /** OPTIONAL extra folder watched for dropped audio. Empty by default.
   *  The library's recordings dir (`<libraryPath>/recordings`) and the legacy
   *  `~/Music/MeetingNotes` are ALWAYS watched regardless of this value — the
   *  built-in recorder writes into the library, so this is purely an additional
   *  drop location for users who want one. See libraryWatchPaths(). */
  audioWatchPath: string;
  sttLanguage: string;
  /** 'apple' (built in, default) or the optional downloaded 'whisperkit' model (#306). */
  transcriptionEngine: TranscriptionEngine;
  /** Push a meeting.completed JSON payload to a user-configured endpoint
   *  when the pipeline finishes a meeting (#79). All fields below are
   *  ignored unless this is true. */
  exporterWebhook: boolean;
  /** Destination endpoint. Must be HTTPS unless it's a localhost address. */
  webhookUrl: string;
  /** Optional bearer token. Sent as `Authorization: Bearer <secret>` if set.
   *  Redacted from logs and the "Send test" preview. */
  webhookSecret: string;
  /** Built-in template selector. `compact` and `full` are JSON; the other
   *  two flatten the payload for Telegram and Slack respectively. */
  webhookTemplate: 'compact' | 'full' | 'telegram-markdown' | 'slack-blocks';
  /** Action-item owner filter.
   *   - `mine` = only items owned by the local user (settings.userSpeakerId)
   *   - `all`  = every action item
   *   - `none` = summary only, no action items */
  webhookOwnerFilter: 'mine' | 'all' | 'none';
  /** Last delivery attempt — null until the first send. The renderer
   *  surfaces this in the Settings card so users can see what happened
   *  without tailing the log. */
  webhookLastResult: {
    ts: string;
    status: number | null;
    error: string | null;
  } | null;
  /** Meeting auto-detect configuration. `browserTabs` polls the frontmost
   *  browser tab for known meeting URLs; `nativeApps` polls CoreAudio for
   *  Zoom / Teams / FaceTime / Slack / Discord / WhatsApp producing audio.
   *  `silenceMs` is the sustained-audio debounce for the native-app path
   *  (filters out notification beeps). Backwards-compat: a legacy boolean
   *  value flips both `browserTabs` and `nativeApps` to that boolean.
   *  Issues #12, #78. */
  autoDetectMeetings: {
    browserTabs: boolean;
    nativeApps: boolean;
    silenceMs: number;
  };
  /** When the native-app detector fires for Zoom (`us.zoom.xos`), skip
   *  the banner and start recording immediately. Trades the banner's
   *  always-confirm posture for "I know I always want this" convenience.
   *  Only Zoom for now — Teams / FaceTime / Slack / etc. still surface
   *  the banner. */
  autoRecordZoom: boolean;
  autoProcessRecordings: boolean;
  /** Ask whether to stop when every audio source has gone silent, and stop
   *  automatically if nobody answers (#305). False = never prompt and never
   *  stop a recording for silence. */
  autoStopOnSilence: boolean;
  /** Seconds of continuous silence before the stop-or-continue prompt.
   *  Whole seconds, SILENCE_LIMITS.silencePromptAfterS. */
  silencePromptAfterS: number;
  /** Seconds the prompt waits for an answer before the recording is stopped.
   *  Whole seconds, SILENCE_LIMITS.silenceCountdownS. */
  silenceCountdownS: number;
  /** When calendar-aware recording sees the next meeting start during a
   *  recording, start a new recording if nobody answers the prompt. False =
   *  still ask, but never split by itself. */
  autoSplitOnNextMeeting: boolean;
  /** Seconds the next-meeting prompt waits before splitting.
   *  Whole seconds, BOUNDARY_LIMITS.boundaryCountdownS. */
  boundaryCountdownS: number;
  /** Ask "still the same meeting?" once a recording has run this many
   *  minutes. 0 = never; otherwise BOUNDARY_LIMITS.longRecordingReminderMin. */
  longRecordingReminderMin: number;
  /** Explicit opt-in to conservative native voiceprint auto-assignment. */
  autoMatchSpeakers: boolean;
  /** Calendar-aware recording (#253), off by default. When on and macOS
   *  calendar access is granted, a recording that starts during an event is
   *  titled from it (an explicit title still wins) and the event's attendee
   *  names are offered when naming voices. Read-only; nothing leaves the Mac.
   *  While off, no calendar API is called. */
  calendarAware: boolean;
  /** Where calendar-aware recording reads events: 'mac' = EventKit through
   *  the helper (every account in macOS Calendar; nothing leaves the Mac),
   *  'google' = the primary Google calendar over the API with the app's
   *  Google sign-in. Read on every lookup. */
  calendarSource: 'mac' | 'google';
  notesFirst: boolean;
  /** Show the macOS menu-bar item with recording status and controls. */
  showMenuBarIcon: boolean;
  /** Global accelerator that starts or stops recording from any app.
   *  Empty = none. Validated and registered in main before it is saved. */
  recordShortcut: string;
  /** Display name used for the local user's voice in stem-aware transcripts.
   *  Empty → the literal "You" is used. (#13 Phase 3.) */
  userName: string;
  /** ISO timestamp of the first-run onboarding wizard completion or skip.
   *  Null → wizard shows on next launch. Set by OnboardingView. (#43) */
  onboardedAt: string | null;
  /** Roster speaker that is the local user. When set, the weekly view
   *  pins this speaker's open action items at the top in a "You"
   *  group. Null = no preference; weekly view groups action items by
   *  owner without a "You" pin. */
  userSpeakerId: string | null;
  /** Provider that hosts the summarization / extraction LLM.
   *  - 'external': user runs LM Studio / Ollama / etc. themselves;
   *    we just POST to lmStudioUrl. (Backwards-compatible default.)
   *  - 'lm-studio': MeetingNotes spawns `lms server start` on demand
   *    and shuts it down after idle.
   *  - 'ollama': MeetingNotes spawns `ollama serve` on demand. */
  summaryProvider: 'external' | 'lm-studio' | 'ollama';
  /** Context window (tokens) passed to `lms load --context-length` when the
   *  managed LM Studio provider auto-loads llmModel. 0 = don't pass the flag,
   *  LM Studio uses the model's saved default — which is often 4k, silently
   *  truncating long transcripts. Only meaningful for summaryProvider
   *  'lm-studio'; ollama bakes context into the model, external is user-run. */
  llmContextLength: number;
  /** How verbose the generated summary should be. Drives which "Length &
   *  depth" guidance gets baked into the summarization prompt (see
   *  buildSummaryPrompt). Independent of the model — the prompt pins the
   *  target so different local models land at a consistent level.
   *   - 'concise'  = tight, skimmable, one bullet per point
   *   - 'standard' = balanced detail vs. brevity
   *   - 'detailed' = full context, trade-offs, reasoning (original behavior) */
  summaryDetail: 'concise' | 'standard' | 'detailed';
  /** Tell the LLM to skip its "thinking" / chain-of-thought. On by default.
   *  Reasoning-capable local models (Gemma 4, Qwen3, DeepSeek-R1, gpt-oss)
   *  otherwise spend their whole token budget reasoning and return no answer
   *  — which reads as an out-of-memory failure but isn't. When true, chat
   *  requests carry `chat_template_kwargs: { enable_thinking: false }`. Turn
   *  off only if a particular model misbehaves with the kwarg or you actually
   *  want its reasoning. See LMStudioClient.chat / ChatInput.disableThinking. */
  disableThinking: boolean;
  /** Reasoning effort cap sent to reasoning-capable local models (Qwen3,
   *  Gemma 4, DeepSeek-R1, gpt-oss, Inkling-2-Mini). Kept in sync with
   *  legacy `disableThinking` for backwards compatibility. */
  reasoningEffort: ReasoningEffort;
  /** Cache of on-demand model health-check verdicts, keyed by model id, so
   *  a model already confirmed "ok" or "loops" isn't re-checked every time
   *  Settings re-renders. Populated by the llm:health-check-model IPC
   *  handler; the renderer only reads the immediate call result, but this
   *  cache lets a future "show past checks" UI reuse the data without a
   *  new schema migration. */
  modelHealthChecks: Record<string, { verdict: 'ok' | 'loops'; checkedAt: string }>;
  /** UI appearance. 'system' follows the OS; 'light'/'dark' force a mode.
   *  Applied in the renderer (App.tsx) and mirrored to nativeTheme in main. */
  theme: 'system' | 'light' | 'dark';
  /** Google OAuth client credentials (BYO). The user creates a "Desktop"
   *  OAuth client in Google Cloud and pastes these in. Empty = not configured
   *  (Google export unavailable). The client secret for a desktop client is
   *  non-confidential per Google's model. */
  googleClientId: string;
  googleClientSecret: string;
  /** Connected Google account email (display only). Null = not signed in. */
  googleAccountEmail: string | null;
  /** Refresh token, encrypted via Electron safeStorage and base64-encoded.
   *  Null = not signed in. Never logged. */
  googleRefreshTokenEnc: string | null;
  /** OAuth scopes Google last reported as granted (code exchange or token
   *  refresh). Null = unknown (signed in before this was recorded) or signed
   *  out. Not secret; set only by GoogleAuth. */
  googleGrantedScopes: string[] | null;
  /** Last-known main-window bounds, saved on resize/move/close and restored
   *  at launch (after a visibility check against the current displays — see
   *  lib/window-bounds.ts). Null until the first save. */
  windowBounds: { x: number; y: number; width: number; height: number } | null;
}

export const DEFAULT_SETTINGS: Settings = {
  obsidian: null,
  lmStudioUrl: 'http://localhost:1234',
  // Default to a small-to-mid LLM that actually fits in Apple Silicon VRAM
  // on an 8-hour meeting transcript. Gemma-31b and Qwen-35b-a3b both blow up
  // with Metal OOM on 13k+ token prompts on 24–32GB machines; qwen3.5-9b
  // does the same summarization job in a fraction of the memory and time.
  // Users can override in Settings if they've got the VRAM for a bigger one.
  llmModel: 'qwen/qwen3.5-9b',
  libraryPath: path.join(os.homedir(), 'Documents', 'MeetingNotes'),
  audioWatchPath: '',
  sttLanguage: 'en',
  transcriptionEngine: 'apple',
  exporterWebhook: false,
  webhookUrl: '',
  webhookSecret: '',
  webhookTemplate: 'compact',
  webhookOwnerFilter: 'mine',
  webhookLastResult: null,
  autoDetectMeetings: { browserTabs: false, nativeApps: false, silenceMs: 5000 },
  autoRecordZoom: false,
  autoProcessRecordings: false,
  autoStopOnSilence: true,
  silencePromptAfterS: 120,
  silenceCountdownS: 60,
  autoSplitOnNextMeeting: false,
  boundaryCountdownS: 90,
  longRecordingReminderMin: 60,
  autoMatchSpeakers: false,
  calendarAware: false,
  calendarSource: 'mac',
  notesFirst: false,
  showMenuBarIcon: true,
  recordShortcut: '',
  userName: '',
  onboardedAt: null,
  userSpeakerId: null,
  summaryProvider: 'external',
  llmContextLength: 0,
  summaryDetail: 'detailed',
  disableThinking: true,
  reasoningEffort: 'none',
  modelHealthChecks: {},
  theme: 'system',
  googleClientId: '',
  googleClientSecret: '',
  googleAccountEmail: null,
  googleRefreshTokenEnc: null,
  googleGrantedScopes: null,
  windowBounds: null,
};

type Key = keyof Settings;

// Coerce legacy `autoDetectMeetings: boolean` rows into the current
// object shape (#78). Also fills in missing fields if a future setting
// gets added — callers always get a fully-populated object.
export function normalizeAutoDetectMeetings(value: unknown): Settings['autoDetectMeetings'] {
  const d = DEFAULT_SETTINGS.autoDetectMeetings;
  if (value === true) return { browserTabs: true, nativeApps: true, silenceMs: d.silenceMs };
  if (value === false || value == null) return { ...d };
  if (typeof value !== 'object') return { ...d };
  const v = value as Partial<Settings['autoDetectMeetings']>;
  return {
    browserTabs: typeof v.browserTabs === 'boolean' ? v.browserTabs : d.browserTabs,
    nativeApps: typeof v.nativeApps === 'boolean' ? v.nativeApps : d.nativeApps,
    silenceMs: typeof v.silenceMs === 'number' && Number.isFinite(v.silenceMs) && v.silenceMs >= 0
      ? v.silenceMs : d.silenceMs,
  };
}

/** Allowed whole-second ranges for the silence prompt settings (#305). */
export const SILENCE_LIMITS = {
  silencePromptAfterS: { min: 30, max: 1800 },
  silenceCountdownS: { min: 10, max: 600 },
} as const;

/** A stored silence duration, rounded and held inside its allowed range. A
 *  value that is not a finite number reads as the default. */
export function normalizeSilenceSeconds(key: keyof typeof SILENCE_LIMITS, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SETTINGS[key];
  const { min, max } = SILENCE_LIMITS[key];
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Allowed ranges for the next-meeting prompt and the long-recording
 *  reminder. The reminder also takes 0 (off). */
export const BOUNDARY_LIMITS = {
  boundaryCountdownS: { min: 15, max: 600 },
  longRecordingReminderMin: { min: 15, max: 480 },
} as const;

/** A stored boundary value, rounded and held inside its allowed range; a
 *  reminder of 0 stays off. A value that is not a finite number reads as
 *  the default. */
export function normalizeBoundaryValue(key: keyof typeof BOUNDARY_LIMITS, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SETTINGS[key];
  if (key === 'longRecordingReminderMin' && Math.round(value) <= 0) return 0;
  const { min, max } = BOUNDARY_LIMITS[key];
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Readers always get a usable value, whatever an older or hand-edited row holds. */
function normalizeStored(key: string, parsed: unknown): unknown {
  if (key === 'autoDetectMeetings') return normalizeAutoDetectMeetings(parsed);
  if (key === 'silencePromptAfterS' || key === 'silenceCountdownS') return normalizeSilenceSeconds(key, parsed);
  if (key === 'autoStopOnSilence') return typeof parsed === 'boolean' ? parsed : DEFAULT_SETTINGS.autoStopOnSilence;
  if (key === 'boundaryCountdownS' || key === 'longRecordingReminderMin') return normalizeBoundaryValue(key, parsed);
  if (key === 'autoSplitOnNextMeeting') return typeof parsed === 'boolean' ? parsed : DEFAULT_SETTINGS.autoSplitOnNextMeeting;
  if (key === 'calendarSource') return parsed === 'google' ? 'google' : 'mac';
  if (key === 'googleGrantedScopes') return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : null;
  return parsed;
}

export class SettingsRepo {
  constructor(private readonly db: Database.Database) {}

  get<K extends Key>(key: K): Settings[K] {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    if (!r) {
      if (key === 'reasoningEffort') {
        const legacy = this.db.prepare("SELECT value FROM settings WHERE key = 'disableThinking'").get() as { value: string } | undefined;
        if (legacy && JSON.parse(legacy.value) === false) return 'default' as Settings[K];
      }
      return DEFAULT_SETTINGS[key];
    }
    return normalizeStored(key, JSON.parse(r.value) as unknown) as Settings[K];
  }

  set<K extends Key>(key: K, value: Settings[K]): void {
    const toStore = key === 'autoDetectMeetings'
      ? normalizeAutoDetectMeetings(value)
      : value;
    const upsert = this.db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    upsert.run(key, JSON.stringify(toStore));
    if (key === 'reasoningEffort') {
      upsert.run('disableThinking', JSON.stringify(toStore === 'none'));
    } else if (key === 'disableThinking') {
      upsert.run('reasoningEffort', JSON.stringify(toStore ? 'none' : 'default'));
    }
  }

  getAll(): Settings {
    const out = { ...DEFAULT_SETTINGS };
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    let hasReasoningEffort = false;
    for (const { key, value } of rows) {
      if (key in DEFAULT_SETTINGS) {
        if (key === 'reasoningEffort') hasReasoningEffort = true;
        (out as Record<string, unknown>)[key] = normalizeStored(key, JSON.parse(value) as unknown);
      }
    }
    if (!hasReasoningEffort && !out.disableThinking) out.reasoningEffort = 'default';
    return out;
  }
}
