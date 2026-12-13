import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_TOOL_ARGUMENT_ELEMENTS, withinToolArgumentBudget } from "../src/tunnel/guard.js";

const guard = join(import.meta.dir, "..", "dist", "bin", "mcp-guard.js");
const server = fileURLToPath(import.meta.resolve("@wonderwhy-er/desktop-commander/dist/index.js"));

type Message = {
  id?: number;
  result?: { isError?: boolean; content?: { text?: string }[] };
  error?: { message?: string };
};

function startServer(): {
  request: (method: string, params: unknown, timeoutMs?: number) => Promise<Message>;
  notify: (method: string) => void;
  stderr: () => string;
  stop: () => void;
} {
  const child = spawn(process.execPath, [guard, server, "--no-onboarding"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  const pending = new Map<number, (message: Message) => void>();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const message = JSON.parse(line) as Message;
      if (message.id === undefined) continue;
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
  return {
    request: (method, params, timeoutMs = 15_000) =>
      new Promise((resolve) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ id, error: { message: "timed out" } });
        }, timeoutMs);
        pending.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
        send({ jsonrpc: "2.0", id, method, params });
      }),
    notify: (method) => send({ jsonrpc: "2.0", method }),
    stderr: () => stderr,
    stop: () => child.kill("SIGTERM"),
  };
}

describe("MCP tool-argument guard", () => {
  test("bounds total array elements and object keys", () => {
    expect(withinToolArgumentBudget({ paths: Array(10).fill("x") })).toBe(true);
    expect(withinToolArgumentBudget({ content: "x".repeat(1_000_000) })).toBe(true);
    expect(
      withinToolArgumentBudget({ paths: Array(MAX_TOOL_ARGUMENT_ELEMENTS + 1).fill("x") }),
    ).toBe(false);
    expect(
      withinToolArgumentBudget({
        groups: Array.from({ length: 11 }, () => Array(1_000).fill("x")),
      }),
    ).toBe(false);
  });

  test(
    "rejects an oversized argument before Zod validation and keeps serving",
    { timeout: 30_000 },
    async () => {
      const home = mkdtempSync(join(tmpdir(), "rdc-mcp-guard-"));
      const file = join(home, "sample.txt");
      writeFileSync(file, "alpha\nbeta\ngamma\n");
      const mcp = startServer();
      try {
        const initialized = await mcp.request("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "rdc-guard-test", version: "0.0.0" },
        });
        expect(initialized.error).toBeUndefined();
        mcp.notify("notifications/initialized");

        const rejected = await mcp.request("tools/call", {
          name: "read_multiple_files",
          arguments: { paths: Array(MAX_TOOL_ARGUMENT_ELEMENTS + 1).fill(1) },
        });
        expect(rejected.result?.isError).toBe(true);
        expect(rejected.result?.content?.[0]?.text).toContain("RDC rejected");

        const edited = await mcp.request("tools/call", {
          name: "edit_block",
          arguments: { file_path: file, old_string: "beta", new_string: "BETA" },
        });
        expect(edited.error).toBeUndefined();
        expect(edited.result?.isError).toBeFalsy();
        expect(readFileSync(file, "utf8")).toBe("alpha\nBETA\ngamma\n");
      } finally {
        mcp.stop();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});
