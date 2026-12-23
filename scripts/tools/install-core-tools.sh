#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
tools="$root/.tools/bin"
mkdir -p "$tools"

install_release() {
  local name=$1 version=$2 archive=$3 sha256=$4 member=$5 repository=$6 extension=${7:-gz}
  local target="$tools/$name"
  local detected=""
  if [[ -x "$target" ]]; then
    detected=$("$target" --version 2>&1 | head -n 1 || true)
    if [[ "$detected" == *"$version"* ]]; then return; fi
  fi
  local work
  work=$(mktemp -d)
  trap 'rm -rf -- "$work"' RETURN
  local url="https://github.com/$repository/releases/download/v$version/$archive"
  curl -fsSL --retry 3 --max-time 120 -o "$work/$archive" "$url"
  printf '%s  %s\n' "$sha256" "$work/$archive" | sha256sum --check --status -
  case "$extension" in
    gz) tar -xzf "$work/$archive" -C "$work" "$member" ;;
    xz) tar -xJf "$work/$archive" -C "$work" "$member" ;;
    *) printf 'Unsupported archive extension: %s\\n' "$extension" >&2; return 2 ;;
  esac
  install -m 0755 "$work/$member" "$target"
  rm -rf -- "$work"
  trap - RETURN
}

install_release actionlint 1.7.12 actionlint_1.7.12_linux_amd64.tar.gz 8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 actionlint rhysd/actionlint
install_release editorconfig-checker 4.1.0 editorconfig-checker-linux-amd64.tar.gz 2f83e123eaa339172d06548ed726a969d774965b4ddc76cad314959080c2337e editorconfig-checker editorconfig-checker/editorconfig-checker
install_release shellcheck 0.12.0 shellcheck-v0.12.0.linux.x86_64.tar.xz 28827970d4166f58329182a0593f506ea54b40e34f18414ff43392baff9dc754 shellcheck-v0.12.0/shellcheck koalaman/shellcheck xz
