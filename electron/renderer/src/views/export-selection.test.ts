import { describe, expect, it } from 'vitest';
import { eligibleItems, exportReview, initialSelection, retrySelection } from './export-selection';
import type { TaskOutcome } from '../../../shared/export';

const items = ['sent', 'uncertain', 'open', 'other', 'completed'].map((id) => ({
  id, text: id, ownerName: null, dueDate: null, status: id === 'completed' ? 'done' : 'open',
  exportedTo: [], isMine: id !== 'other', sourceQuote: 'Do not send the transcript',
}));
const history = new Map<string, TaskOutcome>([
  ['sent', { id: 'sent', status: 'sent' }], ['uncertain', { id: 'uncertain', status: 'uncertain' }],
]);

describe('export selection', () => {
  it('only selects unsent personal tasks by default and asks for explicit resends', () => {
    const personal = eligibleItems(items, true);
    expect([...initialSelection(personal, history)]).toEqual(['open']);
    const review = exportReview('Meeting', undefined, personal, history);
    expect(review.resendIds).toEqual(['sent', 'uncertain']);
    expect(review.items.map((it) => it.id)).toEqual(['sent', 'uncertain', 'open']);
    expect(JSON.stringify(review)).not.toContain('transcript');
  });

  it('keeps completed items available for documents but leaves them unselected', () => {
    expect(eligibleItems(items, false)).toEqual(items);
    expect([...initialSelection(items, new Map())]).toEqual(['sent', 'uncertain', 'open', 'other']);
  });

  it('retries only known failures with no previous confirmed or possible copy', () => {
    const retry = retrySelection([
      { id: 'open', status: 'failed' }, { id: 'sent', status: 'failed' },
      { id: 'uncertain', status: 'failed' }, { id: 'new', status: 'uncertain' },
      { id: 'done', status: 'sent', message: 'Local history unavailable' },
    ], history);
    expect([...retry]).toEqual(['open']);
  });
});
