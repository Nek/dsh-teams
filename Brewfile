# Xcode Command Line Tools supply Git, make and the compiler. See mise.toml for Node and Python.
brew "mise"

# The background worker needs the Codex CLI on PATH outside a mise shell.
cask "codex" unless system("/usr/bin/which", "-s", "codex")

# This cask installs the desktop app. Keep an existing bridge-compatible build.
cask "deepseek-harness" unless File.directory?("/Applications/DeepSeek Harness.app")
