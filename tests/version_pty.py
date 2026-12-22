"""Version identity and safe reconfiguration.

The selected CLI version and the version the registered service runs are
separate facts. Starting or stopping with a different CLI must not silently
rewrite the recorded service version. A reconfiguration must keep the old
unit and receipt until it has proven the new service locally ready.
"""

import json
import os
import pty
import select
import shutil
import subprocess
import sys
import tempfile
import threading
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, HTTPServer

cwd = sys.argv[1]
bun = shutil.which("bun")
if bun is None:
    raise AssertionError("bun is required to run the RDC CLI")
v2_root = sys.argv[2] if len(sys.argv) > 2 else ""
if not v2_root or not os.path.isfile(os.path.join(v2_root, "dist", "rdc")):
    raise AssertionError("pass a synthetic second CLI artifact as the second argument")


class ReadyHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health/control-plane":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(
                b'{"state":"polling","status":"ok","details":{"last_success":"%s","configured_wait_seconds":0.01,"consecutive_failures":0}}'
                % datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ").encode()
            )
            return
        self.send_response(200 if self.path == "/readyz" else 404)
        self.end_headers()

    def log_message(self, *_args):
        pass


server = HTTPServer(("127.0.0.1", 0), ReadyHandler)
threading.Thread(target=server.serve_forever, daemon=True).start()
health_url = f"http://127.0.0.1:{server.server_port}"


def write_client(path):
    os.makedirs(path, exist_ok=True)
    with open(os.path.join(path, "tunnel-client"), "w", encoding="utf-8") as script:
        script.write(
            '#!/bin/sh\ncase "$1" in\n'
            "  --version) exit 0 ;;\n"
            '  profiles) printf \'[{"name":"existing"}]\\n\'; exit 0 ;;\n'
            "  doctor) exit 0 ;;\n  *) exit 9 ;;\nesac\n"
        )
    os.chmod(os.path.join(path, "tunnel-client"), 0o700)


def build_home(root, tools, version):
    data = os.path.join(root, ".local", "state", "rdc")
    os.makedirs(data, 0o700)
    with open(os.path.join(data, "auth.json"), "w", encoding="utf-8") as auth:
        json.dump({"version": 1, "controlPlaneApiKey": "synthetic-version-key"}, auth)
    os.chmod(os.path.join(data, "auth.json"), 0o600)
    with open(
        os.path.join(data, "installation.json"), "w", encoding="utf-8"
    ) as receipt:
        json.dump(
            {
                "product": "rdc",
                "version": version,
                "serviceVersion": version,
                "serviceExecutable": "/opt/rdc-old/dist/bin/rdc.js",
                "serviceRuntime": bun,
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
            "[Unit]\nDescription=RDC Managed Service\n[Service]\nType=simple\n"
            f'Environment=RDC_SERVICE_VERSION="{version}"\n'
            'Environment=RDC_TUNNEL_CLIENT="/opt/tunnel-client"\n'
            f'ExecStart="{bun}" "/opt/rdc-old/dist/bin/rdc.js" "__serve" "existing"\n'
        )
    calls = os.path.join(root, "systemctl.calls")
    with open(calls, "w", encoding="utf-8") as stream:
        stream.write("")
    systemctl = os.path.join(tools, "systemctl")
    with open(systemctl, "w", encoding="utf-8") as script:
        script.write(
            '#!/bin/sh\nprintf "%s\\n" "$*" >> "$RDC_TEST_SYSTEMCTL_CALLS"\n'
            'case "$2" in\n'
            "  show)\n"
            '    case "$*" in\n'
            '      *LoadState*) printf "loaded\\n" ;;\n'
            '      *Environment*) printf "%s\\n" "$RDC_TEST_UNIT_ENV" ;;\n'
            "    esac\n"
            "    exit 0 ;;\n"
            '  is-active) printf "active\\n"; exit 0 ;;\n'
            '  is-enabled) printf "enabled\\n"; exit 0 ;;\n'
            "  *) exit 0 ;;\n"
            "esac\n"
        )
    os.chmod(systemctl, 0o700)
    with open(os.path.join(data, "health-url"), "w", encoding="utf-8") as health:
        health.write(health_url + "\n")
    return data, unit, calls


def run(home, tools, calls, arguments, extra_env=None):
    env = dict(
        os.environ,
        HOME=home,
        XDG_CONFIG_HOME=os.path.join(home, ".config"),
        PATH=f"{tools}:{os.path.dirname(bun)}:/usr/bin:/bin",
        RDC_TEST_SYSTEMCTL_CALLS=calls,
        RDC_TEST_UNIT_ENV=f'RDC_SERVICE_VERSION="{extra_env or "0.0.1"}"',
        NO_COLOR="1",
    )
    env.pop("RDC_TUNNEL_CLIENT", None)
    if extra_env:
        env["RDC_TEST_UNIT_ENV"] = f'RDC_SERVICE_VERSION="{extra_env}"'
    master, slave = pty.openpty()
    process = subprocess.Popen(
        [os.path.join(v2_root, "dist", "rdc"), *arguments],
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

    try:
        process.wait(timeout=20)
        drain(0)
        return process.returncode, output.decode("utf-8", errors="replace")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(master)


with tempfile.TemporaryDirectory(prefix="rdc-version-identity-") as home:
    tools = os.path.join(home, "tools")
    os.mkdir(tools)
    write_client(os.path.join(tools, "tunnel-client-dir"))
    env_client = os.path.join(tools, "tunnel-client")
    os.symlink(os.path.join(tools, "tunnel-client-dir", "tunnel-client"), env_client)
    data, unit, calls = build_home(home, tools, "0.0.1")
    # The manager reports the old unit's version while a newer CLI is running.
    with open(os.path.join(data, "installation.json"), encoding="utf-8") as receipt:
        original = json.load(receipt)
    env = dict(
        os.environ,
        HOME=home,
        XDG_CONFIG_HOME=os.path.join(home, ".config"),
        PATH=f"{tools}:{os.path.dirname(bun)}:/usr/bin:/bin",
        RDC_TEST_SYSTEMCTL_CALLS=calls,
        RDC_TEST_UNIT_ENV='RDC_SERVICE_VERSION="0.0.1"',
        RDC_TUNNEL_CLIENT=env_client,
        NO_COLOR="1",
    )
    master, slave = pty.openpty()
    process = subprocess.Popen(
        [os.path.join(v2_root, "dist", "rdc"), "status", "--json"],
        cwd=cwd,
        env=env,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        close_fds=True,
    )
    os.close(slave)
    output = bytearray()
    try:
        process.wait(timeout=20)
        while True:
            ready, _, _ = select.select([master], [], [], 0)
            if not ready:
                break
            try:
                output.extend(os.read(master, 65536))
            except OSError:
                break
        text = output.decode("utf-8", errors="replace")
        start = text.find("{")
        end = text.rfind("}") + 1
        status = json.loads(text[start:end])
        if status.get("version") == status.get("serviceVersion"):
            raise AssertionError(
                f"the selected and service versions were not distinguished: {status!r}"
            )
        if status.get("serviceVersion") != "0.0.1":
            raise AssertionError(
                f"the service version was not read from the unit: {status!r}"
            )
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(master)

    # Starting with a different CLI must not silently rewrite the receipt.
    master, slave = pty.openpty()
    process = subprocess.Popen(
        [os.path.join(v2_root, "dist", "rdc"), "start"],
        cwd=cwd,
        env=env,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        close_fds=True,
    )
    os.close(slave)
    try:
        if process.wait(timeout=20) != 0:
            raise AssertionError("start with an old service unit failed")
        with open(os.path.join(data, "installation.json"), encoding="utf-8") as receipt:
            after = json.load(receipt)
        if after != original:
            raise AssertionError(
                f"start silently changed the recorded version: {after!r}"
            )
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(master)

    print("Selected CLI version and actual service version are distinguished")

server.shutdown()
server.server_close()
