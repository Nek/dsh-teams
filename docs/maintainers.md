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
- The tests use temporary directories, real SQLite and file locks, MCP and ACP clients, and simulated Harness and queue endpoints. They cover identity, routing, cancellation, actor lifetimes, reporting recovery, installation, privacy and approval boundaries. The package check exercises built entrypoints and runs two real connectors against a simulated host to test delegation and scheduling without contacting a model. The soak exercises repeated work, database backup and configuration restoration.
- Live checks require explicit permission. `node dist/diagnostics/probe-wakeup.js` makes **real model requests** and queues a message. For an authorized delivery test, verify the job result and actual arrival in the target chat. See [desktop compatibility](architecture.md#desktop-api-compatibility) for the limits of past checks.

### Coverage

The [coverage gate](../scripts/check-coverage.mjs) compares line, statement, function and branch ratios per file and overall against `coverage-baseline.json`. Lower ratios fail. Higher ratios persist only after every check passes. Commit increases with the change. Never lower or reset the baseline.

The inventory includes executable `src/**/*.ts` and the adapter installer, privacy scanner and coverage gate. New files must meet the previous aggregate floor. Missing, extra or malformed input fails. TypeScript checks declarations separately. The [runner](../scripts/coverage.mjs) removes Node’s synthetic `node-test-mock` modules before c8 merges results to avoid counting mock code as source. Keep `coverage/` and `reports/` private.

### Mutation testing

`npm run test:mutation` runs fresh Stryker campaigns for TypeScript, installation/privacy and coverage tooling. Each requires 90%. Run them separately with `npm run test:mutation:ts`, `npm run test:mutation:portability` and `npm run test:mutation:coverage`.

Report kills, timeouts and survivors separately. Stryker counts timeouts as detected. Save failures privately, inspect survivors, add behavioral tests for meaningful gaps and rerun affected mutants before the final full campaign.

For 1.1.0, the focused adapter migration run killed 217 of 220 mutants with no timeouts. The three survivors concerned invalid network data, matching peer credentials and the order of independent rollback operations. The full TypeScript campaign remains outstanding.

## Dependencies

[MIT](../LICENSE) covers DSH Teams. Third-party components retain their own terms. Keep the [Posipaki MIT notice](../patches/posipaki.LICENSE) with the patch. Preserve all required notices when distributing a built installation.

- [acp-connector 0.34.0](https://github.com/galiprandi/acp-connector/releases/tag/v0.34.0) supplies the bridge, signed peer messaging and job tools under MIT. The root lockfile pins its npm package. The [installer](../scripts/install-adapter.mjs) links it at the existing adapter path. Keep the version exact because [migration](../src/team/adapter.ts) uses its state and network modules.
- [Connector tests](../tests/connector.test.mjs) start two real bridges with a simulated desktop host. They verify resume, tool discovery, signed delegation, job edits, restart and refusal to replace a failed session. [State tests](../tests/adapter-state.test.mjs) cover migration and rollback. Neither test sends a model request.
- Node supplies SQLite. The [lockfile](../package-lock.json) pins the MCP SDK (MIT), ACP SDK (Apache-2.0), `fs-ext` (MIT) and build tools. Harness and Codex are external prerequisites.
- [Posipaki](https://github.com/muromec/posipaki) supplies the actor runtime. The root npm lockfile pins its published package.

The bridge uses the stable ACP v1 API from SDK 2.x. ACP Connector still requires SDK 1.x, so npm installs that copy under the connector. Test both sides with `npm run test:package` before changing either dependency.

The version-specific npm overrides keep `glob`, `minimatch` and `qs` on patched versions in the coverage and mutation tools. Recheck them when updating Stryker, `test-exclude` or `typed-rest-client`. Remove overrides once a clean install passes `npm audit`, `npm test` and `npm run test:mutation:coverage` without them.

### Posipaki retention patch

Until [upstream issue #1](https://github.com/muromec/posipaki/issues/1) is fixed, npm runs [patch-package](https://github.com/ds300/patch-package) automatically after installation. Keep install scripts enabled. The [patch](../patches/posipaki+0.54.1.patch) lets unused actor state be collected and releases child subscriptions after exit notifications finish.

Installation and updates run the retention checks in `npm run test:package`. For changes to the patch, run `npm run test:retention` too. It verifies that three deliberate regressions fail by assertion in disposable copies.

To retire the patch, test the unmodified upstream release in a clean checkout. Remove the patch and postinstall hook together, drop `patch-package` if unused, and refresh the lockfile. Run the package checks, full suite and soak. Keep the behavioral tests and adapt the negative controls to the new implementation.

## Privacy and sharing

1. Use synthetic fixtures with simple numbered IDs and a GitHub no-reply address. Keep [local state](install.md#private-data), backups, original history, logs, images and diagnostic transcripts private. Never force-add ignored evidence.
2. Run `npm run check:privacy` with full history. It scans tracked files, compressed dependencies, reachable commits and metadata for personal paths, email, UUIDv7 identifiers, credentials, runtime files and unexpected binaries. Review new content manually too. Other identifiers and private text can escape pattern checks.
3. Share a clean clone or `git archive`. Never zip an installed directory. Preserve [third-party notices](#dependencies).

## Versioning and releases

Use [Semantic Versioning](https://semver.org/). Choose a patch for fixes, a minor version for backward-compatible features and a major version for breaking changes to commands, MCP tools or saved state. Desktop and model versions are independent.

1. Before installing changed runtime behavior in Codex, run `npm version patch --no-git-tag-version` (or use `minor` or `major`). Commit both package files and the unreleased entry in [CHANGELOG.md](../CHANGELOG.md).
2. After installation, compare the CLI version with `get_version` in the existing Codex chat. The CLI, MCP handshake and `get_version` all read `package.json`. [Restart the server](../README.md#version-and-updates) if they differ.
3. Publish from `main` after the [checks](#build-and-test) and [privacy review](#privacy-and-sharing). Date the changelog entry and link the release. Verify the archive and installer before publishing the annotated `vMAJOR.MINOR.PATCH` tag and GitHub release. Never move a published tag. Use a new patch release for corrections.
