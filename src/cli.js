#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { audit, LockfileError } from './audit.js';
import { analyse } from './sources.js';
import { readWatchlist, saveWatchlist, runWatchPass } from './watch.js';

const COLOUR = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (COLOUR ? `\u001b[${code}m${s}\u001b[0m` : String(s));
const dim = c('2'), bold = c('1'), red = c('91'), amber = c('93'), green = c('92'), steel = c('96');

const BAND_COLOUR = { sealed: green, contained: steel, exposed: amber, 'wide-open': red };
const VERDICT_COLOUR = { proceed: green, 'proceed-with-caution': steel, review: amber, avoid: red };

const USAGE = `
cascade — blast radius for npm packages

  cascade <package>              assess one package
  cascade audit <lockfile>       assess every package in a lockfile
  cascade watch <command>        manage the publish watchlist

Flags
  --json       machine-readable output
  --min <n>    audit: only show packages at or above this exposure
  --prod       audit: skip dev dependencies

Exit codes
  0  nothing above the threshold
  1  at least one package at or above the threshold
  2  bad input
`;

const out = (line = '') => process.stdout.write(`${line}\n`);
const pad = (s, n) => String(s).padEnd(n);

const paint = (map, key, text) => (map[key] ?? ((x) => x))(text);

function printReport(r) {
  out(`${bold(r.target)}`);
  out(`  verdict ${bold(paint(VERDICT_COLOUR, r.verdict.key, r.verdict.label.toUpperCase()))}  ${dim(r.verdict.note)}`);
  out(`  exposure ${bold(r.exposure)}  ${paint(BAND_COLOUR, r.band.key, r.band.label.toUpperCase())}  ${dim(r.band.note)}`);
  out(dim(`  impact ${r.impact} · likelihood ${r.likelihood} · confidence ${r.confidence}%`));
  out();
  for (const d of r.drivers) {
    out(`  ${dim('•')} ${d.label}`);
    out(`    ${d.note}`);
  }
  if (r.advisories.length) {
    out();
    out(red(`${r.advisories.length} open advisor${r.advisories.length === 1 ? 'y' : 'ies'}`));
    for (const a of r.advisories.slice(0, 5)) out(`  ${a.severity}  ${a.summary || a.id}`);
  }
  if (r.confidence < 80) {
    out();
    out(amber(`confidence ${r.confidence}% — the exposure figure is a floor, not a settled answer`));
    if (r.failures.length) out(dim(`  degraded: ${r.failures.map((f) => `${f.source} (${f.error})`).join(', ')}`));
    if (r.signals.some((s) => s.ambiguous)) {
      out(dim(`  unresolved: ${r.signals.filter((s) => s.ambiguous).map((s) => s.label).join(', ')}`));
    }
  }
  out();
  out(dim(`${r.facts.dependentCount.toLocaleString('en-GB')} dependents · ${r.facts.weeklyDownloads?.toLocaleString('en-GB') ?? '—'} weekly downloads · ${r.facts.maintainerCount} maintainers`));
}

async function cmdPackage(name, flags) {
  const report = await analyse(name, { force: flags.has('force') });
  if (flags.has('json')) {
    out(JSON.stringify(report, null, 2));
    return 0;
  }
  printReport(report);
  return 0;
}

async function cmdAudit(file, opts) {
  let text;
  try {
    text = await readFile(path.resolve(file), 'utf8');
  } catch (err) {
    throw new LockfileError(`Cannot read ${file}: ${err.code === 'ENOENT' ? 'no such file' : err.message}`);
  }
  const min = opts.min;
  let last = 0;
  const report = await audit(text, path.basename(file), (done, total) => {
    if (process.stderr.isTTY && !opts.json && done - last >= 25) {
      last = done;
      process.stderr.write(`\r  assessed ${done}/${total}`);
    }
  });
  if (process.stderr.isTTY && !opts.json) process.stderr.write('\r'.padEnd(24) + '\r');

  const shown = report.results.filter((r) => r.exposure >= min && (!opts.prod || !r.dev));

  if (opts.json) {
    out(JSON.stringify({ ...report, results: shown }, null, 2));
    return shown.length ? 1 : 0;
  }

  out();
  out(`${bold('Blast radius')}  ${report.filename}`);
  out(dim(`${report.total} packages · mean exposure ${report.mean} · confidence ${report.meanConfidence}%`));
  out(dim(`${report.withAdvisories} with advisories · ${report.hookCount} with install hooks · ${report.lowConfidence} low confidence`));
  out(dim(`${report.counts['wide-open']} wide open · ${report.counts.exposed} exposed · ${report.counts.contained} contained · ${report.counts.sealed} sealed`));
  if (report.truncated) out(amber(`assessed the first ${report.scored} of ${report.total} packages`));
  out();

  if (!shown.length) {
    out(green(`Nothing at or above exposure ${min}.`));
    return 0;
  }

  out(dim(`${pad('EXPO', 6)}${pad('IMP', 5)}${pad('LIKE', 6)}${pad('CONF', 6)}${pad('ADV', 4)}${pad('HOOK', 5)}PACKAGE`));
  for (const r of shown) {
    const hooks = r.installHooks.length ? 'yes' : dim('—');
    const adv = r.advisories.length ? red(String(r.advisories.length)) : dim('—');
    const conf = r.confidence < 80 ? amber(`${r.confidence}%`) : dim(`${r.confidence}%`);
    out(`${pad(bold(r.exposure), 6)}${pad(dim(r.impact), 5)}${pad(dim(r.likelihood), 6)}${pad(conf, 6)}${pad(adv, 4)}${pad(hooks, 5)}${r.target}${r.deprecated ? dim('  deprecated') : ''}`);
  }
  out();
  return shown.length ? 1 : 0;
}

async function cmdWatch(args, flags) {
  const [action, ...rest] = args;
  const file = path.join(process.cwd(), '.cascade-watch.json');

  if (!action || action === 'list') {
    const list = await readWatchlist(file);
    if (!list.length) return out(dim('Watchlist is empty. Add one with: cascade watch add <package>')), 0;
    out(dim('package                last exposure  band         advisories  checked'));
    for (const w of list) {
      out(`${pad(w.name, 22)}${pad(w.lastScore ?? '—', 14)}${pad(w.lastBand ?? '—', 12)}${pad(w.lastAdvisories ?? 0, 11)}${w.lastChecked ?? 'never'}`);
    }
    out();
    out(dim(`${file}`));
    return 0;
  }

  if (action === 'add') {
    const name = rest[0];
    if (!name) return out(red('Which package?')), 2;
    const list = await readWatchlist(file);
    if (list.some((w) => w.name === name)) return out(dim(`${name} is already watched.`)), 0;
    list.push({ name, added: new Date().toISOString() });
    await saveWatchlist(file, list);
    return out(`watching ${bold(name)}`), 0;
  }

  if (action === 'remove' || action === 'rm') {
    const list = await readWatchlist(file);
    await saveWatchlist(file, list.filter((w) => w.name !== rest[0]));
    return out(`stopped watching ${rest[0]}`), 0;
  }

  if (action === 'run') {
    const { changed, alerts } = await runWatchPass(file);
    if (flags.has('json')) return out(JSON.stringify({ changed, alerts }, null, 2)), alerts.length ? 1 : 0;
    for (const a of alerts) {
      out();
      out(`${red('ALERT')}  ${bold(a.target)}  ${dim(`exposure ${a.exposure}`)}`);
      for (const line of a.reasons) out(`  ${line}`);
    }
    if (!alerts.length) out(dim(`no change across ${changed} watched package${changed === 1 ? '' : 's'}`));
    return alerts.length ? 1 : 0;
  }

  out(USAGE);
  return 2;
}

async function main(argv) {
  const flags = new Set();
  const valued = new Map();
  const args = [];

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json' || a === '--prod' || a === '--force') flags.add(a.slice(2));
    else if (a === '--min') valued.set('min', argv[++i]);
    else if (a === '--version') flags.add('version');
    else if (a === '-h' || a === '--help') return out(USAGE), 0;
    else args.push(a);
  }

  const [command, ...rest] = args;
  if (!command && flags.has('version')) return out(`cascade 0.3.0`), 0;
  if (!command) return out(USAGE), 2;

  try {
    if (command === 'audit') {
      if (!rest[0]) return out(red('Which lockfile?')), 2;
      return await cmdAudit(rest[0], { min: Number(valued.get('min') ?? 0), json: flags.has('json'), prod: flags.has('prod') });
    }
    if (command === 'watch') return await cmdWatch(rest, flags);
    if (command === 'version' || command === '-v') return out('cascade 0.3.0'), 0;
    return await cmdPackage(command, flags);
  } catch (err) {
    // With --json, stdout must stay parseable, so errors go to stderr as JSON.
    if (flags.has('json')) process.stderr.write(`${JSON.stringify({ error: err.message })}\n`);
    else out(red(err.message));
    return err instanceof LockfileError ? 2 : 1;
  }
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});