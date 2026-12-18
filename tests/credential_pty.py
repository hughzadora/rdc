"""Credential prompt cancellation is fail-closed.

Cancelling a hidden prompt must not write a credential, must not replace an
existing one, and must leave the terminal usable. The typed values are
synthetic and never appear in the retained output.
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

SECRET = "synthetic-partial-secret"
REPLACEMENT = "synthetic-replacement-secret"
EXISTING = "synthetic-existing-secret"


def environment(home):
    env = dict(
        os.environ,
        HOME=home,
        XDG_CONFIG_HOME=os.path.join(home, ".config"),
        PATH="/usr/bin:/bin",
        NO_COLOR="1",
    )
    env.pop("RDC_API_KEY", None)
    env.pop("CONTROL_PLANE_API_KEY", None)
    env.pop("RDC_TUNNEL_CLIENT", None)
    return env


def session(home, arguments, script):
    """Run one CLI invocation in a PTY and feed it the scripted input."""
    master, slave = pty.openpty()
    process = subprocess.Popen(
        [bun, "dist/bin/rdc.js", *arguments],
        cwd=cwd,
        env=environment(home),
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
        for needle, payload in script:
            wait_for(needle)
            drain(0.2)
            os.write(master, payload)
        process.wait(timeout=15)
        drain(0)
        return process.returncode, output.decode("utf-8", errors="replace")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(master)


def write_existing(home):
    data = os.path.join(home, ".local/state/rdc")
    os.makedirs(data, 0o700)
    path = os.path.join(data, "auth.json")
    with open(path, "w", encoding="utf-8") as auth:
        json.dump({"version": 1, "controlPlaneApiKey": EXISTING}, auth)
    os.chmod(path, 0o600)
    return path


def read_key(path):
    with open(path, encoding="utf-8") as auth:
        return json.load(auth)["controlPlaneApiKey"]


# A cancelled prompt writes nothing at all.
with tempfile.TemporaryDirectory(prefix="rdc-credential-cancel-") as home:
    code, output = session(home, ["auth", "login"], [(b"Tunnel runtime API key: ", b"\x03")])
    if code == 0:
        raise AssertionError("a cancelled credential prompt reported success")
    auth_path = os.path.join(home, ".local/state/rdc", "auth.json")
    if os.path.exists(auth_path):
        raise AssertionError("a cancelled credential prompt wrote a credential")
    if "synthetic" in output:
        raise AssertionError("the cancelled prompt printed a credential value")
    # The terminal stays usable after the cancellation.
    status, status_output = session(home, ["auth", "status"], [])
    if status != 0 or "not configured" not in status_output:
        raise AssertionError(f"the terminal did not recover after cancellation: {status_output!r}")
    print("Cancelled credential prompt wrote no credential and left the terminal usable")

# A cancelled prompt never replaces an existing credential.
with tempfile.TemporaryDirectory(prefix="rdc-credential-replace-") as home:
    auth_path = write_existing(home)
    before = Path(auth_path).read_bytes()
    code, output = session(
        home,
        ["auth", "login"],
        [(b"Tunnel runtime API key: ", SECRET.encode() + b"\x03")],
    )
    if code == 0:
        raise AssertionError("a cancelled credential replacement reported success")
    if Path(auth_path).read_bytes() != before:
        raise AssertionError("a cancelled credential replacement changed the saved credential")
    if SECRET in output or EXISTING in output:
        raise AssertionError("the cancelled replacement printed a credential value")
    print("Cancelled credential replacement preserved the saved credential")

# An empty hidden input is rejected without writing a credential.
with tempfile.TemporaryDirectory(prefix="rdc-credential-empty-") as home:
    code, output = session(home, ["auth", "login"], [(b"Tunnel runtime API key: ", b"\r")])
    if code == 0:
        raise AssertionError("an empty credential prompt reported success")
    auth_path = os.path.join(home, ".local/state/rdc", "auth.json")
    if os.path.exists(auth_path):
        raise AssertionError("an empty credential prompt wrote a credential")
    print("Empty credential input was rejected without writing a credential")

# A replacement needs the confirmation, and only the confirmed value is stored.
with tempfile.TemporaryDirectory(prefix="rdc-credential-confirm-") as home:
    auth_path = write_existing(home)
    code, output = session(
        home,
        ["auth", "login"],
        [
            (b"Tunnel runtime API key: ", REPLACEMENT.encode() + b"\r"),
            (b"Replace the saved Tunnel runtime API key?", b"n\n"),
        ],
    )
    if code != 0:
        raise AssertionError(f"declining the replacement failed: {output[-800:]!r}")
    if read_key(auth_path) != EXISTING:
        raise AssertionError("declining the replacement changed the saved credential")
    if REPLACEMENT in output or EXISTING in output:
        raise AssertionError("the replacement prompt printed a credential value")

    code, output = session(
        home,
        ["auth", "login"],
        [
            (b"Tunnel runtime API key: ", REPLACEMENT.encode() + b"\r"),
            (b"Replace the saved Tunnel runtime API key?", b"y\n"),
        ],
    )
    if code != 0:
        raise AssertionError(f"the confirmed replacement failed: {output[-800:]!r}")
    if read_key(auth_path) != REPLACEMENT:
        raise AssertionError("the confirmed replacement did not store the new credential")
    if REPLACEMENT in output or EXISTING in output:
        raise AssertionError("the confirmed replacement printed a credential value")
    print("Credential replacement requires confirmation and never prints the value")

print("Credential prompt cancellation passed")
