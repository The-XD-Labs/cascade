import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const run = promisify(execFile);
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');

const cli = (args) => run(process.execPath, [CLI, ...args], { cwd: path.dirname(CLI) })
  .then((r) => ({ code: 0, out: r.stdout, err: r.stderr }))
  .catch((e) => ({ code: e.code, out: e.stdout, err: e.stderr }));

const live = { skip: process.env.SKIP_LIVE === '1' ? 'SKIP_LIVE=1' : false };

test('no arguments prints usage and exits 2', async () => {
  const r = await cli([]);
  assert.equal(r.code, 2);
  assert.match(r.out, /cascade <package>/);
});

test('--help exits 0', async () => {
  const r = await cli(['--help']);
  assert.equal(r.code, 0);
  assert.match(r.out, /Exit codes/);
});

test('version exits 0', async () => {
  const r = await cli(['--version']);
  assert.equal(r.code, 0);
  assert.match(r.out, /cascade \d+\.\d+\.\d+/);
});

test('a missing lockfile exits 2', async () => {
  const r = await cli(['audit', 'definitely-not-here.json']);
  assert.equal(r.code, 2);
  assert.match(r.out, /Cannot read/);
});

test('with --json a missing lockfile keeps stdout empty and puts JSON on stderr', async () => {
  const r = await cli(['audit', 'definitely-not-here.json', '--json']);
  assert.equal(r.code, 2);
  assert.equal(r.out.trim(), '');
  assert.equal(JSON.parse(r.err.trim()).error.startsWith('Cannot read'), true);
});

test('a malformed lockfile exits 2 with JSON on stderr', async () => {
  const r = await cli(['audit', 'src/score.js', '--json']);
  assert.equal(r.code, 2);
  assert.equal(r.out.trim(), '');
  assert.ok(JSON.parse(r.err.trim()).error);
});

test('audit with no matching packages exits 0', live, async () => {
  const r = await cli(['audit', '../tests/fixtures/tiny-lock.json', '--min', '99']);
  assert.equal(r.code, 0);
  assert.match(r.out, /Nothing at or above/);
});

test('a package report exits 0 and names a verdict', live, async () => {
  const r = await cli(['left-pad']);
  assert.equal(r.code, 0);
  assert.match(r.out, /verdict/);
  assert.match(r.out, /exposure/);
});

test('--json package output parses and carries all three axes', live, async () => {
  const r = await cli(['--json', 'left-pad']);
  assert.equal(r.code, 0);
  const report = JSON.parse(r.out);
  for (const key of ['exposure', 'impact', 'likelihood', 'confidence']) {
    assert.equal(typeof report[key], 'number');
  }
  assert.ok(report.verdict.key);
});

test('an unknown command is treated as a package name', live, async () => {
  const r = await cli(['this-package-does-not-exist-zz9q']);
  assert.equal(r.code, 1);
  assert.match(r.out, /No such package/);
});