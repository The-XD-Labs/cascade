# Changelog

## 0.3.0

First published release.

### Scoring

- Exposure is now the geometric mean of two independent axes, **impact** and **likelihood**, so a widely used, well-maintained package no longer outranks a genuinely fragile one.
- **Confidence** is a separate axis. A failed source lowers confidence and softens the verdict instead of making a package look safer, and unresolved facts are named. Confidence never changes exposure.
- Verdicts: proceed, proceed with caution, review, avoid. A critical advisory forces review at any exposure.
- Weights are split per axis, documented, and shown in every readout.

### Added

- `@xdlabs/cascade` package with `cascade` and `cascade-mcp` binaries, installable and runnable via `npx`.
- MCP server over stdio exposing `check_package`, `check_many` and `audit_lockfile` for coding agents.
- GitHub Action that gates a build on exposure and comments the worst findings on a pull request.
- Programmatic exports from the package root.
- MIT licence and SECURITY.md trust model.
- CLI contract test suite covering exit codes and parseable output.

### Fixed

- `--json` wrote error text to stdout, so callers could not parse failures. Errors now go to stderr as JSON.
- A missing lockfile exited 1 rather than the documented 2.
- `--version` was treated as a package name.
- The Action failed when no lockfile was present instead of warning.

### Known limits

- Reads manifests only; install hooks are reported, never executed.
- Audit needs a lockfile and scores the locked version.

## 0.2.0

- Lockfile audit across npm v1/v2/v3 and yarn classic, ranked by exposure.
- Publish watchlist with alerts on new publishes, advisories and install hooks.

## 0.1.0

- Single-package blast radius from live public data.