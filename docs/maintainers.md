# Maintaining DSH Teams

Start with the [architecture](architecture.md) and [contributor instructions](../AGENTS.md). Use a separate development checkout with the [pinned tools](install.md#prerequisites) so builds cannot replace a running installation.

## Build and test

Run from the repository root. `npm run setup` installs the locked dependencies, compiles TypeScript and links the packaged adapter. It does not register anything in Codex.

```sh
npm run setup
npm test
npm run test:package
npm run test:soak
npm run test:retention
npm run test:mutation
npm run check:privacy
```

- `npm test` builds, type-checks, runs the behavioral suite and enforces coverage. Use `npm run test:ts` for a faster pass without coverage.
- The tests use temporary directories, real SQLite and file locks, MCP and ACP clients, and simulated Harness and queue endpoints. They cover identity, routing, cancellation, actor lifetimes, reporting recovery, installation, privacy and approval boundaries. The package check exercises built entrypoints, loads the installed bridge and lists the peer and scheduling tools without invoking them. The soak exercises repeated work, database backup and configuration restoration.
- Live checks require explicit permission. `node dist/diagnostics/probe-wakeup.js` makes **real model requests** and queues a message. For an authorized delivery test, verify the job result and actual arrival in the target chat. See [desktop compatibility](architecture.md#desktop-api-compatibility) for the limits of past checks.

### Coverage

The [coverage gate](../scripts/check-coverage.mjs) compares line, statement, function and branch ratios per file and overall against `coverage-baseline.json`. Lower ratios fail. Higher ratios persist only after every check passes. Commit increases with the change. Never lower or reset the baseline.

The inventory includes executable `src/**/*.ts` and the adapter installer, privacy scanner and coverage gate. New files must meet the previous aggregate floor. Missing, extra or malformed input fails. TypeScript checks declarations separately. The [runner](../scripts/coverage.mjs) removes Node’s synthetic `node-test-mock` modules before c8 merges results to avoid counting mock code as source. Keep `coverage/` and `reports/` private.

### Mutation testing

`npm run test:mutation` runs fresh Stryker campaigns for TypeScript, installation/privacy and coverage tooling. Each requires 90%. Run them separately with `npm run test:mutation:ts`, `npm run test:mutation:portability` and `npm run test:mutation:coverage`.

Report kills, timeouts and survivors separately. Stryker counts timeouts as detected. Save failures privately, inspect survivors, add behavioral tests for meaningful gaps and rerun affected mutants before the final full campaign.

The 1.0.1 suite passed 242 behavioral tests. The recorded mutation results below include focused runtime and npm adapter installer runs. A fresh full TypeScript campaign remains outstanding.

| Scope | Killed | Timed out | Survived |
| --- | ---: | ---: | ---: |
| Desktop API changes only | 38 | 0 | 0 |
| Earlier installer and privacy | 267 | 0 | 7 |
| npm adapter installer | 22 | 0 | 1 |
| Coverage runner and gate | 156 | 0 | 8 |

The surviving installer mutation returns undefined instead of null when a link cannot be read. Both values cause setup to refuse the path. Two thread-ID mutations failed individual replays after a fixture change. Remaining areas to review include regex matching, macOS tar input, diagnostics and path normalization.

## Dependencies

[MIT](../LICENSE) covers DSH Teams code and documentation. Third-party components retain their own terms. The source release includes the patched Posipaki archive and patch. Keep the [Posipaki MIT notice](../dependencies/posipaki-retention/LICENSE) with them. The [upstream README](https://github.com/muromec/posipaki/blob/91461cd1e97fb152d96e5a6452d7c7f478f039f4/README.md#license) declares MIT.

Setup downloads the remaining dependencies separately. If distributing a built installation, review all included packages and preserve their required licenses and notices.

- [acp-connector](https://github.com/galiprandi/acp-connector) 0.12.1 supplies the bridge, A2A and reminder tools under MIT. The root npm lockfile pins its prebuilt package. The [installer](../scripts/install-adapter.mjs) creates a relative link at the existing adapter path so staged updates and rollbacks work. Version 0.34.0 migrates session and schedule storage and replaces the reminder tools. Test migration and rollback before upgrading.
- The scoped `node-telegram-bot-api` override removes the deprecated request stack. DSH Teams uses local HTTP. The package check verifies the bridge loads with the override. Telegram delivery is untested.
- Node supplies SQLite. The [lockfile](../package-lock.json) pins the MCP SDK (MIT), ACP SDK (Apache-2.0), `fs-ext` (MIT) and build tools. Harness and Codex are external prerequisites.
- [Posipaki](https://github.com/muromec/posipaki) supplies the actor runtime. The lockfile pins the bundled archive by integrity hash.

### Posipaki retention patch

Version `0.47.0-retention.1` combines upstream `91461cd1e97fb152d96e5a6452d7c7f478f039f4` with the [local patch](../dependencies/posipaki-retention/upstream.patch). A `WeakMap` lets ended contexts be collected once handles are released. Live parents drop exited children after notification dispatch so other exit observers still run. Reflection and wire protocols stay unchanged.

`npm run test:retention` checks actor lifecycles and garbage collection. It also restores strong storage, retained child bookkeeping and premature unsubscription in disposable copies. Each must fail by assertion. A timeout is insufficient.

To reproduce the archive, run `bash dependencies/posipaki-retention/rebuild.sh`. It checks out the pinned revision, installs locked dependencies, applies the patch, then builds, tests and packs in a retained temporary directory. It leaves the bundled archive intact and publishes nothing.

## Privacy and sharing

1. Use synthetic fixtures with simple numbered IDs and a GitHub no-reply address. Keep [local state](install.md#private-data), backups, original history, logs, images and diagnostic transcripts private. Never force-add ignored evidence.
2. Run `npm run check:privacy` with full history. It scans tracked files, compressed dependencies, reachable commits and metadata for personal paths, email, UUIDv7 identifiers, credentials, runtime files and unexpected binaries. Review new content manually too. Other identifiers and private text can escape pattern checks.
3. Share a clean clone or `git archive`. Never zip an installed directory. Preserve [third-party notices](#dependencies).

See [release policy and notes](releases.md) for versioning, tags and publication checks.
