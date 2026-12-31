/**
 * Live data acquisition. Four public, keyless sources:
 *   deps.dev      dependency graph, dependents, attestations
 *   npm registry  maintainers, install scripts, publish timeline
 *   npm downloads weekly gravity
 *   OSV           open advisories
 * Every source is optional: a failure degrades that signal and is reported,
 * it never fabricates a value.
 */

import { scoreRadius } from './score.js';

const UA = 'cascade/0.1 (blast-radius instrument; +https://xdlabs.net)';
const TIMEOUT_MS = 20_000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE = 200;
const cache = new Map();

const DEPS = 'https://api.deps.dev/v3';
const DEPS_ALPHA = 'https://api.deps.dev/v3alpha';
const NPM = 'https://registry.npmjs.org';
const DOWNLOADS = 'https://api.npmjs.org/downloads/point/last-week';
const OSV = 'https://api.osv.dev/v1/query';

export const NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]{0,213}$/;

export function validName(name) {
  return typeof name === 'string' && NAME_PATTERN.test(name);
}

const MAX_BYTES = 4_000_000;
const MAX_REGISTRY_BYTES = 64_000_000;

async function get(url, { method = 'GET', body, maxBytes = MAX_BYTES } = {}) {
  const res = await fetch(url, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      'user-agent': UA,
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) return { ok: false, status: 404, data: null };
  if (!res.ok) throw new Error(`${method} ${new URL(url).host} → ${res.status}`);
  const text = await res.text();
  if (text.length > maxBytes) throw new Error('response too large');
  return { ok: true, status: res.status, data: text ? JSON.parse(text) : null };
}

/** Settle a task into {ok, data, error} without throwing. */
async function attempt(label, task) {
  try {
    return { label, ok: true, data: await task(), error: null };
  } catch (err) {
    return { label, ok: false, data: null, error: err.name === 'TimeoutError' ? 'timed out' : err.message };
  }
}

/** Pick the version a fresh `npm i <name>` would land on. */
function resolveTargetVersion(packument) {
  const latest = packument?.['dist-tags']?.latest;
  if (latest && packument.versions?.[latest]) return latest;
  const versions = Object.keys(packument?.versions ?? {});
  return versions.length ? versions[versions.length - 1] : null;
}

function maintainersOf(packument, version) {
  const fromVersion = packument?.versions?.[version]?.maintainers;
  if (Array.isArray(fromVersion) && fromVersion.length) return fromVersion;
  return Array.isArray(packument?.maintainers) ? packument.maintainers : [];
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const cmpVersion = (a, b) => {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
};

/**
 * deps.dev indexes dependents per exact version and lags on fresh releases, so a
 * just-published version reads as zero reach. Sample the newest stable versions
 * and keep the highest figure: that is the installed base a compromise reaches.
 */
async function sampleDependents(name, version, packument) {
  const candidates = [version];
  const stable = Object.keys(packument.versions ?? {})
    .filter((v) => SEMVER.test(v) && !v.includes('-'))
    .sort(cmpVersion)
    .reverse();
  for (const v of stable) {
    if (candidates.length >= 8) break;
    if (!candidates.includes(v)) candidates.push(v);
  }

  const read = async (v) => {
    try {
      const res = await get(`${DEPS_ALPHA}/systems/npm/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(v)}:dependents`);
      return res.ok && res.data ? { version: v, ...res.data } : null;
    } catch {
      return null;
    }
  };

  const results = (await Promise.all(candidates.map(read))).filter(Boolean);
  if (!results.length) return { dependentCount: 0, directDependentCount: 0, indirectDependentCount: 0, sampled: 0 };
  const best = results.reduce((a, b) => ((b.dependentCount ?? 0) > (a.dependentCount ?? 0) ? b : a));
  return { ...best, sampled: results.length };
}

/**
 * Gather everything we need for one package and score it.
 * @returns {Promise<object>} report
 */
export async function analyse(rawName, { force = false } = {}) {
  const name = String(rawName || '').trim().toLowerCase();
  if (!validName(name)) throw new Error('Not a valid npm package name.');

  const cacheKey = name;
  const hit = cache.get(cacheKey);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return { ...hit.report, cached: true };
  }

  const failures = [];
  const now = Date.now();

  // Registry first: it gates everything else (does the package even exist?)
  const registry = await attempt('npm registry', async () => {
    const res = await get(`${NPM}/${encodeURIComponent(name).replace('%40', '@')}`, { maxBytes: MAX_REGISTRY_BYTES });
    if (!res.ok) throw Object.assign(new Error('package not found'), { code: 404 });
    return res.data;
  });

  if (!registry.ok) {
    if (registry.error === 'package not found') throw new Error(`No such package on npm: ${name}`);
    throw new Error(`Registry unavailable: ${registry.error}`);
  }

  const packument = registry.data;
  const version = resolveTargetVersion(packument);
  if (!version) throw new Error(`${name} has no published versions.`);

  const versionDoc = packument.versions[version] ?? {};
  const scripts = versionDoc.scripts ?? {};
  const timeMap = packument.time ?? {};
  const publishTimes = Object.entries(timeMap)
    .filter(([k]) => !['created', 'modified'].includes(k))
    .map(([, v]) => v)
    .filter(Boolean);

  const [dependents, deps, downloads, advisories, versionMeta] = await Promise.all([
    attempt('dependents', () => sampleDependents(name, version, packument)),
    attempt('dependency graph', async () => {
      const res = await get(`${DEPS_ALPHA}/systems/npm/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}:dependencies`);
      if (!res.ok || !res.data) return { direct: 0, depth: 0 };
      const nodes = Array.isArray(res.data.nodes) ? res.data.nodes : [];
      const edges = Array.isArray(res.data.edges) ? res.data.edges : [];
      const depth = nodes.reduce((acc, n) => Math.max(acc, Number(n?.relationDepth) || 0), 0);
      return { direct: edges.length, depth };
    }),
    attempt('downloads', async () => {
      const res = await get(`${DOWNLOADS}/${encodeURIComponent(name)}`);
      return res.ok ? res.data : null;
    }),
    attempt('advisories', async () => {
      const res = await get(OSV, { method: 'POST', body: { package: { name, ecosystem: 'npm' }, version } });
      const vulns = res.ok && Array.isArray(res.data?.vulns) ? res.data.vulns : [];
      return vulns.map((v) => ({
        id: v.id,
        severity: v.database_specific?.severity ?? v.severity?.[0]?.type ?? 'UNKNOWN',
        summary: String(v.summary || '').slice(0, 200),
        url: `https://osv.dev/vulnerability/${v.id}`,
      }));
    }),
    attempt('version metadata', async () => {
      const res = await get(`${DEPS_ALPHA}/systems/npm/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`);
      return res.ok ? res.data : null;
    }),
  ]);

  for (const r of [dependents, deps, downloads, advisories, versionMeta]) {
    if (r.error) failures.push({ source: r.label, error: r.error });
  }

  const dependentCount = dependents.data?.dependentCount ?? 0;
  const facts = {
    dependentCount,
    dependentsSampled: dependents.data?.sampled ?? 1,
    directDependentCount: dependents.data?.directDependentCount ?? 0,
    maintainers: maintainersOf(packument, version),
    vulns: advisories.data ?? [],
    scripts,
    directDependencies: deps.data?.direct ?? 0,
    maxDepth: deps.data?.depth ?? 0,
    lastPublish: timeMap[version] ?? null,
    publishTimes,
    attestationCount: (versionMeta.data?.attestations ?? []).length,
    created: timeMap.created ?? null,
  };

  // Any source that failed lowers confidence rather than silently reading as safe.
  const scored = scoreRadius(facts, now, { degraded: failures.map((f) => f.source) });

  const report = {
    name,
    version,
    target: `${name}@${version}`,
    exposure: scored.exposure,
    impact: scored.impact,
    likelihood: scored.likelihood,
    confidence: scored.confidence,
    verdict: scored.verdict,
    degraded: scored.degraded,
    band: scored.band,
    signals: scored.signals,
    drivers: scored.drivers,
    mitigations: scored.mitigations,
    cached: false,
    failures,
    facts: {
      dependentCount,
      directDependentCount: facts.directDependentCount,
      indirectDependentCount: dependents.data?.indirectDependentCount ?? 0,
      weeklyDownloads: downloads.data?.downloads ?? null,
      maintainerCount: facts.maintainers.length,
      maintainers: facts.maintainers.map((m) => ({ name: m?.name ?? 'unknown' })),
      directDependencies: facts.directDependencies,
      maxDepth: facts.maxDepth,
      installHooks: ['preinstall', 'install', 'postinstall'].filter((h) => scripts[h]),
      license: (versionMeta.data?.licenses ?? []).join(', ') || versionDoc.license || 'unknown',
      lastPublish: facts.lastPublish,
      created: facts.created,
      deprecated: Boolean(versionDoc.deprecated),
      repository: (versionDoc.repository?.url ?? versionDoc.repository ?? '').toString() || null,
    },
    advisories: facts.vulns,
    checkedAt: new Date(now).toISOString(),
  };

  cache.set(cacheKey, { at: now, report });
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  return report;
}

export function clearCache() {
  cache.clear();
}