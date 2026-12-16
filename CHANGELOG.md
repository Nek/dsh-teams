# Changelog

## [1.1.1] - 2026-12-17

### Changed

- Updated the ACP SDK to 2.15.0, Posipaki to 0.54.1 and Node.js types to 26.6.12. The desktop bridge continues to use ACP v1.
- Updated the [Posipaki retention patch](docs/maintainers.md#posipaki-retention-patch) for the new runtime.

### Security

- Updated dependencies of the coverage and mutation test tools to address npm advisories for `glob`, `minimatch` and `qs`.

## [1.1.0] - 2026-12-16

### Added

- Personas can manage one-time, recurring and manual jobs. [Timed delivery requires a chat destination](docs/operations.md#jobs-and-reports).

### Changed

- Team startup now starts each adapter once and pairs personas locally. Peer messages are signed, and pairing sends no prompts to a model.
- ACP Connector 0.34.0 stores session identities, peers and schedules together.
- npm installs ACP Connector from the lockfile and applies the Posipaki retention patch automatically.

### Upgrading

Restart the DSH Teams MCP server in Codex and check that `get_version` reports `1.1.0` before starting a team. The first start [migrates saved adapter state](docs/install.md#acp-connector-034-migration).

## [1.0.2] - 2026-12-16

### Added

- [macOS setup](README.md#quick-start-on-macos) for coordinating persistent chats in DeepSeek Harness desktop 0.3.
- [Stable Git updates and version checks](README.md#version-and-updates) and [local tests](docs/maintainers.md#build-and-test).

Published under [MIT](LICENSE) with a separate [Posipaki notice](https://github.com/Nek/dsh-teams/blob/v1.0.2/dependencies/posipaki-retention/LICENSE). For installations with a different Git history, see [migration precautions](docs/install.md#updating).

[1.1.1]: https://github.com/Nek/dsh-teams/releases/tag/v1.1.1
[1.1.0]: https://github.com/Nek/dsh-teams/releases/tag/v1.1.0
[1.0.2]: https://github.com/Nek/dsh-teams/tree/v1.0.2
