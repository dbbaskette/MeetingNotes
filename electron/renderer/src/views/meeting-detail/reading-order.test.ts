import { fromMarkdown } from 'mdast-util-from-markdown';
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

function links(markdown: string, tasks: Parameters<typeof readingOrder>[0]) {
  const tree = fromMarkdown(markdown);
  readingOrder(tasks)(tree);
  return tree.children.flatMap(node => node.type === 'list'
    ? node.children.map(item => item.data?.hProperties?.['data-task-id']) : []);
}

it('retains the original task ID when a task is edited, including in a custom outline', () => {
  expect(links('# Notes\n### **Action items**\n- **完成** the design.', [
    { id: 'original', text: 'Updated assignment', sourceQuote: '完成 the design' },
  ])).toEqual(['original']);
});

it('does not guess an owner for duplicated task or source text', () => {
  const task = { id: 'a', text: 'Ship it' };
  expect(links('## Next steps\n- Ship it', [task, { id: 'b', text: 'Ship it!' }])).toEqual([undefined]);
  expect(links('## Tasks\n- Ship it\n- Ship it', [task])).toEqual([undefined, undefined]);
  expect(links('## Decisions\n- Ship it', [task])).toEqual([undefined]);
});
