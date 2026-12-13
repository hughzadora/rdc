#!/usr/bin/env bash
# Upgrade the RDC CLI and re-register its systemd user service atomically.
#
# Usage: rdc-upgrade /path/to/rdc-audit [new-entrypoint]
#
# The new installation is staged beside the current one. Setup runs against a
# private HOME/XDG_CONFIG_HOME so it cannot touch live state, then the new unit
# is validated, the user manager is reloaded, and the old unit, receipt and
# installation directory are kept as rollback points until the new service has
# become locally ready.

set -euo pipefail

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  printf 'usage: %s <new-audit-dir> [new-entrypoint]\n' "$0" >&2
  exit 2
fi

new_root=$(readlink -f -- "$1")
if [ ! -f "$new_root/package.json" ]; then
  printf 'new audit directory has no package.json: %s\n' "$new_root" >&2
  exit 2
fi
new_version=$(node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).version)' "$new_root/package.json")
if [[ ! "$new_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  printf 'new package.json has no semver version: %s\n' "$new_root" >&2
  exit 2
fi
if [ -z "${HOME:-}" ]; then
  printf 'HOME must be set\n' >&2
  exit 2
fi

data_root="$HOME/.rdc"
receipt="$data_root/installation.json"
current_unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/remote-commander.service"
health="$data_root/health-url"
backup_root="$data_root/upgrade-backup"

if [ ! -f "$receipt" ] || [ ! -f "$current_unit" ]; then
  printf 'RDC is not set up; run rdc setup before upgrading.\n' >&2
  exit 1
fi

old_version=$(node -e '
  const record = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  process.stdout.write(record.product === "rdc" ? record.version : "");
' "$receipt") || {
  printf 'cannot read the current installation receipt\n' >&2
  exit 1
}
if [ -z "$old_version" ]; then
  printf 'unrecognized installation receipt\n' >&2
  exit 2
fi

old_entrypoint=$(node -e '
  const record = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  process.stdout.write(typeof record.serviceExecutable === "string" ? record.serviceExecutable : "");
' "$receipt")
old_runtime=$(node -e '
  const record = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  process.stdout.write(typeof record.serviceRuntime === "string" ? record.serviceRuntime : "");
' "$receipt")
if [ -z "$old_entrypoint" ] || [ ! -f "$old_entrypoint" ]; then
  printf 'current unit points at a missing entrypoint: %s\n' "$old_entrypoint" >&2
  printf 'run rdc setup with a working installation before upgrading.\n' >&2
  exit 1
fi
if [ -z "$old_runtime" ] || [ ! -x "$old_runtime" ]; then
  printf 'current unit points at a missing runtime: %s\n' "$old_runtime" >&2
  exit 1
fi

new_entrypoint=${2:-"$new_root/dist/bin/rdc.js"}
if [ ! -f "$new_entrypoint" ]; then
  printf 'new entrypoint does not exist: %s\n' "$new_entrypoint" >&2
  exit 2
fi

rollback() {
  local reason=$1
  shift
  local failures=""
  if [ -f "$backup_root/receipt.json" ]; then
    cp -f "$backup_root/receipt.json" "$receipt" || failures="$failures receipt"
  fi
  if [ -f "$backup_root/service" ]; then
    cp -f "$backup_root/service" "$current_unit" || failures="$failures unit"
  elif [ -f "$backup_root/service.absent" ]; then
    rm -f "$current_unit" || failures="$failures unit"
  fi
  if ! systemctl --user daemon-reload >/dev/null 2>&1; then
    failures="$failures reload"
  fi
  if [ "${RDC_TEST_RESTART_OLD:-}" != "1" ] && ! systemctl --user start remote-commander.service >/dev/null 2>&1; then
    failures="$failures restart"
  fi
  if [ -n "$failures" ]; then
    printf 'upgrade failed: %s; rollback incomplete:%s\n' "$reason" "$failures" >&2
  else
    printf 'upgrade failed: %s; previous service restored (%s).\n' "$reason" "$old_version" >&2
  fi
  exit 1
}

stage=$(mktemp -d "${TMPDIR:-/tmp}/rdc-upgrade.XXXXXX")
trap 'rm -rf "$stage"' EXIT

rm -rf "$backup_root"
mkdir -p "$backup_root" "$stage/home/.rdc" "$stage/home/.config/systemd/user"
chmod 700 "$stage/home/.rdc"
cp -p "$receipt" "$backup_root/receipt.json"
if [ -f "$current_unit" ]; then
  cp -p "$current_unit" "$backup_root/service"
else
  : > "$backup_root/service.absent"
fi
if [ -f "$health" ]; then
  cp -p "$health" "$backup_root/health-url"
fi
rm -f "$health"

# Stage the new unit in a private home, so a failed prompt cannot touch the
# live installation. RDC_HOME lets setup read the existing credential file
# without exposing it on a command line.
mkdir -p "$stage/home/.config/systemd/user"
printf '%s\n' "$new_entrypoint" > "$stage/entrypoint"
printf '%s\n' "$new_version" > "$stage/version"
if [ -f "$data_root/auth.json" ]; then
  cp -p "$data_root/auth.json" "$stage/home/.rdc/auth.json"
fi
if [ -d "${XDG_CONFIG_HOME:-$HOME/.config}/tunnel-client" ]; then
  cp -a "${XDG_CONFIG_HOME:-$HOME/.config}/tunnel-client" "$stage/home/.config/"
fi
tunnel_client=$(node -e '
  const record = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  const path = record.tunnelClient && record.tunnelClient.path;
  process.stdout.write(typeof path === "string" ? path : "");
' "$receipt")
if [ -n "$tunnel_client" ]; then
  export RDC_TUNNEL_CLIENT="$tunnel_client"
fi
autostart_flag=--no-autostart
if [ "$(node -e 'process.stdout.write(String(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).autostart === true))' "$receipt")" = "true" ]; then
  autostart_flag=--autostart
fi
if ! env HOME="$stage/home" XDG_CONFIG_HOME="$stage/home/.config" \
  XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}" \
  RDC_HOME="$stage/home/.rdc" \
  RDC_SETUP_STAGED=1 \
  RDC_PROFILE="$(node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).profile)' "$receipt")" \
  "$old_runtime" "$new_entrypoint" setup --yes "$autostart_flag" < /dev/null; then
  rollback "new CLI setup failed"
fi
# The private setup may ask for credentials on a TTY. In that case the caller
# must supply the new unit and receipt explicitly via the staging directory.
new_unit="$stage/home/.config/systemd/user/remote-commander.service"
new_receipt="$stage/home/.rdc/installation.json"
if [ ! -f "$new_unit" ] || [ ! -f "$new_receipt" ]; then
  printf 'non-interactive setup did not produce a new unit\n' >&2
  exit 2
fi
if ! grep -q "RDC_SERVICE_VERSION=\"$new_version\"" "$new_unit"; then
  rollback "new unit does not record version $new_version"
fi
if ! grep -q "RDC_TUNNEL_CLIENT=" "$new_unit"; then
  rollback "new unit has no resolved tunnel client"
fi

cp -f "$new_unit" "$current_unit"
cp -p "$stage/home/.rdc/auth.json" "$data_root/auth.json" 2>/dev/null || true
if ! systemctl --user daemon-reload >/dev/null 2>&1; then
  rollback "daemon-reload failed"
fi
if ! systemctl --user restart remote-commander.service >/dev/null 2>&1; then
  rollback "service restart failed"
fi

deadline=$((SECONDS + 10))
ready=0
while [ "$SECONDS" -lt "$deadline" ]; do
  if [ -s "$health" ]; then
    url=$(cat "$health")
    if curl --fail --silent --max-time 1 "$url/readyz" >/dev/null 2>&1; then
      ready=1
      break
    fi
  fi
  sleep 0.2
done
if [ "$ready" -ne 1 ]; then
  rollback "new service did not become locally ready"
fi

cp -f "$new_receipt" "$receipt"
printf 'Upgraded RDC service from %s to %s. Rollback points kept in %s.\n' \
  "$old_version" "$new_version" "$backup_root"
