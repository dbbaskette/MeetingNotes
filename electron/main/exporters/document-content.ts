import type { DocumentPreset } from '../../shared/export.js';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString } from 'mdast-util-to-string';
import type { ExportInput } from './interface.js';

/** Replace only actual, top-level Action Items sections. Keep examples in
 * fences, block quotes, lists and similarly named sections verbatim. */
export function notesWithoutActionItems(markdown: string): string {
  const kept: string[] = [];
  let start = 0;
  let skippedDepth = 0;
  for (const node of fromMarkdown(markdown).children) {
    if (node.type !== 'heading' || node.position?.start.offset === undefined) continue;
    if (skippedDepth && node.depth > skippedDepth) continue;
    // An ATX heading's position can start after its leading spaces.
    let offset = node.position.start.offset;
    while (offset > 0 && (markdown[offset - 1] === ' ' || markdown[offset - 1] === '\t')) offset--;
    if (skippedDepth) {
      start = offset;
      skippedDepth = 0;
    }
    if (/^action\s+items(?:\s*\(\d+\))?\s*:?$/i.test(toString(node).trim())) {
      kept.push(markdown.slice(start, offset));
      skippedDepth = node.depth;
    }
  }
  if (!skippedDepth) kept.push(markdown.slice(start));
  // Preserve indentation of the first line (e.g. an indented code block).
  return kept.join('').replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
}

// Use the same allowlist for the preview and the final export. End each
// section at the next heading, including subheadings such as Internal risks.
export function presetNotes(markdown: string, preset: DocumentPreset): string {
  const notes = notesWithoutActionItems(markdown);
  if (preset === 'internal') return notes;
  const headings = fromMarkdown(notes).children.filter(node => node.type === 'heading');
  return headings.flatMap((heading, i) => {
    const name = toString(heading).trim().replace(/\s*(?:\(\d+\))?\s*:?$/, '').toLowerCase();
    const keep = /^(?:decisions?|key decisions|decisions made)$/.test(name)
      || (preset !== 'decisions' && /^(?:overview|summary|executive summary)$/.test(name))
      || (preset === 'executive' && /^(?:open|outstanding|unanswered) questions$/.test(name));
    const start = heading.position?.start.offset;
    if (!keep || start === undefined) return [];
    const end = headings[i + 1]?.position?.start.offset;
    return notes.slice(heading.position?.end.offset, end).trim() ? [notes.slice(start, end).trimEnd()] : [];
  }).join('\n\n');
}

export function meetingMetadata({ meetingStartedAt, meetingDurationS }: Pick<ExportInput, 'meetingStartedAt' | 'meetingDurationS'>): string {
  const details: string[] = [];
  if (meetingStartedAt && Number.isFinite(Date.parse(meetingStartedAt))) {
    details.push(new Date(meetingStartedAt).toLocaleDateString('en-US', {
      month: 'long', day: 'numeric', year: 'numeric',
    }));
  }
  if (meetingDurationS && meetingDurationS > 0 && Number.isFinite(meetingDurationS)) {
    const minutes = Math.round(meetingDurationS / 60);
    const hours = Math.floor(minutes / 60);
    if (!minutes) details.push('Under 1 min');
    else if (!hours) details.push(`${minutes} min`);
    else details.push(`${hours} hr` + (minutes % 60 ? ` ${minutes % 60} min` : ''));
  }
  return details.join(' · ');
}

export function buildMeetingMarkdown(input: ExportInput): string {
  return documentMarkdown(input.meetingTitle, notesWithoutActionItems(input.summaryMd ?? ''), input.items);
}

/** Markdown file and Google Drive payload, also shown in the preview. */
export function documentMarkdown(title: string, summary: string, items: ExportInput['items']): string {
  const lines = [`# ${title}`, ''];
  if (summary) lines.push(summary, '');
  if (items.length > 0) lines.push('## Action Items', '');
  for (const it of items) {
    const box = it.status === 'done' ? '[x]' : '[ ]';
    const parts = [it.text];
    if (it.ownerName) parts.push(it.ownerName);
    if (it.dueDate) parts.push(`due ${it.dueDate}`);
    lines.push(`- ${box} ${parts.join(' — ')}`);
  }
  return lines.join('\n');
}
