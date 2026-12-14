import { describe, it, expect, vi } from 'vitest';
import { ContextOverflowError } from '../lm-studio/client.js';
import { extractJsonBlock, parseNarrativeResponse, buildUserPrompt, createNarrativeGenerator } from './prompt.js';

describe('extractJsonBlock', () => {
  it('returns the input unchanged when it is already a clean JSON object', () => {
    const raw = '{"narrative":"hi","decisions":[]}';
    expect(extractJsonBlock(raw)).toBe(raw);
  });

  it('strips a ```json ... ``` code fence', () => {
    const raw = '```json\n{"narrative":"hi","decisions":[]}\n```';
    expect(extractJsonBlock(raw)).toBe('{"narrative":"hi","decisions":[]}');
  });

  it('strips an unlabeled ``` code fence', () => {
    const raw = '```\n{"narrative":"hi","decisions":[]}\n```';
    expect(extractJsonBlock(raw)).toBe('{"narrative":"hi","decisions":[]}');
  });

  it('strips leading prose intro before the first {', () => {
    const raw = 'Sure! Here is the JSON:\n{"narrative":"hi","decisions":[]}';
    expect(extractJsonBlock(raw)).toBe('{"narrative":"hi","decisions":[]}');
  });

  it('strips trailing prose after the closing }', () => {
    const raw = '{"narrative":"hi","decisions":[]}\nLet me know if you need anything else.';
    expect(extractJsonBlock(raw)).toBe('{"narrative":"hi","decisions":[]}');
  });

  it('handles nested braces in narrative without truncating', () => {
    const raw = '{"narrative":"This week we discussed {object} schemas.","decisions":[]}';
    // The walker tracks brace depth so an inner '{' doesn't end the
    // top-level object early. Closing brace count must still match.
    expect(extractJsonBlock(raw)).toBe(raw);
  });
});

describe('parseNarrativeResponse', () => {
  it('parses a clean response', () => {
    const out = parseNarrativeResponse('{"narrative":"focus was Q2","decisions":["X — Mtg A","Y — Mtg B"]}');
    expect(out.narrative).toBe('focus was Q2');
    expect(out.decisions).toEqual(['X — Mtg A', 'Y — Mtg B']);
  });

  it('drops empty / non-string entries from decisions', () => {
    const out = parseNarrativeResponse('{"narrative":"x","decisions":["A","",null,42,"B"]}');
    expect(out.decisions).toEqual(['A', 'B']);
  });

  it('throws when narrative is missing or empty', () => {
    expect(() => parseNarrativeResponse('{"narrative":"","decisions":[]}'))
      .toThrow(/empty narrative/);
    expect(() => parseNarrativeResponse('{"decisions":[]}'))
      .toThrow(/empty narrative/);
  });

  it('throws on invalid JSON with a snippet of the offending text', () => {
    expect(() => parseNarrativeResponse('not json at all'))
      .toThrow(/invalid JSON/);
  });

  it('throws on a non-object response', () => {
    expect(() => parseNarrativeResponse('"just a string"'))
      .toThrow();
  });

  it('parses well-formed themes with source meetings', () => {
    const out = parseNarrativeResponse(JSON.stringify({
      narrative: 'x',
      themes: [
        { title: 'Migration', detail: 'Discussed fixtures.', meetings: ['Eng sync', 'Q2 planning'] },
      ],
      decisions: [],
    }));
    expect(out.themes).toEqual([
      { title: 'Migration', detail: 'Discussed fixtures.', meetings: ['Eng sync', 'Q2 planning'] },
    ]);
  });

  it('defaults themes to [] when the field is missing', () => {
    const out = parseNarrativeResponse('{"narrative":"x","decisions":[]}');
    expect(out.themes).toEqual([]);
  });

  it('drops themes missing a title or detail and coerces meetings', () => {
    const out = parseNarrativeResponse(JSON.stringify({
      narrative: 'x',
      themes: [
        { title: 'Good', detail: 'has both', meetings: ['A', '', 3, 'B'] },
        { title: '', detail: 'no title' },
        { title: 'no detail' },
        { detail: 'no title either' },
        'not an object',
      ],
      decisions: [],
    }));
    expect(out.themes).toEqual([
      { title: 'Good', detail: 'has both', meetings: ['A', 'B'] },
    ]);
  });

  it('defaults a theme with no meetings array to an empty list', () => {
    const out = parseNarrativeResponse(JSON.stringify({
      narrative: 'x',
      themes: [{ title: 'T', detail: 'D' }],
      decisions: [],
    }));
    expect(out.themes[0]!.meetings).toEqual([]);
  });
});

describe('parseNarrativeResponse — truncated output (salvage + clear error)', () => {
  it('salvages the narrative and complete themes when cut off mid-theme', () => {
    // The model hit the token cap partway through the SECOND theme's detail.
    // narrative + the first (complete) theme fully emitted before the cut.
    const truncated =
      '{"narrative":"Full narrative for the week.","themes":[' +
      '{"title":"T1","detail":"D1","meetings":["A"]},' +
      '{"title":"T2","detail":"par';
    const out = parseNarrativeResponse(truncated);
    expect(out.narrative).toBe('Full narrative for the week.');
    expect(out.themes).toEqual([
      { title: 'T1', detail: 'D1', meetings: ['A'] },
    ]);
  });

  it('salvages the narrative when cut off right after it, before themes', () => {
    const truncated = '{"narrative":"Done for the week.","themes":[';
    const out = parseNarrativeResponse(truncated);
    expect(out.narrative).toBe('Done for the week.');
    expect(out.themes).toEqual([]);
  });

  it('throws an actionable "cut off" error when truncated mid-narrative', () => {
    const truncated = '{"narrative":"This week was focused on the infra';
    expect(() => parseNarrativeResponse(truncated)).toThrow(/cut off/i);
  });

  it('still throws the generic invalid-JSON error for non-truncated garbage', () => {
    // Balanced/complete-but-malformed input is NOT truncation — keep the
    // original message so we don't mislabel a genuine parse failure.
    expect(() => parseNarrativeResponse('not json at all')).toThrow(/invalid JSON/);
  });
});

describe('buildUserPrompt', () => {
  it('lays out meetings and actions in a stable readable shape', () => {
    const out = buildUserPrompt({
      weekLabel: 'Apr 21 – 25, 2026',
      meetings: [
        { title: 'Q2 planning', startedAt: '2026-04-21T10:00:00Z', durationS: 45 * 60, summaryMd: '## Overview\nDiscussed roadmap.' },
      ],
      openActions: [
        { owner: 'You', text: 'Send SOC2 doc', due: '2026-04-25' },
      ],
    });
    expect(out).toContain('Q2 planning');
    expect(out).toContain('Discussed roadmap');
    expect(out).toContain('[You] Send SOC2 doc');
    expect(out).toContain('Apr 21 – 25, 2026');
  });

  it('prints "(no meetings this week)" when the week is empty', () => {
    const out = buildUserPrompt({
      weekLabel: 'Apr 28 – May 2, 2026',
      meetings: [],
      openActions: [],
    });
    expect(out).toContain('(no meetings this week)');
    expect(out).toContain('(none)'); // for actions
  });
});

describe('createNarrativeGenerator', () => {
  const busyWeek = {
    weekLabel: 'Week 12',
    meetings: [
      { title: 'Planning', startedAt: 'Monday', durationS: 60, summaryMd:
        '## Overview\nNew release.\n## Discussion\n' + 'Additional details. '.repeat(5000) + '\n## Decisions\nShip on Friday.' },
      { title: 'Wrap up', startedAt: 'Friday', durationS: 60, summaryMd: 'Prepare the documentation.' },
    ],
    openActions: [{ owner: 'Alice', text: 'Publish the release notes', due: 'Friday' }],
  };
  const overflow = new ContextOverflowError(34445, 32768, 'LM Studio');

  it('retries with shorter notes while retaining meetings, decisions and complete actions', async () => {
    const chat = vi.fn().mockRejectedValueOnce(overflow).mockResolvedValueOnce('{"narrative":"Weekly report"}');
    const generate = createNarrativeGenerator({ chat } as never, () => 'model');
    expect(await generate(busyWeek)).toMatchObject({ narrative: 'Weekly report', usedExcerpts: true });
    expect(chat).toHaveBeenCalledTimes(2);
    const [original, shorter] = chat.mock.calls.map(([call]) => call.messages[1].content);
    expect(original).toBe(buildUserPrompt(busyWeek));
    expect(shorter.length).toBeLessThan(original.length * 0.75);
    for (const snippet of ['Planning', 'New release.', 'Ship on Friday.', 'Wrap up', 'Prepare the documentation.',
      '[Alice] Publish the release notes (due Friday)']) expect(shorter).toContain(snippet);
  });

  it('never loops on overflow or repeats a request it cannot shorten', async () => {
    const chat = vi.fn().mockRejectedValue(overflow);
    const generate = createNarrativeGenerator({ chat } as never, () => 'model');
    await expect(generate(busyWeek)).rejects.toThrow(/Even with shorter meeting excerpts/);
    expect(chat).toHaveBeenCalledTimes(2);
    chat.mockClear();
    await expect(generate({ ...busyWeek, meetings: busyWeek.meetings.slice(1) })).rejects.toBe(overflow);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('does not retry a missing model as a context failure', async () => {
    const chat = vi.fn().mockRejectedValue(Error('No model loaded'));
    await expect(createNarrativeGenerator({ chat } as never, () => 'model')(busyWeek)).rejects.toThrow('No model loaded');
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('does not impose a small max_tokens cap (reasoning models need room to think)', async () => {
    // Regression guard for the 1.5.0 bug: a 2000-token cap was consumed
    // entirely by a reasoning model's reasoning_content, leaving content
    // empty (finish_reason="length"). The narrative call must leave the
    // token budget effectively uncapped so the model can finish.
    const chat = vi.fn(async () => '{"narrative":"x","themes":[],"decisions":[]}');
    const gen = createNarrativeGenerator({ chat } as never, () => 'some-model');
    await gen({ weekLabel: 'W', meetings: [], openActions: [] });
    expect(chat).toHaveBeenCalledTimes(1);
    const arg = chat.mock.calls[0]![0] as { maxTokens?: number };
    // Either unset (preferred) or generously high — never a small cap.
    expect(arg.maxTokens === undefined || arg.maxTokens >= 8000).toBe(true);
  });

  it('forbids reasoning preamble so reasoning models emit the JSON directly', async () => {
    // Regression guard: extracting.ts hit this exact failure — a reasoning
    // model (Gemma 4-class) restates the input and burns its whole token
    // budget before ever emitting the answer. maxTokens and disableThinking
    // are already generous here; the missing piece was the system prompt
    // never forbidding the preamble outright the way ACTION_ITEM_SYSTEM_PROMPT
    // does. Guard both the "no preamble" instruction and that the JSON-only
    // contract survives it.
    const chat = vi.fn(async () => '{"narrative":"x","themes":[],"decisions":[]}');
    const gen = createNarrativeGenerator({ chat } as never, () => 'some-model');
    await gen({ weekLabel: 'W', meetings: [], openActions: [] });
    const arg = chat.mock.calls[0]![0] as { messages: { content: string }[] };
    const systemPrompt = arg.messages[0]!.content;
    expect(systemPrompt).toContain('Do NOT think out loud');
    expect(systemPrompt).toContain('skip your chain-of-thought');
    expect(systemPrompt).toContain('Output ONLY the JSON object');
  });
});
