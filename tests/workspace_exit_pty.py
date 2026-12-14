"""The interactive workspace must exit when its terminal closes.

The workspace owns stdin in raw mode and waits for a key that can never arrive
once the terminal is gone. Closing the window is how a user ends it, so the
process has to exit 0 instead of idling forever.
"""

import fcntl
import os
import pty
import select
import struct
import subprocess
import sys
import tempfile
import termios
import time

cli = sys.argv[1:] or ["dist/rdc"]

with tempfile.TemporaryDirectory(prefix="rdc-workspace-exit-") as home:
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    env = dict(
        os.environ,
        HOME=home,
        XDG_CONFIG_HOME=os.path.join(home, ".config"),
        TERM="xterm-256color",
    )
    for key in ("CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "NO_COLOR"):
        env.pop(key, None)
    child = subprocess.Popen(
        cli,
        env=env,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        start_new_session=True,
    )
    os.close(slave)
    # Wait for the prompt before closing, so the workspace is fully started.
    output = bytearray()
    deadline = time.monotonic() + 10
    while b"/status" not in output and time.monotonic() < deadline:
        ready, _, _ = select.select([master], [], [], 0.05)
        if ready:
            try:
                output.extend(os.read(master, 65536))
            except OSError:
                break
    if b"/status" not in output:
        child.kill()
        child.wait()
        raise AssertionError(f"the workspace did not start; output={bytes(output[-500:])!r}")
    os.close(master)
    try:
        code = child.wait(timeout=10)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()
        raise AssertionError("the workspace did not exit after its terminal closed")
    if code != 0:
        raise AssertionError(f"the workspace exited {code} after its terminal closed")

print("Workspace exits after its terminal closes")
