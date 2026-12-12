import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { LMStudioClient } from './client.js';

// The fetch mock in client.test.ts cannot validate protocol compatibility
// between Electron's Node runtime and the packaged streaming dispatcher.
it('streams a summary using the installed HTTP client and its real Agent', async () => {
  const server = createServer((req, res) => {
    req.resume();
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"Local reply"}}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a local port');
    const client = new LMStudioClient(() => `http://127.0.0.1:${address.port}`);
    expect(await client.chat({ model: 'test', messages: [{ role: 'user', content: 'Test' }] })).toBe('Local reply');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
