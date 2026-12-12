// Build into a new private staging directory. Only surface a versioned
// release after the real application and both archives have been checked.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { readJson } from './inventory.mjs';
import { report, sourceIdentity } from './report.mjs';

const run = (bin, ...args) => execFileSync(bin, args, { stdio: 'inherit' });
const { version } = readJson('package.json');
assert(/^\d+\.\d+\.\d+([+-][\w.-]+)?$/.test(version), 'Invalid version');
const source = sourceIdentity();
mkdirSync('release', { recursive: true });
const target = 'release/v' + version;
const stage = mkdtempSync('release/.packaging-');
console.log('Building', version, 'in', stage);
try {
  for (const script of ['build:audio-tap', 'build:speech', 'build']) run('npm', 'run', script);
  for (const pin of readJson('speech-engine/Package.resolved').pins) {
    const checkout = path.join('speech-engine/.build/checkouts', pin.identity);
    const revision = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    assert.equal(revision, pin.state.revision, 'Swift checkout mismatch for ' + pin.identity);
  }
  run(
    'node_modules/.bin/electron-builder',
    '--mac',
    '--publish',
    'never',
    '--config.directories.output=' + stage,
  );
  const app = path.join(stage, 'mac-arm64/MeetingNotes.app');
  const files = readdirSync(stage);
  const installers = [];
  for (const ext of ['.dmg', '.zip']) {
    const matches = files.filter((f) => f.endsWith(ext));
    assert.equal(matches.length, 1, 'Expected one ' + ext);
    const archive = path.join(stage, matches[0]);
    if (ext === '.dmg') run('hdiutil', 'verify', archive);
    else run('unzip', '-tq', archive);
    installers.push(matches[0]);
  }
  assert.deepEqual(sourceIdentity(), source, 'Source state changed during packaging');
  const artifacts = [
    ...installers,
    ...files.filter((name) => name.endsWith('.blockmap') || name === 'latest-mac.yml'),
  ];
  await report({ out: stage, app, source, artifacts });
  execFileSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], { cwd: stage, stdio: 'inherit' });
  // Only this invocation owns stage. Do not leave a second app registered with macOS.
  rmSync(path.join(stage, 'mac-arm64'), { recursive: true });
  const dest = existsSync(target) ? target + '-' + path.basename(stage).slice(-6) : target;
  renameSync(stage, dest);
  console.log('Verified installer and reports:', dest);
} catch (error) {
  console.error('Build did not pass. No versioned release was created. Inspect', stage);
  throw error;
}
