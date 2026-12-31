/**
 * Pure scoring model. No network, no IO, no clock except an injected `now`.
 * Every signal returns 0..1 where 1 means "widest possible blast radius".
 * Weights are integers summing to 100 so the arithmetic stays auditable.
 */

export const WEIGHTS = {
  reach: 26,
  concentration: 16,
  advisories: 14,
  installHooks: 12,
  transitiveSurface: 10,
  staleness: 8,
  releaseBurst: 6,
  provenance: 4,
  youth: 4,
};

export const BANDS = [
  { max: 25, key: 'sealed', label: 'Sealed', note: 'Small, well-held, few ways in.' },
  { max: 45, key: 'contained', label: 'Contained', note: 'Bounded reach. Normal care applies.' },
  { max: 70, key: 'exposed', label: 'Exposed', note: 'Wide reach with real gaps. Pin and watch.' },
  { max: Infinity, key: 'wide-open', label: 'Wide open', note: 'A compromise here travels a long way.' },
];

export const PERSONAL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'hotmail.com', 'outlook.com', 'live.com',
  'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me',
  'protonmail.com', 'gmx.de', 'gmx.net', 'mail.ru', 'yandex.ru', 'qq.com', '163.com',
]);

const clamp = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : 0));
const decade = (n, scale) => clamp(Math.log10(Math.max(n, 0) + 1) / scale);
const DAY = 86_400_000;
const daysSince = (iso, now) => {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((now - t) / DAY));
};

const SEVERITY_POINTS = { CRITICAL: 1, HIGH: 0.85, MODERATE: 0.6, MEDIUM: 0.6, LOW: 0.3 };

/** Reach: how many packages break if this one goes bad. Log-scaled, capped at 1M. */
export function reachSignal(dependentCount, sampled) {
  const value = decade(dependentCount, 6);
  const scope = sampled > 1 ? ` Peak across the ${sampled} newest versions checked.` : '';
  return {
    key: 'reach',
    label: 'Downstream reach',
    value,
    note: dependentCount
      ? `${dependentCount.toLocaleString('en-GB')} packages depend on it, directly or indirectly.${scope}`
      : 'No dependents recorded.',
  };
}

/** Concentration: how few hands hold the publish rights, and how personal they are. */
export function concentrationSignal(maintainers = []) {
  const count = maintainers.length;
  if (count === 0) {
    return { key: 'concentration', label: 'Maintainer concentration', value: 0.55, note: 'Maintainer list not published.' };
  }
  const base = count === 1 ? 0.92 : count === 2 ? 0.7 : count === 3 ? 0.5 : count === 4 ? 0.35 : 0.2;
  const personal = maintainers.filter((m) => {
    const domain = String(m?.email || '').split('@')[1]?.toLowerCase();
    return domain && PERSONAL_DOMAINS.has(domain);
  }).length;
  const value = clamp(base + (personal ? 0.08 : 0) - (count >= 6 ? 0.1 : 0));
  const note = count === 1
    ? 'One account can publish a new version. No second pair of eyes is structurally required.'
    : `${count} maintainer accounts. ${personal} use a personal email domain.`;
  return { key: 'concentration', label: 'Maintainer concentration', value, note };
}

/** Install hooks: code that runs on `npm install` before anything is reviewed. */
export function installHookSignal(scripts = {}) {
  const hooks = ['preinstall', 'install', 'postinstall'].filter((h) => scripts[h]);
  const prepare = Boolean(scripts.prepare);
  const value = hooks.length ? clamp(0.75 + 0.25 * hooks.length) : prepare ? 0.6 : 0.1;
  const note = hooks.length
    ? `Runs on install: ${hooks.join(', ')}. This code executes before you read it.`
    : prepare ? 'Prepare script only; runs for git installs.' : 'No install-time script. Nothing executes on install.';
  return { key: 'installHooks', label: 'Install-time execution', value, note };
}

/** Transitive surface: how much of the tree the package drags in with it. */
export function transitiveSurfaceSignal(directDependencies, maxDepth) {
  const breadth = decade(directDependencies, 2.5);
  const depth = clamp((maxDepth || 0) / 8) * 0.3;
  return {
    key: 'transitiveSurface',
    label: 'Transitive surface',
    value: clamp(breadth * 0.7 + depth),
    note: `${directDependencies} direct dependencies${maxDepth ? `, ${maxDepth} levels deep` : ''}. Each is another account with publish rights.`,
  };
}

/** Advisories: open, unresolved findings against this exact version. */
export function advisorySignal(vulns = []) {
  if (!vulns.length) {
    return { key: 'advisories', label: 'Open advisories', value: 0, note: 'No open advisory for this version.' };
  }
  const worst = vulns.reduce((acc, v) => Math.max(acc, SEVERITY_POINTS[v.severity] ?? 0.5), 0);
  const volume = clamp(Math.log10(vulns.length + 1) / 1.2);
  return {
    key: 'advisories',
    label: 'Open advisories',
    value: clamp(worst * 0.75 + volume * 0.35),
    note: `${vulns.length} open advisor${vulns.length === 1 ? 'y' : 'ies'}, worst rated ${vulns.reduce((a, v) => (SEVERITY_POINTS[v.severity] ?? 0) > (SEVERITY_POINTS[a] ?? 0) ? v.severity : a, 'LOW').toLowerCase()}.`,
  };
}

/** Staleness: an unmaintained package keeps its reach but stops getting fixes. */
export function stalenessSignal(lastPublishIso, now) {
  const days = daysSince(lastPublishIso, now);
  if (days === null) return { key: 'staleness', label: 'Publish staleness', value: 0.5, note: 'No publish date recorded.' };
  const value = days < 180 ? 0.1 : days < 730 ? 0.4 : days < 1825 ? 0.7 : 1;
  const note = days < 180
    ? `Last published ${days} days ago.`
    : `Last published ${days} days ago (${(days / 365).toFixed(1)} years). Reach without upkeep.`;
  return { key: 'staleness', label: 'Publish staleness', value, note };
}

/** Release burst: a sudden run of publishes can mean a hijacked account. */
export function releaseBurstSignal(publishTimes = [], now) {
  const recent = publishTimes.filter((iso) => {
    const days = daysSince(iso, now);
    return days !== null && days <= 7;
  }).length;
  const value = recent >= 6 ? 1 : recent >= 3 ? 0.7 : recent >= 1 ? 0.45 : 0.15;
  const note = recent
    ? `${recent} version${recent === 1 ? '' : 's'} published in the last 7 days.`
    : 'Quiet release window. Nothing new to review.';
  return { key: 'releaseBurst', label: 'Release burst', value, note };
}

/** Provenance: signed attestation of what the build actually ran. */
export function provenanceSignal(attestationCount) {
  const value = attestationCount > 0 ? 0.15 : 0.6;
  return {
    key: 'provenance',
    label: 'Build provenance',
    value,
    note: attestationCount > 0
      ? 'Publishes carry a signed provenance attestation.'
      : 'No signed provenance. Trust rests on the account alone.',
  };
}

/** Youth: a young package with a large footprint has the least track record. */
export function youthSignal(createdIso, now) {
  const days = daysSince(createdIso, now);
  if (days === null) return { key: 'youth', label: 'Package age', value: 0.5, note: 'Creation date not recorded.' };
  const value = days < 180 ? 1 : days < 365 ? 0.7 : days < 1095 ? 0.4 : 0.1;
  const note = days < 365
    ? `Registered ${days} days ago. Little history to judge it on.`
    : `Registered ${(days / 365).toFixed(1)} years ago.`;
  return { key: 'youth', label: 'Package age', value, note };
}

export function bandFor(score) {
  return BANDS.find((b) => score <= b.max) ?? BANDS[BANDS.length - 1];
}

/**
 * Combine signals into a 0-100 radius score.
 * @param {object} facts  raw facts, all optional
 * @param {number} now    epoch ms, injected so tests are deterministic
 */
export function scoreRadius(facts, now = Date.now()) {
  const signals = [
    reachSignal(facts.dependentCount, facts.dependentsSampled),
    concentrationSignal(facts.maintainers),
    advisorySignal(facts.vulns),
    installHookSignal(facts.scripts),
    transitiveSurfaceSignal(facts.directDependencies ?? 0, facts.maxDepth ?? 0),
    stalenessSignal(facts.lastPublish, now),
    releaseBurstSignal(facts.publishTimes, now),
    provenanceSignal(facts.attestationCount ?? 0),
    youthSignal(facts.created, now),
  ];

  const weighted = signals.map((s) => {
    const weight = WEIGHTS[s.key];
    return { ...s, weight, points: s.value * weight };
  });

  const score = Math.round(clamp(weighted.reduce((a, s) => a + s.points, 0), 0, 100));
  const band = bandFor(score);
  const ranked = [...weighted].sort((a, b) => b.points - a.points);

  return {
    score,
    band,
    signals: weighted,
    drivers: ranked.slice(0, 3),
    mitigations: [...weighted].sort((a, b) => a.points - b.points).slice(0, 2),
  };
}