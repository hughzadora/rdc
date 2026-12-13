#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
manifest="$root/package.json"
version=$(bun -e 'process.stdout.write(JSON.parse(await Bun.file(process.argv[1]).text()).version)' "$manifest")
output=${1:?usage: package-mise.sh OUTPUT_DIR}
mkdir -p "$output"

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/rdc-$version/app"
cp -a "$root/dist" "$root/package.json" "$root/bun.lock" "$work/rdc-$version/app/"
# The lockfile references bun patches by a repository-relative path, so the
# production install needs them beside the manifest.
if [ -d "$root/patches" ]; then
  cp -a "$root/patches" "$work/rdc-$version/app/patches"
fi
cp -a "$root/LICENSE" "$root/THIRD_PARTY_NOTICES.md" "$work/rdc-$version/app/"
cp -a "$root/bin/rdc" "$work/rdc-$version/rdc"
chmod 0755 "$work/rdc-$version/rdc"
# Install pinned production dependencies from the repository lockfile.
bun install --frozen-lockfile --production --ignore-scripts --cwd "$work/rdc-$version/app"
# Keep the production lock so the archive itself records the exact audited tree.
# The archive starts with the versioned directory; mise strips it on install.
# The archive starts with the versioned directory; mise strips it on install.
tar -C "$work" -czf "$output/rdc-$version-linux-x64.tar.gz" "rdc-$version"
