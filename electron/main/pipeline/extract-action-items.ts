// electron/main/pipeline/extract-action-items.ts
//
// The ONE place the "extract action items from summary.md" behavior lives.
// Two callers share it: the pipeline's extract stage (stages/extracting.ts)
// and the state-neutral `action-items:reextract` IPC handler — previously
// copy-pasted twins with a "keep them in lockstep" comment doing the
// lockstep-keeping by hand.
//
// Why the summary and not the transcript: summary.md is 10–30x smaller, which
// keeps 12B-class reasoning models (Gemma 4, Qwen3) from burning their whole
// token budget "thinking" about a transcript-sized input. The summary prompt's
// Action Items rule is recall-oriented specifically so this step has
// everything it needs; deliberately NO transcript fallback — that would
// silently reintroduce the failing path.
import fs from 'node:fs';
import path from 'node:path';
import { ACTION_ITEM_SYSTEM_PROMPT } from './prompts.js';
import { parseActionItemsLoose } from '../lib/action-item-schema.js';
import { matchSourceQuotes } from '../lib/action-item-source.js';
import type { LMStudioClient } from '../lm-studio/client.js';
import type { SettingsRepo } from '../storage/settings-repo.js';
import type { ActionItemsRepo, ActionItemWithSource } from '../storage/action-items-repo.js';

/** Output cap for the extraction call. The JSON answer is tiny, but Gemma 4
 *  ignores thinking suppression and deliberates heavily on the action-item
 *  rules. Production runs on 2026-07-28/29 repeatedly exhausted the old 4000
 *  cap at ~2200 reasoning words with no answer; a fresh sample eventually
 *  succeeded, proving memory was not the problem. 6000 gives that measured tail
 *  room to finish while genuine runaways remain bounded by two temperature-
 *  shifted re-samples, the degenerate-output check, and the client's time limits. */
export const EXTRACT_MAX_TOKENS = 6000;

export interface ExtractActionItemsDeps {
  signal?: AbortSignal;
  lmStudio: Pick<LMStudioClient, 'chat'>;
  /** Wakes a managed LLM provider on demand; no-op for user-managed ones. */
  llmSupervisor: { ensureReady(signal?: AbortSignal): Promise<void> };
  settings: Pick<SettingsRepo, 'get'>;
  actionItems: Pick<ActionItemsRepo, 'replaceForMeeting'>;
  /** Optional log hook for each re-sample retry (the caller has a logger; this
   *  module doesn't), so the otherwise-invisible retry is observable. */
  onResample?: (retry: number, reasoningWords: number) => void;
  beforeReplace?: () => void;
  /** Fired when the first extraction parses to zero items even though the
   *  summary visibly contains Action Items bullets, and a one-shot warmer
   *  retry is being attempted. */
  onZeroItemsRetry?: () => void;
}

/** A conservative retry heuristic, not proof that the model missed an item.
 * Ignore explicit empty-section placeholders, without reading later sections. */
export function summaryClaimsActionItems(summary: string): boolean {
  const m = summary.match(/^##[ \t]+Action Items[ \t]*\r?$([\s\S]*?)(?=^#{1,2}[ \t]|$(?![\s\S]))/im);
  if (!m) return false;
  return m[1]!
    .split('\n')
    .some((line) => {
      const bullet = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)$/);
      return !!bullet && !/^(?:\(?none\)?|no action items(?: identified)?|n\/a)[.!]?$/i.test(bullet[1]!.trim());
    });
}

/** Run the extraction against the meeting folder's saved summary.md, persist
 *  the result (action-items.json + repo), and return the items. Attaches
 *  source-quote provenance by matching each item back to the verbatim summary
 *  bullet it was reworded from (pure/LLM-free; unmatched items get null and
 *  simply show no "show source" affordance).
 *
 *  `missingSummaryHint` finishes the error when summary.md is absent/empty —
 *  the right next step differs by caller (pipeline: re-run processing;
 *  re-extract button: save a summary first). */
export async function proposeActionItems(
  deps: ExtractActionItemsDeps,
  meetingId: string,
  folder: string,
  missingSummaryHint: string,
): Promise<ActionItemWithSource[]> {
  const summaryPath = path.join(folder, 'summary.md');
  const summary = fs.existsSync(summaryPath) ? fs.readFileSync(summaryPath, 'utf8').trim() : '';
  if (!summary) {
    throw new Error(`summary.md is missing or empty — ${missingSummaryHint}`);
  }
  await deps.llmSupervisor.ensureReady(deps.signal);
  const runExtraction = async (temperature: number): Promise<string> =>
    deps.lmStudio.chat({
      model: deps.settings.get('llmModel'),
      signal: deps.signal,
      temperature,
      disableThinking: deps.settings.get('disableThinking'),
      reasoningEffort: deps.settings.get('reasoningEffort'),
      maxTokens: EXTRACT_MAX_TOKENS,
      // Extract spirals too (Gemma's reasoning is intermittent). temperature 0
      // makes a plain retry deterministic — useless — so the client raises the
      // temperature on each re-sample to break the loop. See summarize.
      resampleRetries: 2,
      onResample: deps.onResample,
      messages: [
        { role: 'system', content: ACTION_ITEM_SYSTEM_PROMPT },
        { role: 'user', content: summary },
      ],
    });
  let raw = await runExtraction(0);
  let items = matchSourceQuotes(parseActionItemsLoose(raw), summary);
  // Zero items from a summary whose Action Items section is plainly
  // non-empty means the model flubbed the JSON (small models do this
  // silently), not that the meeting had nothing actionable. One warmer
  // retry breaks the deterministic failure before we accept the empty
  // result. Observed with mistral-7b: fine prose summary, 0/3 extracted.
  if (items.length === 0 && summaryClaimsActionItems(summary)) {
    deps.onZeroItemsRetry?.();
    raw = await runExtraction(0.4);
    items = matchSourceQuotes(parseActionItemsLoose(raw), summary);
  }
  if (items.length === 0 && summaryClaimsActionItems(summary)) {
    throw new Error('Action items could not be extracted after retry. Existing items were kept. Try Re-extract or a stronger model.');
  }
  deps.signal?.throwIfAborted();
  return items;
}

export async function extractActionItemsFromSummary(deps: ExtractActionItemsDeps,meetingId:string,folder:string,missingSummaryHint:string): Promise<{count:number}>{
  const items=await proposeActionItems(deps,meetingId,folder,missingSummaryHint);
  deps.signal?.throwIfAborted();
  deps.beforeReplace?.();
  fs.writeFileSync(path.join(folder, 'action-items.json'), JSON.stringify(items, null, 2));
  deps.actionItems.replaceForMeeting(meetingId, items);
  return { count: items.length };
}
