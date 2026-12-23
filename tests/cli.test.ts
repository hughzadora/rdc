import { createServer } from "node:http";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";

const cli = join(import.meta.dir, "..", "dist", "bin", "rdc.js");
// The release workflow bumps package.json before it runs the suite, so the
// expected version must come from the manifest, not a literal.
const { version } = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"),
) as { version: string };

function writeTunnelFixture(dir: string, profiles: string): string {
  const tunnel = join(dir, "tunnel-client");
  writeFileSync(
    tunnel,
    `#!/bin/sh
case "$1" in
  profiles) printf '%s\\n' '${profiles}' ;;
  init)
    all="$*"
    name=""
    while [ $# -gt 0 ]; do
      if [ "$1" = "--profile" ]; then name=$2; fi
      shift
    done
    mkdir -p "$HOME/.config/tunnel-client"
    printf 'fixture\\n' > "$HOME/.config/tunnel-client/$name.yaml"
    printf '%s\\n' "$all" >> "$RDC_TUNNEL_CALLS"
    ;;
  doctor) exit 0 ;;
esac
exit 0
`,
    { mode: 0o700 },
  );
  return tunnel;
}

function writeSystemctlFixture(dir: string, port: number): string {
  const tools = join(dir, "tools");
  mkdirSync(tools);
  writeFileSync(
    join(tools, "systemctl"),
    `#!/bin/sh
if [ -n "$RDC_SYSTEMCTL_CALLS" ]; then printf '%s\\n' "$2" >> "$RDC_SYSTEMCTL_CALLS"; fi
case "$2" in
  is-enabled) printf 'disabled\\n'; exit 1 ;;
  show) printf 'loaded\\n'; exit 0 ;;
  is-active) printf 'inactive\\n'; exit 0 ;;
  start|restart) printf 'http://127.0.0.1:${port}\\n' > "$HOME/.local/state/rdc/health-url"; exit 0 ;;
  *) exit 0 ;;
esac
`,
    { mode: 0o700 },
  );
  return tools;
}

async function startReadyServer(): Promise<{
  server: ReturnType<typeof createServer>;
  port: number;
}> {
  const server = createServer((request, response) => {
    if (request.url === "/health/control-plane") {
      response.writeHead(200).end(
        JSON.stringify({
          state: "polling",
          status: "ok",
          details: {
            last_success: new Date().toISOString(),
            configured_wait_seconds: 0.01,
            consecutive_failures: 0,
          },
        }),
      );
      return;
    }
    response.writeHead(request.url === "/readyz" ? 200 : 404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { server, port: typeof address === "object" && address ? address.port : 0 };
}

function runCliAsync(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ status: number | null; text: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let text = "";
    child.stdout.on("data", (chunk: Buffer) => (text += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (text += chunk.toString()));
    child.on("close", (status) => resolve({ status, text }));
  });
}

describe("CLI contract", () => {
  test("exposes every shared command and help exits successfully", () => {
    const result = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    for (const name of [
      "setup",
      "status",
      "doctor",
      "logs",
      "enable",
      "disable",
      "start",
      "stop",
      "restart",
      "uninstall",
      "auth",
    ])
      expect(result.stdout).toContain(name);
    const setupHelp = spawnSync(process.execPath, [cli, "setup", "--help"], { encoding: "utf8" });
    expect(setupHelp.status).toBe(0);
    for (const flag of ["--yes", "--profile <name>", "--tunnel-id <id>", "--no-autostart"])
      expect(setupHelp.stdout).toContain(flag);
  });

  test("non-TTY bare invocation prints bounded help", () => {
    const result = spawnSync(process.execPath, [cli], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage: rdc");
  });

  test("read-only commands leave synthetic legacy receipts and missing XDG roots untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-readonly-"));
    const legacy = join(dir, ".rdc");
    const config = join(dir, "xdg-config");
    const state = join(dir, "xdg-state");
    const data = join(dir, "xdg-data");
    const runtime = join(dir, "xdg-runtime");
    mkdirSync(legacy, { mode: 0o700 });
    const receipt = join(legacy, "installation.json");
    const bytes = Buffer.from('{"product":"rdc","version":"0.0.109","profile":"synthetic"}\\n');
    writeFileSync(receipt, bytes, { mode: 0o600 });
    try {
      const env = {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: config,
        XDG_STATE_HOME: state,
        XDG_DATA_HOME: data,
        XDG_RUNTIME_DIR: runtime,
      };
      for (const args of [["status", "--json"], ["doctor"], ["logs", "--json"], ["auth", "status"]])
        spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env });
      expect(readFileSync(receipt)).toEqual(bytes);
      for (const path of [config, state, data, runtime]) expect(existsSync(path)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("status --json emits only parseable JSON in an isolated home", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-status-"));
    try {
      const result = spawnSync(process.execPath, [cli, "status", "--json"], {
        encoding: "utf8",
        env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: join(dir, ".config") },
      });
      const value = JSON.parse(result.stdout) as {
        installed: boolean;
        service: string;
        version: string;
      };
      expect(value.installed).toBe(false);
      expect(value.service).toBe("not-installed");
      expect(value.version).toBeTruthy();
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
    mkdirSync(join(dir, ".local", "state", "rdc"), { recursive: true });
    writeFileSync(
      join(dir, ".local", "state", "rdc", "installation.json"),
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
        version,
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
    mkdirSync(join(dir, ".local", "state", "rdc"), { recursive: true });
    writeFileSync(
      join(dir, ".local", "state", "rdc", "installation.json"),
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
    mkdirSync(join(dir, ".local", "state", "rdc"), { recursive: true });
    const server = createServer((request, response) => {
      if (request.url === "/readyz") response.writeHead(200).end("ready");
      else if (request.url === "/health/control-plane")
        response.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            state: "polling",
            status: "ok",
            details: {
              last_success: new Date().toISOString(),
              configured_wait_seconds: 0.01,
              consecutive_failures: 0,
            },
          }),
        );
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
    writeFileSync(
      join(dir, ".local", "state", "rdc", "health-url"),
      `http://127.0.0.1:${address.port}\n`,
    );
    writeFileSync(
      join(dir, ".local", "state", "rdc", "installation.json"),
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
        tunnelPoll: "polling",
        tunnelPollStatus: "ok",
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
      '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\n[ "$1" = "doctor" ] || exit 9\nprintf "%s\\n" "$@" > "$RDC_TEST_ARGS_FILE"\n[ "$CONTROL_PLANE_API_KEY" = synthetic-key ] || exit 8\nfor arg do [ "$arg" = "--json" ] && printf \'{"result":"PASS","checks":[]}\\n\'; done\n',
      { mode: 0o700 },
    );
    mkdirSync(join(dir, ".local", "state"), { recursive: true, mode: 0o700 });
    mkdirSync(join(dir, ".local", "state", "rdc"), { mode: 0o700 });
    writeFileSync(
      join(dir, ".local", "state", "rdc", "installation.json"),
      JSON.stringify({ product: "rdc", version: "0.3.0", profile: "reused" }),
    );
    writeFileSync(
      join(dir, ".local", "state", "rdc", "auth.json"),
      JSON.stringify({ version: 1, controlPlaneApiKey: "synthetic-key" }),
      { mode: 0o600 },
    );
    try {
      const result = spawnSync(process.execPath, [cli, "doctor", "--json"], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: dir,
          XDG_CONFIG_HOME: join(dir, ".config"),
          XDG_DATA_HOME: join(dir, ".local", "share"),
          RDC_TUNNEL_CLIENT: join(tools, "tunnel-client"),
          PATH: `${tools}:${process.env.PATH ?? ""}`,
          RDC_TEST_ARGS_FILE: argsFile,
        },
      });
      expect(result.status).toBe(0);
      const args = readFileSync(argsFile, "utf8").trim().split("\n");
      expect(args.slice(0, 4)).toEqual(["doctor", "--profile", "reused", "--mcp.command"]);
      expect(args[4]).toContain("mcp-guard.js");
      expect(args[4]).toContain("--no-onboarding");
      expect(args.at(-1)).toBe("--json");
      const report = JSON.parse(result.stdout) as {
        tunnel: { result: string };
        healthEndpoints: Record<string, { status: string }>;
      };
      expect(report.tunnel.result).toBe("PASS");
      expect(report.healthEndpoints["/health/queue"]?.status).toBe("not-initialized");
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
        apiKey: "synthetic-secret-value",
      }),
    });
    const rawRecord = JSON.stringify({
      __REALTIME_TIMESTAMP: String(Date.parse("2026-12-12T16:07:46Z") * 1000),
      PRIORITY: "4",
      MESSAGE: "plain upstream warning\nsecond line\u0001 token=synthetic-secret-value",
    });
    try {
      writeFileSync(
        fixture,
        `#!/bin/sh
case "$*" in
  *--follow*) exit 4;;
  *'--user --unit remote-commander.service --no-pager --quiet --output=json --lines=0') exit 0;;
  *'--user --unit remote-commander.service --no-pager --quiet --output=json --lines=10000')
    printf '%s\\n' '${record}' '${rawRecord}' 'invalid record' '${JSON.stringify({ __REALTIME_TIMESTAMP: "1797091665000000", MESSAGE: "private message" })}';;
  *) exit 3;;
esac
`,
        { mode: 0o700 },
      );
      const log = (count: string) =>
        spawnSync(process.execPath, [cli, "logs", "--lines", count], {
          encoding: "utf8",
          env: { ...env, HOME: dir, RDC_HOME: join(dir, ".local", "state", "rdc") },
          cwd: dir,
        });
      expect(log("0").status).toBe(0);
      for (const count of ["-1", "10001", "invalid"]) {
        const invalid = log(count);
        expect(invalid.status).toBe(2);
        expect(invalid.stderr).toContain("0 to 10000");
      }
      const badSource = spawnSync(process.execPath, [cli, "logs", "--source", "unknown"], {
        encoding: "utf8",
        env,
      });
      expect(badSource.status).toBe(2);
      const info = spawnSync(process.execPath, [cli, "logs", "--level", "info"], {
        encoding: "utf8",
        env,
      });
      expect(info.status).toBe(0);
      const output = log("10000");
      expect(output.status).toBe(0);
      expect(output.stdout).toBe("");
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
    const child = spawn(process.execPath, [cli, "logs", "--follow", "--lines", "0"], {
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
      expect(stdout).toContain(
        "2026-07-01 08:00:00-04:00  INFO  RDC service started — private journal message",
      );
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
      delete env.CONTROL_PLANE_API_KEY;
      env.RDC_API_KEY = "rdc-fixture-key";
      const login = spawnSync(process.execPath, [cli, "auth", "login"], {
        encoding: "utf8",
        env,
      });
      expect(login.status).toBe(0);
      expect(login.stdout + login.stderr).not.toContain(env.RDC_API_KEY);
      const status = spawnSync(process.execPath, [cli, "auth", "status"], {
        encoding: "utf8",
        env,
      });
      expect(status.stdout).toContain("configured");
      expect(status.stdout).not.toContain(env.RDC_API_KEY);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("auth login reads RDC_API_KEY without a terminal prompt", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-env-auth-"));
    try {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, ".config"),
        RDC_API_KEY: "synthetic-env-key",
      };
      delete env.CONTROL_PLANE_API_KEY;
      const login = spawnSync(process.execPath, [cli, "auth", "login"], {
        encoding: "utf8",
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect(login.status).toBe(0);
      expect(login.stdout + login.stderr).not.toContain("synthetic-env-key");
      expect(readFileSync(join(dir, ".local", "state", "rdc", "auth.json"), "utf8")).toContain(
        "synthetic-env-key",
      );
      const replace = spawnSync(process.execPath, [cli, "auth", "login", "--yes"], {
        encoding: "utf8",
        env: { ...env, RDC_API_KEY: "synthetic-rotated-key" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect(replace.status).toBe(0);
      expect(replace.stdout + replace.stderr).not.toContain("synthetic-rotated-key");
      expect(readFileSync(join(dir, ".local", "state", "rdc", "auth.json"), "utf8")).toContain(
        "synthetic-rotated-key",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("auth login rejects positional credentials and replaces only with --yes", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-replace-auth-"));
    try {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, ".config"),
        RDC_API_KEY: "rdc-first-test-key",
      };
      delete env.CONTROL_PLANE_API_KEY;
      const first = spawnSync(process.execPath, [cli, "auth", "login"], { encoding: "utf8", env });
      expect(first.status).toBe(0);
      const rejected = spawnSync(process.execPath, [cli, "auth", "login", "positional-secret"], {
        encoding: "utf8",
        env,
      });
      expect(rejected.status).toBe(2);
      expect(readFileSync(join(dir, ".local", "state", "rdc", "auth.json"), "utf8")).toContain(
        "rdc-first-test-key",
      );
      const replace = spawnSync(process.execPath, [cli, "auth", "login", "--yes"], {
        encoding: "utf8",
        env: { ...env, RDC_API_KEY: "rdc-second-test-key" },
      });
      expect(replace.status).toBe(0);
      expect(readFileSync(join(dir, ".local", "state", "rdc", "auth.json"), "utf8")).toContain(
        "rdc-second-test-key",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("non-interactive setup fails closed without --yes", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-setup-confirm-"));
    try {
      const tunnel = writeTunnelFixture(dir, '[{"name":"existing"}]');
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, ".config"),
        RDC_TUNNEL_CLIENT: tunnel,
        RDC_API_KEY: "synthetic-setup-key",
        PATH: `${dir}:${process.env.PATH ?? ""}`,
      };
      delete env.CONTROL_PLANE_API_KEY;
      const setup = spawnSync(process.execPath, [cli, "setup"], {
        encoding: "utf8",
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect(setup.status).not.toBe(0);
      expect(setup.stderr).toContain("Pass --yes");
      expect(setup.stdout + setup.stderr).not.toContain("synthetic-setup-key");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("non-interactive setup requires a key from the environment", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-setup-key-"));
    try {
      const tunnel = writeTunnelFixture(dir, '[{"name":"existing"}]');
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, ".config"),
        RDC_TUNNEL_CLIENT: tunnel,
        PATH: `${dir}:${process.env.PATH ?? ""}`,
      };
      delete env.RDC_API_KEY;
      delete env.CONTROL_PLANE_API_KEY;
      const setup = spawnSync(process.execPath, [cli, "setup", "--yes", "--no-autostart"], {
        encoding: "utf8",
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect(setup.status).not.toBe(0);
      expect(setup.stderr).toContain("RDC_API_KEY");
      expect(existsSync(join(dir, ".config", "systemd", "user", "remote-commander.service"))).toBe(
        false,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("non-interactive setup registers the service from flags and the environment", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-setup-"));
    const { server, port } = await startReadyServer();
    try {
      const tunnel = writeTunnelFixture(dir, '[{"name":"existing"}]');
      const tools = writeSystemctlFixture(dir, port);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, ".config"),
        RDC_TUNNEL_CLIENT: tunnel,
        RDC_API_KEY: "synthetic-setup-key",
        PATH: `${tools}:${dir}:${process.env.PATH ?? ""}`,
      };
      delete env.CONTROL_PLANE_API_KEY;
      const output = await runCliAsync(["setup", "--yes", "--no-autostart"], env);
      expect(output.text).not.toContain("synthetic-setup-key");
      expect(output.status).toBe(0);
      expect(output.text).toContain("service registered");
      const unit = readFileSync(
        join(dir, ".config", "systemd", "user", "remote-commander.service"),
        "utf8",
      );
      expect(unit).toContain(`RDC_TUNNEL_CLIENT="${tunnel}"`);
      expect(unit).toContain(`RDC_SERVICE_VERSION="${version}"`);
      const receipt = JSON.parse(
        readFileSync(join(dir, ".local", "state", "rdc", "installation.json"), "utf8"),
      ) as {
        autostart: boolean;
        tunnelClient: { path: string };
      };
      expect(receipt.autostart).toBe(false);
      expect(receipt.tunnelClient.path).toBe(tunnel);
      const uninstall = await runCliAsync(["uninstall", "--yes"], env);
      expect(uninstall.status).toBe(0);
      expect(uninstall.text).toContain("removed");
      expect(existsSync(join(dir, ".config", "systemd", "user", "remote-commander.service"))).toBe(
        false,
      );
      expect(existsSync(join(dir, ".local", "state", "rdc", "auth.json"))).toBe(false);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("staged setup writes the unit without touching the live service", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-setup-staged-"));
    try {
      const tunnel = writeTunnelFixture(dir, '[{"name":"existing"}]');
      const tools = writeSystemctlFixture(dir, 0);
      const calls = join(dir, "systemctl-calls");
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, ".config"),
        RDC_TUNNEL_CLIENT: tunnel,
        RDC_API_KEY: "synthetic-setup-key",
        RDC_SETUP_STAGED: "1",
        RDC_SYSTEMCTL_CALLS: calls,
        PATH: `${tools}:${dir}:${process.env.PATH ?? ""}`,
      };
      delete env.CONTROL_PLANE_API_KEY;
      const output = await runCliAsync(["setup", "--yes", "--no-autostart"], env);
      expect(output.status).toBe(0);
      expect(existsSync(join(dir, ".config", "systemd", "user", "remote-commander.service"))).toBe(
        true,
      );
      expect(existsSync(join(dir, ".local", "state", "rdc", "installation.json"))).toBe(true);
      const invoked = readFileSync(calls, "utf8");
      expect(invoked).toContain("show");
      expect(invoked).not.toContain("daemon-reload");
      expect(invoked).not.toContain("start");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("non-interactive setup creates a profile from --profile and --tunnel-id", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-cli-setup-create-"));
    const { server, port } = await startReadyServer();
    try {
      const tunnel = writeTunnelFixture(dir, "[]");
      const tools = writeSystemctlFixture(dir, port);
      const calls = join(dir, "tunnel-calls");
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: join(dir, ".config"),
        RDC_TUNNEL_CLIENT: tunnel,
        RDC_API_KEY: "synthetic-setup-key",
        RDC_TUNNEL_CALLS: calls,
        PATH: `${tools}:${dir}:${process.env.PATH ?? ""}`,
      };
      delete env.CONTROL_PLANE_API_KEY;
      const output = await runCliAsync(
        ["setup", "--yes", "--profile=created", "--tunnel-id=tunnel_acceptance", "--no-autostart"],
        env,
      );
      expect(output.text).not.toContain("synthetic-setup-key");
      expect(output.status).toBe(0);
      const init = readFileSync(calls, "utf8");
      expect(init).toContain("--profile created");
      expect(init).toContain("--tunnel-id tunnel_acceptance");
      const receipt = JSON.parse(
        readFileSync(join(dir, ".local", "state", "rdc", "installation.json"), "utf8"),
      ) as {
        profile: string;
        ownedProfiles: string[];
      };
      expect(receipt.profile).toBe("created");
      expect(receipt.ownedProfiles).toContain("created");
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("log follow terminal teardown", () => {
  async function startFollow(dir: string) {
    const fixture = join(dir, "journalctl");
    const pidFile = join(dir, "reader.pid");
    writeFileSync(
      fixture,
      `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
if (!process.argv.includes("--follow")) process.exit(4);
setInterval(() => process.stdout.write("{}" + "\\n"), 100);
`,
      { mode: 0o700 },
    );
    const child = spawn(process.execPath, [cli, "logs", "--follow", "--lines", "0"], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      cwd: dir,
    });
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    child.stdout.resume();
    child.stderr.resume();
    const deadline = Date.now() + 3000;
    while (!existsSync(pidFile) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25));
    expect(existsSync(pidFile)).toBe(true);
    return {
      closed,
      reader: () => Number(readFileSync(pidFile, "utf8")),
      signal: (name: NodeJS.Signals) => child.kill(name),
    };
  }

  function alive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  test("SIGHUP aborts a follow and reaps journalctl", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-log-hup-"));
    try {
      const follow = await startFollow(dir);
      const reader = follow.reader();
      follow.signal("SIGHUP");
      expect(await follow.closed).toBe(130);
      expect(alive(reader)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("SIGPIPE aborts a follow and reaps journalctl", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-log-pipe-"));
    try {
      const follow = await startFollow(dir);
      const reader = follow.reader();
      follow.signal("SIGPIPE");
      expect(await follow.closed).toBe(130);
      expect(alive(reader)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
