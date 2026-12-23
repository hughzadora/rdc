"""在私有 HOME 中验证生产入口，日志完全由测试提供。"""

import errno
import fcntl
import json
import os
import pty
import re
import select
import struct
import subprocess
import sys
import tempfile
import termios
import time
from pathlib import Path

cli = sys.argv[1:] or ["dist/rdc"]


def capture(home, args, color):
    env = {
        "HOME": home,
        "PATH": home + os.pathsep + os.environ["PATH"],
        "TZ": "UTC",
        "TERM": "xterm-256color",
    }
    if color:
        env["FORCE_COLOR"] = "1"
    elif color is False:
        env["NO_COLOR"] = "1"
    master, slave = pty.openpty()
    try:
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 96, 0, 0))
        with subprocess.Popen(
            [*cli, *args], env=env, stdin=slave, stdout=slave, stderr=slave
        ) as child:
            os.close(slave)
            data = bytearray()
            deadline = time.monotonic() + 10
            while True:
                if not select.select(
                    [master], [], [], max(0, deadline - time.monotonic())
                )[0]:
                    child.kill()
                    raise AssertionError(f"terminal command timed out: {args}")
                try:
                    chunk = os.read(master, 8192)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    break
                if not chunk:
                    break
                data.extend(chunk)
            if child.wait(timeout=5) != (1 if args[0] == "status" else 0):
                raise AssertionError(f"unexpected exit code for {args}")
    finally:
        os.close(master)
    text = data.decode().replace("\r\n", "\n")
    if "synthetic-hidden" in text:
        raise AssertionError("journal credential was visible")
    if color and "--json" not in args and args != ["--help"] and "\x1b[" not in text:
        raise AssertionError(f"missing terminal styling for {args}")
    if args[0] == "logs":
        if color is None and "--json" not in args and "--no-color" not in args:
            for code in (36, 32, 31, 33):
                assert f"\x1b[{code}m" in text, repr(text)
        else:
            assert "\x1b[" not in text
    return re.sub(r"\x1b\[[0-9;]*m", "", text)


with tempfile.TemporaryDirectory(prefix="rdc-terminal-") as home:
    journal = Path(home) / "journalctl"
    with journal.open("w", encoding="utf-8") as script:
        script.write(f"#!{sys.executable}\n")
        for i, message in enumerate(
            [
                "rdc-mcp: tool=read_file ok elapsed=42ms",
                "rdc-mcp: tool=start_search failed elapsed=120ms",
                json.dumps(
                    {
                        "level": "warn",
                        "msg": "retry\nnext",
                        "cmd_request_id": "abc",
                        "token": "synthetic-hidden",
                    }
                ),
                "ordinary token=synthetic-hidden",
            ]
        ):
            row = json.dumps(
                {
                    "__REALTIME_TIMESTAMP": str(1797091665000000 + i * 1000000),
                    "MESSAGE": message,
                }
            )
            script.write(f"print({row!r})\n")
    journal.chmod(0o700)
    for args, expected in [
        (
            ["--help"],
            [
                "Usage: rdc",
                "--verbose",
                "logs",
                "enable",
                "disable",
            ],
        ),
        (["status"], ["Service", "not-installed", "rdc setup", "External Plugin"]),
        (["logs", "--json"], []),
        (["status", "--json"], ["not-installed"]),
    ]:
        for color in (True, False):
            text = capture(home, args, color)
            if os.getenv("RDC_SHOW_FIXTURE") and color:
                print(text)
            if not all(item in text for item in expected):
                raise AssertionError(f"missing content in {args}: {text!r}")
    directory = Path(home) / ".local/state/rdc/activity"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    fixture = directory / "activity-2026-12-22.jsonl"
    with fixture.open("w") as stream:
        for seq, (phase, outcome) in enumerate(
            [
                ("received", "received"),
                ("completed", "local_succeeded"),
                ("completed", "local_failed"),
                ("delivery", "delivery_unknown"),
            ],
            1,
        ):
            print(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "timestamp": "2026-12-22T01:00:00.000Z",
                        "source": "mcp",
                        "generation": "fixture",
                        "seq": seq,
                        "phase": phase,
                        "outcome": outcome,
                        "tool": "write_file",
                        "target": "~/target",
                        "deliveryEvidence": "none",
                    }
                ),
                file=stream,
            )
    fixture.chmod(0o600)
    args = ["logs", "-n", "4"]
    plain = capture(home, args, False)
    assert "write_file" in plain
    assert capture(home, args, None) == plain
    assert capture(home, [*args, "--no-color"], None) == plain
    assert len(capture(home, [*args, "--json"], True).splitlines()) == 4
    assert (
        subprocess.check_output(
            [*cli, *args],
            env={
                "HOME": home,
                "PATH": os.environ["PATH"],
                "TZ": "UTC",
                "FORCE_COLOR": "1",
            },
            text=True,
        )
        == plain
    )
print("Terminal help, local status, journal redaction, color modes and JSON passed")
