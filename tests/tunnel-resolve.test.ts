import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveTunnelClient } from "../src/tunnel/resolve.js";

function executable(path: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}

function managedClient(dataHome: string, version: string): string {
  const root = join(dataHome, "rdc", "tunnel-client");
  mkdirSync(join(root, "versions", version), { recursive: true });
  const binary = join(root, "versions", version, "tunnel-client");
  executable(binary);
  writeFileSync(join(root, "current-version"), `${version}\n`, { mode: 0o600 });
  return binary;
}

describe("tunnel client resolution", () => {
  test("prefers an explicitly configured client over every other source", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-resolve-configured-"));
    try {
      const configured = executable(join(dir, "configured-client"));
      const recorded = executable(join(dir, "recorded-client"));
      const managed = managedClient(join(dir, "data"), "1.2.3");
      const onPath = executable(join(dir, "path", "tunnel-client"));
      const resolution = resolveTunnelClient({
        env: { PATH: join(dir, "path"), RDC_TUNNEL_CLIENT: configured } as NodeJS.ProcessEnv,
        recorded,
        dataHome: join(dir, "data"),
      });
      expect(resolution).toEqual({ status: "resolved", source: "configured", path: configured });
      expect(managed).not.toBe(resolution.status === "resolved" ? resolution.path : "");
      expect(onPath).not.toBe(resolution.status === "resolved" ? resolution.path : "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("uses the recorded executable, then the managed client, then PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-resolve-order-"));
    try {
      const recorded = executable(join(dir, "recorded-client"));
      const managed = managedClient(join(dir, "data"), "1.2.3");
      const onPath = executable(join(dir, "path", "tunnel-client"));
      const env = { PATH: join(dir, "path") } as NodeJS.ProcessEnv;
      expect(resolveTunnelClient({ env, recorded, dataHome: join(dir, "data") })).toEqual({
        status: "resolved",
        source: "recorded",
        path: recorded,
      });
      expect(resolveTunnelClient({ env, dataHome: join(dir, "data") })).toEqual({
        status: "resolved",
        source: "managed",
        path: managed,
      });
      expect(resolveTunnelClient({ env, dataHome: join(dir, "empty") })).toEqual({
        status: "resolved",
        source: "path",
        path: onPath,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reports a missing client and a broken explicit configuration separately", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-resolve-missing-"));
    try {
      const env = { PATH: join(dir, "empty-path") } as NodeJS.ProcessEnv;
      expect(resolveTunnelClient({ env, dataHome: join(dir, "empty") })).toEqual({
        status: "missing",
      });
      const broken = resolveTunnelClient({
        env: { PATH: "", RDC_TUNNEL_CLIENT: join(dir, "absent") } as NodeJS.ProcessEnv,
        dataHome: join(dir, "empty"),
      });
      expect(broken.status).toBe("invalid");
      expect(broken.status === "invalid" ? broken.reason : "").toContain("not an executable file");
      const notOnPath = resolveTunnelClient({
        env: { PATH: "", RDC_TUNNEL_CLIENT: "tunnel-client" } as NodeJS.ProcessEnv,
        dataHome: join(dir, "empty"),
      });
      expect(notOnPath.status).toBe("invalid");
      expect(notOnPath.status === "invalid" ? notOnPath.reason : "").toContain("not found on PATH");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("falls back to PATH when the recorded executable disappeared", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-resolve-fallback-"));
    try {
      const onPath = executable(join(dir, "path", "tunnel-client"));
      const resolution = resolveTunnelClient({
        env: { PATH: join(dir, "path") } as NodeJS.ProcessEnv,
        recorded: join(dir, "removed-client"),
        dataHome: join(dir, "empty"),
      });
      expect(resolution).toEqual({ status: "resolved", source: "path", path: onPath });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
