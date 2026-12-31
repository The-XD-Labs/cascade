import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WEIGHTS, bandFor, reachSignal, concentrationSignal, installHookSignal,
  advisorySignal, stalenessSignal, releaseBurstSignal, provenanceSignal,
  youthSignal, transitiveSurfaceSignal, scoreRadius,
} from '../src/score.js';

const NOW = Date.parse('2026-12-31T00:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 86_400_000).toISOString();

const EMPTY = {
  dependentCount: 0, maintainers: [], vulns: [], scripts: {},
  directDependencies: 0, maxDepth: 0, lastPublish: daysAgo(1),
  publishTimes: [], attestationCount: 1, created: daysAgo(3000),
};

test('weights are integers summing to 100', () => {
  const values = Object.values(WEIGHTS);
  assert.equal(values.reduce((a, b) => a + b, 0), 100);
  assert.ok(values.every(Number.isInteger));
});

test('every signal stays within 0..1 for extreme inputs', () => {
  const huge = {
    dependentCount: 50_000_000, maintainers: [{ email: 'a@gmail.com' }],
    vulns: Array.from({ length: 40 }, () => ({ severity: 'CRITICAL' })),
    scripts: { preinstall: 'x', install: 'x', postinstall: 'x' },
    directDependencies: 900, maxDepth: 40, lastPublish: daysAgo(4000),
    publishTimes: Array(20).fill(daysAgo(1)), attestationCount: 0, created: daysAgo(1),
  };
  for (const s of scoreRadius(huge, NOW).signals) {
    assert.ok(s.value >= 0 && s.value <= 1, `${s.key} = ${s.value}`);
  }
  const zero = { dependentCount: -5, maintainers: [], vulns: [], scripts: {}, directDependencies: -2 };
  for (const s of scoreRadius(zero, NOW).signals) {
    assert.ok(Number.isFinite(s.value) && s.value >= 0 && s.value <= 1, `${s.key}`);
  }
});

test('reach is monotonic and log-scaled', () => {
  const values = [0, 10, 1_000, 100_000, 10_000_000].map((n) => reachSignal(n).value);
  for (let i = 1; i < values.length; i += 1) assert.ok(values[i] > values[i - 1]);
  // Log scale: each tenfold step adds a constant, so 10x buys far less than 10x.
  const step = reachSignal(10_000).value - reachSignal(1_000).value;
  assert.ok(Math.abs((reachSignal(1_000).value - reachSignal(100).value) - step) < 0.01);
  assert.ok(reachSignal(10_000).value / reachSignal(10).value < 10);
  assert.equal(reachSignal(10_000_000).value, 1);
});

test('concentration rewards few maintainers and personal domains', () => {
  assert.equal(concentrationSignal([{ email: 'solo@gmail.com' }]).value, 1);
  assert.ok(concentrationSignal([{ email: 'a@corp.com' }]).value < 1);
  assert.ok(concentrationSignal([{ email: 'a@corp.com' }]).value < concentrationSignal([{ email: 'solo@gmail.com' }]).value);
  const many = Array.from({ length: 8 }, (_, i) => ({ email: `m${i}@corp.com` }));
  assert.ok(concentrationSignal(many).value < 0.2);
  assert.equal(concentrationSignal([]).value, 0.55);
});

test('install hooks outrank prepare and no-script', () => {
  assert.ok(installHookSignal({ postinstall: 'x' }).value > installHookSignal({ prepare: 'x' }).value);
  assert.ok(installHookSignal({ prepare: 'x' }).value > installHookSignal({}).value);
  assert.equal(installHookSignal({ preinstall: 'a', install: 'b', postinstall: 'c' }).value, 1);
});

test('advisories weight severity above volume', () => {
  const critical = advisorySignal([{ severity: 'CRITICAL' }]).value;
  const low = advisorySignal([{ severity: 'LOW' }]).value;
  const manyLow = advisorySignal(Array.from({ length: 20 }, () => ({ severity: 'LOW' }))).value;
  assert.ok(critical > low);
  assert.ok(critical > manyLow);
  assert.equal(advisorySignal([]).value, 0);
});

test('staleness steps up with age', () => {
  const values = [10, 400, 1000, 2000].map((d) => stalenessSignal(daysAgo(d), NOW).value);
  for (let i = 1; i < values.length; i += 1) assert.ok(values[i] > values[i - 1]);
});

test('release burst counts only the last seven days', () => {
  assert.equal(releaseBurstSignal([daysAgo(1), daysAgo(2)], NOW).value, 0.45);
  assert.equal(releaseBurstSignal([daysAgo(1), daysAgo(2), daysAgo(3)], NOW).value, 0.7);
  assert.equal(releaseBurstSignal([daysAgo(30)], NOW).value, 0.15);
});

test('provenance lowers the score when attestations exist', () => {
  assert.ok(provenanceSignal(1).value < provenanceSignal(0).value);
});

test('youth decays with age', () => {
  assert.ok(youthSignal(daysAgo(10), NOW).value > youthSignal(daysAgo(2000), NOW).value);
});

test('transitive surface grows with breadth and depth', () => {
  assert.ok(transitiveSurfaceSignal(50, 6).value > transitiveSurfaceSignal(2, 1).value);
  assert.equal(transitiveSurfaceSignal(0, 0).value, 0);
});

test('bands are ordered and cover every score', () => {
  const keys = [0, 25, 26, 45, 46, 70, 71, 100].map((s) => bandFor(s).key);
  assert.deepEqual(keys, ['sealed', 'sealed', 'contained', 'contained', 'exposed', 'exposed', 'wide-open', 'wide-open']);
});

test('a bare package scores low and a hostile one scores high', () => {
  assert.ok(scoreRadius(EMPTY, NOW).score < 30);
  const hostile = {
    dependentCount: 4_000_000, maintainers: [{ email: 'x@gmail.com' }],
    vulns: [{ severity: 'CRITICAL' }, { severity: 'HIGH' }],
    scripts: { postinstall: 'node x.js' }, directDependencies: 120, maxDepth: 9,
    lastPublish: daysAgo(2200), publishTimes: Array(8).fill(daysAgo(1)),
    attestationCount: 0, created: daysAgo(120),
  };
  const report = scoreRadius(hostile, NOW);
  assert.ok(report.score > 70, `expected wide open, got ${report.score}`);
  assert.equal(report.band.key, 'wide-open');
  assert.equal(report.drivers.length, 3);
  assert.equal(report.mitigations.length, 2);
  assert.ok(report.drivers[0].points >= report.drivers[1].points);
});

test('score is clamped to 0..100 and always an integer', () => {
  const absurd = { dependentCount: Number.MAX_SAFE_INTEGER, maintainers: [{}], scripts: { postinstall: 'x' }, directDependencies: 99999, maxDepth: 999, lastPublish: daysAgo(99999), created: daysAgo(1) };
  const { score } = scoreRadius(absurd, NOW);
  assert.ok(Number.isInteger(score) && score >= 0 && score <= 100);
});