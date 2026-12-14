#!/usr/bin/env bash
# Install the pinned Gitleaks release into the project tool directory.
#
# Gitleaks has no npm or PyPI distribution, so the project fetches one pinned
# release and verifies its published SHA-256 before use. The checksum is
# pinned here; upgrade it deliberately with the release's checksums file.
set -euo pipefail

version=8.29.1
sha256=e4eb209d04e20339d77122a3bdf9cd41351255cfb27ebcb75e85325e04f88924
archive="gitleaks_${version}_linux_x64.tar.gz"

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
tools="$root/.tools/bin"
mkdir -p "$tools"
target="$tools/gitleaks"

if [[ -x "$target" ]] && [[ "$("$target" version)" == "gitleaks version $version" ]]; then
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

url="https://github.com/gitleaks/gitleaks/releases/download/v${version}/${archive}"
curl -fsSL --retry 3 --max-time 120 -o "$work/$archive" "$url"
echo "$sha256  $work/$archive" | sha256sum --check --status - ||
  { printf 'Gitleaks %s failed its checksum check.\n' "$version" >&2; exit 1; }

tar -xzf "$work/$archive" -C "$work" gitleaks
install -m 0755 "$work/gitleaks" "$target"
printf 'Installed gitleaks %s in %s\n' "$version" "$target"
