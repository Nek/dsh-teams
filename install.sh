#!/bin/sh
set -eu
cd "$(dirname "$0")"
brew bundle install --file=Brewfile --no-upgrade
mise trust mise.toml
exec mise run setup
