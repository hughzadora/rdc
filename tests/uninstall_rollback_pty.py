"""Bounded compensation for uninstall and logout.

Each scenario injects a failure at one manager boundary and asserts what the
CLI restores, what it keeps, and what it reports. An unavailable manager must
never lead to destructive cleanup, and an incomplete compensation must be
reported as such.
"""

import json
import os
import pty
import select
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

cwd = sys.argv[1]
bun = shutil.which("bun")
if bun is None:
    raise AssertionError("bun is required to run the RDC CLI")

SYSTEMCTL = """#!/bin/sh
if [ "$RDC_TEST_MANAGER_UNAVAILABLE" = "1" ]; then exit 127; fi
printf "%s\\n" "$*" >> "$RDC_TEST_SYSTEMCTL_CALLS"
case "$2" in
  show) printf "%s\\n" "${RDC_TEST_LOAD_STATE:-loaded}"; exit 0 ;;
  is-active)
    if [ "$RDC_TEST_ACTIVE_STATE" = "failed" ]; then printf "failed\\n"; exit 3; fi
    if [ "$RDC_TEST_ACTIVE_STATE" = "absent" ]; then printf "inactive\\n"; exit 4; fi
    printf "active\\n"; exit 0 ;;
  is-enabled) printf "%s\\n" "${RDC_TEST_ENABLED_STATE:-enabled}"; exit 0 ;;
  stop) if [ "$RDC_TEST_FAIL" = "stop" ]; then exit 1; fi; exit 0 ;;
  disable) if [ "$RDC_TEST_FAIL" = "disable" ]; then exit 1; fi; exit 0 ;;
  enable) if [ "$RDC_TEST_FAIL" = "enable" ]; then exit 1; fi; exit 0 ;;
  daemon-reload)
    if [ "$RDC_TEST_FAIL" = "reload" ]; then exit 1; fi
    if [ "$RDC_TEST_FAIL" = "reload-once" ]; then
      if [ -e "$HOME/reload-failed-once" ]; then exit 0; fi
      touch "$HOME/reload-failed-once"; exit 1
    fi
    exit 0 ;;
  start) if [ "$RDC_TEST_FAIL" = "start" ]; then exit 1; fi; exit 0 ;;
  *) exit 0 ;;
esac
"""


def build_home(root, tools):
    data = os.path.join(root, ".local", "state", "rdc")
    os.makedirs(data, 0o700)
    with open(os.path.join(data, "auth.json"), "w", encoding="utf-8") as auth:
        json.dump({"version": 1, "controlPlaneApiKey": "synthetic-uninstall-key"}, auth)
    os.chmod(os.path.join(data, "auth.json"), 0o600)
    with open(os.path.join(data, "installation.json"), "w", encoding="utf-8") as receipt:
        json.dump(
            {
                "product": "rdc",
                "version": "0.3.0",
                "profile": "existing",
                "expectedState": "running",
            },
            receipt,
        )
    os.chmod(os.path.join(data, "installation.json"), 0o600)
    config = os.path.join(root, ".config", "systemd", "user")
    os.makedirs(config)
    unit = os.path.join(config, "remote-commander.service")
    with open(unit, "w", encoding="utf-8") as service:
        service.write(
            "[Unit]\nDescription=RDC Managed Service\n[Service]\n"
            'ExecStart="/opt/rdc/dist/bin/rdc.js" "__serve" "existing"\n'
        )
    os.chmod(unit, 0o600)
    calls = os.path.join(root, "systemctl.calls")
    with open(calls, "w", encoding="utf-8") as stream:
        stream.write("")
    systemctl = os.path.join(tools, "systemctl")
    with open(systemctl, "w", encoding="utf-8") as script:
        script.write(SYSTEMCTL)
    os.chmod(systemctl, 0o700)
    return data, unit, calls


def run(home, tools, calls, arguments, answers, extra_env=None):
    env = dict(
        os.environ,
        HOME=home,
        XDG_CONFIG_HOME=os.path.join(home, ".config"),
        PATH=f"{tools}:/usr/bin:/bin",
        RDC_TEST_SYSTEMCTL_CALLS=calls,
        NO_COLOR="1",
    )
    env.pop("RDC_TUNNEL_CLIENT", None)
    env.update(extra_env or {})
    master, slave = pty.openpty()
    process = subprocess.Popen(
        [bun, "dist/bin/rdc.js", *arguments],
        cwd=cwd,
        env=env,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        close_fds=True,
    )
    os.close(slave)
    output = bytearray()

    def drain(timeout=0.1):
        ready, _, _ = select.select([master], [], [], timeout)
        while ready:
            try:
                output.extend(os.read(master, 65536))
            except OSError:
                return
            ready, _, _ = select.select([master], [], [], 0)

    def wait_for(needle, timeout=10):
        deadline = time.monotonic() + timeout
        while needle not in output and time.monotonic() < deadline:
            drain(0.1)
        if needle not in output:
            raise AssertionError(
                f"Timed out waiting for {needle!r}; output={output[-1500:]!r}"
            )

    try:
        for needle, answer in answers:
            wait_for(needle)
            os.write(master, answer)
        process.wait(timeout=20)
        drain(0)
        return process.returncode, output.decode("utf-8", errors="replace")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(master)


def scenario(
    label,
    arguments,
    answers,
    extra_env,
    expect_code,
    expect_output,
    expect_calls=(),
    reject_calls=(),
    expect_removed=False,
):
    with tempfile.TemporaryDirectory(prefix="rdc-uninstall-") as home:
        tools = os.path.join(home, "tools")
        os.mkdir(tools)
        data, unit, calls = build_home(home, tools)
        with open(unit, "rb") as stream:
            unit_before = stream.read()
        auth_before = Path(os.path.join(data, "auth.json")).read_bytes()
        code, output = run(home, tools, calls, arguments, answers, extra_env)
        if code != expect_code:
            raise AssertionError(f"{label}: exit {code} != {expect_code}: {output[-1500:]!r}")
        for needle in expect_output:
            if needle not in output:
                raise AssertionError(f"{label}: missing {needle!r} in {output[-1500:]!r}")
        lines = Path(calls).read_text(encoding="utf-8").splitlines()
        for needle in expect_calls:
            if needle not in lines:
                raise AssertionError(f"{label}: missing call {needle!r} in {lines!r}")
        for needle in reject_calls:
            if needle in lines:
                raise AssertionError(f"{label}: unexpected call {needle!r} in {lines!r}")
        if expect_removed:
            if os.path.exists(unit):
                raise AssertionError(f"{label}: the unit definition was not removed")
            if os.path.exists(os.path.join(data, "installation.json")):
                raise AssertionError(f"{label}: the installation receipt was not removed")
            return output
        if os.path.exists(unit) and Path(unit).read_bytes() != unit_before:
            raise AssertionError(f"{label}: the unit definition was changed")
        if Path(os.path.join(data, "auth.json")).read_bytes() != auth_before:
            raise AssertionError(f"{label}: the runtime key was changed")
        if arguments[0] == "uninstall" and not os.path.isfile(
            os.path.join(data, "installation.json")
        ):
            raise AssertionError(f"{label}: the installation receipt was removed")
        return output


UNINSTALL = [(b"Remove the RDC service and RDC-owned data", b"y\n")]
LOGOUT = [(b"Stop RDC and remove the saved runtime API key", b"y\n")]

scenario(
    "unavailable manager",
    ["uninstall"],
    UNINSTALL,
    {"RDC_TEST_MANAGER_UNAVAILABLE": "1"},
    1,
    ["Could not determine the current", "no service data was removed"],
)

scenario(
    "stop failure",
    ["uninstall"],
    UNINSTALL,
    {"RDC_TEST_FAIL": "stop"},
    1,
    ["Could not stop RDC"],
)

scenario(
    "disable failure",
    ["uninstall"],
    UNINSTALL,
    {"RDC_TEST_FAIL": "disable"},
    1,
    ["Could not disable RDC autostart", "Restored the previous running service state"],
    expect_calls=["--user start remote-commander.service"],
)

scenario(
    "reload failure",
    ["uninstall"],
    UNINSTALL,
    {"RDC_TEST_FAIL": "reload-once"},
    1,
    ["Could not reload the user service manager", "Restored the previous unit definition"],
    expect_calls=["--user daemon-reload"],
)

scenario(
    "incomplete compensation",
    ["uninstall"],
    UNINSTALL,
    {"RDC_TEST_FAIL": "reload"},
    1,
    ["rollback was incomplete"],
)

scenario(
    "failed service cleanup",
    ["uninstall"],
    UNINSTALL,
    {"RDC_TEST_ACTIVE_STATE": "failed"},
    0,
    ["RDC service and RDC-owned data removed"],
    expect_removed=True,
)

scenario(
    "absent unit cleanup",
    ["uninstall"],
    UNINSTALL,
    {"RDC_TEST_ACTIVE_STATE": "absent", "RDC_TEST_LOAD_STATE": "not-found"},
    0,
    ["RDC service and RDC-owned data removed"],
    reject_calls=["--user stop remote-commander.service"],
    expect_removed=True,
)

scenario(
    "logout disable failure",
    ["auth", "logout"],
    LOGOUT,
    {"RDC_TEST_FAIL": "disable"},
    1,
    ["Could not disable RDC autostart", "runtime API key was preserved"],
    expect_calls=["--user start remote-commander.service"],
)

scenario(
    "logout unavailable manager",
    ["auth", "logout"],
    LOGOUT,
    {"RDC_TEST_MANAGER_UNAVAILABLE": "1"},
    1,
    ["runtime API key was preserved"],
)

print("Uninstall and logout compensation passed")
