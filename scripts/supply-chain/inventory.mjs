import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { listPackage, extractFile } from '@electron/asar';
import { JsonValidator } from '@cyclonedx/cyclonedx-library/Validation';

export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest('hex');
}
export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const ref = (c) => c['bom-ref'];
const property = (name, value) => ({ name: 'meetingnotes:' + name, value });

// npm can emit one copy per installation path, with the same bom-ref for
// identical artifacts. Preserve every path and edge, reject ambiguous identities.
export function normalize(bom) {
  const components = new Map(),
    edges = new Map();
  for (const c of bom.components) {
    const id = ref(c);
    assert(id && c.version && c.purl, 'Missing npm component identity');
    const old = components.get(id);
    if (!old) {
      components.set(id, c);
      continue;
    }
    for (const field of ['name', 'version', 'purl', 'hashes', 'licenses']) {
      assert.deepEqual(old[field], c[field], 'Conflicting ' + field + ' for ' + id);
    }
    if (c.scope === 'required') old.scope = 'required';
    for (const p of c.properties ?? []) {
      old.properties ??= [];
      if (!old.properties.some((x) => x.name === p.name && x.value === p.value)) old.properties.push(p);
    }
  }
  for (const { ref: id, dependsOn } of bom.dependencies) {
    if (!edges.has(id)) edges.set(id, new Set());
    for (const to of dependsOn) edges.get(id).add(to);
  }
  return {
    ...bom,
    components: [...components.values()],
    dependencies: [...edges].map(([id, deps]) => ({ ref: id, dependsOn: [...deps].sort() })),
  };
}

export async function validate(bom) {
  const ids = [bom.metadata.component, ...bom.components].map(ref);
  const all = new Set(ids);
  assert(!all.has(undefined) && ids.length === all.size, 'Missing or duplicate component reference');
  const seen = new Set();
  for (const d of bom.dependencies) {
    assert(!seen.has(d.ref) && all.has(d.ref), 'Invalid or duplicate dependency ' + d.ref);
    seen.add(d.ref);
    for (const child of d.dependsOn) assert(all.has(child), 'Dangling dependency ' + child);
  }
  assert.equal(seen.size, all.size, 'Incomplete dependency graph');
  const errors = await new JsonValidator(bom.specVersion).validate(JSON.stringify(bom));
  assert(!errors, 'Invalid CycloneDX document: ' + JSON.stringify(errors)?.slice(0, 1600));
}

// Validate the installed tree independently of npm's lockfile-only export.
// filelist uses the callable v5 API. Only the builder's v10 edge needs the v11 pin.
export function checkInstalled(installed, locked) {
  const known = new Map(locked.components.map((c) => [ref(c), c]));
  for (const c of installed.components) {
    const pin = known.get(ref(c));
    assert(pin, 'Installed component absent from lockfile: ' + ref(c));
    assert.deepEqual(c.hashes, pin.hashes, 'Integrity mismatch for ' + ref(c));
  }
  for (const [name, major] of [
    ['filelist', 5],
    ['app-builder-lib', 11],
  ]) {
    for (const graph of [installed, locked]) {
      const parents = graph.dependencies.filter((d) => d.ref.startsWith(name + '@'));
      assert(parents.length, 'Missing ' + name + ' in npm graph');
      for (const parent of parents) {
        const targets = parent.dependsOn.filter((d) => d.startsWith('minimatch@'));
        assert(
          targets.length === 1 && targets[0].startsWith('minimatch@' + major + '.'),
          name + ' resolved an unexpected minimatch version',
        );
      }
    }
  }
}

export function addSwift(bom, pins, policy, packaged) {
  const versions = new Set();
  for (const pin of pins) {
    const { identity, location, state } = pin;
    const rule = Object.hasOwn(policy.swift, identity) && policy.swift[identity];
    assert(
      rule && rule.location === location && state.version && /^[a-f0-9]{40}$/.test(state.revision),
      'Review Swift pin ' + identity,
    );
    versions.add(identity);
    if (packaged && !rule.linked) continue;
    const id = 'swift:' + identity + '@' + state.revision;
    const repo = location.replace(/^https:\/\/github.com\//, '').replace(/\.git$/, '');
    bom.components.push({
      type: 'library',
      'bom-ref': id,
      name: identity,
      version: state.version,
      scope: rule.linked ? 'required' : 'optional',
      purl: 'pkg:github/' + repo + '@' + state.revision,
      externalReferences: [{ type: 'vcs', url: location }],
      properties: [
        property('swift:revision', state.revision),
        property('swift:target', rule.linked ? 'meeting-notes-speech' : 'resolved only'),
      ],
      licenses: [{ license: { id: rule.license } }],
    });
    bom.dependencies.push({ ref: id, dependsOn: [] });
    const parent = packaged ? 'file:Resources/bin/meeting-notes-speech' : ref(bom.metadata.component);
    bom.dependencies.find((d) => d.ref === parent).dependsOn.push(id);
  }
  assert.equal(
    versions.size,
    Object.keys(policy.swift).length,
    'Review Swift dependencies after lockfile change',
  );
}

export function reference(pkg) {
  return pkg.name + '@' + pkg.version;
}
export function shippedPackages(archive) {
  const read = (file) => JSON.parse(extractFile(archive, file).toString());
  const paths = listPackage(archive).filter((p) =>
    /\/node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(p),
  );
  const ids = new Set(paths.map((file) => reference(read(file.slice(1)))));
  assert(ids.size > 0, 'No npm packages in app.asar');
  return { ids, app: read('package.json') };
}

function* payloads(contents, dir = '') {
  for (const entry of readdirSync(path.join(contents, dir), { withFileTypes: true })) {
    const name = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* payloads(contents, name);
    else if (
      entry.isFile() &&
      (name === 'Resources/app.asar' ||
        name.startsWith('MacOS/') ||
        name.startsWith('Resources/bin/') ||
        name.endsWith('.node') ||
        name.endsWith('/bin/rg') ||
        name.endsWith('.dylib') ||
        /\/MacOS\/|\/Helpers\/|\.framework\/Versions\/[^/]+\/[^/]+$/.test(name))
    )
      yield name;
  }
}

export async function applicationBom(installed, appDir, pkg) {
  const contents = path.join(appDir, 'Contents');
  const { ids, app } = shippedPackages(path.join(contents, 'Resources/app.asar'));
  assert.equal(reference(app), reference(pkg), 'Packaged app does not match source');
  const plist = (file, key) =>
    execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', path.join(contents, file)], {
      encoding: 'utf8',
    }).trim();
  assert.equal(plist('Info.plist', 'CFBundleShortVersionString'), pkg.version);
  assert.equal(plist('Info.plist', 'CFBundleIdentifier'), 'com.dbbaskette.meetingnotes');
  const electron =
    'electron@' + plist('Frameworks/Electron Framework.framework/Resources/Info.plist', 'CFBundleVersion');
  ids.add(electron);
  const bom = structuredClone(installed);
  const root = ref(bom.metadata.component);
  bom.metadata.lifecycles = [{ phase: 'post-build' }];
  bom.components = bom.components.filter((c) => ids.has(ref(c)));
  assert.deepEqual(
    new Set(bom.components.map(ref)),
    ids,
    'Unrecognized packages in app.asar or Electron framework',
  );
  for (const c of bom.components) {
    c.scope = 'required';
    c.properties = [property('origin', ref(c) === electron ? 'Electron framework' : 'app.asar')];
  }
  ids.add(root);
  bom.dependencies = bom.dependencies
    .filter((d) => ids.has(d.ref))
    .map((d) => ({ ref: d.ref, dependsOn: d.dependsOn.filter((id) => ids.has(id)) }));
  const edges = new Map(bom.dependencies.map((d) => [d.ref, d.dependsOn]));
  // Include native code that has no corresponding JavaScript manifest. Do
  // not follow framework symlinks, which would duplicate files and hashes.
  const paths = new Set(payloads(contents));
  for (const name of [
    'Resources/app.asar',
    'MacOS/MeetingNotes',
    'Resources/bin/meeting-notes-speech',
    'Resources/bin/meeting-notes-tap',
    'Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
  ]) {
    assert(paths.has(name), 'Missing package payload ' + name);
  }
  assert(
    [...paths].some((p) => p.endsWith('/bin/rg')),
    'Missing ripgrep binary',
  );
  assert(
    [...paths].some((p) => p.endsWith('/darwin-arm64.node') || p.endsWith('/better_sqlite3.node')),
    'Missing native SQLite binding',
  );
  for (const file of paths) {
    const id = 'file:' + file;
    const npm = file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
    const parent = npm ? bom.components.find((c) => c.name === npm) : undefined;
    const owner = parent ? ref(parent) : file.startsWith('Frameworks/') ? electron : root;
    bom.components.push({
      type: 'file',
      'bom-ref': id,
      name: file,
      hashes: [{ alg: 'SHA-256', content: await sha256(path.join(contents, file)) }],
    });
    edges.get(owner).push(id);
    bom.dependencies.push({ ref: id, dependsOn: [] });
  }
  return bom;
}
