import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { diff, readWatchlist, saveWatchlist, WatchError } from '../src/watch.js';

const report = (over = {}) => ({
  version: '1.0.0',
  target: 'pkg@1.0.0',
  exposure: 30,
  advisories: [],
  facts: { installHooks: [], deprecated: false },
  ...over,
});

const previous = (over = {}) => ({
  name: 'pkg',
  version: '1.0.0',
  exposure: 30,
  advisoryIds: [],
  installHooks: [],
  deprecated: false,
  ...over,
});

test('no change yields no reasons', () => {
  assert.deepEqual(diff(previous(), report()), []);
});

test('a new publish is a reason', () => {
  const reasons = diff(previous(), report({ version: '1.0.1', target: 'pkg@1.0.1' }));
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /published 1\.0\.1/);
});

test('a genuinely new advisory is a reason, a known one is not', () => {
  const known = { id: 'GHSA-old', severity: 'HIGH' };
  assert.deepEqual(diff(previous({ advisoryIds: ['GHSA-old'] }), report({ advisories: [known] })), []);
  const fresh = { id: 'GHSA-new', severity: 'CRITICAL' };
  const reasons = diff(previous(), report({ advisories: [fresh] }));
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /new advisory/);
  assert.match(reasons[0], /CRITICAL/);
});

test('a newly added install hook is a reason', () => {
  const reasons = diff(previous(), report({ facts: { installHooks: ['postinstall'], deprecated: false } }));
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /runs on install: postinstall/);
});

test('an existing hook that stays put is not a reason', () => {
  const prev = previous({ installHooks: ['postinstall'] });
  assert.deepEqual(diff(prev, report({ facts: { installHooks: ['postinstall'], deprecated: false } })), []);
});

test('deprecation and a large score jump are reasons', () => {
  assert.match(diff(previous(), report({ facts: { installHooks: [], deprecated: true } }))[0], /deprecated/);
  assert.match(diff(previous(), report({ exposure: 45 }))[0], /exposure up 30 → 45/);
});

test('a small score drift is not a reason', () => {
  assert.deepEqual(diff(previous(), report({ exposure: 37 })), []);
});

test('watchlist round-trips through disk and survives a missing file', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cascade-watch-'));
  const file = path.join(dir, '.cascade-watch.json');
  try {
    assert.deepEqual(await readWatchlist(file), []);
    await saveWatchlist(file, [{ name: 'a' }, { name: 'b' }]);
    assert.deepEqual((await readWatchlist(file)).map((w) => w.name), ['a', 'b']);
    const raw = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(raw.version, 1);
    await writeFile(file, 'not json');
    await assert.rejects(() => readWatchlist(file), WatchError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});