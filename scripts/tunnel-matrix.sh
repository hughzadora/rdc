#!/usr/bin/env bash
set -euo pipefail
root=$PWD
export RDC_TEST_BINARY="$root/dist/rdc"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
for version in 0.0.21 0.0.23; do
  case "$version" in
    0.0.21) digest=9e91a539e3ae1c436d499f216a1d7514b3c86cc7779032f41b2a05821d74b03a ;;
    0.0.23) digest=efec9415c4a565f569d93cb535782428bf53d0ec9566afbb80a352e8525c192f ;;
  esac
  archive="tunnel-client-v$version-linux-amd64.zip"
  curl --max-time 150 --proto '=https' -fsSL "https://github.com/openai/tunnel-client/releases/download/v$version/$archive" -o "$archive"
  echo "$digest  $archive" | sha256sum --check
  unzip -q "$archive" -d "$version"
done
"$root/.venv/bin/python" -I "$root/tests/tunnel_matrix.py"
