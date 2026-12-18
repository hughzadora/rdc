import json
import os
import pty
import select
import subprocess
import sys
import tempfile
import time
from pathlib import Path

cwd = sys.argv[1]
with tempfile.TemporaryDirectory(prefix="rdc-setup-rollback-") as home:
    tools = os.path.join(home, "tools")
    os.mkdir(tools)
    tunnel = os.path.join(tools, "tunnel-client")
    with open(tunnel, "w", encoding="utf-8") as script:
        script.write("""#!/bin/sh
case "$1" in
  --version|doctor) exit 0 ;;
  profiles)
    [ "$2" = list ] && [ "$3" = --json ] || exit 9
    if [ "$RDC_TEST_NEW_PROFILE" = 1 ]; then printf '[]\\n'
    else printf '[{"name":"existing"}]\\n'; fi ;;
  init)
    [ "$RDC_TEST_NEW_PROFILE" = 1 ] || exit 9
    [ "$2" = --sample ] && [ "$4" = --profile ] || exit 9
    printf 'fixture: initialized\\n' > "$TUNNEL_CLIENT_PROFILE_DIR/$5.yaml" ;;
  *) exit 9 ;;
esac
""")
    os.chmod(tunnel, 0o700)
    calls = os.path.join(home, "systemctl.calls")
    systemctl = os.path.join(tools, "systemctl")
    with open(systemctl, "w", encoding="utf-8") as script:
        script.write(
            '#!/bin/sh\nif [ "$RDC_TEST_SYSTEMCTL_UNAVAILABLE" = "1" ]; then exit 127; fi\nprintf "%s\\n" "$*" >> "$RDC_TEST_SYSTEMCTL_CALLS"\n'
            'case "$2" in\n'
            '  is-active) if [ "$RDC_TEST_MODE" = "reloadfail" ] || [ "$RDC_TEST_MODE" = "recover" ]; then printf "active\\n"; exit 0; fi; printf "inactive\\n"; exit 3 ;;\n'
            '  is-enabled) printf "disabled\\n"; exit 1 ;;\n'
            '  daemon-reload) if [ "$RDC_TEST_MODE" = "reloadfail" ]; then touch "$HOME/reload-entered"; exit 1; fi; exit 0 ;;\n'
            '  restart) if [ "$RDC_TEST_MODE" = "recover" ]; then printf "%s\\n" "$RDC_TEST_RECOVERY_URL" > "$HOME/.local/state/rdc/health-url"; exit 1; fi; exit 1 ;;\n'
            '  start) if [ "$RDC_TEST_MODE" = "cancel" ]; then if [ ! -e "$HOME/cancel-entered" ]; then touch "$HOME/cancel-entered"; sleep 30; exit 0; fi; printf "%s\\n" "$RDC_TEST_RECOVERY_URL" > "$HOME/.local/state/rdc/health-url"; exit 0; fi; if [ "$RDC_TEST_MODE" = "timeout" ]; then touch "$HOME/start-entered"; trap \'exit 0\' TERM; sleep 20; exit 0; fi; if [ "$RDC_TEST_MODE" = "compfail" ]; then exit 1; fi; if [ "$RDC_TEST_MODE" = "stale" ]; then printf "%s\\n" "$RDC_TEST_STALE_URL" > "$HOME/.local/state/rdc/health-url"; exit 0; fi; if [ "$RDC_TEST_MODE" = "recover" ]; then printf "%s\\n" "$RDC_TEST_RECOVERY_URL" > "$HOME/.local/state/rdc/health-url"; exit 0; fi; if [ -e "$HOME/.local/state/rdc/health-url" ]; then echo stale-health-visible >> "$RDC_TEST_SYSTEMCTL_CALLS"; fi; exit 1 ;;\n'
            '  stop) if [ "$RDC_TEST_MODE" = "compfail" ]; then exit 1; fi; exit 0 ;;\n'
            '  *) exit 0 ;;\nesac\n'
        )
    os.chmod(systemctl, 0o700)
    data_root = os.path.join(home, ".local/state/rdc")
    os.makedirs(data_root, mode=0o700)
    with open(os.path.join(data_root, "auth.json"), "w", encoding="utf-8") as auth:
        json.dump({"version": 1, "controlPlaneApiKey": "synthetic-setup-key"}, auth)
    os.chmod(os.path.join(data_root, "auth.json"), 0o600)
    auth_before_setup = Path(os.path.join(data_root, "auth.json")).read_bytes()
    health_path = os.path.join(data_root, "health-url")
    with open(health_path, "w", encoding="utf-8") as health:
        health.write("http://127.0.0.1:9\n")
    master, slave = pty.openpty()
    env = dict(
        os.environ,
        HOME=home,
        XDG_CONFIG_HOME=os.path.join(home, ".config"),
        RDC_TUNNEL_CLIENT=tunnel,
        RDC_TEST_SYSTEMCTL_CALLS=calls,
        RDC_TEST_MODE="compfail",
        PATH=f"{tools}:{os.environ.get('PATH', '')}",
        NO_COLOR="1",
    )
    for key in ("CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS"):
        env.pop(key, None)
    process = subprocess.Popen(
        ["bun", "dist/bin/rdc.js", "setup"],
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

    def wait_for(needle, timeout=5):
        deadline = time.monotonic() + timeout
        while needle not in output and time.monotonic() < deadline:
            drain(0.1)
        if needle not in output:
            raise AssertionError(f"Timed out waiting for {needle!r}; output={output[-1500:]!r}")

    try:
        wait_for(b"Register and start the RDC user service")
        os.write(master, b"y\n")
        wait_for(b"Start RDC with the user manager")
        os.write(master, b"y\n")
        process.wait(timeout=10)
        drain(0)
        if process.returncode == 0:
            raise AssertionError("setup unexpectedly succeeded despite the injected start failure")
        auth_path = os.path.join(home, ".local/state/rdc", "auth.json")
        if not os.path.isfile(auth_path):
            raise AssertionError("setup rollback removed the saved auth file")
        if Path(auth_path).read_bytes() != auth_before_setup:
            raise AssertionError("setup rollback changed the saved auth bytes")
        auth_text = Path(auth_path).read_text(encoding="utf-8")
        if "synthetic-setup-key" not in auth_text:
            raise AssertionError("setup rollback did not preserve the runtime key")
        service_path = os.path.join(home, ".config", "systemd", "user", "remote-commander.service")
        receipt_path = os.path.join(home, ".local/state/rdc", "installation.json")
        if os.path.exists(service_path) or os.path.exists(receipt_path):
            raise AssertionError("setup rollback left a new service file or receipt")
        lines = Path(calls).read_text(encoding="utf-8").splitlines()
        if lines.count("--user daemon-reload") < 2:
            raise AssertionError(f"rollback did not attempt a second daemon reload: {lines!r}")
        if "--user stop remote-commander.service" not in lines:
            raise AssertionError(f"rollback did not try to stop the attempted service: {lines!r}")
        if lines.count("--user daemon-reload") < 2:
            raise AssertionError(f"later compensation did not run after stop failed: {lines!r}")
        if "rollback was incomplete" not in output.decode("utf-8", errors="replace"):
            raise AssertionError("setup did not report the injected compensation failure")
        if "stale-health-visible" in lines:
            raise AssertionError("setup allowed the previous service health URL to remain during startup")
        if Path(health_path).read_text(encoding="utf-8") != "http://127.0.0.1:9\n":
            raise AssertionError("setup rollback did not restore the previous health URL")
        if "synthetic-setup-key" in output.decode("utf-8", errors="replace"):
            raise AssertionError("setup printed the synthetic runtime key")
        print("Setup start failure, continued compensation, service/receipt restore and auth preservation passed")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(master)

    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    class OldReadyHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200 if self.path == "/readyz" else 404)
            self.end_headers()
            self.wfile.write(b"old instance" if self.path == "/readyz" else b"")
        def log_message(self, *_args):
            pass

    old_server = HTTPServer(("127.0.0.1", 0), OldReadyHandler)
    threading.Thread(target=old_server.serve_forever, daemon=True).start()
    replacement_server = HTTPServer(("127.0.0.1", 0), OldReadyHandler)
    threading.Thread(target=replacement_server.serve_forever, daemon=True).start()
    old_url = f"http://127.0.0.1:{old_server.server_port}"
    replacement_url = f"http://127.0.0.1:{replacement_server.server_port}"
    with open(health_path, "w", encoding="utf-8") as health:
        health.write(old_url + "\n")
    with open(calls, "w", encoding="utf-8") as stream:
        stream.write("")
    stale_env = dict(env, RDC_TEST_MODE="stale", RDC_TEST_STALE_URL=old_url)
    master, slave = pty.openpty()
    process = subprocess.Popen(
        ["bun", "dist/bin/rdc.js", "setup"], cwd=cwd, env=stale_env,
        stdin=slave, stdout=slave, stderr=slave, close_fds=True,
    )
    os.close(slave)
    output = bytearray()
    try:
        wait_for(b"Register and start the RDC user service")
        os.write(master, b"y\n")
        wait_for(b"Start RDC with the user manager")
        os.write(master, b"n\n")
        process.wait(timeout=15)
        drain(0)
        if process.returncode == 0:
            raise AssertionError("setup accepted a stale live /readyz endpoint")
        if os.path.exists(os.path.join(data_root, "installation.json")):
            raise AssertionError("setup wrote a receipt from the stale readiness endpoint")
        if Path(health_path).read_text(encoding="utf-8") != old_url + "\n":
            raise AssertionError("setup did not restore the previous live health URL")
        print("Setup rejected a stale live /readyz endpoint and restored its health URL")
    finally:
        if process.poll() is None:
            process.kill(); process.wait()
        os.close(master)
        old_server.shutdown(); old_server.server_close()

    recover_calls = os.path.join(home, "recover-systemctl.calls")
    recovery_url = f"http://127.0.0.1:{replacement_server.server_port}"
    recover_env = dict(
        env,
        RDC_TEST_MODE="recover",
        RDC_TEST_SYSTEMCTL_CALLS=recover_calls,
        RDC_TEST_RECOVERY_URL=recovery_url,
    )
    service_path = os.path.join(home, ".config", "systemd", "user", "remote-commander.service")
    os.makedirs(os.path.dirname(service_path), exist_ok=True)
    with open(service_path, "w", encoding="utf-8") as service:
        service.write("Description=RDC Managed Service\n")
    with open(os.path.join(data_root, "installation.json"), "w", encoding="utf-8") as receipt:
        json.dump({"product": "rdc", "version": "0.3.0", "profile": "existing"}, receipt)
    with open(health_path, "w", encoding="utf-8") as health:
        health.write(old_url + "\n")
    master, slave = pty.openpty()
    process = subprocess.Popen(
        ["bun", "dist/bin/rdc.js", "setup"], cwd=cwd, env=recover_env,
        stdin=slave, stdout=slave, stderr=slave, close_fds=True,
    )
    os.close(slave)
    output = bytearray()
    try:
        wait_for(b"Register and start the RDC user service")
        os.write(master, b"y\n")
        wait_for(b"Start RDC with the user manager")
        os.write(master, b"n\n")
        process.wait(timeout=12)
        if process.returncode == 0:
            raise AssertionError("setup unexpectedly succeeded after injected restart failure")
        if Path(health_path).read_text(encoding="utf-8") != recovery_url + "\n":
            raise AssertionError("rollback overwrote the restored service's newly published health URL")
        print("Rollback preserved the restored service's newly published health URL")
    finally:
        if process.poll() is None:
            process.kill(); process.wait()
        os.close(master)
        replacement_server.shutdown(); replacement_server.server_close()

    reload_calls = os.path.join(home, "reload-systemctl.calls")
    reload_env = dict(env, RDC_TEST_MODE="reloadfail", RDC_TEST_SYSTEMCTL_CALLS=reload_calls)
    with open(health_path, "w", encoding="utf-8") as health:
        health.write("http://127.0.0.1:9\n")
    master, slave = pty.openpty()
    process = subprocess.Popen(
        ["bun", "dist/bin/rdc.js", "setup"], cwd=cwd, env=reload_env,
        stdin=slave, stdout=slave, stderr=slave, close_fds=True,
    )
    os.close(slave)
    output = bytearray()
    try:
        wait_for(b"Register and start the RDC user service")
        os.write(master, b"y\n")
        wait_for(b"Start RDC with the user manager")
        os.write(master, b"n\n")
        process.wait(timeout=10)
        if process.returncode == 0:
            raise AssertionError("setup unexpectedly succeeded after the first reload failed")
        if Path(health_path).read_text(encoding="utf-8") != "http://127.0.0.1:9\n":
            raise AssertionError("first reload failure removed the prior health URL")
        if "--user start remote-commander.service" in Path(reload_calls).read_text(encoding="utf-8"):
            raise AssertionError("setup invoked service action after the initial reload failed")
        print("First reload failure preserved the prior health URL")
    finally:
        if process.poll() is None:
            process.kill(); process.wait()
        os.close(master)

    timeout_calls = os.path.join(home, "timeout-systemctl.calls")
    timeout_env = dict(env, RDC_TEST_MODE="timeout", RDC_TEST_SYSTEMCTL_CALLS=timeout_calls)
    master, slave = pty.openpty()
    process = subprocess.Popen(
        ["bun", "dist/bin/rdc.js", "setup"], cwd=cwd, env=timeout_env,
        stdin=slave, stdout=slave, stderr=slave, close_fds=True,
    )
    os.close(slave)
    output = bytearray()
    try:
        wait_for(b"Register and start the RDC user service")
        os.write(master, b"y\n")
        wait_for(b"Start RDC with the user manager")
        os.write(master, b"n\n")
        marker = os.path.join(home, "start-entered")
        deadline = time.monotonic() + 5
        while not os.path.exists(marker) and time.monotonic() < deadline:
            drain(0.1)
        if not os.path.exists(marker):
            raise AssertionError("setup did not enter the timed manager command")
        process.wait(timeout=20)
        drain(0)
        if process.returncode == 0:
            raise AssertionError("setup unexpectedly succeeded after manager timeout")
        lines = Path(timeout_calls).read_text(encoding="utf-8").splitlines()
        if "--user stop remote-commander.service" not in lines:
            raise AssertionError(f"timeout did not trigger service compensation: {lines!r}")
        if lines.count("--user daemon-reload") < 2:
            raise AssertionError(f"timeout did not continue later compensation: {lines!r}")
        print("Timed manager start triggered compensation and later rollback steps")
    finally:
        if process.poll() is None:
            process.kill(); process.wait()
        os.close(master)

    cancel_calls = os.path.join(home, "cancel-systemctl.calls")
    service_before_cancel = Path(service_path).read_bytes()
    receipt_path = os.path.join(data_root, "installation.json")
    receipt_before_cancel = Path(receipt_path).read_bytes()
    cancel_env = dict(
        env,
        RDC_TEST_MODE="cancel",
        RDC_TEST_SYSTEMCTL_CALLS=cancel_calls,
        RDC_TEST_RECOVERY_URL=recovery_url,
    )
    master, slave = pty.openpty()
    process = subprocess.Popen(
        ["bun", "dist/bin/rdc.js", "setup"], cwd=cwd, env=cancel_env,
        stdin=slave, stdout=slave, stderr=slave, close_fds=True,
    )
    os.close(slave)
    output = bytearray()
    try:
        wait_for(b"Register and start the RDC user service")
        os.write(master, b"y\n")
        wait_for(b"Start RDC with the user manager")
        os.write(master, b"n\n")
        marker = os.path.join(home, "cancel-entered")
        deadline = time.monotonic() + 5
        while not os.path.exists(marker) and time.monotonic() < deadline:
            drain(0.1)
        if not os.path.exists(marker):
            raise AssertionError("setup did not enter the cancellable manager command")
        process.send_signal(__import__("signal").SIGINT)
        process.wait(timeout=10)
        drain(0)
        if process.returncode == 0:
            raise AssertionError("cancelled setup reported success")
        lines = Path(cancel_calls).read_text(encoding="utf-8").splitlines()
        if "--user stop remote-commander.service" not in lines:
            raise AssertionError(f"Ctrl-C did not stop the attempted service: {lines!r}")
        if lines.count("--user daemon-reload") < 2:
            raise AssertionError(f"Ctrl-C did not restore the manager definition: {lines!r}")
        if Path(service_path).read_bytes() != service_before_cancel:
            raise AssertionError(f"Ctrl-C rollback did not restore the prior service definition: {lines!r}")
        if Path(receipt_path).read_bytes() != receipt_before_cancel:
            raise AssertionError("Ctrl-C rollback did not restore the prior installation receipt")
        if Path(health_path).read_text(encoding="utf-8") != "http://127.0.0.1:9\n":
            raise AssertionError("Ctrl-C rollback did not restore the previous health URL")
        print("Ctrl-C during setup triggered service compensation and restored prior state")
    finally:
        if process.poll() is None:
            process.kill(); process.wait()
        os.close(master)

    with open(os.path.join(data_root, "installation.json"), "w", encoding="utf-8") as receipt:
        json.dump({"product": "rdc", "version": "0.3.0", "profile": "existing"}, receipt)
    os.chmod(os.path.join(data_root, "installation.json"), 0o600)
    auth_before = Path(os.path.join(data_root, "auth.json")).read_bytes()
    master, slave = pty.openpty()
    logout_env = dict(env, RDC_TEST_SYSTEMCTL_UNAVAILABLE="1")
    process = subprocess.Popen(
        ["bun", "dist/bin/rdc.js", "auth", "logout"],
        cwd=cwd,
        env=logout_env,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        close_fds=True,
    )
    os.close(slave)
    output = bytearray()
    try:
        wait_for(b"Stop RDC and remove the saved runtime API key")
        os.write(master, b"y\n")
        wait_for(b"runtime API key was preserved")
        process.wait(timeout=5)
        if process.returncode == 0:
            raise AssertionError("logout unexpectedly succeeded while systemd was unavailable")
        if Path(os.path.join(data_root, "auth.json")).read_bytes() != auth_before:
            raise AssertionError("logout changed auth while service state was unknown")
        print("Logout preserves credentials when the service manager is unavailable")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(master)

    for outcome in ("decline", "unavailable", "edited", "replaced"):
        with tempfile.TemporaryDirectory(prefix="profile-case-", dir=home) as profile_home:
            config = os.path.join(profile_home, ".config")
            profiles = os.path.join(config, "tunnel-client")
            os.makedirs(profiles)
            profile = os.path.join(profiles, "new-profile.yaml")
            unrelated = os.path.join(profiles, "unrelated.yaml")
            with open(unrelated, "wb") as stream:
                stream.write(b"fixture: unrelated\n")
            data = os.path.join(profile_home, ".local/state/rdc")
            os.makedirs(data, mode=0o700)
            auth = os.path.join(data, "auth.json")
            with open(auth, "wb") as stream:
                stream.write(auth_before_setup)
            os.chmod(auth, 0o600)
            manager_calls = os.path.join(profile_home, "systemctl.calls")
            profile_env = dict(
                env,
                HOME=profile_home,
                XDG_CONFIG_HOME=config,
                TUNNEL_CLIENT_PROFILE_DIR=profiles,
                RDC_TEST_NEW_PROFILE="1",
                RDC_TEST_SYSTEMCTL_UNAVAILABLE="1" if outcome in ("unavailable", "edited", "replaced") else "0",
                RDC_TEST_SYSTEMCTL_CALLS=manager_calls,
            )
            master, slave = pty.openpty()
            process = subprocess.Popen(
                ["bun", "dist/bin/rdc.js", "setup", "--profile=new-profile"],
                cwd=cwd, env=profile_env, stdin=slave, stdout=slave, stderr=slave,
                close_fds=True,
            )
            os.close(slave)
            output = bytearray()
            try:
                wait_for(b"Existing OpenAI Tunnel ID: ")
                os.write(master, b"tunnel_fixture\r")
                wait_for(b"Register and start the RDC user service")
                with open(profile, "rb") as stream:
                    initialized = stream.read()
                if initialized != b"fixture: initialized\n":
                    raise AssertionError(f"{outcome}: profile was not initialized")
                if outcome == "edited":
                    with open(profile, "wb") as stream:
                        stream.write(b"fixture: user edits\n")
                elif outcome == "replaced":
                    with open(profile + ".replacement", "wb") as stream:
                        stream.write(initialized)
                    os.replace(profile + ".replacement", profile)
                if outcome == "decline":
                    os.write(master, b"n\n")
                    if process.wait(timeout=5) != 0:
                        raise AssertionError("declining registration did not exit successfully")
                else:
                    os.write(master, b"y\n")
                    wait_for(b"Start RDC with the user manager")
                    os.write(master, b"n\n")
                    wait_for(b"Could not determine the current service state")
                    if process.wait(timeout=5) == 0:
                        raise AssertionError(f"{outcome}: manager preflight unexpectedly succeeded")
                if outcome in ("edited", "replaced"):
                    expected = b"fixture: user edits\n" if outcome == "edited" else initialized
                    with open(profile, "rb") as stream:
                        if stream.read() != expected:
                            raise AssertionError(f"{outcome}: setup changed the user's profile")
                elif os.path.exists(profile):
                    raise AssertionError(f"{outcome}: setup left its unchanged profile behind")
                with open(unrelated, "rb") as stream:
                    if stream.read() != b"fixture: unrelated\n":
                        raise AssertionError(f"{outcome}: setup changed an unrelated profile")
                with open(auth, "rb") as stream:
                    if stream.read() != auth_before_setup:
                        raise AssertionError(f"{outcome}: setup changed auth bytes")
                if os.path.exists(os.path.join(data, "installation.json")) or os.path.exists(os.path.join(config, "systemd")):
                    raise AssertionError(f"{outcome}: setup changed installation state before registration")
                print(f"Setup profile cleanup passed: {outcome}")
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
                os.close(master)
