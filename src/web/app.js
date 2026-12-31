const $ = (id) => document.getElementById(id);

const form = $('probe');
const input = $('pkg');
const go = $('go');
const stage = $('stage');
const notice = $('notice');

let current = null;

const num = (n) => (n === null || n === undefined ? '—' : n.toLocaleString('en-GB'));
const ago = (iso) => {
  if (!iso) return '—';
  const days = Math.round((Date.now() - Date.parse(iso)) / 86_400_000);
  if (!Number.isFinite(days)) return '—';
  if (days <= 0) return 'today';
  if (days < 60) return `${days}d ago`;
  if (days < 730) return `${Math.round(days / 30)}mo ago`;
  return `${(days / 365).toFixed(1)}y ago`;
};

const VERDICTS = {
  sealed: 'Nothing dramatic. Pin it and move on.',
  contained: 'Bounded. Treat it like any other dependency.',
  exposed: 'Wide enough to matter. Pin the exact version and watch its publishes.',
  'wide-open': 'Treat every new release as a small event. Pin, lock, and review what changes.',
};

function showError(message) {
  stage.hidden = true;
  let box = document.querySelector('.error');
  if (!box) {
    box = document.createElement('p');
    box.className = 'error';
    form.after(box);
  }
  box.textContent = message;
}

function clearError() {
  document.querySelector('.error')?.remove();
}

function meter(value) {
  const bar = document.createElement('span');
  bar.style.width = `${Math.round(value * 100)}%`;
  const wrap = document.createElement('span');
  wrap.className = `meter${value >= 0.75 ? ' meter--hot' : value >= 0.5 ? ' meter--warm' : ''}`;
  wrap.append(bar);
  return wrap;
}

function render(report) {
  current = report;
  clearError();
  stage.hidden = false;

  $('target').textContent = report.target;
  $('score').textContent = String(report.exposure);
  $('band').textContent = report.band.label;
  $('band').className = `band band--${report.band.key}`;
  $('bandNote').textContent = report.band.note;

  $('verdictBadge').textContent = report.verdict.label;
  $('verdictBadge').className = `verdict-badge verdict--${report.verdict.key}`;
  $('verdictNote').textContent = report.verdict.note;

  $('axisImpact').style.width = `${report.impact}%`;
  $('axisLikelihood').style.width = `${report.likelihood}%`;
  $('axisConfidence').style.width = `${report.confidence}%`;
  $('valImpact').textContent = String(report.impact);
  $('valLikelihood').textContent = String(report.likelihood);
  $('valConfidence').textContent = `${report.confidence}%`;
  $('valConfidence').parentElement.classList.toggle('axis--low', report.confidence < 80);

  const arc = $('arc');
  arc.setAttribute('class', `gauge-fill arc--${report.band.key}`);
  arc.style.strokeDasharray = `0 100`;
  requestAnimationFrame(() => { arc.style.strokeDasharray = `${report.exposure} 100`; });

  const top = report.drivers[0];
  $('verdict').textContent = top
    ? `${top.label} is the widest part of this radius. ${VERDICTS[report.band.key] ?? ''}`
    : VERDICTS[report.band.key] ?? '';

  const drivers = $('drivers');
  drivers.replaceChildren();
  for (const d of report.drivers) {
    const li = document.createElement('li');
    const b = document.createElement('b');
    b.textContent = d.label;
    const p = document.createElement('p');
    p.textContent = d.note;
    li.append(b, p);
    drivers.append(li);
  }

  const signals = $('signals');
  signals.replaceChildren();
  for (const s of [...report.signals].sort((a, b) => b.value * b.weight - a.value * a.weight)) {
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    const label = document.createElement('span');
    label.className = 'sig-name';
    label.textContent = `${s.axis === 'impact' ? 'impact' : 'likelihood'} · ${s.label}`;
    const note = document.createElement('span');
    note.className = 'sig-note';
    note.textContent = s.note;
    name.append(label, note, meter(s.value));
    const weight = document.createElement('td');
    weight.textContent = `${Math.round(s.value * s.weight)} / ${s.weight}`;
    const reading = document.createElement('td');
    reading.textContent = `${Math.round(s.value * 100)}%`;
    tr.append(name, weight, reading);
    signals.append(tr);
  }

  const facts = $('facts');
  facts.replaceChildren();
  const rows = [
    ['Dependents', num(report.facts.dependentCount)],
    ['Direct dependents', num(report.facts.directDependentCount)],
    ['Weekly downloads', num(report.facts.weeklyDownloads)],
    ['Maintainers', num(report.facts.maintainerCount)],
    ['Direct deps', num(report.facts.directDependencies)],
    ['Install hooks', report.facts.installHooks.length ? report.facts.installHooks.join(', ') : 'none'],
    ['Last publish', ago(report.facts.lastPublish)],
    ['Registered', ago(report.facts.created)],
    ['Licence', report.facts.license],
    ['Version', report.version],
  ];
  if (report.facts.deprecated) rows.push(['Deprecated', 'yes']);
  for (const [k, v] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    if (k === 'Install hooks' && v !== 'none') dd.className = 'flag';
    if (k === 'Deprecated') dd.className = 'flag';
    facts.append(dt, dd);
  }

  const advPanel = $('advPanel');
  const advs = $('advs');
  advs.replaceChildren();
  advPanel.hidden = report.advisories.length === 0;
  for (const a of report.advisories) {
    const li = document.createElement('li');
    const sev = document.createElement('span');
    sev.className = 'sev';
    sev.textContent = a.severity;
    const link = document.createElement('a');
    link.href = a.url;
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.textContent = a.summary || a.id;
    li.append(sev, link);
    advs.append(li);
  }

  notice.hidden = report.failures.length === 0;
  if (report.failures.length) {
    notice.replaceChildren();
    const strong = document.createElement('strong');
    strong.textContent = 'Degraded reading';
    notice.append(strong, document.createTextNode(
      `Could not reach: ${report.failures.map((f) => `${f.source} (${f.error})`).join(', ')}. Those signals default low.`
    ));
  }

  const url = new URL(location.href);
  url.searchParams.set('package', report.name);
  history.replaceState(null, '', url);
}

async function measure(name, { force = false } = {}) {
  const pkg = String(name || '').trim();
  if (!pkg) return;
  go.disabled = true;
  go.textContent = 'Measuring';
  clearError();
  try {
    const res = await fetch(`/api/radius?package=${encodeURIComponent(pkg)}${force ? '&force=1' : ''}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    render(data);
    if (data.cached) {
      notice.hidden = false;
      notice.replaceChildren();
      const strong = document.createElement('strong');
      strong.textContent = 'Cached';
      notice.append(strong, document.createTextNode('Result from the last 10 minutes. Re-measure to refresh.'));
    }
  } catch (err) {
    showError(err.message);
  } finally {
    go.disabled = false;
    go.textContent = 'Measure';
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  measure(input.value);
});

$('chips').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-pkg]');
  if (!chip) return;
  input.value = chip.dataset.pkg;
  measure(chip.dataset.pkg);
});

$('again').addEventListener('click', () => current && measure(current.name, { force: true }));

$('copy').addEventListener('click', async () => {
  if (!current) return;
  const url = `${location.origin}/?package=${encodeURIComponent(current.name)}`;
  try {
    await navigator.clipboard.writeText(url);
    $('copy').textContent = 'Copied';
    setTimeout(() => { $('copy').textContent = 'Copy link'; }, 1400);
  } catch {
    showError(`Copy failed. The link is ${url}`);
  }
});

$('json').addEventListener('click', () => {
  if (!current) return;
  const blob = new Blob([JSON.stringify(current, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `cascade-${current.name.replace(/[@/]/g, '_')}-${current.version}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

/* ---------- lockfile audit ---------- */

const auditStage = $('auditStage');
const auditRows = $('auditRows');
const auditFile = $('auditFile');
const auditSummary = $('auditSummary');
const auditProgress = $('auditProgress');

let lastAudit = null;
let lastLockfile = null;

const WORST = { CRITICAL: 4, HIGH: 3, MODERATE: 2, MEDIUM: 2, LOW: 1, NONE: 0 };

function auditReason(r) {
  const bits = [];
  if (r.advisories.length) {
    bits.push(`${r.advisories.length} ${r.worstSeverity.toLowerCase()} advisor${r.advisories.length === 1 ? 'y' : 'ies'}`);
  }
  if (r.installHooks.length) bits.push(`runs on install`);
  if (r.dependentCount) bits.push(`${r.dependentCount.toLocaleString('en-GB')} dependents`);
  if (r.maintainerCount === 1) bits.push('one maintainer');
  if (r.deprecated) bits.push('deprecated');
  return bits.join(' · ') || '—';
}

function renderAudit(report) {
  lastAudit = report;
  stage.hidden = true;
  auditStage.hidden = false;
  auditFile.textContent = `${report.filename} · ${report.total} packages`;

  auditSummary.replaceChildren();
  const tallies = [
    ['wide-open', `${report.counts['wide-open']} wide open`],
    ['exposed', `${report.counts.exposed} exposed`],
    ['contained', `${report.counts.contained} contained`],
    ['sealed', `${report.counts.sealed} sealed`],
    ['plain', `${report.withAdvisories} with advisories`],
    ['plain', `${report.hookCount} with install hooks`],
    ['plain', `${report.lowConfidence} low confidence`],
    ['plain', `mean ${report.mean}`],
  ];
  for (const [kind, text] of tallies) {
    const span = document.createElement('span');
    span.className = `tally tally--${kind}`;
    span.textContent = text;
    auditSummary.append(span);
  }

  auditRows.replaceChildren();
  for (const r of report.results) {
    const tr = document.createElement('tr');

    const score = document.createElement('td');
    score.className = 'num';
    score.textContent = String(r.exposure);

    const imp = document.createElement('td');
    imp.className = 'num dim';
    imp.textContent = String(r.impact);

    const like = document.createElement('td');
    like.className = 'num dim';
    like.textContent = String(r.likelihood);

    const conf = document.createElement('td');
    conf.className = 'num';
    conf.textContent = `${r.confidence}%`;
    if (r.confidence < 80) conf.classList.add('flag');

    const band = document.createElement('td');
    band.className = `band-cell band--${r.band.key}`;
    band.textContent = r.band.label;

    const adv = document.createElement('td');
    adv.className = 'num';
    adv.textContent = r.advisories.length ? String(r.advisories.length) : '—';
    if (r.advisories.length) adv.classList.add('flag');

    const hook = document.createElement('td');
    hook.className = 'num';
    hook.textContent = r.installHooks.length ? 'yes' : '—';
    if (r.installHooks.length) hook.classList.add('flag');

    const pkg = document.createElement('td');
    pkg.className = 'pkg';
    const link = document.createElement('a');
    link.href = `/?package=${encodeURIComponent(r.name)}`;
    link.textContent = r.target;
    pkg.append(link);
    if (r.dev) {
      const dev = document.createElement('span');
      dev.className = 'mono';
      dev.textContent = ' dev';
      pkg.append(dev);
    }

    const why = document.createElement('td');
    why.className = 'why';
    why.textContent = auditReason(r);

    tr.append(score, imp, like, conf, band, adv, hook, pkg, why);
    auditRows.append(tr);
  }

  auditProgress.textContent = report.truncated
    ? `scored the first ${report.scored} of ${report.total} packages`
    : `${report.scored} packages scored · ${new Date(report.auditedAt).toLocaleTimeString('en-GB')}`;
}

async function runAudit(file) {
  lastLockfile = file;
  await startAudit(file.name, () => file.text(), '/api/audit', { 'x-filename': file.name });
}

async function runAuditPath(lockPath) {
  lastLockfile = { name: lockPath, path: lockPath };
  await startAudit(lockPath, () => null, `/api/audit-path?path=${encodeURIComponent(lockPath)}`, {});
}

async function startAudit(label, bodyFn, url, headers) {
  auditStage.hidden = false;
  auditRows.replaceChildren();
  auditSummary.replaceChildren();
  auditFile.textContent = label;
  auditProgress.replaceChildren();
  const spin = document.createElement('span');
  spin.className = 'busy';
  auditProgress.append(spin, document.createTextNode('scoring tree, this takes a moment'));

  try {
    const body = await bodyFn();
    const res = await fetch(url, {
      method: body === null ? 'GET' : 'POST',
      headers: body === null ? undefined : { 'content-type': 'text/plain', ...headers },
      body: body === null ? undefined : body,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Audit failed (${res.status})`);
    renderAudit(data);
  } catch (err) {
    auditProgress.textContent = err.message;
  }
}

$('lockfile').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) runAudit(file);
});

$('auditAgain').addEventListener('click', () => {
  if (!lastLockfile) return;
  if (lastLockfile.path) runAuditPath(lastLockfile.path);
  else runAudit(lastLockfile);
});

$('auditJson').addEventListener('click', () => {
  if (!lastAudit) return;
  const blob = new Blob([JSON.stringify(lastAudit, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'cascade-audit.json';
  a.click();
  URL.revokeObjectURL(a.href);
});

window.addEventListener('error', (e) => showError(`Render error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => showError(`Render error: ${e.reason?.message ?? e.reason}`));
/* ---------- initial route ---------- */

const params = new URLSearchParams(location.search);
const initial = params.get('package');
const initialLock = params.get('lockfile');
if (initial) {
  input.value = initial;
  measure(initial);
} else if (initialLock) {
  runAuditPath(initialLock);
} else {
  input.focus();
}
