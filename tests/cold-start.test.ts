import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pollConfirmed } from "../src/application/poll.js";

test("a green listener cannot stand in for a completed control-plane poll", async () => {
  let details: Record<string, unknown> = { consecutive_failures: 0, configured_wait_seconds: 30 };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== "/health/control-plane") return new Response("ready");
      return Response.json({ state: "polling", status: "ok", details });
    },
  });
  try {
    expect(await pollConfirmed(server.url, Date.now() - 40000)).toBe(false);
    details.last_success = "0001-01-01T00:00:00Z";
    expect(await pollConfirmed(server.url, Date.now() - 40000)).toBe(false);
    details.last_success = new Date().toISOString();
    expect(await pollConfirmed(server.url, Date.now() - 40000)).toBe(true);
    expect(await pollConfirmed(server.url, Date.now() - 5000)).toBe(false);
    details.consecutive_failures = 1;
    expect(await pollConfirmed(server.url, Date.now() - 40000)).toBe(false);
  } finally {
    await server.stop(true);
  }
});

test("only the matching Tunnel child can select a legacy health path after migration", async () => {
  const home = mkdtempSync(join(tmpdir(), "rdc-live-health-"));
  const root = join(home, ".local/state/rdc");
  const current = join(root, "health-url");
  const old = join(home, ".mcp-cli/health-url");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(join(home, ".mcp-cli"));
  writeFileSync(old, "http://127.0.0.1:12345");
  const child = Bun.spawn(
    ["/bin/sh", "-c", "read x", "fixture", "--profile", "existing", "--health.url-file", old],
    { stdin: "pipe" },
  );
  try {
    const env = {
      ...process.env,
      HOME: home,
      XDG_STATE_HOME: join(home, ".local/state"),
      RDC_HOME: "",
    };
    const select = () =>
      Bun.spawnSync(
        [
          process.execPath,
          "-e",
          `import {activeHealthPath} from "./src/application/active-health.ts";console.log(activeHealthPath("${process.pid}"))`,
        ],
        { env },
      )
        .stdout.toString()
        .trim();
    const receipt = (profile: string) =>
      writeFileSync(
        join(root, "installation.json"),
        JSON.stringify({ product: "rdc", profile, tunnelClient: { path: "/bin/sh" } }),
      );
    receipt("existing");
    expect(select()).toBe(old);
    writeFileSync(current, "http://127.0.0.1:1");
    expect(select()).toBe(old);
    receipt("other");
    expect(select()).toBe(current);
    receipt("existing");
    rmSync(old);
    symlinkSync(current, old);
    expect(select()).toBe(current);
  } finally {
    child.kill();
    await child.exited;
    rmSync(home, { recursive: true, force: true });
  }
});

test("XDG runtime is private, separate from state and rejects a redirected health pointer", () => {
  const home = mkdtempSync(join(tmpdir(), "rdc-xdg-"));
  try {
    const probe = (runtime = home, state = "state") =>
      Bun.spawnSync(
        [
          process.execPath,
          "-e",
          'import {healthUrlPath} from "./src/application/installation.ts";import {configHome} from "./src/platform/xdg.ts";console.log(healthUrlPath(true),configHome())',
        ],
        {
          env: {
            ...process.env,
            HOME: home,
            XDG_CONFIG_HOME: "relative",
            XDG_RUNTIME_DIR: runtime,
            XDG_STATE_HOME: join(home, state),
            RDC_HOME: "",
            RDC_SETUP_STAGED: "0",
          },
        },
      );
    expect(probe(join(home, "missing")).stdout.toString().trim()).toBe(
      join(home, "state/rdc/health-url") + " " + join(home, ".config"),
    );
    const pointer = probe().stdout.toString().trim().split(" ")[0]!;
    expect(pointer.startsWith(join(home, "rdc/health-"))).toBe(true);
    writeFileSync(pointer, "http://127.0.0.1:1");
    const second = probe(home, "other").stdout.toString().trim().split(" ")[0]!;
    expect(second).not.toBe(pointer);
    expect(probe().stdout.toString().trim()).toBe(pointer + " " + join(home, ".config"));
    symlinkSync("/dev/null", second);
    expect(probe(home, "other").exitCode).not.toBe(0);
    rmSync(pointer);
    symlinkSync("/dev/null", pointer);
    expect(probe().exitCode).not.toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
