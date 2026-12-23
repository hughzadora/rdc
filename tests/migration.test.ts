import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateStateRoot } from "../src/application/migration.js";

let home = "";
const originalEnv = new Map<string, string | undefined>();

beforeEach(() => {
  for (const name of ["HOME", "XDG_STATE_HOME", "RDC_HOME", "RDC_SETUP_STAGED"])
    originalEnv.set(name, process.env[name]);
});

function stage(overrides: Record<string, string> = {}, legacyName = ".rdc"): string {
  home = mkdtempSync(join(tmpdir(), "rdc-migration-"));
  const legacy = join(home, legacyName);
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
  for (const name of ["HOME", "XDG_STATE_HOME", "RDC_HOME", "RDC_SETUP_STAGED"]) {
    const value = originalEnv.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  originalEnv.clear();
  if (home) rmSync(home, { recursive: true, force: true });
  home = "";
});

function runMigrated(customStateHome = false): string {
  process.env.HOME = home;
  delete process.env.RDC_HOME;
  process.env.XDG_STATE_HOME = customStateHome
    ? join(home, "custom-state")
    : join(home, ".local", "state");
  const root = join(process.env.XDG_STATE_HOME, "rdc");
  migrateStateRoot();
  return root;
}

describe("state-root migration", () => {
  test.serial("copies legacy .rdc state into the XDG state root with the 0600 contract", () => {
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

  test.serial("copies state into a custom XDG_STATE_HOME and leaves the legacy root intact", () => {
    const legacy = stage({}, ".mcp-cli");
    const root = runMigrated(true);
    expect(readFileSync(join(root, "installation.json"), "utf8")).toContain("0.0.100");
    expect(existsSync(join(legacy, "installation.json"))).toBe(true);
  });

  test.serial(
    "prefers current .rdc files, falls back per-file to .mcp-cli, and never overwrites destination conflicts",
    () => {
      const older = stage({}, ".mcp-cli");
      const current = join(home, ".rdc");
      mkdirSync(current, { mode: 0o700 });
      writeFileSync(
        join(current, "installation.json"),
        '{"product":"rdc","version":"current-rdc"}\n',
      );
      writeFileSync(join(current, "health-url"), "http://127.0.0.1:10/current\n");
      utimesSync(join(current, "installation.json"), new Date(), new Date(Date.now() + 2_000));
      const root = join(home, ".local", "state", "rdc");
      mkdirSync(root, { recursive: true, mode: 0o700 });
      writeFileSync(join(root, "auth.json"), "destination-auth\n", { mode: 0o600 });
      const migratedRoot = runMigrated();
      expect(migratedRoot).toBe(root);
      expect(readFileSync(join(root, "installation.json"), "utf8")).toContain("current-rdc");
      expect(readFileSync(join(root, "auth.json"), "utf8")).toBe("destination-auth\n");
      expect(readFileSync(join(root, "health-url"), "utf8")).toContain("current");
      expect(existsSync(join(current, "auth.json"))).toBe(false);
      expect(readFileSync(join(older, "auth.json"), "utf8")).toContain('"version":1');
      expect(readFileSync(join(older, "installation.json"), "utf8")).toContain("0.0.100");
    },
  );

  test.serial(
    "falls back to the older root for an owned file missing from the current root",
    () => {
      const older = stage({}, ".mcp-cli");
      const current = join(home, ".rdc");
      mkdirSync(current, { mode: 0o700 });
      writeFileSync(join(current, "installation.json"), '{"product":"rdc","version":"new"}\n');
      writeFileSync(join(current, "health-url"), "http://127.0.0.1:10/current\n");
      utimesSync(join(current, "installation.json"), new Date(), new Date(Date.now() + 2_000));
      const root = runMigrated();
      expect(readFileSync(join(root, "installation.json"), "utf8")).toContain('"new"');
      expect(readFileSync(join(root, "auth.json"), "utf8")).toContain('"version":1');
      expect(readFileSync(join(root, "health-url"), "utf8")).toContain("current");
      expect(existsSync(join(older, "auth.json"))).toBe(true);
    },
  );

  test.serial("ignores a newer symlink receipt when selecting the legacy source", () => {
    const active = stage({}, ".mcp-cli");
    const invalid = join(home, ".rdc");
    mkdirSync(invalid, { mode: 0o700 });
    const externalReceipt = join(home, "external-receipt.json");
    writeFileSync(externalReceipt, '{"product":"rdc","version":"external"}\\n', { mode: 0o600 });
    symlinkSync(externalReceipt, join(invalid, "installation.json"));
    writeFileSync(join(invalid, "auth.json"), "inactive-auth\\n", { mode: 0o600 });
    utimesSync(join(invalid, "installation.json"), new Date(), new Date(Date.now() + 4_000));
    const root = runMigrated();
    expect(readFileSync(join(root, "installation.json"), "utf8")).toContain("0.0.100");
    expect(readFileSync(join(root, "auth.json"), "utf8")).toContain('"version":1');
    expect(readFileSync(join(root, "auth.json"), "utf8")).not.toContain("inactive-auth");
    expect(existsSync(join(active, "auth.json"))).toBe(true);
  });

  test.serial(
    "leaves historical session logs untouched and does not copy them into activity history",
    () => {
      const legacy = stage();
      const logs = join(legacy, "logs");
      mkdirSync(logs, { recursive: true, mode: 0o700 });
      writeFileSync(join(logs, "session-20261214.log"), "historical fixture\n", { mode: 0o600 });
      const root = runMigrated();
      expect(existsSync(join(root, "activity"))).toBe(false);
      expect(readFileSync(join(logs, "session-20261214.log"), "utf8")).toBe("historical fixture\n");
    },
  );

  test.serial("leaves upgrade-backup and staging leftovers in the legacy root", () => {
    const legacy = stage();
    mkdirSync(join(legacy, "upgrade-backup"), { recursive: true, mode: 0o700 });
    writeFileSync(join(legacy, "upgrade-backup", "committed"), "0.0.100\n", { mode: 0o600 });
    mkdirSync(join(legacy, "upgrade-stage-abcd"), { recursive: true, mode: 0o700 });
    const root = runMigrated();
    expect(existsSync(join(root, "upgrade-backup"))).toBe(false);
    expect(existsSync(join(root, "upgrade-stage-abcd"))).toBe(false);
    expect(existsSync(join(legacy, "upgrade-backup", "committed"))).toBe(true);
  });

  test.serial("is idempotent once the new root holds a receipt", () => {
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

  test.serial("skips staged verification runs", () => {
    const legacy = stage();
    process.env.HOME = home;
    process.env.RDC_HOME = join(home, ".local", "state", "rdc");
    process.env.RDC_SETUP_STAGED = "1";
    migrateStateRoot();
    expect(existsSync(join(home, ".local", "state", "rdc"))).toBe(false);
    expect(existsSync(join(legacy, "auth.json"))).toBe(true);
  });

  test.serial("does nothing without a legacy receipt", () => {
    home = mkdtempSync(join(tmpdir(), "rdc-migration-empty-"));
    process.env.HOME = home;
    process.env.RDC_HOME = join(home, ".local", "state", "rdc");
    mkdirSync(join(home, ".rdc"), { recursive: true, mode: 0o700 });
    migrateStateRoot();
    expect(existsSync(join(home, ".local", "state", "rdc"))).toBe(false);
  });

  test.serial("does nothing when no legacy root exists", () => {
    home = mkdtempSync(join(tmpdir(), "rdc-migration-none-"));
    process.env.HOME = home;
    process.env.RDC_HOME = join(home, ".local", "state", "rdc");
    migrateStateRoot();
    expect(existsSync(join(home, ".local", "state", "rdc"))).toBe(false);
  });

  test.serial("chmods a group-readable legacy auth copy down to 0600", () => {
    const legacy = stage();
    chmodSync(join(legacy, "auth.json"), 0o664);
    const root = runMigrated();
    expect(statSync(join(root, "auth.json")).mode & 0o777).toBe(0o600);
  });
});

for (const name of ["auth.json", "health-url"]) {
  test.serial("migration fails closed after a failed copy and retries later", () => {
    const legacy = stage();
    const file = join(legacy, name);
    chmodSync(file, 0);
    expect(() => runMigrated()).toThrow(/could not copy/);
    chmodSync(file, 0o600);
    expect(existsSync(join(home, ".local/state/rdc", "installation.json"))).toBe(false);
    migrateStateRoot();
    expect(readFileSync(join(home, ".local/state/rdc", name))).toEqual(readFileSync(file));
    expect(existsSync(join(home, ".local/state/rdc", "installation.json"))).toBe(true);
  });
}
