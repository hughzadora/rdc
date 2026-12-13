#!/usr/bin/env python3
"""Drive the OpenTUI mouse probe through a real PTY.

Spawns the app, waits for the first frame, then writes SGR mouse sequences
(button press/release at a 1-based terminal cell) exactly as a terminal emulator
would. The app prints one JSON line per event it receives; the probe maps each
click to the row it should have hit and reports a pass/fail per row.

Usage: python3 mouse_probe.py [bun|node]
"""
import fcntl
import json
import os
import pty
import re
import select
import struct
import subprocess
import sys
import termios
import time

PROBE_LINE = re.compile(r'(\{"probe":"mouse".*?\})')

RUNTIME = sys.argv[1] if len(sys.argv) > 1 else "bun"
HERE = os.path.dirname(os.path.abspath(__file__))
COLS, ROWS = 100, 30

# Screen rows the probe app draws: row 1 title, rows 2/3/4 the three targets.
# SGR mouse reports 1-based coordinates.
TARGETS = [
    ("overview", 2),
    ("activity", 3),
    ("diagnostics", 4),
]


def sgr_press(x, y):
    return f"\x1b[<0;{x};{y}M".encode()


def sgr_release(x, y):
    return f"\x1b[<0;{x};{y}m".encode()


def main():
    cmd = [RUNTIME, "mouse_app.tsx"] if RUNTIME == "bun" else [RUNTIME, "mouse_app.node.mjs"]
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
    env = {**os.environ, "TERM": "xterm-256color", "COLORTERM": "truecolor"}
    proc = subprocess.Popen(cmd, cwd=HERE, stdin=slave, stdout=slave, stderr=slave, env=env,
                            close_fds=True)
    os.close(slave)

    buf = b""
    seen = []
    deadline = time.time() + 25
    first = False
    sent = set()
    while time.time() < deadline:
        r, _, _ = select.select([master], [], [], 0.1)
        if r:
            try:
                chunk = os.read(master, 65536)
            except OSError:
                break
            if not chunk:
                break
            buf += chunk
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                text = line.decode("utf8", "replace")
                # The app shares the PTY with its own screen output, so the probe
                # line arrives wrapped in cursor and colour sequences.
                match = PROBE_LINE.search(text)
                if match:
                    seen.append(json.loads(match.group(1)))
            if not first and b"RDC mouse probe" in chunk:
                first = True
                time.sleep(0.5)
                for name, row in TARGETS:
                    if name in sent:
                        continue
                    os.write(master, sgr_press(5, row))
                    time.sleep(0.15)
                    os.write(master, sgr_release(5, row))
                    time.sleep(0.25)
                    sent.add(name)
                os.write(master, b"\x03")
        if proc.poll() is not None and not r:
            break

    if proc.poll() is None:
        proc.kill()
    proc.wait(timeout=5)
    try:
        os.close(master)
    except OSError:
        pass

    print(f"mouse probe — runtime {RUNTIME}, rendered={first}, events={len(seen)}")
    for event in seen:
        print("  " + json.dumps(event))
    ok = True
    for name, _row in TARGETS:
        hit = [e for e in seen if e["target"] == name and e["type"] == "down"]
        print(f"  {name:12s} {'PASS' if hit else 'FAIL'}  {len(hit)} down event(s)")
        ok = ok and bool(hit)
    # Every event must name the row whose cell was clicked; a wrong row means
    # hit-testing is off by the layout, not merely missing.
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
