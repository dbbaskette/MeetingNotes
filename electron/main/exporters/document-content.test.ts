import { describe, expect, it } from 'vitest';
import { notesWithoutActionItems, presetNotes } from './document-content.js';

describe('document sections', () => {
  it('recognizes formatted, indented and setext action headings and nested sections', () => {
    const source = [
      '## Overview', '', 'Keep this.', '', '  ## **Action Items** (2):', 'Remove me.',
      '### Assigned', 'Remove me too.', '## Decisions', 'Ship.', '',
      'Action items', '------------', '', '- Old task', '', '# References', 'Read on.',
    ].join('\r\n');
    expect(notesWithoutActionItems(source)).toBe('## Overview\r\n\r\nKeep this.\r\n\r\n## Decisions\r\nShip.\r\n\r\n# References\r\nRead on.');
  });

  it('leaves code examples, blockquotes, list headings and similarly named sections alone', () => {
    const source = [
      '    ## Action Items', '', '~~~~', '## Action Items', '~~~', '## Action Items', '~~~~', '',
      '> ## Action Items', '> A quote', '', '- ## Action Items', '', '## Action Items Archive', 'History.',
    ].join('\n');
    expect(notesWithoutActionItems(source)).toBe(source);
  });

  it('does not export an empty heading if tasks are the entire summary', () => {
    expect(notesWithoutActionItems('## Action Items\n- Old\n## Action items\n- Another')).toBe('');
  });
});

it('limits each document preset to matching sections and skips nested private material', () => {
  const md = '## Overview\nStart\n### Internal\nPrivate\n## **Decisions**\nShip\n## Action Items\nOld\n## Open questions\nWhen?';
  expect(presetNotes(md, 'decisions')).toBe('## **Decisions**\nShip');
  expect(presetNotes(md, 'customer')).toBe('## Overview\nStart\n\n## **Decisions**\nShip');
  expect(presetNotes(md, 'executive')).toBe('## Overview\nStart\n\n## **Decisions**\nShip\n\n## Open questions\nWhen?');
  expect(presetNotes(md, 'internal')).toBe(notesWithoutActionItems(md));
  expect(presetNotes('Some prose without headings', 'customer')).toBe('');
});
