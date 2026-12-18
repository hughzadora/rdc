import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishContract } from "../scripts/api.js";
import { APP_SCHEMA } from "../src/contracts/status.js";

test("disabled contract publication skips metadata and files", async () => {
  const root = mkdtempSync(join(tmpdir(), "rdc-disabled-"));
  try {
    for (const mode of ["check", "sync"] as const) {
      await publishContract(mode, root, { enabled: false });
      await expect(publishContract(mode, root, { enabled: true })).rejects.toThrow("requires");
    }
    expect(readdirSync(root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("OpenAPI sync is idempotent and check never repairs missing or stale files", async () => {
  const root = mkdtempSync(join(tmpdir(), "rdc-api-"));
  try {
    const config = { ...APP_SCHEMA.openapi, enabled: true };
    const artifact = join(root, config.artifact);
    const check = () => publishContract("check", root, config);
    const sync = () => publishContract("sync", root, config);
    await expect(check()).rejects.toThrow("Missing or stale");
    expect(await Bun.file(artifact).exists()).toBe(false);
    await sync();
    const modified = statSync(artifact, { bigint: true }).mtimeNs;
    await sync();
    await check();
    expect(statSync(artifact, { bigint: true }).mtimeNs).toBe(modified);
    const document = await Bun.file(artifact).json();
    expect(document.components.schemas.Status.required.sort()).toEqual(
      Object.keys(APP_SCHEMA.status.shape).sort(),
    );
    expect(document.info.version).toBe(config.version);
    expect(Object.keys(document.paths).sort()).toEqual(
      [APP_SCHEMA.paths["control-plane"], APP_SCHEMA.paths.mcp, APP_SCHEMA.paths.ready].sort(),
    );
    await Bun.write(artifact, "stale");
    await expect(check()).rejects.toThrow("Missing or stale");
    expect(await Bun.file(artifact).text()).toBe("stale");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
