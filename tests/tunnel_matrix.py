import datetime
import http.server
import json
import os
import queue
import subprocess
import tempfile
import threading
import time
from pathlib import Path

q = queue.Queue()
responses = queue.Queue()


class ControlPlane(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, data, code=200):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        try:
            self.wfile.write(json.dumps(data).encode())
        except BrokenPipeError:
            pass

    def do_GET(self):
        if "/poll" in self.path:
            try:
                items = [q.get(timeout=0.2)]
            except queue.Empty:
                items = []
            self.reply({"commands": items})
        else:
            self.reply({"id": tid, "name": "fixture"})

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if data.get("resp_json", {}).get("method"):
            return self.reply({})
        k = data["request_id"]
        code = codes.get(k, [200]).pop(0) if codes.get(k) else 200
        print(k, code, data.get("resp_code"), len(json.dumps(data)), flush=True)
        if k != "ready" and code in [200, 404]:
            responses.put(data)
        self.reply({}, code)


tid = "tunnel_" + "0" * 32
codes = {}
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), ControlPlane)
threading.Thread(target=s.serve_forever, daemon=True).start()


def call(k, m, params, errors=(), age=0):
    codes[k] = list(errors)
    start = time.monotonic()
    q.put(
        {
            "request_id": k,
            "shard_token": "fixture",
            "command_type": "jsonrpc",
            "channel": "main",
            "created_at": (
                datetime.datetime.now(datetime.UTC) - datetime.timedelta(seconds=age)
            ).isoformat(),
            "response_timeout": "30s",
            "headers": {},
            "jsonrpc": {"jsonrpc": "2.0", "id": k, "method": m, "params": params},
        }
    )
    r = responses.get(timeout=15)
    assert r["request_id"] == k
    assert r["resp_code"] == (502 if k == "lost" else 200)
    assert not codes[k]
    print(k, round(time.monotonic() - start, 3), flush=True)
    return r.get("resp_json", {})


for v in ["0.0.21", "0.0.23"]:
    time.sleep(0.6)
    print(v, flush=True)
    with tempfile.TemporaryDirectory() as home, tempfile.TemporaryFile() as log:
        p = subprocess.Popen(
            [
                os.path.abspath(v + "/tunnel-client"),
                "run",
                "--control-plane.tunnel-id",
                tid,
                "--control-plane.base-url",
                "http://127.0.0.1:" + str(s.server_port),
                "--control-plane.api-key",
                "env:TESTKEY",
                "--mcp.command",
                "command="
                + os.path.abspath(os.environ["RDC_TEST_BINARY"])
                + " __mcp --no-onboarding,channel=main",
                "--health.listen-addr",
                "127.0.0.1:0",
            ],
            cwd=home,
            env={
                "PATH": "/usr/bin:/bin",
                "HOME": home,
                "TESTKEY": "synthetic",
                "DESKTOP_COMMANDER_DISABLE_TELEMETRY": "1",
            },
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        try:
            call(
                "init",
                "initialize",
                {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": {"name": "test", "version": "1"},
                },
            )
            q.put(
                {
                    "request_id": "ready",
                    "shard_token": "fixture",
                    "command_type": "jsonrpc",
                    "channel": "main",
                    "created_at": datetime.datetime.now(datetime.UTC).isoformat(),
                    "headers": {},
                    "jsonrpc": {
                        "jsonrpc": "2.0",
                        "method": "notifications/initialized",
                        "params": {},
                    },
                }
            )
            time.sleep(0.4)
            call("list", "tools/list", {}, [], 2)
            for code in [404, 429, 503]:
                call(str(code), "tools/list", {}, [code])
            import re

            def tool(k, name, args, errors=()):
                r = call(k, "tools/call", {"name": name, "arguments": args}, errors)
                text = r["result"]["content"][0]["text"]

                return text

            text = tool(
                "start",
                "start_process",
                {
                    "command": "echo once >> runs; echo fixture; sleep 8",
                    "timeout_ms": 300,
                },
                [503],
            )
            pid = int(re.search(r"PID (\d+)", text)[1])
            assert "fixture" in tool(
                "poll", "read_process_output", {"pid": pid, "timeout_ms": 300}
            )
            assert "termination" in tool("cancel", "force_terminate", {"pid": pid})
            assert (Path(home) / "runs").read_text() == "once\n"
            tool("timeout", "read_process_output", {"pid": pid, "timeout_ms": 250})
            assert "complete" in tool(
                "short",
                "start_process",
                {"command": "echo complete", "timeout_ms": 1000},
            )
            for size in (8, 9, 11):
                with open(home + "/data.txt", "w") as f:
                    f.write("x" * (size * 1024 * 1024))
                r = call(
                    "size" + str(size),
                    "tools/call",
                    {"name": "read_file", "arguments": {"path": home + "/data.txt"}},
                )
                if size == 8:
                    assert len(r["result"]["content"][0]["text"]) >= 8 * 1024 * 1024
                else:
                    assert r["error"]["code"] == -32000
                print("envelope", size, len(json.dumps(r)), flush=True)
            import signal

            print(
                "children",
                subprocess.check_output(
                    ["ps", "--ppid", str(p.pid), "-o", "pid,comm"]
                ).decode(),
                flush=True,
            )
            child = int(
                subprocess.check_output(
                    ["pgrep", "-P", str(p.pid), "-x", "rdc"]
                ).strip()
            )

            def interrupt(child=child, home=home):
                for _ in range(100):
                    if os.path.exists(home + "/started"):
                        os.kill(child, signal.SIGKILL)
                        return
                    time.sleep(0.02)

            threading.Thread(target=interrupt, daemon=True).start()
            call(
                "lost",
                "tools/call",
                {
                    "name": "start_process",
                    "arguments": {
                        "command": "echo once >> started; sleep 2",
                        "timeout_ms": 4000,
                    },
                },
            )
            time.sleep(1)
            assert (Path(home) / "started").read_text() == "once\n"
            call(
                "reinit",
                "initialize",
                {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": {"name": "test", "version": "1"},
                },
            )
            q.put(
                {
                    "request_id": "ready",
                    "shard_token": "fixture",
                    "command_type": "jsonrpc",
                    "channel": "main",
                    "created_at": datetime.datetime.now(datetime.UTC).isoformat(),
                    "headers": {},
                    "jsonrpc": {
                        "jsonrpc": "2.0",
                        "method": "notifications/initialized",
                        "params": {},
                    },
                }
            )
            time.sleep(0.4)
            assert "tools" in call("late", "tools/list", {}, [], 35)["result"]
        finally:
            p.terminate()
            p.wait(timeout=10)
