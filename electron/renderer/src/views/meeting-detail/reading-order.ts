import type { Root, RootContent, Nodes } from 'mdast';

function plain(node: Nodes): string {
  if ('children' in node) return node.children.map(plain).join('');
  return 'value' in node ? node.value : '';
}
// Only reorder recognized peer sections of the default summary. Leave custom
// outlines, nested headings and the actual Markdown used by editing/export alone.
export function readingOrder() {
  return (tree: Root) => {
    const blocks: { heading: string; nodes: RootContent[] }[] = [];
    const prefix: RootContent[] = [];
    for (const node of tree.children) {
      if (node.type === 'heading') {
        if (node.depth !== 2) return;
        blocks.push({ heading: plain(node).trim().toLowerCase(), nodes: [] });
      }
      (blocks.at(-1)?.nodes ?? prefix).push(node);
    }
    const rank = (title: string) => {
      if (/^(overview|summary|executive summary)$/.test(title)) return 0;
      if (/^(decisions|key decisions|decisions made)$/.test(title)) return 1;
      if (/^(action items|next steps|follow[- ]ups)$/.test(title)) return 2;
      if (
        /^(key discussion points|discussion|open questions|off-topic conversation|unanswered questions)$/.test(
          title,
        )
      )
        return 3;
      return -1;
    };
    if (blocks.some((b) => rank(b.heading) < 0)) return;
    blocks.sort((a, b) => rank(a.heading) - rank(b.heading));
    tree.children = prefix.concat(blocks.flatMap((b) => b.nodes));
    for (const block of blocks) {
      const priority = rank(block.heading);
      if (priority !== 1 && priority !== 2) continue;
      for (const node of block.nodes) {
        if (node.type !== 'list') continue;
        for (const item of node.children) {
          if (item.children.length !== 1) continue;
          Object.assign((item.data ??= {}), {
            hProperties: { 'data-outcome': priority === 1 ? 'decision' : 'task' },
          });
        }
      }
    }
  };
}
