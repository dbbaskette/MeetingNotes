import fs from 'node:fs';
import path from 'node:path';
import type { ExportInput, Exporter } from './interface.js';
import { buildMeetingMarkdown } from './document-content.js';
export { buildMeetingMarkdown } from './document-content.js';

export class MarkdownExporter implements Exporter {
  name = 'markdown';

  async export(input: ExportInput): Promise<string> {
    const out = input.outputPath ?? path.join(input.meetingFolder, 'exports', 'action-items.md');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, buildMeetingMarkdown(input));
    return out;
  }
}
