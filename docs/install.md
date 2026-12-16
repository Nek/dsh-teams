# Installation and troubleshooting

Follow the [quick start](../README.md#quick-start-on-macos) for a new Mac. Keep the installation folder in place. Codex and persona launch commands store absolute paths.

## Prerequisites

- **Build tools.** Run `xcode-select --install` if Git, make or the C++ compiler is missing. [mise.toml](../mise.toml) pins Node.js and Python under `[tools]`. Node includes npm. Python builds the native `fs-ext` module. The client versions under `[vars]` record what was tested.
- **Apps.** The [Brewfile](../Brewfile) supplies mise, the Codex CLI and DeepSeek Harness desktop when missing. The bridge requires a signed-in `/Applications/DeepSeek Harness.app` on Apple silicon. The standalone Harness CLI cannot host it.
- **Access.** Allow network access for Homebrew, mise, npm and GitHub. Each app handles its own sign-in. DSH Teams requires no extra OpenAI API key or separate configuration repository. It uses the desktop profile that Harness creates on this Mac. Grant each app access to your project. Another clone or worktree has a different path and may have its own team.

`./install.sh` runs Homebrew Bundle without upgrading existing packages, trusts the local mise config and runs `mise run setup`. If the Brewfile prerequisites are present and you trust this checkout, you can run that mise task directly. It runs `mise run doctor` before setup. For [manual setup](../README.md#without-mise-or-homebrew), check `node --version` and `python3 --version` against the pins yourself.

On first install, setup builds and smoke-tests the package, registers the local `dsh-teams` MCP server and installs the [Codex skill](SKILL.md). It leaves team creation to you.

## Check the Codex connection

| Symptom | Check |
| --- | --- |
| Missing prerequisites | Run `mise run doctor`. For a different Harness version, check [desktop compatibility](architecture.md#desktop-api-compatibility). |
| Tools missing or stale | Follow the [reconnect steps](../README.md#version-and-updates) in each affected chat. In a terminal, exit and relaunch the Codex CLI, then resume the chat. |
| Still the wrong version | Run `codex mcp get dsh-teams`. Verify its Node executable and coordinator path against this installation. The client must support local stdio MCP. |
| Background reports missing | Check `codex queue --help` for `--thread` and `--message` on the worker’s PATH. Inspect [jobs and reports](operations.md#jobs-and-reports) before retrying. |

## Updating

The npm adapter replaces the separate Git checkout used in 1.0.2. The updater keeps the previous adapter in its rollback folder. For manual recovery with the new source, stop adapters and drain work first. If `.runtime/acp-connector` is an old checkout, move it intact to a private backup before running `npm run setup`. Setup refuses to overwrite an existing checkout or unrelated link.

Use the [update steps](../README.md#version-and-updates) in a clean clone with read access to a trusted `origin`. The updater runs code from that remote. Keep Harness open and signed in if the bridge is installed. Start no new work during the update. Without mise, use `node scripts/update.mjs` and `node dist/cli.js --version` with the pinned prerequisites on PATH.

The updater checks the newest stable tag, package version and fast-forward history. It builds and tests a separate copy before swapping files. It checks for active work, attachments, changed identities, local edits and registration or skill conflicts. Review any changed mise config before trusting it.

- **Failed or interrupted update.** Failed verification reverses file swaps. If interrupted or the profile changed concurrently, inspect `.runtime/rollback-*` before restarting. It holds the prior commit ID, build, skill and available database and bridge backups. Never restore an old database over newer work or replay uncertain jobs automatically.
- **ZIP or unrelated history.** A ZIP has no Git remote. Version checks still work. Preserve the installation, configuration and private state until you can migrate the saved paths safely. Never force a pull across unrelated histories.

### ACP Connector 0.34 migration

Restart the DSH Teams MCP server after updating, before starting a team. On the first start, DSH Teams stages the saved session, schedules and peers while adapters are stopped. It checks identities and pairing keys before launch. The connector stores active state in each persona’s `.acp-connector/state.json`. This file contains private credentials.

If a migration fails, leave the team stopped. Each changed persona has a private `.runtime/adapter-*` snapshot with its directory, original config (`original.jsonc`) and previous state (`original.json`, if present). A failed file swap restores earlier files automatically. For a manual rollback, first save the current team directory privately. Restore the matching build and dependencies together, then restore each original config and previous state. If there was no previous state, move the new state aside. Preserve the original legacy files and reconcile any jobs or peer changes made since the backup before restarting. Never replay a job to test recovery.

## Existing installations

Repeating setup keeps a matching registration and build. To recover a missing build, back up configuration and the skill, stop adapters and drain work, then run `npm run setup` and `npm run test:package` in the original checkout. Reconnect Codex afterward.

For older installations, inspect `codex mcp list` and `codex mcp get` before changing anything. Use one registration per installation. When migrating to `dsh-teams`, update client references and the installed skill directory and frontmatter together. Preserve the installation root, database, sessions and reporting destinations. Prepare a new cleanup plan after upgrading.

## Private data

- The installation’s `.runtime/` holds the host credential, locks, backups and reporting database. Harness stores authentication and conversations in its profile, normally `~/.dsh`.
- Project settings live in `.dsh-team/`. An existing `.dhs-team/` stays in use. If both exist, stop and inspect. Legacy `DHS_TEAM_ROOT` and `DHS_PROFILE_ROOT` remain fallbacks for `DSH_TEAM_ROOT` and `DSH_PROFILE_ROOT`.
- Keep these paths and retired team folders out of version control. [Share clean source](maintainers.md#privacy-and-sharing) only. A new Mac uses its own sessions.
