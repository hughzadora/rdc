import fcntl
import json
import os
import pty
import select
import struct
import subprocess
import sys
import tempfile
import termios
import time
from pathlib import Path

cwd = sys.argv[1]
# The release workflow bumps package.json before running this suite, so the
# expected CLI version comes from the manifest rather than a literal.
with open(os.path.join(cwd, "package.json"), encoding="utf-8") as manifest:
    cli_version = json.load(manifest)["version"]
with tempfile.TemporaryDirectory(prefix="rdc-workspace-pty-") as home:
    pid_file = os.path.join(home, "child.pid")
    fixture = os.path.join(home, "slow-tunnel")
    with open(fixture, "w", encoding="utf-8") as output:
        output.write(f"#!/bin/sh\nsleep 30 &\necho $! > '{pid_file}'\nwait\n")
    os.chmod(fixture, 0o700)
    journal_pid_file = os.path.join(home, "journal.pid")
    journal_args_file = os.path.join(home, "journal.args")
    journal = os.path.join(home, "journalctl")
    with open(journal, "w", encoding="utf-8") as output:
        output.write(f"#!{sys.executable}\n")
        output.write("import os, sys, time\n")
        output.write(f"with open({journal_pid_file!r}, 'w') as file: file.write(str(os.getpid()))\n")
        output.write(f"with open({journal_args_file!r}, 'w') as file: file.write(' '.join(sys.argv[1:]))\n")
        entry = json.dumps({
            "__REALTIME_TIMESTAMP": "1797091665000000",
            "MESSAGE_ID": "39f53479d3a045ac8e11786248231fbf",
        })
        output.write(f"print({entry!r}, flush=True)\n")
        output.write("if '--follow' in sys.argv: time.sleep(30)\n")
    os.chmod(journal, 0o700)
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    env = dict(
        os.environ,
        HOME=home,
        XDG_CONFIG_HOME=os.path.join(home, ".config"),
        RDC_TUNNEL_CLIENT=fixture,
        NO_COLOR="1",
        PATH=home + os.pathsep + os.environ["PATH"],
    )
    for key in ("CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS"):
        env.pop(key, None)
    process = subprocess.Popen(
        sys.argv[2:] or ["bun", "dist/bin/rdc.js"],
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

    def wait_for(needle, timeout=5, start=0):
        deadline = time.monotonic() + timeout
        while output.find(needle, start) < 0 and time.monotonic() < deadline:
            drain(0.1)
        if output.find(needle, start) < 0:
            raise AssertionError(f"Timed out waiting for {needle!r}; output={output[-1000:]!r}")

    def send(value):
        os.write(master, value)
        time.sleep(0.12)
        drain(0)

    def type_text(value):
        for character in value:
            send(character.encode())

    try:
        wait_for(b"Type / to discover commands")
        send(b"/")
        wait_for(b"Tab")
        send(b"\x1b[A")
        wait_for(b"/autostart status")
        send(b"\t")
        wait_for("› /autostart status ".encode())
        send(b"\x1b")
        send(b"/auth login synthetic-paste")
        if b"synthetic-paste" in output:
            raise AssertionError("workspace echoed a positional key")
        send(b"\x1b")
        suggestions_start = len(output)
        type_text("/st")
        wait_for(b"/start")
        suggestions = output[suggestions_start:]
        if not all(command in suggestions for command in (b"/start", b"/stop", b"/status")):
            raise AssertionError(f"/st suggestions did not show all matching commands: {suggestions!r}")
        send(b"\x1b[B")
        send(b"\r")
        wait_for(b"Running /start")
        wait_for(b"/start failed: RDC is not set up")

        unknown_start = len(output)
        type_text("/not-a-command")
        send(b"\r")
        wait_for(b"Unknown command: /not-a-command")
        unknown_output = output[unknown_start:]
        if b"Running /help" in unknown_output or b"Running /start" in unknown_output:
            raise AssertionError(f"Unknown input ran an unintended command: {unknown_output[-1000:]!r}")

        type_text("/doctor")
        send(b"\r")
        wait_for(b"Running /doctor")
        deadline = time.monotonic() + 2
        while not os.path.exists(pid_file) and time.monotonic() < deadline:
            time.sleep(0.02)
        if not os.path.exists(pid_file):
            raise AssertionError("fake Tunnel did not start its child process")
        child_pid = int(Path(pid_file).read_text(encoding="utf-8").strip())
        send(b"\x1b")
        wait_for(b"/doctor cancelled. The detached service was not stopped.")

        status_start = len(output)
        type_text("/status")
        send(b"\r")
        wait_for(f"CLI version: {cli_version}".encode())
        wait_for(b"Service version: unknown")
        wait_for(b"/status finished with exit status 1")
        if b"Service: not-installed" not in output[status_start:]:
            raise AssertionError("/status result body was not visible in the TUI")

        type_text("/log --no-follow --lines 20")
        send(b"\r")
        wait_for(b"RDC service started")
        wait_for(b"/log finished with exit status 0")
        wait_for("RDC 服务日志".encode())
        with open(journal_args_file, encoding="utf-8") as args_source:
            no_follow_args = args_source.read()
        if "--lines=20" not in no_follow_args or "--follow" in no_follow_args:
            raise AssertionError(f"TUI did not pass /log options: {no_follow_args!r}")

        type_text("/log --no-follow --lines invalid")
        invalid_start = len(output)
        send(b"\r")
        wait_for(b"Log line count must be an integer", start=invalid_start)

        type_text("/log --lines 20")
        follow_start = len(output)
        send(b"\r")
        wait_for(b"RDC service started", start=follow_start)
        with open(journal_args_file, encoding="utf-8") as args_source:
            if "--follow" not in args_source.read().split():
                raise AssertionError("TUI did not enable journal follow")
        with open(journal_pid_file, encoding="utf-8") as pid_source:
            journal_pid = int(pid_source.read())
        send(b"\x1b")
        wait_for(b"/log cancelled. The detached service was not stopped.")
        if os.path.exists(f"/proc/{journal_pid}"):
            raise AssertionError(f"cancelled journal reader is still present: pid={journal_pid}")

        help_start = len(output)
        type_text("/help")
        send(b"\r")
        wait_for(b"/help finished with exit status 0")
        wait_for(b"Show service and readiness", start=help_start)

        # A cancelled credential prompt must not write a credential and must
        # leave the workspace input usable.
        type_text("/auth login")
        send(b"\r")
        wait_for(b"Tunnel runtime API key: ")
        send(b"\x03")
        wait_for(b"/auth login cancelled")
        if os.path.exists(os.path.join(home, ".mcp-cli", "auth.json")):
            raise AssertionError("a cancelled workspace credential prompt wrote a credential")
        recover_start = len(output)
        type_text("/help")
        send(b"\r")
        wait_for(b"Show service and readiness", start=recover_start)

        type_text("/exit")
        send(b"\r")
        process.wait(timeout=5)
        if process.returncode != 0:
            raise AssertionError(f"/exit returned {process.returncode}")
        stat_path = f"/proc/{child_pid}/stat"
        if os.path.exists(stat_path):
            state = Path(stat_path).read_text(encoding="utf-8").split()[2]
            if state != "Z":
                raise AssertionError(f"cancelled child is still running: pid={child_pid} state={state}")
        print("PTY suggestions, keyboard selection, unknown input, Esc cancellation/reset, help, log streaming and cancellation, /exit passed")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(master)
