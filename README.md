# Cascade — blast radius for npm packages

**A package name in, a blast radius out.**

Before you install a dependency, Cascade tells you how far a compromise of it would travel. Reach, maintainer concentration, install-time execution, open advisories, staleness, release bursts, provenance, age.

It answers one question well: **if this goes bad, how bad is it?**

```
$ cascade request
request@2.88.2
  verdict REVIEW  Worth a look before you commit.
  exposure 56  EXPOSED  Wide reach with real gaps. Pin and watch.
  impact 61 · likelihood 52 · confidence 100%

  • Downstream reach
    185,723 packages depend on it, directly or indirectly.
  • Publish staleness
    Last published 2515 days ago (6.9 years). Reach without upkeep.
  • Open advisories
    1 open advisory, worst rated moderate.
```

## Three measurements, not one number

A single score hides the argument, so Cascade reports three axes:

| Axis | Question | Signals |
| --- | --- | --- |
| **Impact** | If this is compromised now, how far does it travel? | downstream reach, install-time execution, transitive surface |
| **Likelihood** | How likely is a compromise or a defect? | maintainer concentration, open advisories, staleness, release burst, provenance, age |
| **Confidence** | How much of the picture could we actually read? | failed sources, unresolved facts |

**Exposure is the geometric mean of impact and likelihood.** Both have to be high for the exposure to be high, so an enormous, well-maintained package no longer outranks a genuinely fragile one. `react` scores below `left-pad` here, and that is the point.

**Confidence never changes exposure.** A missing advisory database must not make a package look safer, so it lowers confidence instead and the verdict softens. A 19 exposure on a degraded reading returns *proceed with caution*, not *proceed*. A low-confidence figure is a floor.

Verdicts: **Proceed**, **Proceed with caution**, **Review**, **Avoid**. A critical advisory can never be waved through, whatever the exposure.

## Four ways in

**CLI.** One package, or a whole lockfile.

**MCP server.** Coding agents ask before they install.

**GitHub Action.** Fails the build when a dependency crosses a threshold, and comments the worst findings on the pull request.

**Browser.** `node src/server.js`, then a package name or a lockfile upload at `http://127.0.0.1:8788`.

## Install

```
npm install -g @xdlabs/cascade
cascade lodash
```

Or with no install at all:

```
npx @xdlabs/cascade lodash
```

Requires Node 24. No dependencies, no account, no key.

## Coding agents

Cascade is an MCP server over stdio. Claude Code, Codex or any MCP client can call it before committing to a dependency.

```json
{
  "mcpServers": {
    "cascade": {
      "command": "npx",
      "args": ["-y", "@xdlabs/cascade", "mcp"]
    }
  }
}
```

Tools exposed: `check_package`, `check_many`, `audit_lockfile`. Each returns the verdict, the three axes and the reasons, trimmed to what a decision needs.

## CLI

```
cascade <package>                    assess one package
cascade audit <lockfile>             assess every package in a lockfile
cascade audit <lockfile> --min 46    only at or above this exposure
cascade audit <lockfile> --prod      skip dev dependencies
cascade audit <lockfile> --json      machine-readable
cascade watch add <package>          register a package
cascade watch run                    one pass, alerts on change
```

Exit codes: `0` nothing above the threshold, `1` at least one at or above it, `2` bad input.

```
cascade audit package-lock.json --min 46 --prod   # fail the build at Exposed
```

## GitHub Action

```yaml
- uses: The-XD-Labs/cascade@main
  with:
    min: '60'    # fail at or above this exposure
    prod: 'true' # ignore dev dependencies
```

Writes the findings to the job summary and comments the worst 15 on the pull request.

## Library

```js
import { analyse, audit, scorePackage } from '@xdlabs/cascade';

const report = await analyse('left-pad');
if (report.verdict.key === 'avoid') { /* ... */ }

// or score your own facts with no network
const scored = scorePackage({ dependentCount: 50_000, maintainers: [] });
```

## Sources

All public and keyless, read live per request: the npm registry (maintainers, scripts, publish timeline), deps.dev (dependents, graph, attestations), the npm downloads API, and OSV (advisories).

A failing source degrades its own signal and is named in the readout. Nothing is invented to fill a gap.

deps.dev counts dependents per exact version and lags on fresh releases, so a just-published version reads as zero reach. Single-package mode samples the eight newest stable versions and keeps the peak — the installed base a compromise actually reaches — and says how many versions it checked. Audit mode uses the locked version alone, because that is what you run.

## Weights

Integer weights per axis, summing to 100 each, all visible in the readout.

| Impact | | Likelihood | |
| --- | --- | --- | --- |
| Reach (log, capped at 1M) | 55 | Concentration | 28 |
| Install-time execution | 25 | Advisories | 26 |
| Transitive surface | 20 | Staleness | 18 |
| | | Release burst | 14 |
| | | Provenance | 8 |
| | | Age | 6 |

Bands: **Sealed** 0–25, **Contained** 26–45, **Exposed** 46–70, **Wide open** 71–100.

## Tests

```
npm test
```

52 tests, zero dependencies, including ten against the CLI contract itself (exit codes, JSON on stderr, parseable output). The scoring model, lockfile parser and watch diffing are pure and unit-tested against a fixed clock. The source layer is tested live, including a real degraded-source run proving exposure holds while confidence falls.

## Limits

- It reads manifests, never tarballs. Install hooks are reported, not executed, so a clean score here does not mean the code is clean.
- Reach and popularity correlate with attention, not quality. That is now a feature of the model rather than a bug in it.
- Audit needs a lockfile. A `package.json` alone does not say what is installed.
- Audit caps at 4000 packages and 12 MB. Concurrency is fixed at six; a 1000-package tree takes a couple of minutes.
- Weights are opinionated and documented. If you disagree, `src/score.js` is the only file you need to change.

## Layout

```
src/score.js      pure three-axis model, no IO
src/sources.js    live fetch, cache, degraded-source handling
src/lockfile.js   lockfile parser, pure
src/audit.js      tree audit and ranking
src/watch.js      watchlist state and change diffing
src/cli.js        terminal interface
src/mcp.js        MCP server for coding agents
src/index.js      programmatic exports
src/server.js     HTTP server, CSP, static files
src/web/          instrument UI
action.yml        GitHub Action
```

MIT. See [SECURITY.md](./SECURITY.md) for the trust model. Changes are in [CHANGELOG.md](./CHANGELOG.md).