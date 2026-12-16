# Releases

## 1.1.0 · 2026-12-16

- Team startup pairs personas locally with signed peer messages and starts each adapter once. No approval prompts go to a model.
- ACP Connector 0.34.0 stores session identity, peers and schedules together. Its job tools support one-time, recurring and manual work. [Timed delivery needs a chat destination](operations.md#jobs-and-reports).
- npm installs the connector and applies the Posipaki retention patch from the same locked dependency set.

Restart the DSH Teams MCP server in Codex and check that `get_version` reports `1.1.0` before starting a team. The first start [migrates saved adapter state](install.md#acp-connector-034-migration).

## 1.0.2 · 2026-12-16

[Install on macOS](../README.md#quick-start-on-macos) and ask Codex to coordinate persistent DeepSeek Harness chats. This release includes desktop 0.3 support, stable Git updates, [version checks](../README.md#version-and-updates) and [local tests](maintainers.md#build-and-test).

DSH Teams is available under [MIT](../LICENSE). The bundled actor runtime carries its own [Posipaki notice](https://github.com/Nek/dsh-teams/blob/v1.0.2/dependencies/posipaki-retention/LICENSE).

For an existing installation with a different Git history, see [migration precautions](install.md#updating).

## Version policy

DSH Teams uses [Semantic Versioning](https://semver.org/). A patch fixes a bug, a minor release adds backward-compatible functionality and a major release signals a breaking change to commands, MCP tools or saved state. Desktop and model versions are independent.

Bump the version before installing changed runtime behavior in Codex, even for a local build. After installation, compare the CLI version with `get_version` in the existing Codex chat. [Restart the server](../README.md#version-and-updates) if they differ.

`package.json` supplies the version for the CLI, MCP handshake, and `get_version`. Stable Git tags use `vMAJOR.MINOR.PATCH`. Publish from `main` after the [checks](maintainers.md#build-and-test) and [privacy review](maintainers.md#privacy-and-sharing). Update the package version and lockfile together with `npm version patch --no-git-tag-version` (or `minor` or `major`), then commit the release notes with the change. Verify the archive and installer before publishing the annotated tag and GitHub release. Never move a published tag. Use a new patch release for corrections.
