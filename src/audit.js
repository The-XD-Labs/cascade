/**
 * Lockfile audit. Scores every pinned package in a real dependency tree and ranks
 * by blast radius, so the widest exposures in a project surface first.
 *
 * Deliberately separate from sources.analyse: audit pins the exact locked version
 * rather than resolving latest, and never samples other versions for reach.
 */

import { scoreRadius, BANDS } from './score.js';
import { parseLockfile, LockfileError } from './lockfile.js';

const UA = 'cascade/0.1 (lockfile audit; +https://xdlabs.net)';
const TIMEOUT_MS = 15_000;
const CONCURRENCY = 6;
const OSV = 'https://api.osv.dev/v1/query';
const DEPS_ALPHA = 'https://api.deps.dev/v3alpha';
const NPM = 'https://registry.npmjs.org';

export { LockfileError };

async function json(url, { method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: { 'user-agent': UA, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${new URL(url).host} → ${res.status}`);
  const text = await res.text();
  if (text.length > 8_000_000) throw new Error('response too large');
  return text ? JSON.parse(text) : null;
}

const enc = (s) => encodeURIComponent(s);

/** Gather facts for one pinned entry. Failures degrade to neutral values. */
async function gather(entry) {
  const { name, version } = entry;
  const failures = [];

  const settle = async (label, task, fallback) => {
    try {
      return await task();
    } catch (err) {
      failures.push({ source: label, error: err.name === 'TimeoutError' ? 'timed out' : err.message });
      return fallback;
    }
  };

  const [meta, dependents, advisories, packument] = await Promise.all([
    settle('version metadata', () => json(`${DEPS_ALPHA}/systems/npm/packages/${enc(name)}/versions/${enc(version)}`), null),
    settle('dependents', () => json(`${DEPS_ALPHA}/systems/npm/packages/${enc(name)}/versions/${enc(version)}:dependents`), null),
    settle('advisories', () => json(OSV, { method: 'POST', body: { package: { name, ecosystem: 'npm' }, version } }), null),
    settle('registry', () => json(`${NPM}/${enc(name).replace('%40', '@')}`), null),
  ]);

  const versionDoc = packument?.versions?.[version] ?? {};
  const scripts = versionDoc.scripts ?? {};
  const vulns = (Array.isArray(advisories?.vulns) ? advisories.vulns : []).map((v) => ({
    id: v.id,
    severity: v.database_specific?.severity ?? v.severity?.[0]?.type ?? 'UNKNOWN',
    summary: String(v.summary || '').slice(0, 160),
    url: `https://osv.dev/vulnerability/${v.id}`,
  }));

  const facts = {
    dependentCount: dependents?.dependentCount ?? 0,
    dependentsSampled: 1,
    maintainers: Array.isArray(packument?.maintainers) ? packument.maintainers : [],
    vulns,
    scripts,
    directDependencies: Object.keys(versionDoc.dependencies ?? {}).length,
    maxDepth: 0,
    lastPublish: packument?.time?.[version] ?? null,
    publishTimes: [],
    attestationCount: (meta?.attestations ?? []).length,
    created: packument?.time?.created ?? null,
  };

  const scored = scoreRadius(facts, Date.now(), { degraded: failures.map((f) => f.source) });

  return {
    name,
    version,
    target: `${name}@${version}`,
    dev: entry.dev,
    exposure: scored.exposure,
    impact: scored.impact,
    likelihood: scored.likelihood,
    confidence: scored.confidence,
    verdict: scored.verdict,
    band: scored.band,
    drivers: scored.drivers.map((d) => ({ key: d.key, label: d.label, note: d.note })),
    advisories: vulns,
    worstSeverity: vulns.reduce((acc, v) => {
      const rank = { CRITICAL: 4, HIGH: 3, MODERATE: 2, MEDIUM: 2, LOW: 1 };
      return (rank[v.severity] ?? 0) > (rank[acc] ?? 0) ? v.severity : acc;
    }, 'NONE'),
    installHooks: ['preinstall', 'install', 'postinstall'].filter((h) => scripts[h]),
    maintainerCount: facts.maintainers.length,
    dependentCount: facts.dependentCount,
    deprecated: Boolean(versionDoc.deprecated),
    failures,
  };
}

/** Run tasks with a fixed concurrency ceiling, reporting each completion. */
async function pool(items, limit, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

/**
 * Audit lockfile text.
 * @param {string} text
 * @param {string} filename
 * @param {(done:number,total:number,target:string)=>void} [onProgress]
 */
export async function audit(text, filename, onProgress) {
  const parsed = parseLockfile(text, filename);
  const entries = parsed.entries;
  if (!entries.length) throw new LockfileError('No packages found in the lockfile.');

  const results = [];
  let done = 0;

  await pool(entries, CONCURRENCY, async (entry) => {
    const result = await gather(entry);
    results.push(result);
    done += 1;
    onProgress?.(done, entries.length, result.target);
  });

  const sorted = results.sort((a, b) => b.exposure - a.exposure || a.name.localeCompare(b.name));
  const counts = Object.fromEntries(BANDS.map((b) => [b.key, 0]));
  for (const r of results) counts[r.band.key] += 1;

  const withAdvisories = results.filter((r) => r.advisories.length).length;
  const hookCount = results.filter((r) => r.installHooks.length).length;
  const lowConfidence = results.filter((r) => r.confidence < 80).length;
  const worst = sorted[0] ?? null;

  return {
    auditedAt: new Date().toISOString(),
    filename: String(filename),
    total: parsed.total,
    scored: results.length,
    truncated: parsed.truncated,
    counts,
    withAdvisories,
    hookCount,
    lowConfidence,
    worst,
    mean: results.length ? Math.round(results.reduce((a, r) => a + r.exposure, 0) / results.length) : 0,
    meanConfidence: results.length ? Math.round(results.reduce((a, r) => a + r.confidence, 0) / results.length) : 100,
    results: sorted,
  };
}