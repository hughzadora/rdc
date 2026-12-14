"""The demo must exit when its terminal closes instead of spinning.

Clack's prompts never settle after stdin ends: raw mode cannot be restored, so
`close()` never runs and the process keeps the CPU busy forever. The renderer
races each prompt against stdin's end, and this test holds it to that.

Three cases, each closing the terminal at a different point in the demo: before
the first prompt, while the confirmation prompt is open, and after it. A fourth
closes it before the demo has started, which is what a slow machine looks like
when the window is already gone by the time the renderer exists.
"""

import fcntl
import os
import pty
import select
import struct
import subprocess
import sys
import termios
import time

cli = sys.argv[1:] or ["dist/rdc"]


def group_is_alive(pgid: int) -> bool:
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def run(close_after: float) -> None:
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    env = dict(os.environ, TERM="xterm-256color")
    for key in ("CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "NO_COLOR"):
        env.pop(key, None)
    child = subprocess.Popen(
        [*cli, "--demo"],
        env=env,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        start_new_session=True,
    )
    os.close(slave)
    deadline = time.monotonic() + close_after
    while time.monotonic() < deadline:
        ready, _, _ = select.select([master], [], [], 0.05)
        if ready:
            try:
                os.read(master, 65536)
            except OSError:
                break
    # Closing the last terminal handle is what a closed window looks like.
    os.close(master)
    try:
        code = child.wait(timeout=10)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()
        raise AssertionError(f"demo did not exit {close_after}s after its terminal closed")
    if code != 0:
        raise AssertionError(f"demo exited {code} after its terminal closed")
    deadline = time.monotonic() + 2
    while group_is_alive(child.pid) and time.monotonic() < deadline:
        time.sleep(0.05)
    if group_is_alive(child.pid):
        os.killpg(child.pid, 9)
        raise AssertionError("a demo process outlived its terminal")


for delay in (0.0, 0.2, 1.0, 2.6):
    run(delay)
print("Demo exits after its terminal closes, with no leftover process")
