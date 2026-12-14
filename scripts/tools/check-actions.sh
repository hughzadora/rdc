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
# 没有可用的 Docker 守护进程时改用本机 runner 执行同一份工作流。
has_docker() {
  command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1
}
if [[ ${RDC_ACT_HOST:-0} != 1 ]] && ! has_docker; then
  printf '%s\n' 'Docker is unavailable; running the workflow on the host runner.' >&2
  args+=(-P ubuntu-24.04=-self-hosted)
fi
act "${args[@]}"
