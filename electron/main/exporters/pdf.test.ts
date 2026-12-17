import { describe, expect, it } from 'vitest';
import { notesWithoutActionItems, renderMeetingPdfHtml } from './pdf.js';

const base = {
  meetingTitle: 'Design sync',
  meetingFolder: '/tmp/meeting',
  summaryMd: '## Overview\n\nWe agreed on the layout.\n\n## Action Items\n\n- Old task\n\n## Decisions\n\nUse the new layout.',
};

describe('PDF meeting export', () => {
  it('renders aligned Markdown tables with rich text, literal pipes and safe links', () => {
    const html = renderMeetingPdfHtml({
      ...base, items: [],
      summaryMd: [
        '## Results', '', '| Metric | Total |', '| --- | ---: |',
        '| **Seats** \\| active | 42 |',
        '| [unsafe](javascript:alert) | <script> |',
      ].join('\n'),
    });
    expect(html).toContain('<thead>');
    expect(html).toContain('<th align="right">Total</th>');
    expect(html).toContain('<td><strong>Seats</strong> | active</td>');
    expect(html).toContain('<td align="right">42</td>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('javascript:');
  });

  it('uses meeting metadata and prevents title markup from escaping the running header', () => {
    const html = renderMeetingPdfHtml({
      ...base, items: [], meetingTitle: 'A & </style><script>',
      meetingStartedAt: '2026-09-25T12:00:00', meetingDurationS: 5377,
    });
    expect(html).toContain('<title>A &amp; &lt;/style&gt;&lt;script&gt;</title>');
    expect(html).not.toContain('</style><script>');
    expect(html).toContain('September 25, 2026 · 1 hr 30 min');
  });

  it('supports checklist-only exports with missing meeting details', () => {
    const html = renderMeetingPdfHtml({
      ...base, meetingTitle: '  ', meetingStartedAt: 'invalid', meetingDurationS: 0, summaryMd: null,
      items: [{ id: '1', text: 'Follow up', ownerName: null, dueDate: null, status: 'done' }],
    });
    expect(html).toContain('<title>Meeting notes</title>');
    expect(html).toContain('<span class="metadata"></span>');
    expect(html).toContain('<span class="box">✓</span>');
    expect(html).toContain('Follow up');
  });

  it('omits the summary action section when exporting notes only', () => {
    const html = renderMeetingPdfHtml({ ...base, items: [] });
    expect(html).toContain('We agreed on the layout.');
    expect(html).toContain('Use the new layout.');
    expect(html).not.toContain('Old task');
    expect(html).not.toContain('<section class="actions">');
  });

  it('includes only selected action items and escapes user content', () => {
    const html = renderMeetingPdfHtml({
      ...base,
      meetingTitle: '<Design sync>',
      summaryMd: `${base.summaryMd}\n\n<script>alert('x')</script>`,
      items: [{ id: 'a', text: 'Ship <safe> PDF', ownerName: 'Dan & team', dueDate: '2026-09-25', status: 'open' }],
    });
    expect(html).toContain('&lt;Design sync&gt;');
    expect(html).toContain('Ship &lt;safe&gt; PDF');
    expect(html).toContain('Dan &amp; team · Due 2026-09-25');
    expect(html).not.toContain('Old task');
    expect(html).not.toContain('<script>alert');
  });

  it('retains headings following the Action Items section', () => {
    expect(notesWithoutActionItems('## Action Items\n- Task\n### Subheading\nMore\n## Decisions\nKeep this'))
      .toBe('## Decisions\nKeep this');
  });
});
