"""Lifecycle integration for the unified Tunnel client resolution.

Two scenarios run against the same expectations:

* the host has no `tunnel-client` on PATH and only an RDC-managed client, and
* the host has a user-installed client on PATH and no managed client.

In both cases setup, doctor and start must use the same resolved executable,
and the registered unit must record its absolute path so a later shell or
user-manager session does not depend on PATH.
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
import time
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, HTTPServer

cwd = sys.argv[1]
bun = shutil.which("bun")
if bun is None:
    raise AssertionError("bun is required to run the RDC CLI")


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
        if self.path == "/readyz":
            self.wfile.write(b"ready")

    def log_message(self, *_args):
        pass


server = HTTPServer(("127.0.0.1", 0), ReadyHandler)
threading.Thread(target=server.serve_forever, daemon=True).start()
health_url = f"http://127.0.0.1:{server.server_port}"


def write_client(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as script:
        script.write(
            "#!/bin/sh\n"
            'printf "%s\\n" "$*" >> "$RDC_TEST_CLIENT_CALLS"\n'
            'case "$1" in\n'
            '  --version) printf "tunnel-client v9.9.9\\n"; exit 0 ;;\n'
            '  profiles) printf \'[{"name":"existing"}]\\n\'; exit 0 ;;\n'
            "  doctor) exit 0 ;;\n"
            "  *) exit 9 ;;\n"
            "esac\n"
        )
    os.chmod(path, 0o700)


def scenario(label, managed):
    with tempfile.TemporaryDirectory(prefix="rdc-tunnel-client-") as home:
        tools = os.path.join(home, "tools")
        os.mkdir(tools)
        data_home = os.path.join(home, ".local", "share")
        managed_root = os.path.join(data_home, "rdc", "tunnel-client")
        managed_dir = os.path.join(managed_root, "versions", "9.9.9")
        managed_client = os.path.join(managed_dir, "tunnel-client")
        client_log = os.path.join(home, "tunnel-client.calls")
        if managed:
            write_client(managed_client)
            with open(
                os.path.join(managed_root, "current-version"), "w", encoding="utf-8"
            ) as pointer:
                pointer.write("9.9.9\n")
            os.chmod(os.path.join(managed_root, "current-version"), 0o600)
            expected_client = managed_client
            expected_source = "managed"
        else:
            write_client(os.path.join(tools, "tunnel-client"))
            expected_client = os.path.join(tools, "tunnel-client")
            expected_source = "path"

        calls = os.path.join(home, "systemctl.calls")
        systemctl = os.path.join(tools, "systemctl")
        with open(systemctl, "w", encoding="utf-8") as script:
            script.write(
                "#!/bin/sh\n"
                'printf "%s\\n" "$*" >> "$RDC_TEST_SYSTEMCTL_CALLS"\n'
                'case "$2" in\n'
                '  is-active) printf "inactive\\n"; exit 3 ;;\n'
                '  is-enabled) printf "disabled\\n"; exit 1 ;;\n'
                "  daemon-reload) exit 0 ;;\n"
                '  start) printf "%s\\n" "$RDC_TEST_HEALTH_URL" > "$HOME/.local/state/rdc/health-url"; exit 0 ;;\n'
                "  stop) exit 0 ;;\n"
                "  *) exit 0 ;;\n"
                "esac\n"
            )
        os.chmod(systemctl, 0o700)

        data_root = os.path.join(home, ".local/state/rdc")
        os.makedirs(data_root, mode=0o700)
        with open(os.path.join(data_root, "auth.json"), "w", encoding="utf-8") as auth:
            json.dump(
                {"version": 1, "controlPlaneApiKey": "synthetic-tunnel-key"}, auth
            )
        os.chmod(os.path.join(data_root, "auth.json"), 0o600)

        search_path = f"{tools}:{os.path.dirname(bun)}:/usr/bin:/bin"
        if not managed and not shutil.which("tunnel-client", path=search_path):
            raise AssertionError("the user-installed client is not reachable on PATH")
        if managed and shutil.which("tunnel-client", path=search_path):
            raise AssertionError("the managed scenario must not have a client on PATH")

        env = dict(
            os.environ,
            HOME=home,
            XDG_CONFIG_HOME=os.path.join(home, ".config"),
            XDG_DATA_HOME=data_home,
            PATH=search_path,
            RDC_TEST_SYSTEMCTL_CALLS=calls,
            RDC_TEST_CLIENT_CALLS=client_log,
            RDC_TEST_HEALTH_URL=health_url,
            NO_COLOR="1",
        )
        env.pop("RDC_TUNNEL_CLIENT", None)
        for key in ("CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS"):
            env.pop(key, None)

        def run(arguments, answers=(), timeout=20):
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

            def wait_for(needle, seconds=timeout):
                deadline = time.monotonic() + seconds
                while needle not in output and time.monotonic() < deadline:
                    drain(0.1)
                if needle not in output:
                    raise AssertionError(
                        f"Timed out waiting for {needle!r}; output={output[-1500:]!r}"
                    )

            try:
                for answer in answers:
                    wait_for(answer[0])
                    os.write(master, answer[1])
                process.wait(timeout=timeout)
                drain(0)
                return process.returncode, output.decode("utf-8", errors="replace")
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
                os.close(master)

        code, output = run(
            ["setup", "--profile", "existing"],
            [
                (b"Register and start the RDC user service", b"y\n"),
                (b"Start RDC with the user manager", b"y\n"),
            ],
        )
        if code != 0:
            raise AssertionError(f"{label}: setup failed: {output[-2000:]!r}")

        unit_path = os.path.join(
            home, ".config", "systemd", "user", "remote-commander.service"
        )
        with open(unit_path, encoding="utf-8") as unit:
            unit_text = unit.read()
        expected = f'Environment=RDC_TUNNEL_CLIENT="{expected_client}"'
        if expected not in unit_text:
            raise AssertionError(
                f"{label}: the unit does not record the client: {unit_text!r}"
            )
        client_lines = [
            line
            for line in unit_text.splitlines()
            if line.startswith("Environment=RDC_TUNNEL_CLIENT=")
        ]
        if len(client_lines) != 1:
            raise AssertionError(
                f"{label}: the unit records an ambiguous client: {unit_text!r}"
            )
        recorded_path = client_lines[0].split('"')[1]
        if not os.path.isabs(recorded_path) or not os.path.isfile(recorded_path):
            raise AssertionError(
                f"{label}: the unit records an unusable path: {recorded_path!r}"
            )

        with open(
            os.path.join(data_root, "installation.json"), encoding="utf-8"
        ) as receipt:
            recorded = json.load(receipt)
        if recorded.get("tunnelClient", {}).get("path") != expected_client:
            raise AssertionError(
                f"{label}: the receipt does not record the client: {recorded!r}"
            )
        if recorded.get("tunnelClient", {}).get("source") != expected_source:
            raise AssertionError(
                f"{label}: the receipt misreports the source: {recorded!r}"
            )

        with open(client_log, encoding="utf-8") as log:
            setup_calls = log.read()
        if "profiles list --json" not in setup_calls or "doctor" not in setup_calls:
            raise AssertionError(
                f"{label}: setup did not use the resolved client: {setup_calls!r}"
            )

        # A later shell or user-manager session has the same PATH and must
        # still reach the same client through the recorded receipt.
        code, output = run(["doctor"])
        if code != 0:
            raise AssertionError(
                f"{label}: doctor failed after setup: {output[-2000:]!r}"
            )
        with open(client_log, encoding="utf-8") as log:
            doctor_calls = log.read()
        if "doctor" not in doctor_calls[len(setup_calls) :]:
            raise AssertionError(
                f"{label}: doctor did not use the resolved client: {doctor_calls!r}"
            )

        code, output = run(["start"])
        if code != 0:
            raise AssertionError(
                f"{label}: start failed after setup: {output[-2000:]!r}"
            )
        with open(client_log, encoding="utf-8") as log:
            start_calls = log.read()
        if "doctor" not in start_calls[len(doctor_calls) :]:
            raise AssertionError(
                f"{label}: start did not use the resolved client: {start_calls!r}"
            )

        print(f"Tunnel client resolution passed: {label}")


scenario("RDC-managed client without a client on PATH", managed=True)
scenario("user-installed client on PATH", managed=False)

server.shutdown()
server.server_close()
