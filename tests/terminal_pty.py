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
    if not color:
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
    if "--json" in args:
        json.loads(text)
    elif color and "\x1b[" not in text:
        raise AssertionError(f"missing terminal styling for {args}")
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
                "状态与诊断",
                "rdc <command> --help",
                "--verbose",
                "--demo",
                "autostart status",
            ],
        ),
        (["status"], ["服务状态", "not-installed", "rdc setup", "外部 Plugin"]),
        (
            ["log", "--no-follow"],
            [
                "RDC 服务日志",
                "读取文件 (read_file)",
                "搜索文件 (start_search)",
                "42ms",
                "失败  120ms",
                "WARN",
                "retry",
                "next",
                "abc",
                "[REDACTED]",
            ],
        ),
        (["status", "--json"], ["not-installed"]),
    ]:
        for color in (True, False):
            text = capture(home, args, color)
            if os.getenv("RDC_SHOW_FIXTURE") and color:
                print(text)
            if not all(item in text for item in expected):
                raise AssertionError(f"missing content in {args}: {text!r}")
            if args[0] == "log" and "12-12 16:07:45" not in text:
                raise AssertionError(f"journal date prefix missing: {text!r}")
print("Terminal help, local status, journal redaction, color modes and JSON passed")
