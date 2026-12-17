// Exercise the shipped exporter in Chromium with synthetic notes only.
import { app } from 'electron';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PdfExporter } from '../../dist/electron/main/exporters/pdf.js';

const folder = mkdtempSync(join(tmpdir(), 'meetingnotes-pdf-'));
app.setPath('userData', folder);
app.on('window-all-closed', () => {}); // Allow the file write to finish.
setTimeout(() => app.exit(1), 60_000);

const rows = Array.from({ length: 54 }, (_, index) =>
  `| Station ${index + 1} | ${index % 3 === 0 ? 'Needs a second sign' : 'Ready'} | ${index + 2} |`);

app.whenReady().then(async () => {
  const outputPath = process.argv[2];
  if (!outputPath) throw new Error('Pass a PDF output path');
  await new PdfExporter().export({
    meetingFolder: folder, outputPath,
    meetingTitle: 'Summer reading festival',
    meetingStartedAt: '2026-06-04T09:00:00', meetingDurationS: 2700,
    summaryMd: [
      '## Overview', '',
      'The library will open the courtyard for the first weekend in July. Families can pick up a map at either entrance.', '',
      '- **Friday setup.** Volunteers will mark the walking routes before the tables arrive.',
      '- **Saturday opening.** The first story hour starts at ten in the garden.', '',
      '## Site plan', '', '### Volunteer assignments', '',
      '| Checkpoint | Signage | Team |', '| --- | --- | ---: |', ...rows, '',
      '## Action Items', '', '- Unselected task',
    ].join('\n'),
    items: [
      { id: '1', status: 'open', text: 'Print the maps', ownerName: 'Avery', dueDate: '2026-06-30' },
      { id: '2', status: 'done', text: 'Reserve the courtyard', ownerName: 'Lee', dueDate: null },
    ],
  });
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
