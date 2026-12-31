# Security and trust model

Cascade is a security tool, so it should be clear what it does and does not do.

## What it reads

Four public, keyless HTTP APIs: the npm registry, deps.dev, the npm downloads API and OSV. Requests are read-only and carry a `cascade` user agent. Nothing is uploaded, nothing is authenticated, no telemetry is sent anywhere else.

## What it executes

Nothing from the packages it scores. It reads manifests, never tarballs, so it does not run install hooks to assess them — it reports that they exist. A package that looks clean here can still be hostile on install.

## What a score means

Exposure is reach multiplied by fragility, not a verdict on correctness. A package can be wide open and completely fine, or sealed and quietly broken. Read the drivers, not just the number.

## Confidence

Confidence falls when a source fails or a fact cannot be established. A low-confidence reading is a floor, not a settled answer, and the verdict softens rather than pretending. Confidence never changes exposure, so an outage cannot make a package look safer.

## Reporting a problem

Open an issue at https://github.com/The-XD-Labs/cascade/issues, or mail security@xdlabs.net for anything you would rather not publish.