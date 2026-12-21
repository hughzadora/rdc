#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
manifest="$root/package.json"
version=$(bun -e 'process.stdout.write(JSON.parse(await Bun.file(process.argv[1]).text()).version)' "$manifest")
output=${1:?usage: package-linux.sh OUTPUT_DIR}
mkdir -p "$output"

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/rdc-$version/app"
install -m 0755 "$root/dist/rdc" "$work/rdc-$version/rdc"
# 保留构建所用的清单和锁文件，供发行审计使用。
cp "$root/package.json" "$root/bun.lock" "$root/LICENSE" "$root/THIRD_PARTY_NOTICES.md" "$work/rdc-$version/app/"
tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner -C "$work" -czf "$output/rdc-$version-linux-x64.tar.gz" "rdc-$version"
