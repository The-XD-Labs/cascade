/**
 * Watchlist. Keeps a per-package snapshot on disk and re-measures on demand, so a
 * new publish, a new advisory or a fresh install hook can be flagged as a change.
 * State only; scheduling is the caller's job (cron, Task Scheduler, CI).
 */

import { readFile, writeFile } from 'node:fs/promises';
import { analyse, validName } from './sources.js';

export class WatchError extends Error {}

const EMPTY = { version: 1, packages: [] };

export async function readWatchlist(file) {
  try {
    const doc = JSON.parse(await readFile(file, 'utf8'));
    return Array.isArray(doc?.packages) ? doc.packages : [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    if (err instanceof SyntaxError) throw new WatchError(`${file} is not valid JSON.`);
    throw err;
  }
}

export async function saveWatchlist(file, packages) {
  await writeFile(file, `${JSON.stringify({ ...EMPTY, packages }, null, 2)}\n`, 'utf8');
}

/**
 * Compare one stored record against a fresh reading.
 * @returns {string[]} human reasons, empty when nothing changed
 */
export function diff(previous, report) {
  const reasons = [];
  if (!previous) return reasons;

  if (previous.version && report.version !== previous.version) {
    reasons.push(`published ${report.version} (was ${previous.version})`);
  }
  const knownAdvisories = new Set(previous.advisoryIds ?? []);
  const fresh = report.advisories.filter((a) => !knownAdvisories.has(a.id));
  if (fresh.length) {
    reasons.push(`${fresh.length} new advisor${fresh.length === 1 ? 'y' : 'ies'}: ${fresh.map((a) => `${a.severity} ${a.id}`).join(', ')}`);
  }
  const knownHooks = new Set(previous.installHooks ?? []);
  const addedHooks = report.facts.installHooks.filter((h) => !knownHooks.has(h));
  if (addedHooks.length) reasons.push(`now runs on install: ${addedHooks.join(', ')}`);
  if (report.facts.deprecated && !previous.deprecated) reasons.push('deprecated');
  if (previous.exposure !== undefined && report.exposure - previous.exposure >= 8) {
    reasons.push(`exposure up ${previous.exposure} → ${report.exposure}`);
  }
  return reasons;
}

/**
 * One pass over the watchlist. Measures each package, records the snapshot and
 * returns any alerts. A package that fails to measure keeps its previous record.
 */
export async function runWatchPass(file) {
  const packages = await readWatchlist(file);
  const alerts = [];
  let changed = 0;

  for (const entry of packages) {
    if (!validName(entry.name)) continue;
    let report;
    try {
      report = await analyse(entry.name, { force: true });
    } catch {
      continue;
    }
    changed += 1;
    const reasons = diff(entry, report);
    if (reasons.length) alerts.push({ target: report.target, exposure: report.exposure, verdict: report.verdict, band: report.band, reasons });

    entry.version = report.version;
    entry.lastScore = report.exposure;
    entry.lastBand = report.band.label;
    entry.lastAdvisories = report.advisories.length;
    entry.lastChecked = new Date().toISOString().slice(0, 10);
    entry.advisoryIds = report.advisories.map((a) => a.id);
    entry.installHooks = report.facts.installHooks;
    entry.deprecated = report.facts.deprecated;
  }

  await saveWatchlist(file, packages);
  return { changed, alerts };
}