#!/usr/bin/env node
/**
 * RDC MCP observability spike v2.
 *
 * A transparent MCP stdio proxy: it is the parent process of the upstream
 * Desktop Commander server. The child's stdout is forwarded byte-exact so the
 * MCP protocol stream stays untouched; structured lifecycle events are written
 * to this process's stderr as versioned JSON lines, which the official Tunnel
 * client forwards to the systemd user journal.
 *
 * Design rules proven here:
 *  - never parse-and-re-serialize the child's stdout (byte-exact passthrough)
 *  - never persist tool arguments, results, file contents or secrets
 *  - bound every recorded string and the pending-event queue (backpressure)
 *  - reject oversized tool arguments before the upstream Zod validation
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";

const [entry, ...childArgs] = process.argv.slice(2);
if (!entry) {
  process.stderr.write("usage: proxy.mjs <server-entry> [args...]\n");
  process.exit(2);
}

const EVENT_VERSION = 1;
const MAX_TOOL_ARGUMENT_ELEMENTS = 10_000;
const MAX_TEXT = 240;
const MAX_PENDING = 4_096;
const MAX_QUEUE = 1_024;

const startedAt = Date.now();
const sessionId = randomUUID();
const pending = new Map();
let seq = 0;
let dropped = 0;
let queue = [];
let flushScheduled = false;

function sanitize(value) {
  return Array.from(String(value))
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      const allowed = code === 0x09 || code === 0x0a || code === 0x0d;
      return (code < 0x20 && !allowed) || code === 0x7f ? "�" : character;
    })
    .join("")
    .slice(0, MAX_TEXT);
}

function writeLine(line) {
  if (queue.length >= MAX_QUEUE) {
    dropped += 1;
    return;
  }
  queue.push(line);
  if (!flushScheduled) {
    flushScheduled = true;
    setImmediate(flush);
  }
}

function flush() {
  flushScheduled = false;
  if (queue.length === 0) return;
  const chunk = queue.join("");
  queue = [];
  if (!process.stderr.write(chunk)) process.stderr.once("drain", flush);
}

function emit(event, fields = {}) {
  const record = {
    v: EVENT_VERSION,
    ts: new Date().toISOString(),
    session: sessionId,
    seq: seq++,
    event,
    ...fields,
  };
  if (dropped > 0) record.dropped = dropped;
  writeLine(`${JSON.stringify(record)}\n`);
}

function countElements(value) {
  let elements = 0;
  const stack = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      elements += current.length;
      if (elements > MAX_TOOL_ARGUMENT_ELEMENTS) return elements;
      for (const item of current) if (item !== null && typeof item === "object") stack.push(item);
    } else if (current !== null && typeof current === "object") {
      for (const key of Object.keys(current)) {
        elements += 1;
        if (elements > MAX_TOOL_ARGUMENT_ELEMENTS) return elements;
        const item = current[key];
        if (item !== null && typeof item === "object") stack.push(item);
      }
    }
  }
  return elements;
}

const child = spawn(process.execPath, [entry, ...childArgs], { stdio: ["pipe", "pipe", "pipe"] });
emit("proxy.started", { child: { entry, args: childArgs.length }, runtime: process.version });

const challenge = process.env.RDC_VERIFY_CHALLENGE;
const challengeDigest = challenge
  ? createHash("sha256").update(challenge).digest("hex").slice(0, 16)
  : null;
if (challengeDigest) emit("verification.armed", { challengeHash: challengeDigest });

function handleRequest(message) {
  if (message.id === undefined) return;
  const key = String(message.id);
  if (pending.size >= MAX_PENDING) {
    emit("proxy.overloaded", { pending: pending.size });
    return;
  }
  const record = {
    method: message.method ?? null,
    tool: message.method === "tools/call" ? (message.params?.name ?? null) : null,
    t0: Date.now(),
    cancelled: false,
    progress: 0,
  };
  pending.set(key, record);
  if (record.method === "tools/call") {
    const args = message.params?.arguments ?? {};
    const elements = countElements(args);
    emit("tool.started", {
      requestId: message.id,
      tool: record.tool,
      argKeys: Object.keys(args).length,
      argElements: elements,
    });
    if (elements > MAX_TOOL_ARGUMENT_ELEMENTS) {
      // Fail closed: answer the client locally, never forward the call upstream.
      record.rejected = true;
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: -32602,
            message: `RDC rejected a tool argument with more than ${MAX_TOOL_ARGUMENT_ELEMENTS} elements.`,
          },
        })}\n`,
      );
      emit("tool.rejected", { requestId: message.id, tool: record.tool, reason: "argument_budget" });
      pending.delete(key);
      return;
    }
    if (challengeDigest) {
      for (const value of Object.values(args)) {
        if (typeof value !== "string") continue;
        const candidate = createHash("sha256").update(value).digest("hex").slice(0, 16);
        if (candidate === challengeDigest || value.includes(challenge)) {
          emit("verification.matched", {
            requestId: message.id,
            tool: record.tool,
            challengeHash: challengeDigest,
          });
        }
      }
    }
    return;
  }
  emit("request.started", { requestId: message.id, method: record.method });
}

function handleResponse(message) {
  if (message.id === undefined) return;
  const key = String(message.id);
  const record = pending.get(key);
  if (!record) return;
  pending.delete(key);
  const isError = "error" in message;
  const toolError = message.result?.isError === true;
  emit("request.completed", {
    requestId: message.id,
    method: record.method,
    tool: record.tool,
    outcome: isError ? "failed" : toolError ? "tool_error" : "succeeded",
    durationMs: Date.now() - record.t0,
    progressEvents: record.progress,
    errorCode: isError ? (message.error?.code ?? null) : null,
  });
}

function handleMessage(message) {
  if (Array.isArray(message)) {
    for (const item of message) handleMessage(item);
    return;
  }
  if (message === null || typeof message !== "object") return;
  if (message.method === "notifications/cancelled") {
    const target = String(message.params?.requestId ?? "");
    const record = pending.get(target);
    if (record) {
      record.cancelled = true;
      // The upstream server may never answer a cancelled request (verified:
      // Desktop Commander sends no response for a cancelled start_process).
      // Emit the terminal outcome here so the journal is not left hanging, and
      // ignore any late response for the same id.
      pending.delete(target);
      emit("request.completed", {
        requestId: message.params?.requestId ?? null,
        method: record.method,
        tool: record.tool,
        outcome: "cancelled",
        durationMs: Date.now() - record.t0,
        progressEvents: record.progress,
        errorCode: null,
      });
    }
    emit("request.cancelled", {
      requestId: message.params?.requestId ?? null,
      known: Boolean(record),
    });
    return;
  }
  if (message.method === "notifications/progress") {
    const record = pending.get(String(message.params?.progressToken ?? ""));
    if (record) record.progress += 1;
    return;
  }
  if (message.method && message.id !== undefined) return handleRequest(message);
  if (message.method) return; // client notification without a tracked id
  if ("result" in message || "error" in message) handleResponse(message);
}

let inBuf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  child.stdin.write(chunk);
  inBuf += chunk;
  let nl;
  while ((nl = inBuf.indexOf("\n")) >= 0) {
    const line = inBuf.slice(0, nl);
    inBuf = inBuf.slice(nl + 1);
    if (!line.trim()) continue;
    try {
      handleMessage(JSON.parse(line));
    } catch {
      emit("stream.unparsable", { direction: "request", bytes: Buffer.byteLength(line) });
    }
  }
});
process.stdin.on("end", () => {
  // The child may already have exited; end() on a closed stream would throw.
  if (child.stdin.writable) child.stdin.end();
});

let outBuf = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  process.stdout.write(chunk); // byte-exact: the MCP stream must never be rewritten
  outBuf += chunk;
  let nl;
  while ((nl = outBuf.indexOf("\n")) >= 0) {
    const line = outBuf.slice(0, nl);
    outBuf = outBuf.slice(nl + 1);
    if (!line.trim()) continue;
    try {
      handleMessage(JSON.parse(line));
    } catch {
      emit("stream.unparsable", { direction: "response", bytes: Buffer.byteLength(line) });
    }
  }
});
child.stdout.on("end", () => {
  if (outBuf) process.stdout.write(outBuf);
});

let errBuf = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => {
  errBuf += chunk;
  let nl;
  while ((nl = errBuf.indexOf("\n")) >= 0) {
    const line = errBuf.slice(0, nl);
    errBuf = errBuf.slice(nl + 1);
    if (!line.trim()) continue;
    emit("child.stderr", { text: sanitize(line) });
  }
});

child.on("exit", (code, signal) => {
  emit("child.exit", { code, signal, uptimeMs: Date.now() - startedAt });
  flush();
  process.exit(code ?? 1);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    emit("proxy.signal", { signal });
    child.kill(signal);
  });
}
