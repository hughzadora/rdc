import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSystemdService } from "../src/platform/service.js";

describe("platform service adapter", () => {
  test("systemd distinguishes inactive, failed, absent and unavailable states", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-platform-systemd-"));
    let load = "loaded";
    let output = "inactive\n";
    let failure = false;
    const adapter = createSystemdService({
      servicePath: join(dir, "systemd", "user", "rdc.service"),
      executable: "/opt/rdc/bin/rdc",
      run: async (_command, args) => {
        if (failure) throw new Error("manager unavailable");
        if (args.includes("show")) return { code: 0, stdout: `${load}\n` };
        if (args.includes("is-active"))
          return { code: output === "active\n" ? 0 : 3, stdout: output };
        return { code: 0, stdout: "" };
      },
    });
    try {
      expect(await adapter.currentRuntimeState()).toBe("stopped");
      expect(await adapter.isRunning()).toBe(false);
      output = "failed\n";
      expect(await adapter.currentRuntimeState()).toBe("failed");
      // A known failed service is not running and can be stopped and cleaned up.
      expect(await adapter.isRunning()).toBe(false);
      load = "not-found";
      expect(await adapter.currentRuntimeState()).toBe("absent");
      expect(await adapter.isRunning()).toBe(false);
      load = "loaded";
      failure = true;
      expect(await adapter.currentRuntimeState()).toBe("unknown");
      expect(await adapter.isRunning()).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("treats an unreachable manager as unknown instead of a stopped service", async () => {
    const adapter = createSystemdService({
      servicePath: "/tmp/rdc.service",
      executable: "/opt/rdc/bin/rdc",
      run: async () => ({ code: 1, stdout: "" }),
    });
    expect(await adapter.currentRuntimeState()).toBe("unknown");
    expect(await adapter.isRunning()).toBeNull();
  });

  test("normalizes one manager response without probing twice", async () => {
    let probes = 0;
    const adapter = createSystemdService({
      servicePath: "/tmp/rdc.service",
      executable: "/opt/rdc/bin/rdc",
      run: async (_command, args) => {
        if (args.includes("is-active")) probes++;
        return { code: 0, stdout: "active\n" };
      },
    });
    expect(await adapter.currentRuntimeState()).toBe("running");
    expect(probes).toBe(1);
  });

  test("writes a contained systemd service and forwards manager operations", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-platform-write-"));
    const servicePath = join(dir, "systemd", "user", "rdc.service");
    const calls: string[] = [];
    const adapter = createSystemdService({
      servicePath,
      executable: "/opt/rdc path/bin/rdc",
      run: async (command, args) => {
        calls.push(`${command} ${args.join(" ")}`);
        return { code: 0, stdout: "" };
      },
    });
    try {
      adapter.write("profile", "/opt/tunnel client", "1.2.3");
      const service = readFileSync(servicePath, "utf8");
      expect(service).toContain("\nWorkingDirectory=%h\n");
      expect(service).toContain('"/opt/rdc path/bin/rdc"');
      expect(service).toContain('Environment=RDC_TUNNEL_CLIENT="/opt/tunnel client"');
      expect(service).toContain('Environment=RDC_SERVICE_VERSION="1.2.3"');
      expect(await adapter.action("start")).toBe(0);
      expect(await adapter.reload()).toBe(0);
      expect(calls.join("\n")).toContain("systemctl --user start rdc.service");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
