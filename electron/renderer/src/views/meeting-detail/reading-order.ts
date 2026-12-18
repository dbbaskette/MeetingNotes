import type { Root, RootContent, Nodes, ListItem } from 'mdast';

function plain(node: Nodes): string {
  if ('children' in node) return node.children.map(plain).join('');
  return 'value' in node ? node.value : '';
}
export function taskKey(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

type Task = { id: string; text: string; sourceQuote?: string | null };

// A source quote belongs to the task ID, even after its title changes. Never
// infer an owner where multiple tasks or multiple bullets share that key.
export function readingOrder(tasks: readonly Task[] = []) {
  return (tree: Root) => {
    const identities = new Map<string, string | null>();
    for (const task of tasks) {
      const key = taskKey(task.sourceQuote?.trim() || task.text);
      if (key) identities.set(key, identities.has(key) ? null : task.id);
    }
    const bullets = new Map<string, ListItem | null>();
    let standardOutline = true;
    const blocks: { heading: string; nodes: RootContent[] }[] = [];
    const prefix: RootContent[] = [];
    for (const node of tree.children) {
      if (node.type === 'heading') {
        if (node.depth !== 2) standardOutline = false;
        blocks.push({ heading: plain(node).trim().toLowerCase(), nodes: [] });
      }
      (blocks.at(-1)?.nodes ?? prefix).push(node);
    }
    const rank = (title: string) => {
      if (/^(overview|summary|executive summary)$/.test(title)) return 0;
      if (/^(decisions|key decisions|decisions made)$/.test(title)) return 1;
      if (/^(action items|tasks|next steps|follow[- ]ups)$/.test(title)) return 2;
      if (
        /^(key discussion points|discussion|open questions|off-topic conversation|unanswered questions)$/.test(
          title,
        )
      )
        return 3;
      return -1;
    };
    if (standardOutline && blocks.every((b) => rank(b.heading) >= 0)) {
      blocks.sort((a, b) => rank(a.heading) - rank(b.heading));
      tree.children = prefix.concat(blocks.flatMap((b) => b.nodes));
    }
    for (const block of blocks) {
      const priority = rank(block.heading);
      if (priority !== 1 && priority !== 2) continue;
      for (const node of block.nodes) {
        if (node.type !== 'list') continue;
        for (const item of node.children) {
          if (item.children.length !== 1) continue;
          if (priority === 2) {
            const key = taskKey(plain(item));
            bullets.set(key, bullets.has(key) ? null : item);
          }
          Object.assign((item.data ??= {}), {
            hProperties: { 'data-outcome': priority === 1 ? 'decision' : 'task' },
          });
        }
      }
    }
    for (const [key, item] of bullets) {
      const id = identities.get(key);
      if (id && item?.data) Object.assign(item.data.hProperties!, { 'data-task-id': id });
    }
  };
}
