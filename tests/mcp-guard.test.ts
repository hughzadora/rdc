import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MAX_TOOL_ARGUMENT_ELEMENTS, withinToolArgumentBudget } from "../src/tunnel/guard.js";

const guard =
  process.env.RDC_TEST_GUARD ?? join(import.meta.dir, "..", "dist", "bin", "mcp-guard.js");
const binary = process.env.RDC_TEST_BINARY ?? join(import.meta.dir, "..", "dist", "rdc");

type Message = {
  id?: number;
  result?: { isError?: boolean; tools?: { name: string }[]; content?: { text?: string }[] };
  error?: { message?: string };
};

function startServer(
  home: string,
  compiled: boolean,
): {
  request: (method: string, params: unknown, timeoutMs?: number) => Promise<Message>;
  notify: (method: string) => void;
  stderr: () => string;
  stop: () => Promise<void>;
} {
  const child = spawn(
    compiled ? binary : process.execPath,
    [compiled ? "__mcp" : guard, "--no-onboarding"],
    {
      cwd: home,
      env: {
        HOME: home,
        RDC_HOME: join(home, ".local/state/rdc"),
        PATH: "/usr/bin:/bin",
        DESKTOP_COMMANDER_DISABLE_TELEMETRY: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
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
      if (message.id === undefined) {
        if (/Loading .+ failed:/.test(line)) stderr += line;
        continue;
      }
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
    stop: async () => {
      child.kill(compiled ? "SIGINT" : "SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(timer);
      expect(child.signalCode).not.toBe("SIGKILL");
    },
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

  for (const compiled of [false, true])
    test(
      `${compiled ? "standalone" : "script"} rejects an oversized argument before Zod validation and keeps serving`,
      { timeout: 30_000 },
      async () => {
        const home = mkdtempSync(join(tmpdir(), "rdc-mcp-guard-"));
        const file = join(home, "sample.txt");
        writeFileSync(file, "alpha\nbeta\ngamma\n");
        const mcp = startServer(home, compiled);
        try {
          const initialized = await mcp.request("initialize", {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "rdc-guard-test", version: "0.0.0" },
          });
          expect(initialized.error).toBeUndefined();
          mcp.notify("notifications/initialized");

          const list = await mcp.request("tools/list", {});
          expect(list.result?.tools).toHaveLength(25);
          const read = await mcp.request("tools/call", {
            name: "read_file",
            arguments: { path: file },
          });
          expect(JSON.stringify(read.result)).toContain("alpha");
          const rejected = await mcp.request("tools/call", {
            name: "read_multiple_files",
            arguments: { paths: Array(MAX_TOOL_ARGUMENT_ELEMENTS + 1).fill(1) },
          });
          expect(rejected.result?.isError).toBe(true);
          expect(rejected.result?.content?.[0]?.text).toContain("RDC rejected");

          const unknownTool = await mcp.request("tools/call", {
            name: "rdc_test_unknown_tool",
            arguments: { path: join(home, "project", ".env", "private-value") },
          });
          expect(unknownTool.result?.isError).toBe(true);

          const edited = await mcp.request("tools/call", {
            name: "edit_block",
            arguments: { file_path: file, old_string: "beta", new_string: "BETA" },
          });
          expect(edited.error).toBeUndefined();
          expect(edited.result?.isError).toBeFalsy();
          expect(readFileSync(file, "utf8")).toBe("alpha\nBETA\ngamma\n");
          await Bun.sleep(500);
          expect(mcp.stderr()).not.toContain("Loading ");
          const activityDirectory = join(home, ".local/state/rdc", "activity");
          const log = readdirSync(activityDirectory).find((name) => name.startsWith("activity-"));
          const events = (await Bun.file(join(activityDirectory, log!)).text())
            .trim()
            .split("\n")
            .map(
              (line) =>
                JSON.parse(line) as {
                  seq: number;
                  outcome: string;
                  tool?: string;
                  target?: string;
                },
            );
          expect(
            events.some(
              (event) => event.tool === "edit_block" && event.outcome === "local_succeeded",
            ),
          ).toBe(true);
          expect(
            events.some(
              (event) => event.tool === "rdc_test_unknown_tool" && event.outcome === "local_failed",
            ),
          ).toBe(true);
          expect(
            events.some(
              (event) => event.tool === "read_multiple_files" && event.outcome === "local_failed",
            ),
          ).toBe(true);
          expect(JSON.stringify(events)).toContain("~/sample.txt");
          expect(JSON.stringify(events)).toContain("~/project/[redacted]");
          expect(JSON.stringify(events)).not.toContain(".env");
          expect(JSON.stringify(events)).toContain("~/project/");
          expect(JSON.stringify(events)).not.toContain("private-value");
          expect(JSON.stringify(events)).not.toContain(home);
          expect(
            events.every((event, index) => index === 0 || events[index - 1]!.seq < event.seq),
          ).toBe(true);
          expect(JSON.stringify(events)).not.toContain("BETA");

          // stderr carries one metadata-only summary line per completed call;
          // paths, arguments and response bodies stay out of the journal stream.
          const stderr = mcp.stderr();
          expect(stderr).toContain("rdc-mcp: tool=edit_block ok elapsed=");
          expect(stderr).toContain("rdc-mcp: tool=rdc_test_unknown_tool failed elapsed=");
          expect(stderr).toContain("rdc-mcp: tool=read_multiple_files failed elapsed=");
          expect(stderr).not.toContain(file);
          expect(stderr).not.toContain("BETA");
          expect(stderr).not.toContain("old_string");
          for (const line of stderr.split("\n")) {
            if (!line.startsWith("rdc-mcp:")) continue;
            expect(line).toMatch(/^rdc-mcp: tool=[A-Za-z0-9_-]{1,64} (ok|failed) elapsed=\d+ms$/);
          }
        } finally {
          await mcp.stop();
          rmSync(home, { recursive: true, force: true });
        }
      },
    );
});
