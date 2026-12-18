import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendActivity, readActivity } from "../src/storage/activity.js";
import type { ActivityEvent } from "../src/contracts/events.js";

const event = (overrides: Partial<ActivityEvent> = {}): ActivityEvent => ({
  schemaVersion: 1,
  timestamp: "2026-12-18T10:00:00.000Z",
  source: "mcp",
  generation: "generation-1",
  seq: 1,
  callId: "call-1",
  tool: "read_file",
  phase: "received",
  outcome: "received",
  deliveryEvidence: "none",
  ...overrides,
});

describe("private activity history", () => {
  test("writes validated JSONL with private directory and file modes", () => {
    const root = mkdtempSync(join(tmpdir(), "rdc-activity-"));
    try {
      expect(appendActivity(event({ target: "~/Project/README.md" }), root)).toBe(true);
      const directory = join(root, "activity");
      const [name] = readdirSync(directory);
      expect(name).toBe("activity-2026-12-18.jsonl");
      expect(lstatSync(directory).mode & 0o777).toBe(0o700);
      expect(lstatSync(join(directory, name!)).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(join(directory, name!), "utf8"))).toMatchObject({
        target: "~/Project/README.md",
        outcome: "received",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects invalid events and refuses a non-private activity directory", () => {
    const root = mkdtempSync(join(tmpdir(), "rdc-activity-invalid-"));
    try {
      expect(appendActivity(event({ tool: "bad\nname" }), root)).toBe(false);
      const directory = join(root, "activity");
      appendActivity(event(), root);
      chmodSync(directory, 0o755);
      expect(appendActivity(event({ seq: 2 }), root)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("reads the bounded recent window and treats a missing store as empty", () => {
    const root = mkdtempSync(join(tmpdir(), "rdc-activity-read-"));
    const missing = join(root, "missing");
    try {
      expect(readActivity(missing)).toEqual([]);
      appendActivity(event({ seq: 1 }), root);
      appendActivity(event({ seq: 2, phase: "completed", outcome: "local_succeeded" }), root);
      expect(readActivity(root, 1)?.map(({ seq }) => seq)).toEqual([2]);
      expect(readActivity(root)?.map(({ seq }) => seq)).toEqual([1, 2]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects symlinked history directories and reports unreadable history", () => {
    const root = mkdtempSync(join(tmpdir(), "rdc-activity-symlink-"));
    const external = mkdtempSync(join(tmpdir(), "rdc-activity-external-"));
    try {
      symlinkSync(external, join(root, "activity"));
      expect(appendActivity(event(), root)).toBe(false);
      expect(readActivity(root)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(external, { recursive: true, force: true });
    }
  });

  test("ignores a partial JSONL tail and reports unsafe history as unavailable", () => {
    const root = mkdtempSync(join(tmpdir(), "rdc-activity-tail-"));
    try {
      appendActivity(event({ seq: 1 }), root);
      const directory = join(root, "activity");
      const file = join(directory, readdirSync(directory)[0]!);
      writeFileSync(file, `${readFileSync(file, "utf8")}{partial`);
      expect(readActivity(root)?.map(({ seq }) => seq)).toEqual([1]);
      chmodSync(file, 0o644);
      expect(readActivity(root)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("caps each file below five MiB and rotates to a new same-day file", () => {
    const root = mkdtempSync(join(tmpdir(), "rdc-activity-bound-"));
    try {
      for (let seq = 1; seq <= 15_000; seq += 1)
        appendActivity(event({ seq, target: "x".repeat(512) }), root);
      const files = readdirSync(join(root, "activity"));
      expect(files.length).toBeGreaterThan(1);
      for (const file of files)
        expect(lstatSync(join(root, "activity", file)).size).toBeLessThanOrEqual(5 * 1024 * 1024);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
