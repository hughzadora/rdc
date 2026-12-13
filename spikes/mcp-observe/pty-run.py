#!/usr/bin/env python3
"""Run a command under a real PTY and capture its output bytes + a text render."""
import os, pty, select, subprocess, sys, time, fcntl, termios, struct

cols, rows = int(sys.argv[1]), int(sys.argv[2])
cmd = sys.argv[3:]
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
env = {**os.environ, "TERM": "xterm-256color", "COLORTERM": "truecolor"}
p = subprocess.Popen(cmd, stdin=slave, stdout=slave, stderr=slave, env=env, close_fds=True)
os.close(slave)
buf = b""
deadline = time.time() + 12
while time.time() < deadline:
    r, _, _ = select.select([master], [], [], 0.2)
    if r:
        try:
            data = os.read(master, 65536)
        except OSError:
            break
        if not data:
            break
        buf += data
    elif p.poll() is not None:
        break
try:
    p.terminate()
except Exception:
    pass
sys.stdout.buffer.write(buf)
