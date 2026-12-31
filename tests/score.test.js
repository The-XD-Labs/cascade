import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IMPACT_WEIGHTS, LIKELIHOOD_WEIGHTS, WEIGHTS, bandFor, confidenceFor, verdictFor,
  reachSignal, concentrationSignal, installHookSignal, advisorySignal,
  stalenessSignal, releaseBurstSignal, provenanceSignal, youthSignal,
  transitiveSurfaceSignal, scorePackage, VERDICTS, CONFIDENCE_COSTS,
} from '../src/score.js';

const NOW = Date.parse('2026-12-31T00:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 86_400_000).toISOString();

const CLEAN = {
  dependentCount: 0, maintainers: [], vulns: [], scripts: {},
  directDependencies: 0, maxDepth: 0, lastPublish: daysAgo(1),
  publishTimes: [], attestationCount: 1, created: daysAgo(3000),
};

test('each axis has integer weights summing to 100', () => {
  for (const axis of [IMPACT_WEIGHTS, LIKELIHOOD_WEIGHTS]) {
    const values = Object.values(axis);
    assert.equal(values.reduce((a, b) => a + b, 0), 100);
    assert.ok(values.every(Number.isInteger));
  }
});

test('every signal stays within 0..1 for extreme inputs', () => {
  const huge = {
    dependentCount: 50_000_000, maintainers: [{ email: 'a@gmail.com' }],
    vulns: Array.from({ length: 40 }, () => ({ severity: 'CRITICAL' })),
    scripts: { preinstall: 'x', install: 'x', postinstall: 'x' },
    directDependencies: 900, maxDepth: 40, lastPublish: daysAgo(4000),
    publishTimes: Array(20).fill(daysAgo(1)), attestationCount: 0, created: daysAgo(1),
  };
  for (const s of scorePackage(huge, NOW).signals) assert.ok(s.value >= 0 && s.value <= 1, s.key);
  const zero = { dependentCount: -5, maintainers: [], vulns: [], scripts: {}, directDependencies: -2 };
  for (const s of scorePackage(zero, NOW).signals) assert.ok(Number.isFinite(s.value) && s.value >= 0 && s.value <= 1);
});

test('reach is monotonic and log-scaled', () => {
  const values = [0, 10, 1_000, 100_000, 10_000_000].map((n) => reachSignal(n).value);
  for (let i = 1; i < values.length; i += 1) assert.ok(values[i] > values[i - 1]);
  const step = reachSignal(10_000).value - reachSignal(1_000).value;
  assert.ok(Math.abs((reachSignal(1_000).value - reachSignal(100).value) - step) < 0.01);
  assert.equal(reachSignal(10_000_000).value, 1);
});

test('concentration rewards few maintainers and personal domains', () => {
  assert.equal(concentrationSignal([{ email: 'solo@gmail.com' }]).value, 1);
  assert.ok(concentrationSignal([{ email: 'a@corp.com' }]).value < concentrationSignal([{ email: 'solo@gmail.com' }]).value);
  const many = Array.from({ length: 8 }, (_, i) => ({ email: `m${i}@corp.com` }));
  assert.ok(concentrationSignal(many).value < 0.2);
});

test('a missing maintainer list is ambiguous, not silently safe', () => {
  const s = concentrationSignal([]);
  assert.equal(s.ambiguous, true);
  assert.ok(s.value > 0);
});

test('install hooks outrank prepare and no-script', () => {
  assert.ok(installHookSignal({ postinstall: 'x' }).value > installHookSignal({ prepare: 'x' }).value);
  assert.ok(installHookSignal({ prepare: 'x' }).value > installHookSignal({}).value);
  assert.equal(installHookSignal({ preinstall: 'a', install: 'b', postinstall: 'c' }).value, 1);
});

test('advisories weight severity above volume', () => {
  const critical = advisorySignal([{ severity: 'CRITICAL' }]).value;
  assert.ok(critical > advisorySignal([{ severity: 'LOW' }]).value);
  assert.ok(critical > advisorySignal(Array.from({ length: 20 }, () => ({ severity: 'LOW' }))).value);
  assert.equal(advisorySignal([]).value, 0);
});

test('staleness, burst, provenance and youth move the right way', () => {
  const stale = [10, 400, 1000, 2000].map((d) => stalenessSignal(daysAgo(d), NOW).value);
  for (let i = 1; i < stale.length; i += 1) assert.ok(stale[i] > stale[i - 1]);
  assert.equal(releaseBurstSignal([daysAgo(1), daysAgo(2), daysAgo(3)], NOW).value, 0.7);
  assert.ok(provenanceSignal(1).value < provenanceSignal(0).value);
  assert.ok(youthSignal(daysAgo(10), NOW).value > youthSignal(daysAgo(2000), NOW).value);
  assert.ok(transitiveSurfaceSignal(50, 6).value > transitiveSurfaceSignal(2, 1).value);
});

test('bands are ordered and cover every exposure', () => {
  const keys = [0, 25, 26, 45, 46, 70, 71, 100].map((s) => bandFor(s).key);
  assert.deepEqual(keys, ['sealed', 'sealed', 'contained', 'contained', 'exposed', 'exposed', 'wide-open', 'wide-open']);
});

test('popularity alone does not make a package dangerous', () => {
  // Enormous reach, but well held, maintained, attested, no hooks and few deps.
  const popular = {
    dependentCount: 900_000, maintainers: [{ email: 'a@corp.com' }, { email: 'b@corp.com' }, { email: 'c@corp.com' }, { email: 'd@corp.com' }],
    vulns: [], scripts: {}, directDependencies: 0, maxDepth: 0,
    lastPublish: daysAgo(20), publishTimes: [daysAgo(20)], attestationCount: 2, created: daysAgo(3000),
  };
  const report = scorePackage(popular, NOW);
  assert.ok(report.impact > 45, `impact should be high, got ${report.impact}`);
  assert.ok(report.likelihood < 30, `likelihood should be low, got ${report.likelihood}`);
  assert.ok(report.exposure < 50, `exposure should stay contained, got ${report.exposure}`);
});

test('a fragile package with modest reach can outrank a famous one', () => {
  const famous = {
    dependentCount: 900_000, maintainers: Array.from({ length: 5 }, (_, i) => ({ email: `m${i}@corp.com` })),
    vulns: [], scripts: {}, directDependencies: 0, maxDepth: 0,
    lastPublish: daysAgo(10), publishTimes: [daysAgo(10)], attestationCount: 1, created: daysAgo(3000),
  };
  const fragile = {
    dependentCount: 4_000, maintainers: [{ email: 'solo@gmail.com' }], vulns: [{ severity: 'CRITICAL' }],
    scripts: { postinstall: 'node x.js' }, directDependencies: 40, maxDepth: 4,
    lastPublish: daysAgo(1500), publishTimes: Array(7).fill(daysAgo(1)), attestationCount: 0, created: daysAgo(200),
  };
  assert.ok(scorePackage(fragile, NOW).exposure > scorePackage(famous, NOW).exposure);
});

test('exposure is the geometric mean of the two axes', () => {
  const report = scorePackage({ dependentCount: 1_000_000, maintainers: [{ email: 'a@gmail.com' }] }, NOW);
  assert.equal(report.exposure, Math.round(Math.sqrt(report.impact * report.likelihood)));
});

test('a degraded source lowers confidence but never the exposure', () => {
  const facts = { dependentCount: 50_000, maintainers: [{ email: 'a@gmail.com' }], lastPublish: daysAgo(30) };
  const full = scorePackage(facts, NOW);
  const degraded = scorePackage(facts, NOW, { degraded: ['advisories'] });
  assert.equal(degraded.exposure, full.exposure);
  assert.ok(degraded.confidence < full.confidence);
  assert.equal(degraded.confidence, full.confidence - CONFIDENCE_COSTS.source);
});

test('confidence falls with each degraded source and floors at 10', () => {
  assert.equal(confidenceFor([]), 100);
  assert.ok(confidenceFor(['a', 'b']) < confidenceFor(['a']));
  assert.equal(confidenceFor(['a', 'b', 'c', 'd', 'e', 'f']), 10);
  assert.equal(confidenceFor([], 3), 100 - 3 * CONFIDENCE_COSTS.ambiguous);
});

test('low confidence never returns a bare proceed', () => {
  const facts = { dependentCount: 5, maintainers: [{ email: 'a@corp.com' }], lastPublish: daysAgo(5), created: daysAgo(3000), attestationCount: 1 };
  const clean = scorePackage(facts, NOW);
  assert.equal(clean.verdict.key, 'proceed');
  const shaky = scorePackage(facts, NOW, { degraded: ['advisories', 'dependents'] });
  assert.equal(shaky.verdict.key, 'proceed-with-caution');
});

test('a critical advisory forces review even at low exposure', () => {
  const signals = [{ key: 'advisories', value: 1 }];
  assert.equal(verdictFor(10, 100, signals).key, 'review');
  assert.equal(verdictFor(10, 100, []).key, 'proceed');
});

test('verdict escalates with exposure and drops to review when unsure', () => {
  assert.equal(verdictFor(30, 100, []).key, 'proceed');
  assert.equal(verdictFor(50, 100, []).key, 'review');
  assert.equal(verdictFor(80, 100, []).key, 'avoid');
  assert.equal(verdictFor(80, 50, []).key, 'review');
  assert.equal(VERDICTS.avoid.label, 'Avoid');
});

test('score is clamped, integer, and always carries all three axes', () => {
  const absurd = { dependentCount: Number.MAX_SAFE_INTEGER, maintainers: [{}], scripts: { postinstall: 'x' }, directDependencies: 99999, maxDepth: 999, lastPublish: daysAgo(99999), created: daysAgo(1) };
  const report = scorePackage(absurd, NOW);
  for (const n of [report.exposure, report.impact, report.likelihood, report.confidence]) {
    assert.ok(Number.isInteger(n) && n >= 0 && n <= 100);
  }
  assert.equal(report.drivers.length, 3);
  assert.equal(report.mitigations.length, 2);
});

test('the flat weight view still sums to 200 across both axes', () => {
  assert.equal(Object.values(WEIGHTS).reduce((a, b) => a + b, 0), 200);
});