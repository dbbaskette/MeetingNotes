import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  addSwift,
  applicationBom,
  checkInstalled,
  normalize,
  readJson,
  sha256,
  validate,
} from './inventory.mjs';
import { npmJson, monitor, licenseList, scanPin, findings } from './checks.mjs';

const cmd = (bin, args) => execFileSync(bin, args, { encoding: 'utf8' }).trim();
const git = (...args) => cmd('git', args);
const policyPath = 'scripts/supply-chain/policy.json';
export function sourceIdentity() {
  return {
    commit: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    dirty: !!git('status', '--porcelain'),
  };
}
export async function report({ out, app, source, artifacts = [] }) {
  const pkg = readJson('package.json');
  const policy = readJson(policyPath);
  const lock = readJson('package-lock.json');
  const pins = readJson('speech-engine/Package.resolved').pins;
  const timestamp = new Date().toISOString();
  const sourceCode = source ?? sourceIdentity();
  const snapshot = sourceCode.kind === 'kiln-snapshot' && !app && !artifacts.length;
  if (!/^[a-f0-9]{40}$/.test(sourceCode.tree) || (!snapshot && !/^[a-f0-9]{40}$/.test(sourceCode.commit)))
    throw Error('Missing source identity');
  mkdirSync(out, { recursive: true });
  const hashes = {};
  async function save(name, value) {
    const target = path.join(out, name);
    writeFileSync(target, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    hashes[name] = await sha256(target);
  }
  const bomArgs = ['sbom', '--sbom-format=cyclonedx', '--sbom-type=application', '--include=dev'];
  const installed = normalize(npmJson(bomArgs));
  const build = normalize(npmJson([...bomArgs, '--package-lock-only']));
  checkInstalled(installed, build);
  const runtime = app ? await applicationBom(installed, app, pkg) : null;
  for (const bom of [build, runtime].filter(Boolean)) {
    if (bom.metadata.component.version !== pkg.version) throw Error('Incorrect SBOM version');
    bom.metadata.component.licenses = [{ license: { id: pkg.license } }];
    bom.metadata.properties = [
      {
        name: 'meetingnotes:scope',
        value:
          bom === build
            ? 'npm lockfile (all platforms) and resolved Swift dependencies'
            : 'macOS application archive, Electron, linked Swift dependencies and native files',
      },
      ...(snapshot ? [] : [{ name: 'meetingnotes:commit', value: sourceCode.commit }]),
      { name: 'meetingnotes:tree', value: sourceCode.tree },
    ];
    addSwift(bom, pins, policy, bom === runtime);
    await validate(bom);
    await save(bom === build ? 'sbom-build.cdx.json' : 'sbom.cdx.json', bom);
  }
  console.log(
    'Validated CycloneDX. Build components:',
    build.components.length,
    'Packaged components:',
    runtime?.components.length ?? 'no app supplied',
  );
  const licenses = licenseList(build, runtime);
  await save('licenses.json', {
    version: pkg.version,
    declaredLicenses: licenses,
    notices: [
      'LICENSE',
      'docs/speech-beta-notices.md',
      'Contents/Resources/LICENSE.electron.txt',
      'Contents/Resources/LICENSES.chromium.html',
      'Contents/Resources/licenses/Argmax-LICENSE',
      'Contents/Resources/licenses/Argmax-NOTICES',
    ],
  });
  const dependencies = monitor(lock, npmJson(['outdated', '--json', '--depth=0'], [0, 1]));
  await save('dependency-report.json', {
    timestamp,
    coverage: 'Direct npm updates and deprecations recorded in the entire lockfile',
    ...dependencies,
  });
  console.log(
    'Direct updates:',
    dependencies.updates.map((d) => d.name + ' ' + d.current + ' → ' + d.latest).join(', ') || 'none',
  );
  console.log('Deprecated:', dependencies.deprecated.map((d) => d.id).join(', ') || 'none');
  const audits = {
    full: npmJson(['audit', '--include=dev', '--json'], [0, 1]),
    production: npmJson(['audit', '--omit=dev', '--json'], [0, 1]),
  };
  const swift = await Promise.all(pins.map((p) => scanPin(p)));
  const violations = findings(policy, { audits, swift, licenses, dependencies });
  await save('vulnerability-report.json', {
    timestamp,
    coverage:
      'npm audit and OSV commit queries for resolved Swift packages. Does not scan bundled system frameworks, downloaded models or embedded third-party source.',
    audits,
    swift,
    violations,
  });
  console.log(
    'npm findings:',
    audits.full.metadata.vulnerabilities.total,
    'production:',
    audits.production.metadata.vulnerabilities.total,
    'Swift OSV results:',
    swift.flatMap((s) => s.advisories).length,
  );
  if (violations.length) throw Error(violations.join('\n'));
  const inputs = {};
  for (const name of [
    'package.json',
    'package-lock.json',
    'speech-engine/Package.swift',
    'speech-engine/Package.resolved',
    'audio-tap/Package.swift',
    'electron-builder.yml',
    policyPath,
  ]) {
    inputs[name] = await sha256(name);
  }
  for (const name of artifacts) hashes[name] = await sha256(path.join(out, name));
  await save('build-provenance.json', {
    format: 1,
    application: build.metadata.component.name,
    version: pkg.version,
    createdAt: timestamp,
    source: sourceCode,
    environment: {
      platform: process.platform,
      arch: process.arch,
      os: cmd('sw_vers', ['-productVersion']),
      node: process.version,
      npm: cmd('npm', ['--version']),
      swift: cmd('swift', ['--version']).split('\n')[0],
      electron: lock.packages['node_modules/electron'].version,
      builder: lock.packages['node_modules/electron-builder'].version,
    },
    inputs,
    sha256: { ...hashes },
  });
  writeFileSync(
    path.join(out, 'SHA256SUMS'),
    Object.keys(hashes)
      .sort()
      .map((name) => hashes[name] + '  ' + name + '\n')
      .join(''),
    { flag: 'wx' },
  );
  console.log('Supply chain checks passed. Reports:', out);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, app: { type: 'string' }, guest: { type: 'boolean' }, snapshot: { type: 'boolean' } },
  });
  const out = values.out ?? path.join('release', 'reports-' + Date.now());
  if (existsSync(path.join(out, 'SHA256SUMS'))) throw Error('Choose a fresh report directory');
  if (values.snapshot && (!values.guest || values.app)) throw Error('Snapshot provenance is only for guest source checks');
  const source = values.guest
    ? {
        ...(values.snapshot ? { kind: 'kiln-snapshot' } : { commit: process.env.MN_SOURCE_COMMIT }),
        tree: process.env.MN_SOURCE_TREE,
        dirty: process.env.MN_SOURCE_DIRTY !== '0',
      }
    : undefined;
  await report({ out, app: values.app, source });
}
