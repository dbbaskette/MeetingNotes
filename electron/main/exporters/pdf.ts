import fs from 'node:fs/promises';
import path from 'node:path';
import { BrowserWindow } from 'electron';
import { micromark } from 'micromark';
import { gfmTable, gfmTableHtml } from 'micromark-extension-gfm-table';
import { pdfStyles } from './pdf-styles.js';
import type { ExportInput, Exporter } from './interface.js';
import { notesWithoutActionItems } from './document-content.js';
export { notesWithoutActionItems } from './document-content.js';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!);
}

function meetingMetadata({ meetingStartedAt, meetingDurationS }: ExportInput): string {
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

export function renderMeetingPdfHtml(input: ExportInput): string {
  const title = input.meetingTitle.trim() || 'Meeting notes';
  const notes = notesWithoutActionItems(input.summaryMd ?? '');
  const notesHtml = notes ? micromark(notes, {
    allowDangerousHtml: false, allowDangerousProtocol: false,
    extensions: [gfmTable()], htmlExtensions: [gfmTableHtml()],
  }) : '';
  const itemsHtml = input.items.length > 0
    ? `<section class="actions"><h2>Action items</h2><ul>${input.items.map((item) => {
      const details = [item.ownerName, item.dueDate ? `Due ${item.dueDate}` : null].filter(Boolean);
      return `<li><span class="box">${item.status === 'done' ? '✓' : ''}</span><span><strong>${escapeHtml(item.text)}</strong>${details.length ? `<small>${escapeHtml(details.join(' · '))}</small>` : ''}</span></li>`;
    }).join('')}</ul></section>`
    : '';
  return `<!doctype html><html lang="en"><head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
    <title>${escapeHtml(title)}</title>
    <style>${pdfStyles(title)}</style>
  </head><body>
    <header>
      <div class="masthead">
        <svg viewBox="0 0 34 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round">
          <path d="M2 10v4 M7 6v12 M12 2v20 M17 8v8 M22 4v16 M27 8v8 M32 11v2"/>
        </svg>
        <span class="brand">MEETINGNOTES</span>
        <span class="metadata">${meetingMetadata(input)}</span>
      </div>
      <h1>${escapeHtml(title)}</h1>
    </header>
    <article>${notesHtml}</article>${itemsHtml}
  </body></html>`;
}

export class PdfExporter implements Exporter {
  name = 'pdf';

  async export(input: ExportInput): Promise<string> {
    const outputPath = input.outputPath ?? path.join(input.meetingFolder, 'exports', 'notes.pdf');
    const win = new BrowserWindow({ show: false, webPreferences: {
      nodeIntegration: false, contextIsolation: true, sandbox: true,
    } });
    try {
      const html = renderMeetingPdfHtml(input);
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      const pdf = await win.webContents.printToPDF({
        printBackground: true, pageSize: 'A4', preferCSSPageSize: true,
        generateTaggedPDF: true, generateDocumentOutline: true,
      });
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await fs.writeFile(outputPath, pdf);
      return outputPath;
    } finally {
      win.destroy();
    }
  }
}
