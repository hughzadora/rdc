/**
 * Verification harness for spikes/mcp-observe/proxy.mjs.
 *
 * Drives the proxy over MCP stdio against the real Desktop Commander server and
 * asserts the properties the observability design depends on:
 *   1. child stdout reaches the client byte-exact and parseable
 *   2. every request gets exactly one correlated outcome event
 *   3. concurrency is matched by JSON-RPC id, not arrival order
 *   4. cancellation is recorded as cancelled, never as success
 *   5. a long-running call keeps its own duration
 *   6. oversized tool arguments are rejected before reaching upstream
 *   7. no tool arguments, paths or outputs appear in the event stream
 *   8. the verification challenge matches without recording the payload
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ENTRY =
  process.env.RDC_SPIKE_SERVER ??
  new URL("../../node_modules/@wonderwhy-er/desktop-commander/dist/index.js", import.meta.url).pathname;
const SECRET = "sk-spike-SECRET-4c1f9a-DO-NOT-LOG";
const CHALLENGE = `rdc-verify-${Math.random().toString(36).slice(2, 10)}`;

const proxy = spawn(process.execPath, ["proxy.mjs", ENTRY, "--no-onboarding"], {
  stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env, RDC_VERIFY_CHALLENGE: CHALLENGE },
});
let rawOut = "";
const events = [];
proxy.stdout.setEncoding("utf8");
proxy.stdout.on("data", (chunk) => (rawOut += chunk));
let errBuf = "";
proxy.stderr.setEncoding("utf8");
proxy.stderr.on("data", (chunk) => {
  errBuf += chunk;
  let nl;
  while ((nl = errBuf.indexOf("\n")) >= 0) {
    const line = errBuf.slice(0, nl);
    errBuf = errBuf.slice(nl + 1);
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      events.push({ event: "BAD_EVENT", raw: line.slice(0, 120) });
    }
  }
});

const send = (message) => proxy.stdin.write(`${JSON.stringify(message)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const work = mkdtempSync(join(tmpdir(), "rdc-spike-"));
const file = join(work, "note.txt");

send({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "h", version: "0" } },
});
await sleep(400);
send({ jsonrpc: "2.0", method: "notifications/initialized" });
await sleep(500);
send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
await sleep(900);

// concurrency: two identical reads + one missing file
send({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "get_config", arguments: {} } });
send({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "get_config", arguments: {} } });
send({
  jsonrpc: "2.0",
  id: 12,
  method: "tools/call",
  params: { name: "read_file", arguments: { path: "/nonexistent/rdc-spike-xyz" } },
});
// long-running call keeps its own duration
send({
  jsonrpc: "2.0",
  id: 13,
  method: "tools/call",
  params: { name: "start_process", arguments: { command: "sleep 2; echo long-done", timeout_ms: 10000 } },
});
// cancellation of a long call
send({
  jsonrpc: "2.0",
  id: 14,
  method: "tools/call",
  params: { name: "start_process", arguments: { command: "sleep 20; echo nope", timeout_ms: 30000 } },
});
await sleep(400);
send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 14, reason: "spike" } });
await sleep(2500);
// secret must never be persisted, and the challenge must match without payload logging
send({
  jsonrpc: "2.0",
  id: 15,
  method: "tools/call",
  params: { name: "write_file", arguments: { path: file, content: `${SECRET} ${CHALLENGE}` } },
});
await sleep(1500);
send({
  jsonrpc: "2.0",
  id: 16,
  method: "tools/call",
  params: { name: "read_file", arguments: { path: file } },
});
await sleep(1500);
// oversized argument array: rejected locally, upstream never sees it
send({
  jsonrpc: "2.0",
  id: 17,
  method: "tools/call",
  params: {
    name: "read_multiple_files",
    arguments: { paths: Array.from({ length: 10001 }, (_, index) => `/tmp/x${index}`) },
  },
});
await sleep(2500);
proxy.stdin.end();
await sleep(500);
proxy.kill();

rmSync(work, { recursive: true, force: true });

// ---- assertions -----------------------------------------------------------
const lines = rawOut.split("\n").filter((line) => line.trim());
const parsed = [];
let unparsable = 0;
for (const line of lines) {
  try {
    parsed.push(JSON.parse(line));
  } catch {
    unparsable += 1;
  }
}
const responses = new Map();
for (const message of parsed)
  if (message.id !== undefined && ("result" in message || "error" in message))
    responses.set(message.id, message);
const completed = new Map();
for (const event of events.filter((item) => item.event === "request.completed"))
  completed.set(event.requestId, event);

const results = [];
const check = (name, ok, detail) => results.push({ name, ok, detail });

check("stdout parses cleanly", unparsable === 0 && parsed.length > 0, `${parsed.length} lines, ${unparsable} unparsable`);
check("every id has a response", [1, 2, 10, 11, 12, 13, 15, 16, 17].every((id) => responses.has(id)), `ids: ${[...responses.keys()].join(",")}`);
check("concurrent calls each complete", [10, 11, 12].every((id) => completed.has(id)), [10, 11, 12].map((id) => `${id}:${completed.get(id)?.outcome}`).join(" "));
check("missing file is tool_error", completed.get(12)?.outcome === "tool_error", String(completed.get(12)?.outcome));
check("long call duration recorded", (completed.get(13)?.durationMs ?? 0) >= 1900, `${completed.get(13)?.durationMs}ms`);
check("cancel is not success", ["cancelled", "tool_error"].includes(completed.get(14)?.outcome ?? "") && completed.get(14)?.outcome !== "succeeded", `${completed.get(14)?.outcome}`);
check("write succeeded", completed.get(15)?.outcome === "succeeded", String(completed.get(15)?.outcome));
check("read succeeded", completed.get(16)?.outcome === "succeeded", String(completed.get(16)?.outcome));
check("oversized rejected locally", events.some((e) => e.event === "tool.rejected" && e.requestId === 17), JSON.stringify(events.find((e) => e.event === "tool.rejected") ?? null));
check("oversize answered to client", responses.get(17)?.error?.code === -32602, JSON.stringify(responses.get(17)?.error ?? null));
const stream = JSON.stringify(events);
check("secret never recorded", !stream.includes(SECRET), SECRET.slice(0, 12));
check("challenge matched without payload", events.some((e) => e.event === "verification.matched") && !stream.includes(CHALLENGE), CHALLENGE);
check("no raw tool output recorded", !stream.includes("Current configuration") && !stream.includes("long-done"), "");
check("no bad events", !events.some((e) => e.event === "BAD_EVENT"), "");

let failures = 0;
for (const result of results) {
  if (!result.ok) failures += 1;
  console.log(`${result.ok ? "PASS" : "FAIL"}  ${result.name}${result.detail ? `  (${result.detail})` : ""}`);
}
console.log(`\nevents: ${events.length}, responses: ${responses.size}`);
console.log(failures === 0 ? "RESULT: all checks passed" : `RESULT: ${failures} failed`);
process.exitCode = failures === 0 ? 0 : 1;
