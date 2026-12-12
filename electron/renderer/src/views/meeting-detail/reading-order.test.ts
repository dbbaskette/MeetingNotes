import { expect, it } from 'vitest';
import type { Root, Heading } from 'mdast';
import { readingOrder } from './reading-order';
const heading = (value: string): Heading => ({
  type: 'heading',
  depth: 2,
  children: [{ type: 'text', value }],
});
it('puts decisions and work before discussion without losing any body content', () => {
  const overview = heading('Overview'),
    discussion = heading('Key discussion points'),
    actions = heading('Next steps'),
    decision = heading('Decisions');
  const tree: Root = {
    type: 'root',
    children: [overview, discussion, { type: 'code', value: '## fake heading' }, actions, decision],
  };
  readingOrder()(tree);
  expect(tree.children).toEqual([
    overview,
    decision,
    actions,
    discussion,
    { type: 'code', value: '## fake heading' },
  ]);
});
it('respects custom templates', () => {
  const tree: Root = {
    type: 'root',
    children: [heading('Engineering'), heading('Overview'), heading('Decisions')],
  };
  const before = structuredClone(tree);
  readingOrder()(tree);
  expect(tree).toEqual(before);
});
