// Run with the packaged Electron binary in ELECTRON_RUN_AS_NODE mode. Uses
// only synthetic fixtures and a private summary loopback server; no speech inference.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const [appPath, fixtureRoot, outputRoot] = process.argv.slice(2);
assert(appPath && fixtureRoot && outputRoot);
const resources = path.join(appPath, 'Contents/Resources');
const moduleUrl = file => pathToFileURL(path.join(resources, 'app.asar/dist/electron/main', file)).href;
const { LMStudioClient } = await import(moduleUrl('lm-studio/client.js'));
const { AppEnumerator } = await import(moduleUrl('recording/app-enumerator.js'));
assert(!fs.existsSync(path.join(resources, 'sidecar')), 'Legacy Python payload must not ship');
// The speech-beta comparison app is built next to the real one but must not
// be packaged into it (#302).
for (const beta of ['dist/electron/main/beta/index.js', 'dist/preload/electron/preload/beta.js', 'dist/renderer/beta.html'])
  assert(!fs.existsSync(path.join(resources, 'app.asar', beta)), `Beta artifact must not ship in the production app: ${beta}`);
assert(fs.existsSync(path.join(resources, 'app.asar/dist/renderer/index.html')), 'Packaged renderer must ship');
assert(fs.existsSync(path.join(resources, 'bin/meeting-notes-speech')), 'Native helper must ship');
// Calendar-aware recording (#253): the usage string must reach the packaged
// Info.plist, and a signed app must carry the read-only calendars entitlement.
assert(/<key>NSCalendarsFullAccessUsageDescription<\/key>\s*<string>[^<]+<\/string>/.test(fs.readFileSync(path.join(appPath, 'Contents/Info.plist'), 'utf8')),
  'Packaged Info.plist must carry NSCalendarsFullAccessUsageDescription');
{
  const { execFileSync } = await import('node:child_process');
  let entitlements = '';
  try { entitlements = execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', appPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { /* unsigned build */ }
  if (entitlements.includes('com.apple.security.device.audio-input'))
    assert(entitlements.includes('com.apple.security.personal-information.calendars'), 'Signed app must carry the calendars entitlement');
}
console.log('PASS packaged calendar usage string and entitlement');
assert.equal(typeof LMStudioClient.prototype.transcribe, 'undefined', 'Remote/legacy STT transport must not ship');
const sourceList = await new AppEnumerator({ helperPath: path.join(resources, 'bin/meeting-notes-tap') }).list();
console.log(`PASS packaged helper enumeration (${sourceList.length} sources; no capture)`);
const requests = [];
const mock = http.createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString(); requests.push({ url: req.url, body });
  res.setHeader('content-type', 'application/json');
  if (req.url === '/v1/models') res.end(JSON.stringify({data: [{id:'synthetic-model'}]}));
  else if (req.url === '/v1/chat/completions' && JSON.parse(body).stream) {
    // Streamed the way LM Studio does it, so the packaged undici reads SSE.
    res.setHeader('content-type', 'text/event-stream');
    for (const delta of [{role:'assistant'},{reasoning_content:'Synthetic reasoning'},{content:'Synthetic '},{content:'summary'}]) {
      res.write(`data: ${JSON.stringify({choices:[{delta,finish_reason:null}]})}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  }
  else if (req.url === '/v1/chat/completions') res.end(JSON.stringify({choices:[{message:{content:'Synthetic summary'}}]}));
  else if (req.url === '/api/v1/models') res.end(JSON.stringify({models:[{key:'synthetic-model',capabilities:{reasoning:{allowed_options:['low','high'],default:'high'}}}]}));
  else {res.statusCode=404;res.end('{}');}
});
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
try {
  const url = `http://127.0.0.1:${mock.address().port}`;
  const client = new LMStudioClient(() => url);
  assert.deepEqual(await client.listModels(), ['synthetic-model']);
  assert.equal(await client.chat({model:'synthetic-model',messages:[{role:'user',content:'Synthetic prompt'}]}),'Synthetic summary');
  assert(requests.find(r => r.url === '/v1/chat/completions').body.includes('Synthetic prompt'));
  // "Off" for a model that offers no "off" level is sent as its lowest level.
  assert.equal(await client.chat({model:'synthetic-model',reasoningEffort:'none',messages:[{role:'user',content:'Synthetic prompt'}]}),'Synthetic summary');
  assert.equal(JSON.parse(requests.filter(r => r.url === '/v1/chat/completions').at(-1).body).reasoning_effort, 'low');
  console.log('PASS packaged summary provider transport (synthetic HTTP responses, not real model inference)');
} finally { await new Promise(resolve => mock.close(resolve)); }

// Agents use only enumeration above; this assertion prevents a test fixture
// from quietly becoming a capture command during later maintenance.
assert(!requests.some(request => request.url?.includes('record')));
process.exit(0);
