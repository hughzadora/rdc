import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateStateRoot } from "../src/application/migration.js";

let home = "";

function stage(overrides: Record<string, string> = {}): string {
  home = mkdtempSync(join(tmpdir(), "rdc-migration-"));
  const legacy = join(home, ".rdc");
  mkdirSync(legacy, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(legacy, "installation.json"),
    `${JSON.stringify({ product: "rdc", version: "0.0.100", profile: "wb-dev" })}\n`,
    { mode: 0o600 },
  );
  writeFileSync(join(legacy, "auth.json"), `{"version":1}\n`, { mode: 0o600 });
  writeFileSync(join(legacy, "health-url"), `http://127.0.0.1:9/x\n`, { mode: 0o600 });
  for (const [name, content] of Object.entries(overrides)) {
    writeFileSync(join(legacy, name), content, { mode: 0o600 });
  }
  return legacy;
}

afterEach(() => {
  delete process.env.RDC_HOME;
  delete process.env.RDC_SETUP_STAGED;
  if (home) rmSync(home, { recursive: true, force: true });
  home = "";
});

function runMigrated(): string {
  // homedir() caches on first use inside a process, so tests aim the new root
  // with RDC_HOME; the migration derives the legacy root beside it.
  process.env.RDC_HOME = join(home, ".mcp-cli");
  const root = join(home, ".mcp-cli");
  migrateStateRoot();
  return root;
}

describe("state-root migration", () => {
  test("copies live state into the new root with the 0600 contract", () => {
    const legacy = stage();
    const root = runMigrated();
    for (const name of ["auth.json", "installation.json", "health-url"]) {
      expect(existsSync(join(root, name))).toBe(true);
      expect(readFileSync(join(root, name), "utf8")).toBe(readFileSync(join(legacy, name), "utf8"));
      expect(statSync(join(root, name)).mode & 0o777).toBe(0o600);
    }
    // The legacy root stays intact for the rolled-back binary.
    expect(existsSync(join(legacy, "auth.json"))).toBe(true);
    expect(existsSync(join(legacy, "installation.json"))).toBe(true);
  });

  test("copies daily session logs at 0600 into a 0700 logs directory", () => {
    const legacy = stage();
    const logs = join(legacy, "logs");
    // The live tree shipped a group-readable logs directory.
    mkdirSync(logs, { recursive: true, mode: 0o775 });
    writeFileSync(join(logs, "session-20261214.log"), "tools/result read_file ok 5ms\n", {
      mode: 0o600,
    });
    writeFileSync(join(logs, "session-not-a-log.txt"), "skip me\n", { mode: 0o600 });
    const root = runMigrated();
    const copied = join(root, "logs");
    expect(statSync(copied).mode & 0o777).toBe(0o700);
    expect(existsSync(join(copied, "session-20261214.log"))).toBe(true);
    expect(statSync(join(copied, "session-20261214.log")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(copied, "session-not-a-log.txt"))).toBe(false);
    expect(existsSync(join(logs, "session-20261214.log"))).toBe(true);
  });

  test("leaves upgrade-backup and staging leftovers in the legacy root", () => {
    const legacy = stage();
    mkdirSync(join(legacy, "upgrade-backup"), { recursive: true, mode: 0o700 });
    writeFileSync(join(legacy, "upgrade-backup", "committed"), "0.0.100\n", { mode: 0o600 });
    mkdirSync(join(legacy, "upgrade-stage-abcd"), { recursive: true, mode: 0o700 });
    const root = runMigrated();
    expect(existsSync(join(root, "upgrade-backup"))).toBe(false);
    expect(existsSync(join(root, "upgrade-stage-abcd"))).toBe(false);
    expect(existsSync(join(legacy, "upgrade-backup", "committed"))).toBe(true);
  });

  test("is idempotent once the new root holds a receipt", () => {
    stage();
    const root = runMigrated();
    const receipt = readFileSync(join(root, "installation.json"), "utf8");
    // A later version overwrites the receipt; migration must not restore the
    // legacy copy over it.
    writeFileSync(
      join(root, "installation.json"),
      `${JSON.stringify({ product: "rdc", version: "0.0.101" })}\n`,
      { mode: 0o600 },
    );
    rmSync(join(root, "auth.json"));
    migrateStateRoot();
    expect(readFileSync(join(root, "installation.json"), "utf8")).not.toBe(receipt);
    expect(existsSync(join(root, "auth.json"))).toBe(false);
  });

  test("skips staged verification runs", () => {
    const legacy = stage();
    process.env.RDC_HOME = join(home, ".mcp-cli");
    process.env.RDC_SETUP_STAGED = "1";
    migrateStateRoot();
    expect(existsSync(join(home, ".mcp-cli"))).toBe(false);
    expect(existsSync(join(legacy, "auth.json"))).toBe(true);
  });

  test("does nothing without a legacy receipt", () => {
    home = mkdtempSync(join(tmpdir(), "rdc-migration-empty-"));
    process.env.RDC_HOME = join(home, ".mcp-cli");
    mkdirSync(join(home, ".rdc"), { recursive: true, mode: 0o700 });
    migrateStateRoot();
    expect(existsSync(join(home, ".mcp-cli"))).toBe(false);
  });

  test("does nothing when no legacy root exists", () => {
    home = mkdtempSync(join(tmpdir(), "rdc-migration-none-"));
    process.env.RDC_HOME = join(home, ".mcp-cli");
    migrateStateRoot();
    expect(existsSync(join(home, ".mcp-cli"))).toBe(false);
  });

  test("chmods a group-readable legacy auth copy down to 0600", () => {
    const legacy = stage();
    chmodSync(join(legacy, "auth.json"), 0o664);
    const root = runMigrated();
    expect(statSync(join(root, "auth.json")).mode & 0o777).toBe(0o600);
  });
});
