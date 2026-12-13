import { createServer } from "node:http";
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";

const cli = join(import.meta.dir, "..", "dist", "bin", "rdc.js");

describe("CLI contract", () => {
  test("exposes every shared command and help exits successfully", () => {
    const result = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    for (const name of [
      "setup",
      "status",
      "doctor",
      "log",
      "start",
      "stop",
      "restart",
      "uninstall",
      "auth",
      "autostart",
    ])
      expect(result.stdout).toContain(name);
  });

  test("non-TTY bare invocation prints bounded help", () => {
    const result = spawnSync(process.execPath, [cli], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("rdc --help");
  });

  test("status --json emits only parseable JSON in an isolated home", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-status-"));
    try {
      const result = spawnSync(process.execPath, [cli, "status", "--json"], {
        encoding: "utf8",
        env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: join(dir, ".config") },
      });
      const value = JSON.parse(result.stdout) as { installed: boolean; service: string };
      expect(value.installed).toBe(false);
      expect(value.service).toBe("not-installed");
      expect(result.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("status --json preserves a pure JSON stdout for an installed service", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-installed-status-"));
    const tools = join(dir, "tools");
    mkdirSync(tools);
    writeFileSync(
      join(tools, "systemctl"),
      '#!/bin/sh\nif [ "$2" = "is-enabled" ]; then exit 1; fi\nif [ "$2" = "is-active" ]; then printf "active\\n"; fi\nprintf "diagnostic\\n"\nprintf "warning\\n" >&2\nexit 0\n',
      { mode: 0o700 },
    );
    mkdirSync(join(dir, ".rdc"));
    writeFileSync(
      join(dir, ".rdc", "installation.json"),
      JSON.stringify({
        product: "rdc",
        version: "0.2.5",
        profile: "existing-profile",
        expectedState: "running",
      }),
    );
    try {
      const result = spawnSync(process.execPath, [cli, "status", "--json"], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: dir,
          XDG_CONFIG_HOME: join(dir, ".config"),
          PATH: `${tools}:${process.env.PATH ?? ""}`,
        },
      });
      const value = JSON.parse(result.stdout) as {
        installed: boolean;
        version: string;
        profile: string;
        service: string;
      };
      expect(value).toMatchObject({
        installed: true,
        version: "0.0.1",
        profile: "existing-profile",
        service: "failed",
        ready: false,
      });
      expect(result.stdout.trim()).toBe(JSON.stringify(value, null, 2));
      expect(result.stderr).toContain("warning");
      expect(result.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("status reports a failed service-manager probe as unknown", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-status-unknown-"));
    const tools = join(dir, "tools");
    mkdirSync(tools);
    writeFileSync(join(tools, "systemctl"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    mkdirSync(join(dir, ".rdc"));
    writeFileSync(
      join(dir, ".rdc", "installation.json"),
      JSON.stringify({ product: "rdc", version: "0.3.0", profile: "profile" }),
    );
    try {
      const result = spawnSync(process.execPath, [cli, "status", "--json"], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: dir,
          XDG_CONFIG_HOME: join(dir, ".config"),
          PATH: `${tools}:${process.env.PATH ?? ""}`,
        },
      });
      expect(JSON.parse(result.stdout)).toMatchObject({ service: "unknown", ready: false });
      expect(result.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reads official loopback health endpoints and returns zero only when ready", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-health-"));
    const tools = join(dir, "tools");
    const calls = join(dir, "systemctl.calls");
    mkdirSync(tools);
    writeFileSync(
      join(tools, "systemctl"),
      '#!/bin/sh\nprintf "%s\\n" "$2" >> "$RDC_TEST_SYSTEMCTL_CALLS"\nif [ "$2" = "is-enabled" ]; then printf "disabled\\n"; exit 1; fi\nprintf "active\\n"\nexit 0\n',
      { mode: 0o700 },
    );
    mkdirSync(join(dir, ".rdc"));
    const server = createServer((request, response) => {
      if (request.url === "/readyz") response.writeHead(200).end("ready");
      else if (request.url === "/health/control-plane")
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ state: "healthy", status: "connected" }));
      else if (request.url === "/health/mcp")
        response.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            state: "ready",
            details: { tools_list: { tool_names: ["read_file"] } },
          }),
        );
      else response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Health server did not bind TCP.");
    writeFileSync(join(dir, ".rdc", "health-url"), `http://127.0.0.1:${address.port}\n`);
    writeFileSync(
      join(dir, ".rdc", "installation.json"),
      JSON.stringify({
        product: "rdc",
        version: "0.2.5",
        profile: "profile",
        expectedState: "running",
      }),
    );
    try {
      const child = spawn(process.execPath, [cli, "status", "--json"], {
        env: {
          ...process.env,
          HOME: dir,
          XDG_CONFIG_HOME: join(dir, ".config"),
          PATH: `${tools}:${process.env.PATH ?? ""}`,
          RDC_TEST_SYSTEMCTL_CALLS: calls,
        },
      });
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      const result = await new Promise<{ status: number | null }>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (status) => resolve({ status }));
      });
      const value = JSON.parse(stdout) as Record<string, unknown>;
      expect(value).toMatchObject({
        service: "running",
        ready: true,
        tunnelPoll: "healthy",
        tunnelPollStatus: "connected",
        mcpDiscovery: "ready",
        discoveredTools: ["read_file"],
      });
      expect(result.status).toBe(0);
      expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
        "show",
        "is-active",
        "show",
        "is-enabled",
      ]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("doctor forwards the configured profile, current MCP command, and runtime key", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-doctor-"));
    const tools = join(dir, "tools");
    const argsFile = join(dir, "args");
    mkdirSync(tools);
    writeFileSync(
      join(tools, "tunnel-client"),
      '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\n[ "$1" = "doctor" ] || exit 9\nprintf "%s\\n" "$@" > "$RDC_TEST_ARGS_FILE"\n[ "$CONTROL_PLANE_API_KEY" = synthetic-key ]\n',
      { mode: 0o700 },
    );
    mkdirSync(join(dir, ".rdc"), { mode: 0o700 });
    writeFileSync(
      join(dir, ".rdc", "installation.json"),
      JSON.stringify({ product: "rdc", version: "0.3.0", profile: "reused" }),
    );
    writeFileSync(
      join(dir, ".rdc", "auth.json"),
      JSON.stringify({ version: 1, controlPlaneApiKey: "synthetic-key" }),
      { mode: 0o600 },
    );
    try {
      const result = spawnSync(process.execPath, [cli, "doctor"], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: dir,
          XDG_CONFIG_HOME: join(dir, ".config"),
          PATH: `${tools}:${process.env.PATH ?? ""}`,
          RDC_TEST_ARGS_FILE: argsFile,
        },
      });
      expect(result.status).toBe(0);
      const args = readFileSync(argsFile, "utf8").trim().split("\n");
      expect(args.slice(0, 4)).toEqual(["doctor", "--profile", "reused", "--mcp.command"]);
      expect(args[4]).toContain("--no-onboarding");
      expect(result.stdout + result.stderr).not.toContain("synthetic-key");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("log reads the RDC journal once in local time and validates line counts", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-log-"));
    const fixture = join(dir, "journalctl");
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, TZ: "Asia/Singapore" };
    const record = JSON.stringify({
      __REALTIME_TIMESTAMP: String(Date.parse("2026-12-12T16:07:45Z") * 1000),
      PRIORITY: "6",
      MESSAGE: JSON.stringify({
        level: "info",
        msg: "stdio mcp command started",
        output: "private output",
        arguments: "private arguments",
      }),
    });
    try {
      writeFileSync(
        fixture,
        `#!/bin/sh
case "$*" in
  *--follow*) exit 4;;
  *'--user --unit remote-commander.service --no-pager --quiet --output=json --lines=0') exit 0;;
  *'--user --unit remote-commander.service --no-pager --quiet --output=json --lines=10000')
    printf '%s\\n' '${record}' 'invalid record' '${JSON.stringify({ __REALTIME_TIMESTAMP: "1797091665000000", MESSAGE: "private message" })}';;
  *) exit 3;;
esac
`,
        { mode: 0o700 },
      );
      const log = (count: string) =>
        spawnSync(process.execPath, [cli, "log", "--no-follow", "--lines", count], {
          encoding: "utf8",
          env,
          cwd: dir,
        });
      expect(log("0").status).toBe(0);
      for (const count of ["-1", "10001", "invalid"]) {
        const invalid = log(count);
        expect(invalid.status).not.toBe(0);
        expect(invalid.stderr).toContain("0 to 10000");
      }
      const output = log("10000");
      expect(output.status).toBe(0);
      expect(output.stdout).toContain(
        "2026-12-13 00:07:45+08:00  INFO  Desktop Commander process started",
      );
      expect(output.stdout).toContain("RDC service event");
      expect(output.stdout).not.toContain("private");
      expect(output.stdout).not.toContain("invalid record");
      const failed = log("1");
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain("journalctl exit 3");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("log follow streams journal entries and reaps the reader on interrupt", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-follow-"));
    const fixture = join(dir, "journalctl");
    const readerPid = join(dir, "journal.pid");
    const record = JSON.stringify({
      __REALTIME_TIMESTAMP: String(Date.parse("2026-07-01T12:00:00Z") * 1000),
      MESSAGE_ID: "39f53479d3a045ac8e11786248231fbf",
      MESSAGE: "private journal message",
    });
    writeFileSync(
      fixture,
      `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(readerPid)}, String(process.pid));
if (!process.argv.includes("--follow")) process.exit(4);
process.stdout.write(${JSON.stringify(record.slice(0, 20))});
setTimeout(() => process.stdout.write(${JSON.stringify(record.slice(20) + "\n")}), 50);
setInterval(() => {}, 1000);
`,
      { mode: 0o700 },
    );
    const child = spawn(process.execPath, [cli, "log", "--lines", "0"], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TZ: "America/New_York" },
      cwd: dir,
    });
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    try {
      const deadline = Date.now() + 3000;
      while (!stdout.includes("RDC service started") && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 25));
      expect(stdout).toContain("2026-07-01 08:00:00-04:00  INFO  RDC service started");
      expect(stdout).not.toContain("private journal message");
      expect(child.exitCode).toBeNull();
      child.kill("SIGINT");
      expect(await closed).toBe(130);
      expect(() => process.kill(Number(readFileSync(readerPid, "utf8")), 0)).toThrow();
    } finally {
      child.kill("SIGINT");
      await closed;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("auth login stores the key without printing it", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-auth-"));
    try {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, ".config"),
      };
      delete env.RDC_API_KEY;
      delete env.CONTROL_PLANE_API_KEY;
      const login = spawnSync(process.execPath, [cli, "auth", "login", "synthetic-key"], {
        encoding: "utf8",
        env,
      });
      expect(login.status).toBe(0);
      expect(login.stdout + login.stderr).not.toContain("synthetic-key");
      const status = spawnSync(process.execPath, [cli, "auth", "status"], {
        encoding: "utf8",
        env,
      });
      expect(status.stdout).toContain("configured");
      expect(status.stdout).not.toContain("synthetic-key");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
