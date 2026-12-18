import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAuth, removeAuth, writeAuth } from "../src/storage/auth.js";

describe("auth store", () => {
  test("restricts permissions and never follows an auth-file symlink", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-auth-"));
    const path = join(dir, ".local/state/rdc", "auth.json");
    const outside = join(dir, "outside.json");
    try {
      writeAuth(path, "test-runtime-key");
      expect(statSync(join(dir, ".local/state/rdc")).mode & 0o777).toBe(0o700);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readAuth(path)).toBe("test-runtime-key");
      rmSync(path);
      symlinkSync(outside, path);
      expect(() => readAuth(path)).toThrow(/insecure auth file/);
      expect(() => removeAuth(path)).toThrow(/insecure auth file/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses malformed records and an empty key", () => {
    const dir = mkdtempSync(join(tmpdir(), "rdc-auth-invalid-"));
    try {
      const path = join(dir, ".local/state/rdc", "auth.json");
      mkdirSync(join(dir, ".local/state/rdc"), { recursive: true, mode: 0o700 });
      writeFileSync(path, JSON.stringify({ version: 2, controlPlaneApiKey: "x" }), { mode: 0o600 });
      expect(() => readAuth(path)).toThrow(/unsupported format/);
      expect(() => writeAuth(path, "  ")).toThrow(/cannot be empty/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
