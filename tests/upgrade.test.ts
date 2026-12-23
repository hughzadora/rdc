import { describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

const cli = join(import.meta.dir, "..", "dist", "rdc");
const version = (
  JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as {
    version: string;
  }
).version;

async function readyServer(): Promise<{ server: ReturnType<typeof createServer>; url: string }> {
  return serverWithReadyz(true);
}

async function notReadyServer(): Promise<{
  server: ReturnType<typeof createServer>;
  url: string;
}> {
  return serverWithReadyz(false);
}

async function serverWithReadyz(
  ready: boolean,
): Promise<{ server: ReturnType<typeof createServer>; url: string }> {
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
    response.writeHead(ready && request.url === "/readyz" ? 200 : 404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  return { server, url: `http://127.0.0.1:${address.port}` };
}

function setupFixture(home: string, url: string, wasRunning: boolean): NodeJS.ProcessEnv {
  const config = join(home, ".config");
  const data = join(home, ".local/state/rdc");
  const tools = join(home, "tools");
  mkdirSync(join(config, "systemd", "user"), { recursive: true });
  mkdirSync(join(config, "tunnel-client"), { recursive: true });
  mkdirSync(data, { recursive: true, mode: 0o700 });
  mkdirSync(tools);
  const stateFile = join(home, "manager-state.json");
  writeFileSync(stateFile, JSON.stringify({ active: wasRunning, enabled: true, version: "0.0.2" }));
  const tunnel = join(tools, "tunnel-client");
  writeFileSync(
    tunnel,
    '#!/bin/sh\ncase "$1" in --version) exit 0;; profiles) echo \'[{"name":"existing"}]\';; doctor) exit 0;; *) exit 1;; esac\n',
    { mode: 0o700 },
  );
  const systemctl = join(tools, "systemctl");
  writeFileSync(
    systemctl,
    `#!/bin/sh
state='${stateFile}'
start_service() { unit="$HOME/.config/systemd/user/remote-commander.service"; unit_version=$(grep 'RDC_SERVICE_VERSION=' "$unit" | cut -d '"' -f2); printf '{"active":true,"enabled":%s,"version":"%s"}\\n' "$(grep -q '"enabled":true' "$state" && echo true || echo false)" "$unit_version" > "$state"; printf '%s?instance=%s\\n' '${url}' "$(date +%s%N)" > "$HOME/.local/state/rdc/health-url"; }
case "$2" in
  is-enabled)
  if grep -q '"enabled":true' "$state"; then echo enabled; exit 0; else echo disabled; exit 1; fi ;;
  is-active)
  if grep -q '"active":true' "$state"; then echo active; else echo inactive; fi ;;
  show)
  case "$*" in
   *MainPID,ActiveState*) if grep -q '"active":true' "$state"; then printf '%s\\nactive\\n' "$PPID"; else printf '0\\ninactive\\n'; fi ;;
   *Environment*) if grep -q '"version":"0.0.2"' "$state"; then printf 'RDC_SERVICE_VERSION="0.0.2"\\n'; else printf 'RDC_SERVICE_VERSION="%s"\\n' '${version}'; fi ;;
   *LoadState*) echo loaded ;;
  esac ;;
  restart)
  if [ "$RDC_TEST_FAIL_RESTART" = 1 ]; then exit 1; fi
  start_service ;;
  start) start_service ;;
  stop) sed 's/"active":true/"active":false/' "$state" > "$state.tmp" && mv "$state.tmp" "$state" ;;
  enable) sed 's/"enabled":false/"enabled":true/' "$state" > "$state.tmp" && mv "$state.tmp" "$state" ;;
  disable) sed 's/"enabled":true/"enabled":false/' "$state" > "$state.tmp" && mv "$state.tmp" "$state" ;;
  daemon-reload) unit="$HOME/.config/systemd/user/remote-commander.service"; unit_version=$(grep 'RDC_SERVICE_VERSION=' "$unit" | cut -d '"' -f2); sed 's/"version":"[^"]*"/"version":"'"$unit_version"'"/' "$state" > "$state.tmp" && mv "$state.tmp" "$state" ;;
  *) exit 0 ;;
esac
`,
    { mode: 0o700 },
  );
  writeFileSync(join(config, "tunnel-client", "existing.yaml"), "profile fixture\n");
  writeFileSync(
    join(data, "auth.json"),
    JSON.stringify({ version: 1, controlPlaneApiKey: "synthetic-upgrade-key" }),
    { mode: 0o600 },
  );
  writeFileSync(
    join(data, "installation.json"),
    JSON.stringify({
      product: "rdc",
      version: "0.0.2",
      serviceVersion: "0.0.2",
      serviceExecutable: cli,
      serviceRuntime: cli,
      profile: "existing",
      expectedState: "running",
      ownedProfiles: ["existing"],
      autostart: true,
      tunnelClient: { path: tunnel, source: "configured" },
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(data, "health-url"), `${url}\n`);
  writeFileSync(
    join(config, "systemd", "user", "remote-commander.service"),
    `[Unit]\nDescription=RDC Managed Service\n[Service]\nEnvironment=RDC_SERVICE_VERSION="0.0.2"\nExecStart="${cli}" "__serve" "existing"\n`,
  );
  return {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: join(home, ".local", "share"),
    PATH: `${tools}:${process.env.PATH ?? ""}`,
  };
}

function runCli(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(cli, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.once("error", (error) => resolve({ code: 1, output: `${output}${error}` }));
    child.once("close", (code) => resolve({ code, output }));
  });
}

describe("distributable upgrade lifecycle", () => {
  test("failed staging removes the private copy and leaves the installed service intact", async () => {
    const home = mkdtempSync(join(tmpdir(), "rdc-stage-"));
    const { server, url } = await readyServer();
    try {
      const env = setupFixture(home, url, true);
      const data = join(home, ".local/state/rdc");
      const before = readdirSync(data).sort();
      const unit = join(home, ".config", "systemd", "user", "remote-commander.service");
      const installed = readFileSync(unit);
      writeFileSync(join(home, "tools", "tunnel-client"), "#!/bin/sh\nexit 9\n");
      const result = await runCli(["upgrade"], env);
      expect(result.code).toBe(1);
      expect(result.output).toContain("Could not stage");
      expect(
        readdirSync(data)
          .filter((file) => file !== "logs")
          .sort(),
      ).toEqual(before);
      expect(readFileSync(unit)).toEqual(installed);
    } finally {
      server.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
  test("refuses to replace a running service that is not ready", { timeout: 30_000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), "rdc-upgrade-not-ready-"));
    const { server, url } = await notReadyServer();
    try {
      const env = setupFixture(home, url, true);
      const unitPath = join(home, ".config", "systemd", "user", "remote-commander.service");
      const receiptPath = join(home, ".local/state/rdc", "installation.json");
      const unitBefore = readFileSync(unitPath);
      const receiptBefore = readFileSync(receiptPath);
      const result = await runCli(["upgrade"], env);
      expect(result.code).toBe(1);
      expect(result.output).toContain("not ready; refusing to replace it");
      expect(readFileSync(unitPath)).toEqual(unitBefore);
      expect(readFileSync(receiptPath)).toEqual(receiptBefore);
      expect(JSON.parse(readFileSync(join(home, "manager-state.json"), "utf8"))).toMatchObject({
        active: true,
        version: "0.0.2",
      });
    } finally {
      server.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
  test(
    "restores a running v0.0.2 service when candidate restart fails",
    { timeout: 30_000 },
    async () => {
      const home = mkdtempSync(join(tmpdir(), "rdc-upgrade-failure-"));
      const { server, url } = await readyServer();
      try {
        const env = setupFixture(home, url, true);
        env.RDC_TEST_FAIL_RESTART = "1";
        const result = await runCli(["upgrade"], env);
        expect(result.code).toBe(1);
        expect(result.output).toContain("previous service state restored and verified");
        expect(JSON.parse(readFileSync(join(home, "manager-state.json"), "utf8"))).toMatchObject({
          active: true,
          version: "0.0.2",
        });
        expect(readFileSync(join(home, ".local/state/rdc", "installation.json"), "utf8")).toContain(
          '"serviceVersion":"0.0.2"',
        );
      } finally {
        server.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
  test(
    "upgrades and rolls back to the previous verified service",
    { timeout: 60_000 },
    async () => {
      for (const wasRunning of [true, false]) {
        const home = mkdtempSync(join(tmpdir(), "rdc-upgrade-"));
        const { server, url } = await readyServer();
        try {
          const env = setupFixture(home, url, wasRunning);
          const upgrade = await runCli(["upgrade"], env);
          expect(upgrade.code, upgrade.output).toBe(0);
          expect(
            readFileSync(
              join(home, ".config", "systemd", "user", "remote-commander.service"),
              "utf8",
            ),
          ).toContain(`ExecStart="${cli}" "__serve" "existing"`);
          expect(upgrade.output).toContain(`Upgraded RDC service to ${version}`);
          expect(readFileSync(join(home, ".local/state/rdc", "auth.json"), "utf8")).toContain(
            "synthetic-upgrade-key",
          );
          expect(JSON.parse(readFileSync(join(home, "manager-state.json"), "utf8"))).toMatchObject({
            active: true,
            version,
          });

          const rollback = await runCli(["rollback"], env);
          expect(rollback.code, rollback.output).toBe(0);
          expect(rollback.output).toContain(
            wasRunning ? "Rolled back RDC service to 0.0.2" : "preserved its stopped state",
          );
          expect(JSON.parse(readFileSync(join(home, "manager-state.json"), "utf8"))).toMatchObject({
            active: wasRunning,
            version: "0.0.2",
          });
        } finally {
          server.close();
          rmSync(home, { recursive: true, force: true });
        }
      }
    },
  );
});

test(
  "a hung manager inspection fails closed without replacing the unit",
  { timeout: 8000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), "rdc-hung-"));
    try {
      const env = setupFixture(home, "http://127.0.0.1:1", true);
      const unit = join(home, ".config/systemd/user/remote-commander.service");
      const before = readFileSync(unit);
      writeFileSync(join(home, "tools/systemctl"), "#!/bin/sh\nexec sleep 60\n");
      const result = await runCli(["upgrade"], env);
      expect(result.code).toBe(1);
      expect(result.output).toContain("manager");
      expect(readFileSync(unit)).toEqual(before);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
