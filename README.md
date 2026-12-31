# Cascade — blast radius for npm packages

**A package name in, a blast radius out.**

Cascade scores how far a compromise of an npm package would travel: how many packages depend on it, how few hands hold the publish rights, whether it executes code on install, what advisories are open against it, and how stale or how freshly-burst its releases are. Nine signals, integer weights summing to 100, every weight visible in the readout.

It measures **reach**, not correctness. A high score is not a bug; it is an exposure.

## Three ways in

**One package.** Name it, read the radius.

**A whole tree.** Point it at a `package-lock.json` or `yarn.lock`. Every pinned package is scored against the exact version you actually ship, then ranked widest first. This is the mode that matters: your risk is in the tree, not in the packages you remember choosing.

**A watchlist.** Register the packages you rely on. A pass re-measures them and fires on a new publish, a new advisory, a newly added install hook, deprecation, or a radius jump of 8 or more. Nothing is sent anywhere; wire it to cron, Task Scheduler or CI and let the exit code do the talking.

## Run it

Requires Node 24. Nothing to install, no account, no key.

```
node src/server.js          # http://127.0.0.1:8788
```

On Windows, double-click `Cascade.cmd`. The web interface takes a package name or a lockfile upload.

## CLI

```
node src/cli.js <package>                    measure one package
node src/cli.js audit <lockfile>             score every package in a lockfile
node src/cli.js audit <lockfile> --min 50    only at or above 50
node src/cli.js audit <lockfile> --prod      skip dev dependencies
node src/cli.js audit <lockfile> --json      machine-readable
node src/cli.js watch add <package>          register a package
node src/cli.js watch run                    one pass, alerts on change
node src/cli.js watch list
```

Exit codes: `0` nothing above the threshold, `1` at least one package at or above it, `2` bad input. That is the CI contract — `--min` is the gate.

```
# fail a build when anything in the tree reaches Exposed
cascade audit package-lock.json --min 46 --prod
```

## Sources

All public and keyless, all read live per request:

| Source | Used for |
| --- | --- |
| `registry.npmjs.org` | maintainers, install scripts, publish timeline, deprecation |
| `api.deps.dev` | dependents per version, dependency graph, provenance attestations |
| `api.npmjs.org` | weekly download gravity |
| `api.osv.dev` | open advisories for the resolved version |

A failing source degrades its own signal, defaults it low and is named in the readout. Nothing is invented to fill a gap.

`deps.dev` counts dependents per exact version and lags on fresh releases, so the newest version of a long-lived package can read as zero reach. The single-package mode samples the eight newest stable versions and keeps the peak, which is the installed base a compromise actually reaches; the note says how many versions were checked. Audit mode uses the locked version alone, because that is what you run.

## Scoring

| Signal | Weight |
| --- | --- |
| Downstream reach (log-scaled, capped at 1M) | 26 |
| Maintainer concentration (count and personal domains) | 16 |
| Open advisories (severity weighted above volume) | 14 |
| Install-time execution | 12 |
| Transitive surface (breadth and depth) | 10 |
| Publish staleness | 8 |
| Release burst (last 7 days) | 6 |
| Build provenance | 4 |
| Package age | 4 |

Bands: **Sealed** 0–25, **Contained** 26–45, **Exposed** 46–70, **Wide open** 71–100.

## Tests

```
npm test
```

36 tests, zero dependencies. The scoring model, lockfile parser and watch diffing are pure and fully unit-tested; the source layer is tested against the live APIs (set `SKIP_LIVE=1` to skip those three).

## Limits

- Popularity and reach are correlated with attention, not with quality. A tiny well-held package can be safer than a huge neglected one — which is exactly what the weights say.
- No code review, no tarball inspection. Install-hook presence is read from the manifest, not the contents.
- Audit scores the locked version, not the range in `package.json`. Lockfiles only; a `package.json` alone is not enough to know what is installed.
- The audit caps at 4000 packages and 12 MB of upload. Beyond that it says so rather than pretending.
- Audit concurrency is fixed at six requests. A 1000-package tree takes a couple of minutes.

## Layout

```
src/score.js      pure scoring model, no IO
src/sources.js    live fetch, cache, degraded-source handling
src/lockfile.js   lockfile parser, pure
src/audit.js      tree audit and ranking
src/watch.js      watchlist state and change diffing
src/cli.js        terminal interface
src/server.js     HTTP server, CSP, static files
src/web/          instrument UI
```