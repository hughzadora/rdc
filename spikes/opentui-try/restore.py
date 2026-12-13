#!/usr/bin/env python3
"""Terminal restoration probe for OpenTUI.

Runs a real OpenTUI app under a PTY, terminates it in four different ways, and
reports which terminal modes the app entered and whether it emitted the matching
reset sequences before dying. A mode that is entered but never reset leaves the
operator's shell in that state, which is what "terminal restoration on crash"
means in practice.

Usage: python3 restore.py [bun|node]
"""
import fcntl
import os
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import termios
import time

RUNTIME = sys.argv[1] if len(sys.argv) > 1 else "bun"
HERE = os.path.dirname(os.path.abspath(__file__))

# mode -> (argv suffix, action after first frame)
MODES = {
    "normal-exit": ("exit", None),
    "sigterm": ("hold", signal.SIGTERM),
    "sigint": ("hold", signal.SIGINT),
    "uncaught-exception": ("throw", None),
    "uncaught-handled": ("throw-handled", None),
    "sigkill": ("hold", signal.SIGKILL),
}

# Terminal modes an interactive TUI may switch on. Each entry is
# (label, enter sequence, reset sequence).
MODES_TO_TRACK = [
    ("alternate screen", b"\x1b[?1049h", b"\x1b[?1049l"),
    ("cursor hidden", b"\x1b[?25l", b"\x1b[?25h"),
    ("mouse button", b"\x1b[?1000h", b"\x1b[?1000l"),
    ("mouse drag", b"\x1b[?1002h", b"\x1b[?1002l"),
    ("mouse any-motion", b"\x1b[?1003h", b"\x1b[?1003l"),
    ("mouse sgr", b"\x1b[?1006h", b"\x1b[?1006l"),
    ("bracketed paste", b"\x1b[?2004h", b"\x1b[?2004l"),
    ("kitty keyboard", b"\x1b[>1u", b"\x1b[<u"),
]


def run_mode(mode):
    action, sig = MODES[mode]
    cmd = [RUNTIME, "restore_app.tsx", action] if RUNTIME == "bun" else [
        RUNTIME,
        "restore_app.node.mjs",
        action,
    ]
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))
    env = {
        **os.environ,
        "TERM": "xterm-256color",
        "COLORTERM": "truecolor",
        # Keep the probe deterministic: no inherited mouse or alt-screen state.
        "NO_COLOR": "",
    }
    proc = subprocess.Popen(cmd, cwd=HERE, stdin=slave, stdout=slave, stderr=slave, env=env,
                            close_fds=True)
    os.close(slave)

    buf = b""
    first_frame = False
    deadline = time.time() + 20
    sent = False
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
            if not first_frame and b"RDC restore probe" in chunk:
                first_frame = True
        if first_frame and not sent:
            # Give the renderer a moment to finish presenting, then act.
            time.sleep(0.4)
            if sig is not None:
                proc.send_signal(sig)
            sent = True
        if proc.poll() is not None and not r:
            # Drain whatever is still buffered in the master side.
            try:
                while True:
                    chunk = os.read(master, 65536)
                    if not chunk:
                        break
                    buf += chunk
            except OSError:
                pass
            break

    # If the process is still alive (e.g. SIGKILL was never delivered), stop it.
    if proc.poll() is None:
        proc.kill()
        proc.wait(timeout=5)
    os.close(master)
    return buf, first_frame, proc.returncode


def report(mode, buf, first_frame, code):
    print(f"\n=== {mode}  (runtime={RUNTIME}, rendered={first_frame}, exit={code})")
    leaks = []
    for label, enter, reset in MODES_TO_TRACK:
        entered = enter in buf
        reset_seen = reset in buf
        if not entered:
            continue
        state = "reset" if reset_seen else "LEFT ON"
        if not reset_seen:
            leaks.append(label)
        print(f"  {label:20s} entered  -> {state}")
    if not leaks:
        print("  no mode left enabled")
    return leaks


def main():
    print(f"OpenTUI terminal restoration probe — runtime {RUNTIME}")
    print(f"cwd {HERE}")
    results = {}
    for mode in MODES:
        buf, rendered, code = run_mode(mode)
        results[mode] = report(mode, buf, rendered, code)
    print("\n=== summary")
    for mode, leaks in results.items():
        verdict = "clean" if not leaks else "LEAK: " + ", ".join(leaks)
        print(f"  {mode:20s} {verdict}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
