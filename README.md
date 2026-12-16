# DSH Teams

Ask Codex to coordinate a team of persistent DeepSeek Harness chats in your project.

## Quick start on macOS

1. On an Apple silicon Mac with [Homebrew](https://brew.sh/), clone DSH Teams into a permanent folder. A ZIP works too, but automatic updates require a Git clone. Review [the installer](install.sh), then run it once from that folder.

   ```sh
   ./install.sh
   ```

   It installs missing [prerequisites](Brewfile), trusts [mise.toml](mise.toml), builds and tests DSH Teams, and registers the tools and skill in Codex.

2. Open **DeepSeek Harness desktop**, sign in and leave it running. Sign in to Codex and open a chat in **your project folder**. Both apps need access to that same folder. Codex registers it in Harness for you.

3. Ask Codex to create your team. Creating a persona may use model credits. Installation sends no prompts.

   > Use DSH Teams to create a researcher and a reviewer for this project. Reuse matching chats and show me the team before assigning work.

## Version and updates

1. Let jobs and reports finish. Ask Codex to stop the team adapters. In the DSH Teams clone, run `mise run update`, then `mise run version`.
2. In the same chat, ask Codex “Which DSH Teams version is running? Use `get_version`.” If it matches, you’re done.
3. If the tool is missing or outdated, open **Settings → MCP servers → dsh-teams**. Choose **Restart** if available or toggle that server off and on. Check again. If needed, **fully quit and reopen Codex**, resume the same chat and retry.

## Without mise or Homebrew

Install Apple’s Command Line Tools, Codex CLI and DeepSeek Harness desktop. Match Node.js (with npm) and Python to [mise.toml](mise.toml). Run `node scripts/setup.mjs`, then follow steps 2 and 3 above.

[Troubleshooting](docs/install.md) · [Team operations](docs/operations.md) · [Release notes](docs/releases.md) · [Maintainers](docs/maintainers.md) · [MIT license](LICENSE)
