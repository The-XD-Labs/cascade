import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLockfile, LockfileError, MAX_ENTRIES } from '../src/lockfile.js';

const v3 = (packages) => JSON.stringify({ lockfileVersion: 3, packages });

test('reads npm v3 packages and hoisted names', () => {
  const text = v3({
    '': { name: 'root', version: '1.0.0' },
    'node_modules/left-pad': { version: '1.3.0' },
    'node_modules/@scope/pkg': { version: '2.1.0' },
    'node_modules/a/node_modules/deep': { version: '0.4.0' },
  });
  const { entries, total } = parseLockfile(text);
  assert.equal(total, 3);
  assert.deepEqual(entries.map((e) => e.name).sort(), ['@scope/pkg', 'deep', 'left-pad']);
  assert.equal(entries.find((e) => e.name === 'left-pad').version, '1.3.0');
});

test('ignores the root entry, links and non-semver versions', () => {
  const text = v3({
    '': { version: '9.9.9' },
    'node_modules/linked': { version: '1.0.0', link: true },
    'node_modules/gitdep': { version: 'git+https://example.com/x.git' },
    'node_modules/ok': { version: '1.2.3' },
  });
  const { entries } = parseLockfile(text);
  assert.deepEqual(entries.map((e) => e.name), ['ok']);
});

test('collapses several installed versions to the highest', () => {
  const text = v3({
    'node_modules/a': { version: '1.0.0' },
    'node_modules/x/node_modules/a': { version: '3.2.1' },
    'node_modules/y/node_modules/a': { version: '2.0.0' },
  });
  const { entries, total } = parseLockfile(text);
  assert.equal(total, 1);
  assert.equal(entries[0].version, '3.2.1');
  assert.equal(entries[0].versions.length, 3);
});

test('marks dev dependencies and keeps a package dev only if all copies are dev', () => {
  const text = v3({
    'node_modules/devonly': { version: '1.0.0', dev: true },
    'node_modules/mixed': { version: '1.0.0', dev: true },
    'node_modules/x/node_modules/mixed': { version: '1.1.0', dev: false },
  });
  const { entries } = parseLockfile(text);
  assert.equal(entries.find((e) => e.name === 'devonly').dev, true);
  assert.equal(entries.find((e) => e.name === 'mixed').dev, false);
});

test('reads the legacy v1 nested dependencies shape', () => {
  const text = JSON.stringify({
    lockfileVersion: 1,
    dependencies: {
      outer: { version: '1.0.0', dependencies: { inner: { version: '2.0.0' } } },
    },
  });
  const { entries } = parseLockfile(text);
  assert.deepEqual(entries.map((e) => e.name).sort(), ['inner', 'outer']);
});

test('reads a yarn classic lockfile', () => {
  const text = [
    'left-pad@^1.0.0:',
    '  version "1.3.0"',
    '  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz"',
    '',
    '"@scope/pkg@^2.0.0":',
    '  version "2.1.0"',
  ].join('\n');
  const { entries } = parseLockfile(text, 'yarn.lock');
  assert.deepEqual(entries.map((e) => e.name).sort(), ['@scope/pkg', 'left-pad']);
  assert.equal(entries.find((e) => e.name === 'left-pad').version, '1.3.0');
});

test('caps the number of entries', () => {
  const packages = {};
  for (let i = 0; i < MAX_ENTRIES + 50; i += 1) packages[`node_modules/p${i}`] = { version: '1.0.0' };
  const { entries, total, truncated } = parseLockfile(v3(packages));
  assert.equal(entries.length, MAX_ENTRIES);
  assert.equal(total, MAX_ENTRIES + 50);
  assert.equal(truncated, true);
});

test('rejects junk with a LockfileError', () => {
  assert.throws(() => parseLockfile('', 'package-lock.json'), LockfileError);
  assert.throws(() => parseLockfile('not json', 'package-lock.json'), LockfileError);
  assert.throws(() => parseLockfile('{}', 'package-lock.json'), LockfileError);
  assert.throws(() => parseLockfile('[1,2]', 'package-lock.json'), LockfileError);
});