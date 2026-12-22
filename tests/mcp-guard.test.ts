import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MAX_TOOL_ARGUMENT_ELEMENTS, withinToolArgumentBudget } from "../src/tunnel/guard.js";

const guard =
  process.env.RDC_TEST_GUARD ?? join(import.meta.dir, "..", "dist", "bin", "mcp-guard.js");
const binary = process.env.RDC_TEST_BINARY ?? join(import.meta.dir, "..", "dist", "rdc");

type JsonRpcId = string | number;

type Message = {
  id?: JsonRpcId;
  result?: { isError?: boolean; tools?: { name: string }[]; content?: { text?: string }[] };
  error?: { message?: string };
};

function startServer(
  home: string,
  mode: "script" | "compiled" | "direct",
): {
  request: (
    method: string,
    params: unknown,
    timeoutMs?: number,
    requestId?: JsonRpcId,
  ) => Promise<Message>;
  raw: (message: unknown) => void;
  notify: (method: string) => void;
  stderr: () => string;
  stop: () => Promise<void>;
} {
  const directEntrypoint = join(
    import.meta.dir,
    "..",
    "node_modules/@wonderwhy-er/desktop-commander/dist/index.js",
  );
  const executable = mode === "compiled" ? binary : process.execPath;
  const args =
    mode === "compiled"
      ? ["__mcp"]
      : mode === "direct"
        ? [directEntrypoint, "--no-onboarding"]
        : [guard, "--no-onboarding"];
  const child = spawn(executable, args, {
    cwd: home,
    env: {
      HOME: home,
      RDC_HOME: join(home, ".local/state/rdc"),
      PATH: "/usr/bin:/bin",
      DESKTOP_COMMANDER_DISABLE_TELEMETRY: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  const pending = new Map<JsonRpcId, (message: Message) => void>();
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
    request: (method, params, timeoutMs = 15_000, requestId) =>
      new Promise((resolve) => {
        const id = requestId ?? nextId++;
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
    raw: send,
    stderr: () => stderr,
    stop: async () => {
      child.kill(mode === "compiled" ? "SIGINT" : "SIGTERM");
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

  for (const mode of ["script", "compiled"] as const)
    test(
      `consumer-smoke:${mode} rejects oversized arguments before Zod validation and completes the MCP lifecycle`,
      { timeout: 30_000 },
      async () => {
        const home = mkdtempSync(join(tmpdir(), "rdc-mcp-guard-"));
        const file = join(home, "sample.txt");
        writeFileSync(file, "alpha\nbeta\ngamma\n");
        const mcp = startServer(home, mode);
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
          await mcp.request("tools/call", {
            name: "read_file",
            arguments: { path: join(home, "project", ".env", "private-value") },
          });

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
          expect(
            events
              .filter((event) => event.tool === "rdc_test_unknown_tool")
              .every((event) => event.target === undefined),
          ).toBe(true);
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

  test(
    "guarded child restart accepts a fresh initialize and serves tools again",
    { timeout: 30_000 },
    async () => {
      const home = mkdtempSync(join(tmpdir(), "rdc-mcp-restart-"));
      const initialize = async (server: ReturnType<typeof startServer>) => {
        const response = await server.request("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "rdc-restart-fixture", version: "0.0.0" },
        });
        expect(response.error).toBeUndefined();
        server.notify("notifications/initialized");
        expect((await server.request("tools/list", {})).result?.tools).toHaveLength(25);
      };
      let server = startServer(home, "script");
      try {
        await initialize(server);
        await server.stop();
        server = startServer(home, "script");
        await initialize(server);
      } finally {
        await server.stop();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test(
    "direct Desktop Commander stdio and RDC-guarded stdio preserve the same read-only MCP contract",
    { timeout: 30_000 },
    async () => {
      const directHome = mkdtempSync(join(tmpdir(), "rdc-mcp-direct-"));
      const guardedHome = mkdtempSync(join(tmpdir(), "rdc-mcp-differential-"));
      const directFile = join(directHome, "sample.txt");
      const guardedFile = join(guardedHome, "sample.txt");
      writeFileSync(directFile, "identical fixture payload\\n");
      writeFileSync(guardedFile, "identical fixture payload\\n");
      const direct = startServer(directHome, "direct");
      const guarded = startServer(guardedHome, "script");
      try {
        const initializeParams = {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "rdc-differential", version: "0.0.0" },
        };
        const directStarted = performance.now();
        const directInitialize = await direct.request("initialize", initializeParams);
        const directInitializeMs = Math.round(performance.now() - directStarted);
        const guardedStarted = performance.now();
        const guardedInitialize = await guarded.request("initialize", initializeParams);
        const guardedInitializeMs = Math.round(performance.now() - guardedStarted);
        expect(directInitialize.error).toBeUndefined();
        expect(guardedInitialize.error).toBeUndefined();
        expect(guardedInitialize.result).toEqual(directInitialize.result);
        direct.notify("notifications/initialized");
        guarded.notify("notifications/initialized");

        const directListStarted = performance.now();
        const directList = await direct.request("tools/list", {});
        const directListMs = Math.round(performance.now() - directListStarted);
        const guardedListStarted = performance.now();
        const guardedList = await guarded.request("tools/list", {});
        const guardedListMs = Math.round(performance.now() - guardedListStarted);
        const directTools = directList.result?.tools?.map(({ name }) => name).sort();
        const guardedTools = guardedList.result?.tools?.map(({ name }) => name).sort();
        expect(guardedTools).toEqual(directTools);
        expect(directTools).toHaveLength(25);

        const directCallStarted = performance.now();
        const [directRead, directReadStringId] = await Promise.all([
          direct.request(
            "tools/call",
            {
              name: "read_file",
              arguments: { path: directFile },
            },
            15_000,
            101,
          ),
          direct.request(
            "tools/call",
            {
              name: "read_file",
              arguments: { path: directFile },
            },
            15_000,
            "101",
          ),
        ]);
        const directCallMs = Math.round(performance.now() - directCallStarted);
        const guardedCallStarted = performance.now();
        const [guardedRead, guardedReadStringId] = await Promise.all([
          guarded.request(
            "tools/call",
            {
              name: "read_file",
              arguments: { path: guardedFile },
            },
            15_000,
            101,
          ),
          guarded.request(
            "tools/call",
            {
              name: "read_file",
              arguments: { path: guardedFile },
            },
            15_000,
            "101",
          ),
        ]);
        const guardedCallMs = Math.round(performance.now() - guardedCallStarted);
        expect(guardedRead.result).toEqual(directRead.result);
        expect(guardedReadStringId.result).toEqual(directReadStringId.result);
        expect(JSON.stringify(directRead.result)).toContain("identical fixture payload");
        process.stderr.write(
          `MCP differential timings: initialize direct=${directInitializeMs}ms guarded=${guardedInitializeMs}ms; tools/list direct=${directListMs}ms guarded=${guardedListMs}ms; read_file direct=${directCallMs}ms guarded=${guardedCallMs}ms.\n`,
        );
      } finally {
        await Promise.all([direct.stop(), guarded.stop()]);
        rmSync(directHome, { recursive: true, force: true });
        rmSync(guardedHome, { recursive: true, force: true });
      }
    },
  );
});
