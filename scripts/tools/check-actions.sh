#!/usr/bin/env bash
set -euo pipefail

root=$(git rev-parse --show-toplevel)
cd "$root"
export PATH="$root/.tools/bin:$PATH"
if ! command -v actionlint >/dev/null; then
  printf '%s\n' 'Install actionlint in PATH or .tools/bin.' >&2
  exit 1
fi
actionlint
editorconfig-checker
bun run action-pins
