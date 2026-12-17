import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, validate, checkInstalled, addSwift, readJson } from './inventory.mjs';
import { findings, scanPin, monitor, auditCounts } from './checks.mjs';

const policy = readJson('scripts/supply-chain/policy.json');
const component = (name) => ({
  type: 'library',
  name,
  version: '1',
  'bom-ref': name + '@1',
  purl: 'pkg:npm/' + name + '@1',
});
function example() {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: { component: component('root') },
    components: [component('a'), component('b')],
    dependencies: [
      { ref: 'root@1', dependsOn: ['a@1'] },
      { ref: 'a@1', dependsOn: [] },
      { ref: 'b@1', dependsOn: [] },
    ],
  };
}

test('duplicate paths retain edges, reject conflicting identities and validate', async () => {
  const doc = example();
  doc.components.push({ ...component('a'), properties: [{ name: 'path', value: 'nested' }] });
  doc.dependencies.push({ ref: 'a@1', dependsOn: ['b@1'] });
  const bom = normalize(doc);
  assert.equal(bom.components.length, 2);
  assert.equal(bom.components[0].properties[0].value, 'nested');
  assert.deepEqual(bom.dependencies[1].dependsOn, ['b@1']);
  await validate(bom);
  doc.components[2].hashes = [];
  assert.throws(() => normalize(doc), /Conflicting hashes/);
});
test('validation rejects dangling edges, missing nodes and invalid schema', async () => {
  const doc = example();
  doc.dependencies[0].dependsOn.push('ghost');
  await assert.rejects(validate(doc), /Dangling/);
  await assert.rejects(validate({ ...example(), dependencies: [] }), /Incomplete/);
  await assert.rejects(validate({ ...example(), version: -1 }), /Invalid CycloneDX/);
});
test('both lock and installed graphs need the compatible minimatch APIs', () => {
  const graph = {
    components: [component('a')],
    dependencies: [
      { ref: 'filelist@1', dependsOn: ['minimatch@5.1.9'] },
      { ref: 'app-builder-lib@26', dependsOn: ['minimatch@11.0.12'] },
    ],
  };
  checkInstalled(graph, graph);
  const bad = structuredClone(graph);
  bad.dependencies[0].dependsOn = ['minimatch@11.0.12'];
  assert.throws(() => checkInstalled(bad, graph), /filelist/);
  assert.throws(() => checkInstalled(graph, bad), /filelist/);
  assert.throws(() => checkInstalled({ ...graph, dependencies: [] }, graph), /Missing/);
  assert.throws(() => checkInstalled({ ...graph, components: [component('other')] }, graph), /absent/);
});
test('reject unreviewed Swift locations before making network requests', () => {
  const pins = readJson('speech-engine/Package.resolved').pins;
  pins[0].location = 'private';
  assert.throws(() => addSwift(example(), pins, policy, false), /Review Swift pin/);
});
const audit = {
  auditReportVersion: 2,
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
  vulnerabilities: {},
};
test('reject empty or inconsistent audit results', () => {
  assert.throws(() => auditCounts({}), /Unusable/);
  assert.throws(() => auditCounts({ ...audit, vulnerabilities: { x: {} } }), /advisory count/);
});
test('permit only reviewed development deprecations and report direct versions without local paths', () => {
  const lock = {
    packages: { 'node_modules/boolean': { dev: true, version: '3.2.0', deprecated: 'unsupported' } },
  };
  const dependencies = monitor(lock, {
    test: { current: '1', wanted: '1', latest: '2', path: '/private/local' },
  });
  assert.deepEqual(dependencies.updates, [
    { name: 'test', current: '1', wanted: '1', latest: '2', directUpdate: false },
  ]);
  const data = { audits: { full: audit }, swift: [], dependencies, licenses: [] };
  assert.deepEqual(findings(policy, data), []);
  dependencies.deprecated[0].developmentOnly = false;
  dependencies.deprecated.push({ id: 'unknown', developmentOnly: true });
  assert.equal(findings(policy, data).length, 2);
});
test('block severe findings and missing or unreviewed licenses', () => {
  const result = structuredClone(audit);
  Object.assign(result.metadata.vulnerabilities, { total: 2, high: 1, critical: 1 });
  result.vulnerabilities = { a: {}, b: {} };
  const errors = findings(policy, {
    audits: { full: result },
    swift: [{ name: 'pin', advisories: [{}] }],
    dependencies: { deprecated: [] },
    licenses: [
      { id: 'a', licenses: [] },
      { id: 'b', licenses: ['unknown'] },
    ],
  });
  assert.equal(errors.length, 5);
});
test('OSV queries only send upstream revisions and page tokens, and reject unusable data', async () => {
  const pin = { identity: 'example', state: { revision: 'a'.repeat(40) } };
  const response = (data) => ({ ok: true, json: async () => data });
  const calls = [];
  const scan = await scanPin(pin, async (url, options) => {
    calls.push(JSON.parse(options.body));
    return response(
      calls.length === 1 ? { vulns: [{ id: 'v1' }], next_page_token: 'next' } : { vulns: [{ id: 'v2' }] },
    );
  });
  assert.deepEqual(calls, [
    { commit: pin.state.revision },
    { commit: pin.state.revision, page_token: 'next' },
  ]);
  assert.equal(scan.advisories.length, 2);
  assert.deepEqual((await scanPin(pin, async () => response({}))).advisories, []);
  await assert.rejects(
    scanPin(pin, async () => response({ error: 'oops' })),
    /Unusable/,
  );
});

test('a Kiln snapshot cannot replace commit provenance for packages or release artifacts', async () => {
  const { report } = await import('./report.mjs');
  const source = { kind: 'kiln-snapshot', tree: 'a'.repeat(40), dirty: true };
  await assert.rejects(report({ source, app: 'Example.app' }), /Missing source identity/);
  await assert.rejects(report({ source, artifacts: ['Example.dmg'] }), /Missing source identity/);
  await assert.rejects(report({ source: { ...source, tree: '' } }), /Missing source identity/);
  await assert.rejects(report({ source: { tree: source.tree } }), /Missing source identity/);
});
