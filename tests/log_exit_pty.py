"""Closing a followed journal's terminal must stop RDC and journalctl."""

import os
import pty
import select
import signal
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RDC = ROOT / "dist" / "rdc"


def main() -> int:
    """Run one PTY follow, close it, and verify both processes are gone."""
    directory = Path(os.environ.get("RDC_TEST_TMP", "/tmp")) / "rdc-log-exit"
    directory.mkdir(parents=True, exist_ok=True)
    fixture = directory / "journalctl"
    pid_file = directory / "reader.pid"
    fixture.write_text(
        "#!/usr/bin/env bun\n"
        f'require("node:fs").writeFileSync({str(pid_file)!r}, String(process.pid));\n'
        'if (!process.argv.includes("--follow")) process.exit(4);\n'
        'setInterval(() => process.stdout.write("{}\\n"), 100);\n'
    )
    fixture.chmod(0o700)
    env = dict(os.environ, PATH=f"{directory}:{os.environ['PATH']}", TERM="xterm-256color")
    master, slave = pty.openpty()
    child = subprocess.Popen(
        [str(RDC), "logs", "--follow", "-n", "0"],
        env=env,
        stdin=slave,
        stdout=slave,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    os.close(slave)
    deadline = time.monotonic() + 5
    while not pid_file.exists() and time.monotonic() < deadline:
        readable, _, _ = select.select([master], [], [], 0.05)
        if readable:
            try:
                os.read(master, 65536)
            except OSError:
                break
    if not pid_file.exists():
        child.kill()
        child.wait()
        os.close(master)
        raise AssertionError("rdc logs --follow did not start journalctl")
    reader = int(pid_file.read_text())
    time.sleep(0.3)
    os.close(master)
    os.kill(child.pid, signal.SIGHUP)
    try:
        code = child.wait(timeout=5)
    except subprocess.TimeoutExpired:
        os.killpg(os.getpgid(child.pid), signal.SIGKILL)
        child.wait()
        raise AssertionError("rdc logs --follow kept running after its terminal closed") from None
    try:
        os.kill(reader, 0)
    except ProcessLookupError:
        return code
    os.kill(reader, signal.SIGKILL)
    raise AssertionError(f"journalctl {reader} survived the terminal close")


if __name__ == "__main__":
    status = main()
    if status != 130:
        raise AssertionError(f"expected exit 130, got {status}")
    print("log follow closes with its terminal and reaps journalctl")
    sys.exit(0)
