import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse, validName, clearCache } from '../src/sources.js';

const live = { skip: process.env.SKIP_LIVE === '1' ? 'SKIP_LIVE=1' : false };

test('name validation rejects junk and accepts scopes', () => {
  for (const bad of ['', ' ', 'a b', 'UPPER', '-lead', '@scope', '@scope/', 'x'.repeat(215)]) {
    assert.equal(validName(bad), false, bad);
  }
  for (const good of ['lodash', 'left-pad', '@types/node', '@babel/core', 'a', 'x.y_z']) {
    assert.equal(validName(good), true, good);
  }
});

test('analyse rejects an invalid name before any request', async () => {
  await assert.rejects(() => analyse('not a name'), /valid npm package/);
});

test('analyse reports a 404 for a package that does not exist', live, async () => {
  clearCache();
  await assert.rejects(() => analyse('cascade-does-not-exist-zz9q'), /No such package/);
});

test('analyse produces a complete, scored report for a real package', live, async () => {
  clearCache();
  const report = await analyse('left-pad');

  assert.equal(report.name, 'left-pad');
  assert.match(report.version, /^\d+\.\d+\.\d+/);
  assert.ok(Number.isInteger(report.exposure) && report.exposure >= 0 && report.exposure <= 100);
  assert.ok(report.band.key);
  assert.ok(report.verdict.key);
  assert.ok(report.impact >= 0 && report.likelihood >= 0);
  assert.ok(report.confidence > 0 && report.confidence <= 100);
  assert.equal(report.signals.length, 9);
  assert.equal(report.drivers.length, 3);
  assert.ok(report.facts.dependentCount > 1000, 'dependents should be large for left-pad');
  assert.ok(Array.isArray(report.advisories));
  assert.ok(Array.isArray(report.failures));
  assert.ok(Date.parse(report.checkedAt) > 0);
});

test('a repeated analyse is served from cache', live, async () => {
  clearCache();
  await analyse('chalk');
  const second = await analyse('chalk');
  assert.equal(second.cached, true);
});

test('force bypasses the cache', live, async () => {
  clearCache();
  await analyse('chalk');
  const forced = await analyse('chalk', { force: true });
  assert.equal(forced.cached, false);
});

test('a real degraded run reports lower confidence but the same exposure', live, async () => {
  clearCache();
  const full = await analyse('chalk', { force: true });
  clearCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => (String(url).includes('api.osv.dev') ? Promise.reject(new Error('boom')) : realFetch(url, init));
  try {
    const degraded = await analyse('chalk', { force: true });
    assert.equal(degraded.exposure, full.exposure, 'a missing source must not change exposure');
    assert.ok(degraded.confidence < full.confidence);
    assert.equal(degraded.failures.length, 1);
  } finally {
    globalThis.fetch = realFetch;
    clearCache();
  }
});
