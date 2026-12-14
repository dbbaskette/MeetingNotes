// Electron's built-in fetch uses a different dispatcher protocol. Keep the
// streaming request and its timeout-configured Agent on the same version.
import { Agent, fetch as streamFetch, type Response as StreamResponse } from 'undici';
import type { ReadableStreamDefaultReader } from 'node:stream/web';

/** How long one chat request may take. Chat responses are streamed, so the
 *  client can tell a slow model that is still writing from one that has
 *  stopped: only silence fails a request early, and the total ceiling is
 *  generous enough for a slow reasoning model to finish a long summary. */
export interface ChatTimeouts {
  /** Until the first token of reasoning or answer: model load plus reading
   *  the whole prompt, which takes minutes for a long transcript. */
  firstTokenMs: number;
  /** Longest silence allowed once the model has started writing. */
  stallMs: number;
  /** Ceiling on one request however steadily it streams. maxTokens bounds a
   *  runaway first; this catches whatever still runs past it. */
  totalMs: number;
}

export const DEFAULT_CHAT_TIMEOUTS: ChatTimeouts = {
  firstTokenMs: 10 * 60_000,
  stallMs: 2 * 60_000,
  totalMs: 60 * 60_000,
};

// undici's default `headersTimeout` (5 min) would fire before our own
// first-token timeout while a model is still reading a long prompt, and its
// default `bodyTimeout` would cut a slow stream. Both are set past our own
// timeouts so the watchdog in streamCompletion decides, with a message that
// says what happened, rather than undici's "fetch failed: Headers Timeout
// Error", which reads like a network failure.
//
// Lazily constructed so test environments can run without instantiating
// a real Agent (vitest's happy-dom otherwise objects).
let slowLLMAgent: Agent | undefined;
function getSlowLLMAgent(): Agent {
  if (!slowLLMAgent) {
    slowLLMAgent = new Agent({
      headersTimeout: 15 * 60 * 1000,
      bodyTimeout: 15 * 60 * 1000,
      connectTimeout: 30 * 1000,
    });
  }
  return slowLLMAgent;
}

/** Substring of the reasoning-runaway error thrown by chat() below. The
 *  health-check IPC handler gates its "loops" verdict on it, and the renderer
 *  keeps a hand-copied twin (electron/renderer/src/lib/reasoning-loop.ts —
 *  renderer code can't import main-process modules) to gate the failure
 *  banner's recovery controls. A parity test keeps the copies in sync. */
export const REASONING_LOOP_MARKER = 'spent its entire token budget';

/** Substring of the context-overflow error thrown by chat() below. The
 *  renderer keeps a hand-copied twin (electron/renderer/src/lib/
 *  context-overflow.ts) so the Weekly report card can drop its generic
 *  "common causes" list when the real cause is already known. A parity test
 *  keeps the copies in sync. */
export const CONTEXT_OVERFLOW_MARKER = 'tokens of context';

/** Minimum temperature for a RE-SAMPLE attempt. A temperature-0 caller's
 *  request is deterministic, so re-issuing it verbatim reproduces the exact
 *  same reasoning spiral (measured: 4/4 identical 1157-word spirals on a real
 *  failing summary). Raising the retry's temperature breaks the deterministic
 *  path so a fresh sample can escape the loop. Only used on retries, so the
 *  first attempt keeps the caller's chosen temperature. */
const RESAMPLE_MIN_TEMPERATURE = 0.6;

export class LMStudioError extends Error {
  constructor(message: string, public cause?: unknown) {
    super(message);
  }
}

/** Only a confirmed input overflow is safe to retry with less source text. */
export class ContextOverflowError extends LMStudioError {
  constructor(
    public readonly promptTokens: number | null,
    public readonly contextTokens: number | null,
    source: string,
  ) {
    const sizes = promptTokens != null && contextTokens != null
      ? `The prompt is ${fmtTokens(promptTokens)} tokens but the model is loaded with ` +
        `${fmtTokens(contextTokens)} ${CONTEXT_OVERFLOW_MARKER}.`
      : `The prompt is longer than the model's loaded window of ${CONTEXT_OVERFLOW_MARKER}.`;
    super(`${sizes} Raise "Context length" in Settings → Advanced or load the model with a larger context. (${source})`);
  }
}

function describeFetchError(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  // undici/fetch nests the real reason in .cause (e.g. ECONNRESET, ECONNREFUSED).
  // Pull it out so the surfaced message is specific instead of the generic
  // "fetch failed" that Node emits at the outer level.
  const cause = (e as Error & { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message) return `${e.message}: ${cause.message}`;
  if (cause && typeof cause === 'object' && 'code' in cause) {
    return `${e.message}: ${String((cause as { code: unknown }).code)}`;
  }
  return e.message || 'unknown error';
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'default';

/** A `reasoning_effort` value sent on the wire. Higher than the user's
 *  setting only when the model does not offer the level asked for (see
 *  {@link effortForModel}). */
export type WireEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

/** LM Studio's names for reasoning levels, lowest first, as its
 *  /api/v1/models lists them in `capabilities.reasoning.allowed_options`.
 *  'on' (a plain on/off switch) has no place in the order and is never
 *  chosen as a fallback. */
const LMSTUDIO_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
type LMStudioLevel = (typeof LMSTUDIO_LEVELS)[number];

/** The effort to send for `requested`, given the levels the model offers.
 *  LM Studio skips a level the model does not offer and falls back to the
 *  model's default, usually 'high': "thinking Off" then made Inkling-2-Mini
 *  (offers low…xhigh) reason at full length. The closest level above the one
 *  asked for keeps the reasoning as short as the model allows. With no list
 *  (another server, or an older LM Studio), the request is sent unchanged. */
export function effortForModel(
  requested: 'none' | 'minimal' | 'low',
  allowed: readonly string[] | null,
): WireEffort {
  if (!allowed) return requested;
  const level: LMStudioLevel = requested === 'none' ? 'off' : requested;
  if (allowed.includes(level)) return requested;
  const above = LMSTUDIO_LEVELS.slice(LMSTUDIO_LEVELS.indexOf(level) + 1).find((l) => allowed.includes(l));
  if (!above) return requested;
  return above === 'off' ? 'none' : above;
}

export interface ChatClientOptions {
  timeouts?: Partial<ChatTimeouts>;
  /** Called (at most every 30 s) while a response streams in, so a managed
   *  server's idle shutdown doesn't stop it mid-answer. */
  onActivity?: () => void;
  /** Called the first time a model's reasoning level is raised because it
   *  doesn't offer the level asked for. */
  onEffortAdjusted?: (info: { model: string; requested: ReasoningEffort; sent: WireEffort }) => void;
}

const ACTIVITY_INTERVAL_MS = 30_000;
const MODEL_INFO_TTL_MS = 5 * 60_000;

export interface ChatInput {
  signal?: AbortSignal;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  /** Turn the model's "thinking" / chain-of-thought OFF. Legacy boolean alias
   *  for `reasoningEffort: 'none'`. When `reasoningEffort` is set, it takes
   *  precedence. */
  disableThinking?: boolean;
  /** Desired reasoning/thinking effort cap for reasoning-capable local models
   *  (Qwen3, Gemma 4, DeepSeek-R1, gpt-oss, Inkling-2-Mini, …).
   *   - 'none': emits `reasoning_effort: 'none'` AND
   *     `chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'none' }`
   *     so both `enable_thinking`-based and `reasoning_effort`-based Jinja
   *     templates suppress chain-of-thought.
   *   - 'minimal' | 'low': emits `reasoning_effort` + `chat_template_kwargs.reasoning_effort`
   *     to cap thinking length without turning it off completely.
   *   - 'default': omits both keys so non-reasoning models stay unchanged.
   *  When LM Studio says the model doesn't offer the level asked for, the
   *  closest level above it is sent instead (see {@link effortForModel}). */
  reasoningEffort?: ReasoningEffort;
  /** How many times to RE-ISSUE the request when the model returns an
   *  intermittent "reasoning runaway" (empty content because it spent the
   *  whole budget thinking). Gemma 4 can't be told to stop thinking (it
   *  ignores every suppression knob and has no thinking-budget parameter),
   *  but its reasoning length is heavy-tailed — most samples answer fine and
   *  only the occasional one spirals past the budget. Re-sampling (callers use
   *  temperature > 0) clears the spiral the vast majority of the time. Default
   *  0: unset callers — notably the model health-check canary — still surface
   *  the loop so it can be detected/reported. Only the reasoning-runaway case
   *  is re-sampled; a true OOM (empty reasoning too) is not. */
  resampleRetries?: number;
  /** Called before each re-sample with the 1-based retry number and the
   *  reasoning-word count of the spiral that triggered it, so callers can log
   *  the otherwise-invisible retry. */
  onResample?: (retry: number, reasoningWords: number) => void;
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(typeof signal.reason === 'string' && signal.reason ? signal.reason : 'Request cancelled');
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** What one chat completion produced. */
interface Completion {
  content: string;
  reasoning: string;
  finishReason?: string;
}

/** How far a streamed answer got, for the timeout messages. */
interface StreamProgress {
  reasoningWords: number;
  contentWords: number;
}

type WatchdogKind = 'first-token' | 'stall' | 'total';

class WatchdogTimeout extends Error {
  constructor(readonly kind: WatchdogKind) {
    super(`chat ${kind} timeout`);
    this.name = 'WatchdogTimeout';
  }
}

/** fetch() itself failed (no response): the one case worth a retry. */
class ConnectFailure extends Error {
  constructor(readonly original: unknown) {
    super('connect failure');
  }
}

const countWords = (s: string): number => {
  const t = s.trim();
  return t ? t.split(/\s+/).length : 0;
};

const fmtDuration = (ms: number): string => {
  if (ms % 60_000 === 0) {
    const min = ms / 60_000;
    return `${min} minute${min === 1 ? '' : 's'}`;
  }
  const s = Math.round(ms / 1000);
  return `${s} second${s === 1 ? '' : 's'}`;
};

/** Rejects when `signal` aborts, even if `p` never settles (a mocked or
 *  wedged body stream doesn't always notice the abort itself). */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    p.catch(() => {}); // the loser's rejection is expected; don't leave it unhandled
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

export class LMStudioClient {
  private readonly timeouts: ChatTimeouts;
  /** Reasoning levels per model from LM Studio's /api/v1/models, per base
   *  URL; null when the server doesn't say. */
  private modelInfo: { baseUrl: string; at: number; levels: Promise<Map<string, string[]> | null> } | null = null;
  private readonly effortNoted = new Set<string>();
  private lastActivity = 0;

  /** Either a fixed URL string or a resolver function (for the
   *  Phase 3 managed-LLM-provider path, where the URL switches
   *  between LM Studio's :1234 and Ollama's :11434 based on the
   *  user's summaryProvider setting). */
  constructor(
    private readonly urlOrResolver: string | (() => string),
    private readonly providerLabelOrResolver: string | (() => string) = 'LM Studio',
    private readonly options: ChatClientOptions = {},
  ) {
    this.timeouts = { ...DEFAULT_CHAT_TIMEOUTS, ...options.timeouts };
  }

  /** Live-resolved base URL. Existing code reads `this.baseUrl` so
   *  this getter keeps the call sites unchanged. */
  get baseUrl(): string {
    return typeof this.urlOrResolver === 'string'
      ? this.urlOrResolver
      : this.urlOrResolver();
  }

  private get providerLabel(): string {
    return typeof this.providerLabelOrResolver === 'string'
      ? this.providerLabelOrResolver
      : this.providerLabelOrResolver();
  }

  async listModels(): Promise<string[]> {
    const label = this.providerLabel;
    let resp: Response;
    try {
      resp = await fetch(`${this.baseUrl}/v1/models`, {
        signal: AbortSignal.timeout(5000),
      });
    } catch (e) {
      throw new LMStudioError(`${label} unreachable at ${this.baseUrl}`, e);
    }
    if (!resp.ok) throw new LMStudioError(`${label} ${resp.status} on /v1/models`);
    const body = (await resp.json()) as { data?: { id: string }[] };
    return (body.data ?? []).map((m) => m.id);
  }

  async chat(input: ChatInput): Promise<string> {
    const label = this.providerLabel;
    // Outer loop re-samples the intermittent reasoning runaway (see
    // resampleRetries). Each pass is a fresh request; callers that re-sample
    // use temperature > 0, so the retry gets a different generation and the
    // spiral (a sampling tail event) almost always clears.
    const maxResample = Math.max(0, input.resampleRetries ?? 0);
    for (let attemptNo = 0; ; attemptNo++) {
      if (input.signal?.aborted) throw abortError(input.signal);
      // On a re-sample, force enough temperature that the retry actually
      // diverges. Extract runs at temperature 0 (deterministic), so a plain
      // re-issue reproduces the identical spiral — measured 4/4 identical
      // 1157-word spirals on a real failing summary. Raising it breaks the
      // deterministic path so a fresh sample can clear the loop.
      const temperature = attemptNo === 0
        ? input.temperature
        : Math.max(input.temperature ?? 0.2, RESAMPLE_MIN_TEMPERATURE);
      const completion = await this.requestChatCompletion(input, temperature);
      const content = completion.content;
      // An empty answer has two very different causes, and conflating them sent
      // users chasing the wrong fix ("out of GPU memory" when memory was fine):
      //
      //  1. Reasoning runaway. A reasoning model burns its whole token budget in
      //     reasoning_content ("thinking") and never emits an answer — looping on
      //     a messy transcript. Observed as finish_reason="length" (when capped)
      //     or a huge reasoning_content with finish_reason="stop" (30k+ thinking
      //     tokens, zero content). Intermittent, so we re-sample it before
      //     surfacing the failure (below); the fix of last resort is a
      //     non-reasoning model — NOT a smaller one.
      //  2. Genuine mid-generation crash (Metal GPU OOM), where BOTH content and
      //     reasoning come back empty. Here a smaller model genuinely helps, and
      //     re-sampling won't — so this case is never retried.
      if (content.trim() === '') {
        const reasoning = completion.reasoning.trim();
        const reasoningWords = countWords(reasoning);
        if (completion.finishReason === 'length' || reasoningWords > 200) {
          if (attemptNo < maxResample) {
            input.onResample?.(attemptNo + 1, reasoningWords);
            continue; // re-sample the spiral
          }
          throw new LMStudioError(
            `${label} produced no answer — the model ${REASONING_LOOP_MARKER} ` +
              `"thinking" (~${reasoningWords} reasoning words) without writing any output. ` +
              `This reasoning model (e.g. Gemma 4, Qwen3, Inkling-2-Mini) is looping on this transcript. ` +
              `Set "Model thinking / reasoning effort" to Off (none) or Minimal in Settings and retry. ` +
              `(If it's already Off, this model or server ignores API thinking overrides — set ` +
              `\`{%- set reasoning_effort = "none" %}\` in ${label}'s Prompt Template or switch to a non-reasoning model.)` +
              (reasoning ? ` Reasoning began: "${reasoning.slice(0, 80)}…"` : ''),
          );
        }
        throw new LMStudioError(
          `${label} returned empty content — the model likely ran out of GPU memory ` +
            `mid-generation. Try a smaller model in Settings (e.g. qwen3.5-9b).`,
        );
      }
      const cleaned = stripThinking(content);
      // A local model under memory pressure (or on a messy transcript) can
      // degenerate into a repetition loop — emitting the same phrase thousands of
      // times until the token budget (or the request's time limit) runs out, and
      // even a capped loop produces unusable garbage.
      // Catch it here and fail with an actionable message instead of writing a
      // looping "summary" to disk.
      if (looksDegenerate(cleaned)) {
        const words = cleaned.trim().split(/\s+/).length;
        throw new LMStudioError(
          `${label} returned repetitive, looping output (${words} words, almost no ` +
            `lexical variety) — the model degenerated mid-generation. This is usually ` +
            `memory pressure or too-long a context. Free memory, lower the model's ` +
            `context length, or switch to a smaller model in Settings.`,
        );
      }
      return cleaned;
    }
  }

  /** One chat completion, with a single retry when the server can't be
   *  reached. Throws a fatal LMStudioError on a timeout, an HTTP error, or a
   *  network failure that survives the retry. Separated from {@link chat} so
   *  the re-sample loop can re-issue it cleanly. */
  private async requestChatCompletion(input: ChatInput, temperature?: number): Promise<Completion> {
    if (input.signal?.aborted) throw abortError(input.signal);
    const label = this.providerLabel;
    const requested: ReasoningEffort =
      input.reasoningEffort ?? (input.disableThinking ? 'none' : 'default');
    const effort = requested === 'default' ? 'default' : await this.wireEffort(input.model, requested);
    const reasoningExtras =
      effort === 'none'
        ? {
            reasoning_effort: 'none' as const,
            chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'none' as const },
          }
        : effort !== 'default'
          ? {
              reasoning_effort: effort,
              chat_template_kwargs: { reasoning_effort: effort },
            }
          : {};
    const body = JSON.stringify({
      model: input.model,
      messages: input.messages,
      temperature: temperature ?? input.temperature ?? 0.2,
      max_tokens: input.maxTokens,
      // Streamed so a slow model that is still writing is told apart from one
      // that has stopped (see ChatTimeouts). A server that ignores `stream`
      // and answers with plain JSON is handled too.
      stream: true,
      // Only emit thinking keys when suppressing or capping reasoning, so
      // a request with 'default' carries no reasoning override.
      ...reasoningExtras,
    });

    // One retry on a failure to reach the server: LM Studio occasionally drops
    // connections between pipeline stages (the socket recovers within a second
    // or two). Timeouts, HTTP errors and a stream that breaks mid-answer are
    // never retried, so legitimate server errors aren't masked and a long
    // wait isn't doubled.
    try {
      return await this.streamCompletion(input, body);
    } catch (e) {
      if (!(e instanceof ConnectFailure)) throw e;
      await sleepAbortable(2000, input.signal);
      try {
        return await this.streamCompletion(input, body);
      } catch (e2) {
        if (!(e2 instanceof ConnectFailure)) throw e2;
        const cause = describeFetchError(e2.original);
        throw new LMStudioError(
          `${label} chat failed after retry (${cause}). ` +
            `Check ${label} is running, a model is loaded, and the server is enabled.`,
          e2.original,
        );
      }
    }
  }

  /** POSTs one chat completion and reads the answer, streamed or not, under
   *  the first-token / stall / total watchdog. */
  private async streamCompletion(input: ChatInput, body: string): Promise<Completion> {
    const label = this.providerLabel;
    const t = this.timeouts;
    const watchdog = new AbortController();
    const signal = input.signal ? AbortSignal.any([input.signal, watchdog.signal]) : watchdog.signal;
    let phaseTimer: ReturnType<typeof setTimeout> | undefined;
    const arm = (kind: 'first-token' | 'stall', ms: number): void => {
      clearTimeout(phaseTimer);
      phaseTimer = setTimeout(() => watchdog.abort(new WatchdogTimeout(kind)), ms);
    };
    const totalTimer = setTimeout(() => watchdog.abort(new WatchdogTimeout('total')), t.totalMs);
    arm('first-token', t.firstTokenMs);

    let content = '';
    let reasoning = '';
    let finishReason: string | undefined;
    let started = false;
    let responded = false;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

    const failure = (e: unknown): Error => {
      if (input.signal?.aborted) return abortError(input.signal);
      if (watchdog.signal.aborted && watchdog.signal.reason instanceof WatchdogTimeout) {
        return this.timeoutError(watchdog.signal.reason.kind, {
          reasoningWords: countWords(reasoning),
          contentWords: countWords(content),
        });
      }
      // A TimeoutError/AbortError from fetch itself that isn't ours (undici,
      // or a test double) is still a timeout: fail fast, never retry it.
      if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
        return new LMStudioError(
          `${label} chat timed out before the model finished answering. Free memory, ` +
            `lower the model's context length, or pick a smaller model in Settings.`,
          e,
        );
      }
      if (e instanceof LMStudioError) return e;
      if (!responded) return new ConnectFailure(e);
      return new LMStudioError(
        `${label} dropped the connection while the model was answering (${describeFetchError(e)}). ` +
          `Check ${label} is still running, then retry.`,
        e,
      );
    };

    try {
      const resp = await raceAbort(
        streamFetch(`${this.baseUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal,
          dispatcher: getSlowLLMAgent(),
        }),
        signal,
      );
      responded = true;
      if (!resp.ok) throw await chatHttpError(resp, label);

      const isStream = (resp.headers.get('content-type') ?? '').includes('text/event-stream');
      if (!isStream || !resp.body) {
        const text = await raceAbort(resp.text(), signal);
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new LMStudioError(`${label} sent an answer that isn't JSON or a stream (${text.trim().slice(0, 120) || 'empty'}).`);
        }
        const json = parsed as {
          choices?: {
            finish_reason?: string;
            message?: { content?: string | null; reasoning_content?: string; reasoning?: string };
          }[];
        };
        const choice = json.choices?.[0];
        return {
          content: choice?.message?.content ?? '',
          reasoning: choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? '',
          finishReason: choice?.finish_reason,
        };
      }

      reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let done = false;
      const onEvent = (data: string): void => {
        if (data === '[DONE]') {
          done = true;
          return;
        }
        let event: {
          error?: unknown;
          choices?: {
            finish_reason?: string | null;
            delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
          }[];
        };
        try {
          event = JSON.parse(data);
        } catch {
          return; // a keep-alive or partial line we don't understand
        }
        if (event.error) {
          const parsed = parseChatErrorBody(JSON.stringify({ error: event.error }));
          if (isContextOverflow(parsed)) {
            throw new ContextOverflowError(parsed.promptTokens, parsed.contextTokens, label);
          }
          throw new LMStudioError(
            `${label} stopped while answering: ${parsed.message ?? 'unknown error'}`,
          );
        }
        const choice = event.choices?.[0];
        const delta = choice?.delta;
        const piece = (delta?.content ?? '') + (delta?.reasoning_content ?? delta?.reasoning ?? '');
        content += delta?.content ?? '';
        reasoning += delta?.reasoning_content ?? delta?.reasoning ?? '';
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        // The first token ends the first-token phase; from then on only
        // silence fails the request. Role-only chunks a server sends before
        // it has read the prompt don't count as a start.
        if (piece) started = true;
        if (started) arm('stall', t.stallMs);
        this.noteActivity();
      };
      while (!done) {
        const { value, done: ended } = await raceAbort(reader.read(), signal);
        if (ended) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while (!done && (nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).replace(/\r$/, '');
          buffer = buffer.slice(nl + 1);
          if (line.startsWith('data:')) onEvent(line.slice(5).trim());
        }
      }
      if (!done && buffer.startsWith('data:')) onEvent(buffer.slice(5).trim());
      return { content, reasoning, finishReason };
    } catch (e) {
      throw failure(e);
    } finally {
      clearTimeout(phaseTimer);
      clearTimeout(totalTimer);
      reader?.cancel().catch(() => {});
    }
  }

  private timeoutError(kind: WatchdogKind, progress: StreamProgress): LMStudioError {
    const label = this.providerLabel;
    const t = this.timeouts;
    const sofar =
      `about ${progress.reasoningWords.toLocaleString('en-US')} words of reasoning and ` +
      `${progress.contentWords.toLocaleString('en-US')} words of notes so far`;
    if (kind === 'first-token') {
      return new LMStudioError(
        `${label} timed out: the model didn't start answering within ${fmtDuration(t.firstTokenMs)}. ` +
          `It was still loading or reading the transcript. Pick a smaller or faster model, or ` +
          `lower the context length, in Settings.`,
      );
    }
    if (kind === 'stall') {
      return new LMStudioError(
        `${label} timed out: the model stopped writing for ${fmtDuration(t.stallMs)} (${sofar}). ` +
          `It stalled, usually from memory pressure. Free memory or pick a smaller model in Settings.`,
      );
    }
    return new LMStudioError(
      `${label} timed out: the model was still writing after ${fmtDuration(t.totalMs)} (${sofar}). ` +
        `It is too slow for this transcript. Set "Model thinking" to Off or Low, or pick a ` +
        `faster model in Settings.`,
    );
  }

  /** Tells the managed server we're still using it, at most every 30 s. */
  private noteActivity(): void {
    const now = Date.now();
    if (now - this.lastActivity < ACTIVITY_INTERVAL_MS) return;
    this.lastActivity = now;
    try {
      this.options.onActivity?.();
    } catch {
      /* best effort */
    }
  }

  /** The reasoning effort to send for `requested`, raised to the closest
   *  level the model offers when LM Studio lists them. */
  private async wireEffort(model: string, requested: 'none' | 'minimal' | 'low'): Promise<WireEffort> {
    const levels = await this.reasoningLevels(model);
    const sent = effortForModel(requested, levels);
    if (sent !== requested && !this.effortNoted.has(`${model}:${requested}`)) {
      this.effortNoted.add(`${model}:${requested}`);
      try {
        this.options.onEffortAdjusted?.({ model, requested, sent });
      } catch {
        /* best effort */
      }
    }
    return sent;
  }

  /** The reasoning levels LM Studio lists for `model`, or null when the
   *  server doesn't list them (Ollama, another server, an older LM Studio)
   *  or the model is unknown. Cached for a few minutes per base URL. */
  private async reasoningLevels(model: string): Promise<string[] | null> {
    const baseUrl = this.baseUrl;
    const now = Date.now();
    if (!this.modelInfo || this.modelInfo.baseUrl !== baseUrl || now - this.modelInfo.at > MODEL_INFO_TTL_MS) {
      this.modelInfo = { baseUrl, at: now, levels: fetchReasoningLevels(baseUrl) };
    }
    const levels = await this.modelInfo.levels;
    if (!levels) return null;
    // LM Studio addresses a second loaded copy as "<key>:2".
    return levels.get(model) ?? levels.get(model.replace(/:\d+$/, '')) ?? null;
  }
}

/** Reads `capabilities.reasoning.allowed_options` for every model from LM
 *  Studio's /api/v1/models. Never throws: any failure means "not listed". */
async function fetchReasoningLevels(baseUrl: string): Promise<Map<string, string[]> | null> {
  try {
    const resp = await fetch(`${baseUrl}/api/v1/models`, { signal: AbortSignal.timeout(3000) });
    if (!resp.ok) return null;
    const body = (await resp.json()) as {
      models?: { key?: unknown; capabilities?: { reasoning?: { allowed_options?: unknown } | null } }[];
    };
    if (!Array.isArray(body?.models)) return null;
    const out = new Map<string, string[]>();
    for (const m of body.models) {
      const options = m?.capabilities?.reasoning?.allowed_options;
      if (typeof m?.key === 'string' && Array.isArray(options)) {
        out.set(m.key, options.filter((o): o is string => typeof o === 'string'));
      }
    }
    return out;
  } catch {
    return null;
  }
}

/** Pull the error out of a non-2xx chat-completion body. LM Studio (llama.cpp
 *  engine) answers an over-long prompt with 400 and
 *  `{"error":{"message":"request (17447 tokens) exceeds the available context
 *  size (16384 tokens), try increasing it","type":"exceed_context_size_error",
 *  "n_prompt_tokens":17447,"n_ctx":16384}}`; other errors arrive as
 *  `{"error":{"message":…}}` or `{"error":"…"}`. */
export interface ChatErrorBody {
  message: string | null;
  type: string | null;
  promptTokens: number | null;
  contextTokens: number | null;
}

export function parseChatErrorBody(text: string, unwrap = true): ChatErrorBody {
  const out: ChatErrorBody = { message: null, type: null, promptTokens: null, contextTokens: null };
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON — use raw text */ }
  const err = parsed && typeof parsed === 'object' ? (parsed as { error?: unknown }).error : undefined;
  if (typeof err === 'string') {
    out.message = err;
  } else if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    if (typeof e.message === 'string') out.message = e.message;
    if (typeof e.type === 'string') out.type = e.type;
    else if (typeof e.code === 'string') out.type = e.code;
    if (typeof e.n_prompt_tokens === 'number') out.promptTokens = e.n_prompt_tokens;
    if (typeof e.n_ctx === 'number') out.contextTokens = e.n_ctx;
  } else if (parsed == null && text.trim()) {
    out.message = text.trim().slice(0, 500);
  }
  // LM Studio can wrap a llama.cpp error object inside an SSE message string.
  const nested = out.message?.match(/^Engine protocol predict request returned 400:\s*(\{.*\})\s*$/s);
  if (unwrap && nested) {
    const inner = parseChatErrorBody(nested[1]!, false);
    if (isContextOverflow(inner)) return inner;
  }
  // Fall back to the message text for the token counts — LM Studio doesn't
  // always forward llama.cpp's structured fields.
  const m = out.message?.match(/\((\d+) tokens\)[^(]*context size \((\d+) tokens\)/i);
  if (m) {
    out.promptTokens ??= Number(m[1]);
    out.contextTokens ??= Number(m[2]);
  }
  return out;
}

function isContextOverflow(b: ChatErrorBody): boolean {
  return (
    b.type === 'exceed_context_size_error' ||
    /exceeds the available context size/i.test(b.message ?? '')
  );
}

const fmtTokens = (n: number): string => n.toLocaleString('en-US');

/** Build the LMStudioError for a non-2xx chat-completion response, keeping
 *  LM Studio's own explanation instead of only the status code. */
async function chatHttpError(resp: StreamResponse, label = 'LM Studio'): Promise<LMStudioError> {
  const base = `${label} ${resp.status} on /v1/chat/completions`;
  const text = await resp.text().catch(() => '');
  const body = parseChatErrorBody(text);
  if (isContextOverflow(body)) {
    return new ContextOverflowError(body.promptTokens, body.contextTokens, base);
  }
  return new LMStudioError(body.message ? `${base}: ${body.message}` : base);
}

// Detect degenerate "stuck in a loop" model output — the same short phrase
// repeated until the token budget (or request timeout) runs out. Such loops
// collapse lexical variety to near zero, so a low unique-word ratio over a long
// output is a reliable signal. Short outputs (a one-line answer, a small JSON
// action-item array) are left unjudged so we never false-positive on them.
export function looksDegenerate(text: string): boolean {
  const words = text.trim().split(/\s+/);
  if (words.length < 400) return false;
  const uniqueRatio = new Set(words).size / words.length;
  return uniqueRatio < 0.18;
}

// Reasoning models (Qwen3, DeepSeek-R1, gpt-oss, etc.) emit their chain of
// thought in <think>…</think> blocks. LM Studio returns the full text
// including those blocks. Strip them so summaries and action items aren't
// polluted with reasoning. Also drop an unclosed trailing <think> (happens
// on truncation / mid-stream).
export function stripThinking(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/i, '')
    .trim();
}
