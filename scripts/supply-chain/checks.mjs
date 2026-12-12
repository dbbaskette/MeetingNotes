import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

export function npmJson(args, acceptable = [0]) {
  const result = spawnSync('npm', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 150000,
    env: { ...process.env, npm_config_fetch_retries: '2', npm_config_fetch_timeout: '30000' },
  });
  if (result.error) throw result.error;
  if (!acceptable.includes(result.status))
    throw new Error('npm ' + args.join(' ') + ' failed: ' + result.stderr.slice(-1000));
  const data = JSON.parse(result.stdout);
  assert(
    data && typeof data === 'object' && !Array.isArray(data) && !data.error,
    'Incomplete npm ' + args[0] + ' response',
  );
  return data;
}
export function auditCounts(result) {
  const counts = result?.metadata?.vulnerabilities;
  const levels = ['info', 'low', 'moderate', 'high', 'critical'];
  assert(
    result?.auditReportVersion === 2 &&
      result.vulnerabilities &&
      counts &&
      levels.every((level) => Number.isInteger(counts[level]) && counts[level] >= 0) &&
      counts.total === levels.reduce((n, l) => n + counts[l], 0),
    'Unusable npm audit result',
  );
  assert.equal(counts.total, Object.keys(result.vulnerabilities).length, 'Unexpected npm advisory count');
  return counts;
}
export function monitor(lock, outdated) {
  const updates = Object.entries(outdated).map(([name, entry]) => {
    assert(entry.current && entry.latest && entry.wanted, 'Incomplete version information for ' + name);
    return {
      name,
      current: entry.current,
      wanted: entry.wanted,
      latest: entry.latest,
      directUpdate: entry.current !== entry.wanted,
    };
  });
  const deprecated = new Map();
  for (const [key, p] of Object.entries(lock.packages)) {
    if (!p.deprecated) continue;
    const id = (p.name ?? key.split('node_modules/').at(-1)) + '@' + p.version;
    deprecated.set(id, { id, reason: p.deprecated, developmentOnly: !!p.dev });
  }
  return { updates, deprecated: [...deprecated.values()] };
}

export function licenseList(build, runtime) {
  const shipped = runtime && new Set(runtime.components.map((c) => c['bom-ref']));
  return [build.metadata.component, ...build.components]
    .map((c) => ({
      id: c['bom-ref'],
      name: c.name,
      version: c.version,
      licenses: (c.licenses ?? []).map((l) => l.expression ?? l.license.id ?? l.license.name),
      purl: c.purl,
      inApp: shipped ? c === build.metadata.component || shipped.has(c['bom-ref']) : null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function findings(policy, { audits, swift, dependencies, licenses }) {
  const errors = [];
  for (const [scope, result] of Object.entries(audits)) {
    const counts = auditCounts(result);
    for (const level of policy.blockingSeverities)
      if (counts[level]) errors.push(scope + ' npm audit: ' + counts[level] + ' ' + level);
  }
  for (const scan of swift) if (scan.advisories.length) errors.push('Review OSV results for ' + scan.name);
  for (const item of dependencies.deprecated) {
    if (!item.developmentOnly || !Object.hasOwn(policy.knownDeprecations, item.id))
      errors.push('New deprecation: ' + item.id);
  }
  for (const item of licenses)
    if (!item.licenses.length || item.licenses.some((l) => !policy.reviewedLicenses.includes(l))) {
      errors.push('Review license for ' + item.id + ' (' + item.licenses.join(', ') + ')');
    }
  return errors;
}

// OSV receives only a reviewed public upstream commit, never local paths,
// project revisions, model names, meetings or library data.
export async function scanPin(pin, request = fetch) {
  const commit = pin.state.revision;
  const advisories = [];
  let page;
  const pages = new Set();
  do {
    assert(!pages.has(page) && pages.size < 50, 'Invalid OSV pagination');
    pages.add(page);
    let data;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await request('https://api.osv.dev/v1/query', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ commit, page_token: page }),
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) throw Error('OSV HTTP ' + res.status);
        data = await res.json();
        break;
      } catch (error) {
        if (attempt === 2) throw error;
        await delay(1000 * (attempt + 1));
      }
    }
    assert(
      data &&
        typeof data === 'object' &&
        !Array.isArray(data) &&
        !data.error &&
        !data.message &&
        (Object.keys(data).length === 0 || Array.isArray(data.vulns)),
      'Unusable OSV response',
    );
    for (const item of data.vulns ?? []) {
      assert(item.id, 'Missing advisory id');
      advisories.push({
        id: item.id,
        summary: item.summary,
        url: 'https://osv.dev/vulnerability/' + item.id,
      });
    }
    page = data.next_page_token;
  } while (page);
  return { name: pin.identity, commit, advisories };
}
