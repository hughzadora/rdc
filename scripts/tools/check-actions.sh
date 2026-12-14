#!/usr/bin/env bash
set -euo pipefail

root=$(git rev-parse --show-toplevel)
cd "$root"
export PATH="$root/.tools/bin:$PATH"
if ! command -v actionlint >/dev/null || ! command -v act >/dev/null; then
  printf '%s\n' 'Install actionlint and act in PATH or .tools/bin before pushing.' >&2
  exit 1
fi
# 在隔离副本中测试本次提交，避免把未提交的文件或本机凭据复制给工作流。
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
git clone --quiet --no-hardlinks --single-branch -- "$root" "$work/repo"
cd "$work/repo"
actionlint
args=(pull_request -W .github/workflows/ci.yml -j check --secret-file /dev/null --env-file /dev/null --var-file /dev/null)
if [[ ${RDC_ACT_HOST:-0} == 1 ]]; then
  args+=(-P ubuntu-24.04=-self-hosted)
fi
act "${args[@]}"
