#!/usr/bin/env bash
# Real systemd user-manager acceptance for RDC.
#
# The shell CLI is the main path, so every card runs without a PTY: answers are
# passed as options and the runtime key comes from RDC_API_KEY.
#
# Inputs: RDC_STANDALONE_ROOT (an extracted official release), RDC_BUN_ROOT,
# RDC_VERSION_FIXTURE (a supplemental build fixture), RDC_TEST_USER (default
# rdcacc). RDC_RELEASE_VERSION identifies the installed release and
# RDC_UPGRADE_VERSION must match RDC_VERSION_FIXTURE's package.json. The test
# user must be disposable; this script removes only that user's RDC test state.
# RDC_ACCEPTANCE_ROOT locates supplemental fixtures and runtime binaries.
# Never touches the invoking user's ~/.rdc or service.

set -euo pipefail

release_version=${RDC_RELEASE_VERSION:-0.0.100}
upgrade_version=${RDC_UPGRADE_VERSION:-0.0.101}

: "${RDC_STANDALONE_ROOT:?}"
: "${RDC_BUN_ROOT:?}"
acceptance_root=${RDC_ACCEPTANCE_ROOT:-/tmp/rdc-acceptance-artifacts}
user_name=${RDC_TEST_USER:-rdcacc}
runtime_dir=/run/user/$(id -u "$user_name")
home=$(eval echo "~$user_name")
work="$home/rdc-acceptance"
unit="$home/.config/systemd/user/remote-commander.service"
data="$home/.local/state/rdc"
calls="$work/calls"
tunnel="$work/tunnel-client"
cli="$RDC_STANDALONE_ROOT/rdc"
key=synthetic-acceptance-key
rotated=synthetic-rotated-key

log() { printf '%s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

if [ "$(id -u)" -ne 0 ]; then fail 'run as root'; fi
su - "$user_name" -c "XDG_RUNTIME_DIR='$runtime_dir' systemctl --user is-system-running" >/dev/null 2>&1 || fail 'user manager unavailable'

# A clean slate inside the disposable user only.
su - "$user_name" -c "systemctl --user stop remote-commander.service" >/dev/null 2>&1 || true
su - "$user_name" -c "systemctl --user disable remote-commander.service" >/dev/null 2>&1 || true
rm -rf "$work" "$data" "$unit" "$home/.config/tunnel-client"
install -d -o "$user_name" -g "$user_name" -m 0700 "$work" "$data" "$home/.config/systemd/user" "$home/.config/tunnel-client"
install -o "$user_name" -g "$user_name" -m 0600 /dev/null "$calls"

cat > "$tunnel" <<'SCRIPT'
#!/bin/sh
printf '%s\n' "$*" >> "$RDC_ACCEPTANCE_CALLS"
case "$1" in
  --version) [ "${RDC_ACCEPTANCE_FAIL_STAGE:-}" != 1 ] || exit 9; printf 'tunnel-client acceptance\n'; exit 0 ;;
  profiles)
    if [ -f "$HOME/.config/tunnel-client/existing.yaml" ]; then
      printf '[{"name":"existing"}]\n'
    else
      printf '[]\n'
    fi
    exit 0 ;;
  init)
    name=""
    while [ "$#" -gt 0 ]; do
      if [ "$1" = "--profile" ]; then name=$2; break; fi
      shift
    done
    printf 'fixture: %s\n' "$name" > "$HOME/.config/tunnel-client/$name.yaml"
    exit 0 ;;
  doctor) exit 0 ;;
  run)
    url_file=""
    while [ "$#" -gt 0 ]; do
      if [ "$1" = "--health.url-file" ]; then url_file=$2; fi
      shift
    done
    [ -n "$url_file" ] || exit 9
    printf 'http://127.0.0.1:18765/run/%s\n' "$$" > "$url_file"
    exec sleep 3600 ;;
  *) exit 9 ;;
esac
SCRIPT
chown "$user_name:$user_name" "$tunnel"; chmod 700 "$tunnel"

as_user() {
  su - "$user_name" -c "export PATH='$work:$acceptance_root/runtime:/usr/bin:/bin' XDG_RUNTIME_DIR='$runtime_dir' HOME='$home' XDG_CONFIG_HOME='$home/.config' XDG_STATE_HOME='$home/.local/state' RDC_TUNNEL_CLIENT='$tunnel' RDC_ACCEPTANCE_CALLS='$calls'; $*"
}

# Like as_user, but with no client configured or on PATH, so RDC must install
# the official Tunnel client itself.
as_user_without_client() {
  su - "$user_name" -c "export PATH='$acceptance_root/runtime:/usr/bin:/bin' XDG_RUNTIME_DIR='$runtime_dir' HOME='$home' XDG_CONFIG_HOME='$home/.config' XDG_STATE_HOME='$home/.local/state' XDG_DATA_HOME='$home/.local/share' RDC_ACCEPTANCE_CALLS='$calls'; $*"
}

log "== Card 1: artifact versions =="
as_user "$cli --version" | tee "$work/card1-cli-version"
as_user "$RDC_BUN_ROOT/node_modules/.bin/rdc --version" | tee "$work/card1-bun-version"

log "== Card 1b: managed Tunnel client download with no client installed =="
rm -rf "$home/.local/share/rdc"
set +e
as_user_without_client "RDC_API_KEY='$key' $cli setup --yes --no-autostart --profile=probe --tunnel-id=tunnel_probe" > "$work/managed.out" 2>&1
managed_code=$?
set -e
grep -q 'Installed OpenAI tunnel-client' "$work/managed.out" || { cat "$work/managed.out"; fail 'managed Tunnel client was not installed'; }
managed_bin=$(find "$home/.local/share/rdc/tunnel-client/versions" -maxdepth 2 -name tunnel-client -type f | head -1)
[ -n "$managed_bin" ] && [ -x "$managed_bin" ] || fail 'managed Tunnel client binary is missing'
managed_version=$("$managed_bin" --version)
log "managed client installed and started: $managed_version (setup exit $managed_code, doctor needs real credentials)"
rm -rf "$home/.local/share/rdc" "$data" "$home/.config/tunnel-client"
install -d -o "$user_name" -g "$user_name" -m 0700 "$home/.config/tunnel-client"

log "== Card 2: first setup from flags and the environment =="
# A loopback health endpoint stands in for the Tunnel health server; only
# local readiness is asserted, never an external Plugin call.
uv run --locked python -I - <<'PY' &
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health/control-plane":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"state":"polling","status":"ok","details":{"last_success":"%s","configured_wait_seconds":0.01,"consecutive_failures":0}}' % datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ").encode())
            return
        self.send_response(200 if self.path.endswith('/readyz') else 404)
        self.end_headers()
    def log_message(self, *_args):
        pass
HTTPServer(('127.0.0.1', 18765), H).serve_forever()
PY
health_pid=$!
trap 'kill "$health_pid" 2>/dev/null || true' EXIT
sleep 1
printf 'fixture: existing\n' > "$home/.config/tunnel-client/existing.yaml"
chown "$user_name:$user_name" "$home/.config/tunnel-client/existing.yaml"

as_user "RDC_API_KEY='$key' $cli setup --yes --no-autostart" > "$work/setup.out" 2>&1 || { cat "$work/setup.out"; fail 'first setup'; }
grep -q 'service registered' "$work/setup.out" || { cat "$work/setup.out"; fail 'setup did not register the service'; }
! grep -q "$key" "$work/setup.out" || fail 'runtime key leaked in setup output'
grep -qx 'active' < <(as_user "systemctl --user is-active remote-commander.service") || fail 'service is not active after setup'
grep -q "RDC_SERVICE_VERSION=\"$release_version\"" "$unit" || fail 'unit has no service version'
grep -q "RDC_TUNNEL_CLIENT=\"$tunnel\"" "$unit" || fail 'unit has no resolved tunnel client'
! grep -q "$key" "$unit" || fail 'runtime key leaked into the unit'
log "first setup, unit and service state passed"

log "== Card 3: lifecycle and autostart =="
for action in stop start restart; do
  as_user "$cli $action" > "$work/$action.out" 2>&1 || { cat "$work/$action.out"; fail "$action"; }
done
grep -qx 'active' < <(as_user "systemctl --user is-active remote-commander.service") || fail 'service not active after lifecycle'
as_user "$cli status" > "$work/status.out" 2>&1 || true
grep -q "Service version: $release_version" "$work/status.out" || fail 'status does not report service version'
as_user "$cli enable" >/dev/null 2>&1 || fail 'autostart enable'
as_user "$cli status" > "$work/autostart.out" 2>&1 || fail 'autostart status'
grep -qi 'enabled' "$work/autostart.out" || fail 'autostart not enabled'
as_user "$cli disable" >/dev/null 2>&1 || fail 'autostart disable'
log "stop/start/restart/status/autostart passed"

log "== Card 3b: autostart in a new user session =="
as_user "$cli enable" >/dev/null 2>&1 || fail 'autostart enable'
loginctl terminate-user "$user_name" >/dev/null 2>&1 || fail 'terminate the user session'
started=false
for _ in $(seq 1 30); do
  if grep -qx 'active' < <(as_user "systemctl --user is-active remote-commander.service" 2>/dev/null); then
    started=true
    break
  fi
  sleep 1
done
$started || fail 'service did not start in a new user session'
grep -qx 'active' < <(as_user "systemctl --user is-active remote-commander.service") || fail 'service not active after new session'
log "enabled service started with a new user session"

log "== Card 4: journal read and follow cancellation =="
as_user "$cli logs --lines 5" > "$work/log.out" 2>&1 || { cat "$work/log.out"; fail 'journal read'; }
set +e
as_user "timeout 3 $cli logs --follow --lines 5" > "$work/log-follow.out" 2>&1
follow_code=$?
set -e
[ "$follow_code" = 0 ] || [ "$follow_code" = 124 ] || fail "journal follow exited $follow_code"
log "journal read and follow cancellation passed"

log "== Card 5: credential handling without a TTY =="
auth_before=$(sha256sum "$data/auth.json" | cut -d' ' -f1)
as_user "RDC_API_KEY='$rotated' $cli auth login --yes" > "$work/login.out" 2>&1 || { cat "$work/login.out"; fail 'environment login'; }
! grep -q "$rotated" "$work/login.out" || fail 'rotated key leaked in login output'
grep -q "$rotated" "$data/auth.json" || fail 'environment login did not store the key'
auth_after_success=$(sha256sum "$data/auth.json" | cut -d' ' -f1)
[ "$auth_after_success" != "$auth_before" ] || fail 'successful login did not change the saved credential'
as_user "$cli auth login < /dev/null" > "$work/login-refused.out" 2>&1 && fail 'login without a key or terminal should fail'
grep -q 'RDC_API_KEY' "$work/login-refused.out" || fail 'login failure does not name RDC_API_KEY'
auth_after_failure=$(sha256sum "$data/auth.json" | cut -d' ' -f1)
[ "$auth_after_failure" = "$auth_after_success" ] || fail 'failed login changed the saved credential'
log "environment login and fail-closed no-TTY login passed (saved key changed only on success)"

log "== Card 6: failed-service recovery =="
as_user "systemctl --user kill -s KILL remote-commander.service" >/dev/null 2>&1 || true
sleep 1
as_user "RDC_API_KEY='$rotated' $cli setup --yes --no-autostart" > "$work/recover.out" 2>&1 || { cat "$work/recover.out"; fail 'failed-service setup recovery'; }
grep -qx 'active' < <(as_user "systemctl --user is-active remote-commander.service") || fail 'failed service was not repaired'
log "failed service repaired through setup"

log "== Card 7: version divergence =="
fixture=${RDC_VERSION_FIXTURE:-$acceptance_root/v2}
[ -f "$fixture/dist/rdc" ] || fail "version fixture missing: $fixture"
as_user "'$fixture/dist/rdc' status" > "$work/divergence.out" 2>&1 || true
grep -q "CLI version: $upgrade_version" "$work/divergence.out" || { cat "$work/divergence.out"; fail 'CLI version divergence not reported'; }
grep -q "Service version: $release_version" "$work/divergence.out" || { cat "$work/divergence.out"; fail 'service version divergence not reported'; }
log "selected CLI $upgrade_version and service $release_version distinguished"

log "== Card 7b: packaged upgrade and actual rollback =="
as_user "'$fixture/dist/rdc' upgrade" > "$work/upgrade.out" 2>&1 || { cat "$work/upgrade.out"; fail 'upgrade'; }
grep -q "Upgraded RDC service to $upgrade_version" "$work/upgrade.out" || { cat "$work/upgrade.out"; fail "upgrade did not report $upgrade_version"; }
grep -qx 'active' < <(as_user "systemctl --user is-active remote-commander.service") || fail 'service not active after upgrade'
grep -q "RDC_SERVICE_VERSION=\\\"$upgrade_version\\\"" "$unit" || fail "upgraded unit does not record $upgrade_version"
as_user "$cli status" > "$work/upgraded-status.out" 2>&1 || true
grep -q "Service version: $upgrade_version" "$work/upgraded-status.out" || { cat "$work/upgraded-status.out"; fail 'status does not report the upgraded service version'; }
log "upgrade $release_version -> $upgrade_version kept the service running"
as_user "'$fixture/dist/rdc' rollback" > "$work/rollback.out" 2>&1 || { cat "$work/rollback.out"; fail 'actual rollback'; }
grep -qx 'active' < <(as_user "systemctl --user is-active remote-commander.service") || fail 'service not active after rollback'
grep -q "RDC_SERVICE_VERSION=\\\"$release_version\\\"" "$unit" || fail 'rollback did not restore the actual previous release'
as_user "'$fixture/dist/rdc' upgrade" > "$work/reupgrade.out" 2>&1 || { cat "$work/reupgrade.out"; fail 're-upgrade after rollback'; }
log "actual rollback to $release_version and re-upgrade to $upgrade_version passed"

log "== Card 7c: legacy receipt and markerless unit migration =="
uv run --locked python -I - "$data/installation.json" "$unit" <<'PY'
import json, pathlib, sys
receipt_path, unit_path = map(pathlib.Path, sys.argv[1:])
receipt = json.loads(receipt_path.read_text())
for key in ('serviceExecutable', 'serviceRuntime', 'serviceVersion'):
    receipt.pop(key, None)
receipt_path.write_text(json.dumps(receipt, indent=2) + '\n')
unit = unit_path.read_text().splitlines()
unit_path.write_text('\n'.join(line for line in unit if not line.startswith('Environment=RDC_SERVICE_VERSION=')) + '\n')
PY
chown "$user_name:$user_name" "$data/installation.json" "$unit"
as_user "systemctl --user daemon-reload" || fail 'reload markerless legacy unit'
as_user "'$fixture/dist/rdc' upgrade" > "$work/legacy-upgrade.out" 2>&1 || { cat "$work/legacy-upgrade.out"; fail 'legacy migration upgrade'; }
as_user "'$fixture/dist/rdc' rollback" > "$work/legacy-rollback.out" 2>&1 || { cat "$work/legacy-rollback.out"; fail 'legacy rollback without version marker'; }
grep -q "RDC_SERVICE_VERSION=\\\"$upgrade_version\\\"" "$unit" && fail 'legacy rollback did not restore markerless unit'
grep -qx 'active' < <(as_user "systemctl --user is-active remote-commander.service") || fail 'legacy rollback did not restore running service'
log "markerless legacy receipt migrated via ExecStart and rollback verified the old process/readiness"

log "== Card 7d: failed upgrade staging preserves the previous service =="
if as_user "RDC_ACCEPTANCE_FAIL_STAGE=1 '$fixture/dist/rdc' upgrade" > "$work/upgrade-failed.out" 2>&1; then
  cat "$work/upgrade-failed.out"; fail 'broken upgrade unexpectedly succeeded'
fi
grep -q 'Could not stage' "$work/upgrade-failed.out" || fail 'expected staging failure'
if grep -q '^Environment=RDC_SERVICE_VERSION=' "$unit"; then fail 'failed staging changed the markerless legacy unit'; fi
grep -qx 'active' < <(as_user "systemctl --user is-active remote-commander.service") || fail 'service not active after failed upgrade'
log "failed staging preserved the markerless legacy unit and running service"

log "== Card 8: uninstall =="
as_user "$cli uninstall --yes" > "$work/uninstall.out" 2>&1 || { cat "$work/uninstall.out"; fail 'uninstall'; }
[ ! -f "$unit" ] || fail 'unit was not removed'
[ ! -f "$data/auth.json" ] || fail 'RDC-owned credential was not removed'
[ -f "$home/.config/tunnel-client/existing.yaml" ] || fail 'reused Tunnel profile was removed'
log "uninstall removed RDC-owned state and preserved the reused profile"

echo "ALL REAL-SYSTEMD CARDS PASSED"
