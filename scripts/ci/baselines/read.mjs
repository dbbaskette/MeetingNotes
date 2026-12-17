// Kiln snapshots omit Git history. Check the benchmark inputs against
// the original Git blob IDs even in shallow or history-free checkouts.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function readBaseline(file, blobId) {
  const data = readFileSync(new URL(file, import.meta.url));
  const hash = createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex');
  if (hash !== blobId) throw new Error('Benchmark baseline changed: ' + file);
  return data;
}
