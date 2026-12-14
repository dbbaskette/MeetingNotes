import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  LMStudioClient, ContextOverflowError, stripThinking, looksDegenerate, parseChatErrorBody, CONTEXT_OVERFLOW_MARKER, effortForModel,
} from './client.js';

vi.mock('undici', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  fetch: (url: string, init: RequestInit) => fetchMock(url, init),
}));

// Chat and /v1/models requests go to fetchMock; LM Studio's model list
// (/api/v1/models, read for each model's reasoning levels) goes to
// modelsMock, which answers 404 ("not listed") unless a test says otherwise,
// so call counts on fetchMock stay about chat requests only.
let fetchMock: ReturnType<typeof vi.fn>;
let modelsMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  modelsMock = vi.fn(async () => new Response('{}', { status: 404 }));
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    String(url).endsWith('/api/v1/models') ? modelsMock(url, init) : fetchMock(url, init));
});
afterEach(() => vi.unstubAllGlobals());

const enc = new TextEncoder();
/** A streamed (SSE) chat answer. Each event is sent `delayMs` after the
 *  previous one; with `hang` the stream then stays open without closing. */
function sse(events: (object | string)[], opts: { delayMs?: number; hang?: boolean } = {}): Response {
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (i >= events.length) {
        if (opts.hang) return new Promise<void>(() => {});
        controller.close();
        return;
      }
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      const e = events[i++]!;
      controller.enqueue(enc.encode(`data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`));
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const delta = (d: { content?: string; reasoning_content?: string; role?: string }, finish?: string) => ({
  choices: [{ delta: d, finish_reason: finish ?? null }],
});
const lmModels = (models: { key: string; allowed?: string[] }[]) =>
  new Response(JSON.stringify({
    models: models.map((m) => ({
      key: m.key,
      capabilities: m.allowed ? { reasoning: { allowed_options: m.allowed, default: 'high' } } : {},
    })),
  }), { status: 200 });
const okJson = () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }), { status: 200 });
const sentBody = (n = 0) => JSON.parse((fetchMock.mock.calls[n]![1] as RequestInit).body as string) as Record<string, unknown>;

describe('LMStudioClient.listModels', () => {
  it('returns model IDs from /v1/models', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [{ id: 'whisper-large-v3' }, { id: 'llama-3.1-8b' }],
        }),
        { status: 200 },
      ),
    );
    const c = new LMStudioClient('http://localhost:1234');
    expect(await c.listModels()).toEqual(['whisper-large-v3', 'llama-3.1-8b']);
  });

  it('throws descriptive error on network failure', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const c = new LMStudioClient('http://localhost:1234');
    await expect(c.listModels()).rejects.toThrow(/LM Studio/);
  });
});

describe('LMStudioClient.chat', () => {
  it('POSTs JSON to /v1/chat/completions and returns assistant content', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Summary text' } }],
        }),
        { status: 200 },
      ),
    );
    const c = new LMStudioClient('http://localhost:1234');
    const result = await c.chat({
      model: 'llama-3.1-8b',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.2,
    });
    expect(result).toBe('Summary text');
  });

  it('sends reasoning_effort=none and chat_template_kwargs when disableThinking is set', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }),
        { status: 200 },
      ),
    );
    const c = new LMStudioClient('http://localhost:1234');
    await c.chat({
      model: 'thinkingmachines/inkling-2-mini',
      messages: [{ role: 'user', content: 'hi' }],
      disableThinking: true,
    });
    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse((init as RequestInit).body as string) as {
      reasoning_effort?: string;
      chat_template_kwargs?: { enable_thinking?: boolean; reasoning_effort?: string };
    };
    expect(body.reasoning_effort).toBe('none');
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false, reasoning_effort: 'none' });
  });

  it('sends reasoning_effort cap (minimal/low) without enable_thinking=false', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }),
        { status: 200 },
      ),
    );
    const c = new LMStudioClient('http://localhost:1234');
    await c.chat({
      model: 'thinkingmachines/inkling-2-mini',
      messages: [{ role: 'user', content: 'hi' }],
      reasoningEffort: 'minimal',
    });
    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse((init as RequestInit).body as string) as {
      reasoning_effort?: string;
      chat_template_kwargs?: { enable_thinking?: boolean; reasoning_effort?: string };
    };
    expect(body.reasoning_effort).toBe('minimal');
    expect(body.chat_template_kwargs).toEqual({ reasoning_effort: 'minimal' });
  });

  it('omits reasoning_effort and chat_template_kwargs entirely when default/unset', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }),
        { status: 200 },
      ),
    );
    const c = new LMStudioClient('http://localhost:1234');
    await c.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse((init as RequestInit).body as string) as Record<string, unknown>;
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body).not.toHaveProperty('chat_template_kwargs');
  });

  it('strips <think>…</think> blocks from reasoning-model output', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '<think>the user wants a summary. I should focus on…</think>\n\n## Overview\nReal content here.',
            },
          }],
        }),
        { status: 200 },
      ),
    );
    const c = new LMStudioClient('http://localhost:1234');
    const result = await c.chat({
      model: 'qwen3-14b',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(result).not.toMatch(/<think>/);
    expect(result).toContain('## Overview');
  });
});

describe('LMStudioClient.chat — timeout & runaway handling', () => {
  it('fails FAST on an AbortSignal timeout (DOMException "TimeoutError") without retrying', async () => {
    // AbortSignal.timeout() rejects with a TimeoutError, NOT an AbortError. The
    // client must treat that as a hard timeout (fail fast), not a transient
    // network blip to retry — retrying just doubles a 10-minute wait.
    const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    fetchMock.mockRejectedValue(timeoutErr);
    const c = new LMStudioClient('http://localhost:1234');
    await expect(
      c.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toThrow(/timed out/i);
    expect(fetchMock).toHaveBeenCalledTimes(1); // no retry on a timeout
  });

  it('reports a REASONING runaway (empty content, budget spent thinking) — not a GPU-memory error', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'length',
              message: {
                role: 'assistant',
                content: '',
                reasoning_content: 'Goal: extract action items from the transcript. '.repeat(300),
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const c = new LMStudioClient('http://localhost:1234');
    const err: Error = await c
      .chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] })
      .catch((e) => e);
    expect(err.message).toMatch(/reasoning|thinking|no answer/i);
    expect(err.message).not.toMatch(/GPU memory/i);
  });

  it('still reports a true OOM when BOTH content and reasoning come back empty', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '', reasoning_content: '' } }],
        }),
        { status: 200 },
      ),
    );
    const c = new LMStudioClient('http://localhost:1234');
    const err: Error = await c
      .chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] })
      .catch((e) => e);
    expect(err.message).toMatch(/GPU memory/i);
  });

  // Gemma 4's reasoning length is intermittent/heavy-tailed: most samples
  // reason a few hundred words and answer fine, but one occasionally spirals
  // past the token budget and returns empty content. It can't be suppressed
  // (Gemma ignores enable_thinking and has no thinking-budget knob), so the
  // fix is to re-sample the rare spiral rather than hard-fail.
  const reasoningRunaway = () =>
    new Response(
      JSON.stringify({
        choices: [{
          finish_reason: 'length',
          message: { role: 'assistant', content: '', reasoning_content: 'thinking about the meeting. '.repeat(300) },
        }],
      }),
      { status: 200 },
    );
  const goodSummary = () =>
    new Response(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '## Overview\nAll good.' } }],
      }),
      { status: 200 },
    );

  it('re-samples past an intermittent reasoning runaway when resampleRetries > 0', async () => {
    fetchMock.mockResolvedValueOnce(reasoningRunaway()).mockResolvedValueOnce(goodSummary());
    const c = new LMStudioClient('http://localhost:1234');
    const result = await c.chat({
      model: 'm', messages: [{ role: 'user', content: 'hi' }], resampleRetries: 2,
    });
    expect(result).toContain('## Overview');
    expect(fetchMock).toHaveBeenCalledTimes(2); // spiral, then a clean re-sample
  });

  it('surfaces the reasoning error only after exhausting resampleRetries', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(reasoningRunaway())); // fresh response per call; every sample spirals
    const c = new LMStudioClient('http://localhost:1234');
    const onResample = vi.fn();
    const err: Error = await c
      .chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }], resampleRetries: 2, onResample })
      .catch((e) => e);
    expect(err.message).toMatch(/no answer|thinking/i);
    expect(fetchMock).toHaveBeenCalledTimes(3); // initial + 2 retries
    expect(onResample).toHaveBeenCalledTimes(2);
  });

  it('re-samples at a higher temperature so a temperature-0 caller actually diverges', async () => {
    // Extract runs at temperature 0 (deterministic), so a plain re-issue would
    // reproduce the exact same spiral — measured 4/4 identical 1157-word spirals
    // on the real failing summary. The retry must raise the temperature to break
    // the deterministic path.
    fetchMock.mockResolvedValueOnce(reasoningRunaway()).mockResolvedValueOnce(goodSummary());
    const c = new LMStudioClient('http://localhost:1234');
    await c.chat({
      model: 'm', temperature: 0, messages: [{ role: 'user', content: 'hi' }], resampleRetries: 1,
    });
    const firstBody = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body);
    const retryBody = JSON.parse((fetchMock.mock.calls[1]![1] as { body: string }).body);
    expect(firstBody.temperature).toBe(0); // original request unchanged
    expect(retryBody.temperature).toBeGreaterThanOrEqual(0.5); // retry diverges
  });

  it('does NOT retry by default so the health-check canary still detects a loop', async () => {
    fetchMock.mockResolvedValueOnce(reasoningRunaway());
    const c = new LMStudioClient('http://localhost:1234');
    await expect(
      c.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toThrow(/no answer|thinking/i);
    expect(fetchMock).toHaveBeenCalledTimes(1); // no resample without the opt-in
  });

  it('does NOT re-sample a true OOM even with resampleRetries set', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(
      new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '', reasoning_content: '' } }] }),
        { status: 200 },
      ),
    ));
    const c = new LMStudioClient('http://localhost:1234');
    const err: Error = await c
      .chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }], resampleRetries: 2 })
      .catch((e) => e);
    expect(err.message).toMatch(/GPU memory/i);
    expect(fetchMock).toHaveBeenCalledTimes(1); // OOM isn't a re-sampleable condition
  });

  it('rejects degenerate / looping output with an actionable error', async () => {
    const loop = '## Overview\n' + 'much more detailed and '.repeat(900);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: loop } }] }),
        { status: 200 },
      ),
    );
    const c = new LMStudioClient('http://localhost:1234');
    await expect(
      c.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toThrow(/repetit|looping/i);
  });

  it('aborts immediately without 2s retry or false timeout when caller signal aborts with custom Error', async () => {
    const controller = new AbortController();
    const cancelReason = new Error('Processing cancelled by you.');
    fetchMock.mockImplementationOnce(async () => {
      controller.abort(cancelReason);
      throw cancelReason;
    });
    const c = new LMStudioClient('http://localhost:1234');
    const started = Date.now();
    await expect(
      c.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }], signal: controller.signal }),
    ).rejects.toThrow('Processing cancelled by you.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('uses the configured provider label in error messages', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const c = new LMStudioClient('http://127.0.0.1:11434', () => 'Ollama');
    await expect(c.listModels()).rejects.toThrow(/Ollama unreachable at http:\/\/127\.0\.0\.1:11434/);
  });
});

describe('LMStudioClient.chat — HTTP errors', () => {
  const chat = () =>
    new LMStudioClient('http://localhost:1234').chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });

  it('explains a context-size 400 with the prompt and loaded-context sizes', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 400,
            message: 'request (17447 tokens) exceeds the available context size (16384 tokens), try increasing it',
            type: 'exceed_context_size_error',
            n_prompt_tokens: 17447,
            n_ctx: 16384,
          },
        }),
        { status: 400 },
      ),
    );
    const err = await chat().catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    const msg = (err as Error).message;
    expect(msg).toContain('The prompt is 17,447 tokens but the model is loaded with 16,384 tokens of context');
    expect(msg).toContain(CONTEXT_OVERFLOW_MARKER);
    expect(msg).toContain('Settings → Advanced');
    expect(msg).toContain('LM Studio 400 on /v1/chat/completions');
    expect(fetchMock).toHaveBeenCalledTimes(1); // a 400 is never retried
  });

  it('recognises the overflow from the message text when only a string error is sent', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: 'request (20000 tokens) exceeds the available context size (8192 tokens), try increasing it' }),
        { status: 400 },
      ),
    );
    await expect(chat()).rejects.toThrow(/20,000 tokens but the model is loaded with 8,192 tokens of context/);
  });

  it('keeps LM Studio\'s message for other 4xx/5xx errors', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Model "m" not found' } }), { status: 404 }),
    );
    await expect(chat()).rejects.toThrow('LM Studio 404 on /v1/chat/completions: Model "m" not found');
  });

  it('falls back to the bare status when the body is empty', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 500 }));
    await expect(chat()).rejects.toThrow(/^LM Studio 500 on \/v1\/chat\/completions$/);
  });
});

describe('parseChatErrorBody', () => {
  it('reads structured llama.cpp fields', () => {
    expect(
      parseChatErrorBody(JSON.stringify({ error: { message: 'x', type: 'exceed_context_size_error', n_prompt_tokens: 5, n_ctx: 4 } })),
    ).toEqual({ message: 'x', type: 'exceed_context_size_error', promptTokens: 5, contextTokens: 4 });
  });

  it('keeps a non-JSON body as the message', () => {
    expect(parseChatErrorBody('upstream exploded').message).toBe('upstream exploded');
  });
});

describe('looksDegenerate', () => {
  it('flags a low-variety repetition loop', () => {
    expect(looksDegenerate('own-the-cluster-as-a-service. '.repeat(700))).toBe(true);
    expect(looksDegenerate('much more detailed and '.repeat(900))).toBe(true);
  });
  it('passes a long, lexically varied summary', () => {
    const varied = Array.from({ length: 600 }, (_, i) => `topic${i}`).join(' ');
    expect(looksDegenerate(varied)).toBe(false);
  });
  it('does not judge short outputs (e.g. a small JSON action-item list)', () => {
    expect(looksDegenerate('[{"text":"File the spec","owner":"Me","due_date":null}]')).toBe(false);
  });
});

describe('stripThinking', () => {
  it('removes closed <think> blocks', () => {
    expect(stripThinking('<think>reasoning</think>hello')).toBe('hello');
  });
  it('removes multiple blocks', () => {
    expect(stripThinking('<think>a</think>one<think>b</think>two')).toBe('onetwo');
  });
  it('drops an unclosed trailing <think> block', () => {
    expect(stripThinking('real content<think>truncated reasoning')).toBe('real content');
  });
  it('is a no-op for text without tags', () => {
    expect(stripThinking('## Overview\nstuff')).toBe('## Overview\nstuff');
  });
});

describe('effortForModel', () => {
  const inkling = ['low', 'medium', 'high', 'xhigh'];
  const qwen4 = ['off', 'low', 'high', 'xhigh', 'on'];
  it('keeps a level the model offers', () => {
    expect(effortForModel('none', qwen4)).toBe('none');
    expect(effortForModel('low', inkling)).toBe('low');
  });
  it('raises to the closest level above when the model lacks the one asked for', () => {
    expect(effortForModel('none', inkling)).toBe('low');
    expect(effortForModel('minimal', inkling)).toBe('low');
    expect(effortForModel('minimal', qwen4)).toBe('low');
    expect(effortForModel('low', ['medium', 'high'])).toBe('medium');
  });
  it('sends the request unchanged when levels are unknown or none fits', () => {
    expect(effortForModel('none', null)).toBe('none');
    expect(effortForModel('none', ['on'])).toBe('none');
    expect(effortForModel('low', ['off', 'on'])).toBe('low');
  });
});

describe('LMStudioClient.chat — reasoning level the model offers', () => {
  it('sends low instead of none when LM Studio lists no "off" for the model', async () => {
    modelsMock.mockImplementation(async () => lmModels([
      { key: 'thinkingmachines/inkling-2-mini', allowed: ['low', 'medium', 'high', 'xhigh'] },
    ]));
    fetchMock.mockImplementation(async () => okJson());
    const onEffortAdjusted = vi.fn();
    const c = new LMStudioClient('http://localhost:1234', 'LM Studio', { onEffortAdjusted });
    const input = { model: 'thinkingmachines/inkling-2-mini', messages: [{ role: 'user' as const, content: 'hi' }], reasoningEffort: 'none' as const };
    await c.chat(input);
    await c.chat(input);
    expect(sentBody(0).reasoning_effort).toBe('low');
    expect(sentBody(0).chat_template_kwargs).toEqual({ reasoning_effort: 'low' });
    expect(onEffortAdjusted).toHaveBeenCalledTimes(1); // noted once per model
    expect(onEffortAdjusted).toHaveBeenCalledWith({ model: 'thinkingmachines/inkling-2-mini', requested: 'none', sent: 'low' });
    expect(modelsMock).toHaveBeenCalledTimes(1); // the model list is cached
  });

  it('keeps Off when the model offers it', async () => {
    modelsMock.mockImplementation(async () => lmModels([{ key: 'qwen/qwen4-35b-a3b', allowed: ['off', 'low', 'high', 'xhigh', 'on'] }]));
    fetchMock.mockResolvedValueOnce(okJson());
    const c = new LMStudioClient('http://localhost:1234');
    await c.chat({ model: 'qwen/qwen4-35b-a3b', messages: [{ role: 'user', content: 'hi' }], disableThinking: true });
    expect(sentBody().reasoning_effort).toBe('none');
    expect(sentBody().chat_template_kwargs).toEqual({ enable_thinking: false, reasoning_effort: 'none' });
  });

  it('matches a second loaded copy ("<key>:2") to its model', async () => {
    modelsMock.mockImplementation(async () => lmModels([{ key: 'm', allowed: ['low', 'high'] }]));
    fetchMock.mockResolvedValueOnce(okJson());
    const c = new LMStudioClient('http://localhost:1234');
    await c.chat({ model: 'm:2', messages: [{ role: 'user', content: 'hi' }], reasoningEffort: 'none' });
    expect(sentBody().reasoning_effort).toBe('low');
  });

  it('does not look up levels for "Model default"', async () => {
    fetchMock.mockResolvedValueOnce(okJson());
    const c = new LMStudioClient('http://localhost:1234');
    await c.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }], reasoningEffort: 'default' });
    expect(modelsMock).not.toHaveBeenCalled();
  });

  it('sends the setting unchanged when the model list cannot be read', async () => {
    modelsMock.mockImplementation(async () => { throw new Error('ECONNREFUSED'); });
    fetchMock.mockResolvedValueOnce(okJson());
    const c = new LMStudioClient('http://localhost:1234');
    await c.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }], reasoningEffort: 'none' });
    expect(sentBody().reasoning_effort).toBe('none');
  });
});

describe('LMStudioClient.chat — streamed answers', () => {
  const msgs = [{ role: 'user' as const, content: 'hi' }];
  const fast = { firstTokenMs: 300, stallMs: 250, totalMs: 5000 };

  it('asks for a stream and joins the streamed answer, keeping reasoning apart', async () => {
    fetchMock.mockResolvedValueOnce(sse([
      delta({ role: 'assistant' }),
      delta({ reasoning_content: 'Thinking about ' }),
      delta({ reasoning_content: 'the notes.' }),
      delta({ content: '## Overview\n' }),
      delta({ content: 'All good.' }, 'stop'),
      '[DONE]',
    ]));
    const c = new LMStudioClient('http://localhost:1234');
    expect(await c.chat({ model: 'm', messages: msgs })).toBe('## Overview\nAll good.');
    expect(sentBody().stream).toBe(true);
  });

  it('reads `delta.reasoning` too (Ollama, newer LM Studio)', async () => {
    fetchMock.mockResolvedValueOnce(sse([
      { choices: [{ delta: { reasoning: 'thinking about the meeting. '.repeat(100) }, finish_reason: null }] },
      delta({}, 'length'),
      '[DONE]',
    ]));
    const c = new LMStudioClient('http://localhost:1234');
    await expect(c.chat({ model: 'm', messages: msgs })).rejects.toThrow(/no answer|thinking/i);
  });

  it('lets a slow but steady answer run past the stall limit', async () => {
    const tokens = Array.from({ length: 8 }, (_, i) => delta({ content: `word${i} ` }));
    fetchMock.mockResolvedValueOnce(sse([...tokens, '[DONE]'], { delayMs: 60 })); // ~540 ms in all, gaps of 60 ms
    const c = new LMStudioClient('http://localhost:1234', 'LM Studio', { timeouts: fast });
    expect(await c.chat({ model: 'm', messages: msgs })).toContain('word7');
  });

  it('fails when the model stops writing mid-answer, saying how far it got', async () => {
    fetchMock.mockResolvedValueOnce(sse([delta({ reasoning_content: 'one two three' })], { hang: true }));
    const c = new LMStudioClient('http://localhost:1234', 'LM Studio', { timeouts: fast });
    const err: Error = await c.chat({ model: 'm', messages: msgs }).catch((e) => e);
    expect(err.message).toMatch(/stopped writing/);
    expect(err.message).toMatch(/3 words of reasoning and 0 words of notes/);
    expect(fetchMock).toHaveBeenCalledTimes(1); // a stall is never retried
  });

  it('fails when the model never starts answering; a role-only chunk is not a start', async () => {
    fetchMock.mockResolvedValueOnce(sse([delta({ role: 'assistant' })], { hang: true }));
    const c = new LMStudioClient('http://localhost:1234', 'LM Studio', { timeouts: { ...fast, stallMs: 20 } });
    await expect(c.chat({ model: 'm', messages: msgs })).rejects.toThrow(/didn't start answering/);
  });

  it('fails when no response arrives at all before the first-token limit', async () => {
    fetchMock.mockImplementationOnce(() => new Promise(() => {}));
    const c = new LMStudioClient('http://localhost:1234', 'LM Studio', { timeouts: fast });
    await expect(c.chat({ model: 'm', messages: msgs })).rejects.toThrow(/didn't start answering/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops an answer that is still running at the total limit', async () => {
    const tokens = Array.from({ length: 100 }, () => delta({ reasoning_content: 'more ' }));
    fetchMock.mockResolvedValueOnce(sse(tokens, { delayMs: 10 }));
    const c = new LMStudioClient('http://localhost:1234', 'LM Studio', { timeouts: { ...fast, totalMs: 150 } });
    const err: Error = await c.chat({ model: 'm', messages: msgs }).catch((e) => e);
    expect(err.message).toMatch(/still writing after/);
    expect(err.message).toMatch(/Model thinking/);
  });

  it('reports an error event sent mid-stream', async () => {
    fetchMock.mockResolvedValueOnce(sse([delta({ content: 'Partial' }), { error: { message: 'Model unloaded' } }]));
    const c = new LMStudioClient('http://localhost:1234');
    await expect(c.chat({ model: 'm', messages: msgs })).rejects.toThrow('LM Studio stopped while answering: Model unloaded');
  });

  it('recognises a context error wrapped by the LM Studio streaming engine', async () => {
    const body = JSON.stringify({ error: {
      code: 400, type: 'exceed_context_size_error', n_prompt_tokens: 34445, n_ctx: 32768,
      message: 'request (34445 tokens) exceeds the available context size (32768 tokens), try increasing it',
    } });
    fetchMock.mockResolvedValueOnce(sse([{ error: { message: 'Engine protocol predict request returned 400: ' + body } }]));
    const c = new LMStudioClient('http://localhost:1234');
    const failure = await c.chat({ model: 'm', messages: msgs }).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(ContextOverflowError);
    expect(failure).toMatchObject({ promptTokens: 34445, contextTokens: 32768 });
    expect(String(failure)).toContain('34,445 tokens but the model is loaded with 32,768 tokens of context');
    expect(String(failure)).not.toContain('Engine protocol');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports a connection dropped mid-answer without retrying', async () => {
    let n = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (n++ === 0) controller.enqueue(enc.encode(`data: ${JSON.stringify(delta({ content: 'Partial' }))}\n\n`));
        else controller.error(new TypeError('terminated'));
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
    const c = new LMStudioClient('http://localhost:1234');
    await expect(c.chat({ model: 'm', messages: msgs })).rejects.toThrow(/dropped the connection while the model was answering/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops at once when the caller cancels mid-stream', async () => {
    const controller = new AbortController();
    fetchMock.mockResolvedValueOnce(sse([delta({ content: 'Partial' })], { hang: true }));
    const c = new LMStudioClient('http://localhost:1234');
    const p = c.chat({ model: 'm', messages: msgs, signal: controller.signal });
    setTimeout(() => controller.abort(new Error('Processing cancelled by you.')), 20);
    await expect(p).rejects.toThrow('Processing cancelled by you.');
  });

  it('tells the managed server it is still in use while tokens arrive', async () => {
    fetchMock.mockResolvedValueOnce(sse([delta({ content: 'a ' }), delta({ content: 'b' }, 'stop'), '[DONE]']));
    const onActivity = vi.fn();
    const c = new LMStudioClient('http://localhost:1234', 'LM Studio', { onActivity });
    await c.chat({ model: 'm', messages: msgs });
    expect(onActivity).toHaveBeenCalledTimes(1); // throttled to once per 30 s
  });
});
