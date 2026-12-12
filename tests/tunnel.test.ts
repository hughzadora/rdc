import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  installLinuxTunnelClient,
  managedTunnelClientPath,
  tunnelAssetChecksum,
} from "../src/tunnel/installer.js";

describe("Tunnel client installer", () => {
  test("selects and verifies the official amd64 release", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-tunnel-install-"));
    const archive = Buffer.from("official release archive");
    const digest = createHash("sha256").update(archive).digest("hex");
    const name = "tunnel-client-v1.2.3-linux-amd64.zip";
    const urls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      const value = String(url);
      urls.push(value);
      if (value.endsWith("/releases/latest"))
        return new Response(null, {
          status: 200,
          headers: { "x-final-url": "https://github.com/openai/tunnel-client/releases/tag/v1.2.3" },
        });
      if (value.endsWith("/SHA256SUMS.txt")) return new Response(`${digest}  ${name}\n`);
      return new Response(archive);
    }) as unknown as typeof fetch;
    try {
      expect(tunnelAssetChecksum(`${digest}  ${name}\n`, name)).toBe(digest);
      const binary = await installLinuxTunnelClient({
        dataHome: dir,
        fetchImpl,
        extract: (_archive, destination) => {
          writeFileSync(
            join(destination, "tunnel-client"),
            '#!/bin/sh\nprintf "tunnel-client v1.2.3\\n"\n',
            { mode: 0o700 },
          );
        },
      });
      expect(binary === managedTunnelClientPath(dir)).toBe(true);
      expect(spawnSync(binary, [], { encoding: "utf8" }).stdout.trim()).toBe(
        "tunnel-client v1.2.3",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects checksum mismatches before writing files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-tunnel-checksum-"));
    const fetchImpl = (async (url: string | URL | Request) => {
      const value = String(url);
      if (value.endsWith("/releases/latest"))
        return new Response(null, {
          status: 200,
          headers: { "x-final-url": "https://github.com/openai/tunnel-client/releases/tag/v1.2.3" },
        });
      if (value.endsWith("/SHA256SUMS.txt"))
        return new Response(`${"0".repeat(64)}  tunnel-client-v1.2.3-linux-amd64.zip\n`);
      return new Response(Buffer.from("altered release archive"));
    }) as unknown as typeof fetch;
    try {
      await expect(installLinuxTunnelClient({ dataHome: dir, fetchImpl })).rejects.toThrow(
        /checksum mismatch/,
      );
      expect(existsSync(join(dir, "rdc", "tunnel-client"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
