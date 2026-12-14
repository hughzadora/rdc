import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readToolCallEvidence } from "../src/storage/session-calls.js";

function root(mode = 0o700): string {
  const home = mkdtempSync(join(tmpdir(), "rdc-session-calls-"));
  mkdirSync(join(home, "logs"), { mode });
  chmodSync(join(home, "logs"), mode);
  return home;
}

function write(rootPath: string, name: string, lines: string[]): void {
  const path = join(rootPath, "logs", name);
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

describe("observed tool calls", () => {
  test("reports nothing when no session log exists", () => {
    const home = root();
    try {
      expect(readToolCallEvidence(home)).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("reads the newest call, distinct names and the total", () => {
    const home = root();
    try {
      write(home, "session-20261215.log", [
        "01:31:17.761  DEBUG  tools/call get_config",
        "01:31:17.767  DEBUG  tools/result get_config ok 6ms",
        "01:32:08.191  DEBUG  tools/result start_process ok 10ms",
        "01:33:35.358  DEBUG  tools/result start_process ok 590ms",
        "01:35:14.238  DEBUG  tools/result interact_with_process failed 52ms",
      ]);
      const evidence = readToolCallEvidence(home);
      expect(evidence).not.toBeNull();
      expect(evidence?.total).toBe(4);
      expect(evidence?.names).toEqual(["interact_with_process", "start_process", "get_config"]);
      expect(evidence?.last).toEqual({
        name: "interact_with_process",
        ok: false,
        elapsedMs: 52,
        at: "2026-12-15 01:35:14",
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("prefers the newest day and ignores unrelated lines", () => {
    const home = root();
    try {
      write(home, "session-20261214.log", ["23:59:59.000  DEBUG  tools/result read_file ok 1ms"]);
      write(home, "session-20261215.log", [
        "00:00:01.000  INFO  RDC service started",
        "00:00:02.000  DEBUG  tools/call list_sessions",
      ]);
      const evidence = readToolCallEvidence(home);
      expect(evidence?.total).toBe(1);
      expect(evidence?.last?.name).toBe("read_file");
      expect(evidence?.last?.at).toBe("2026-12-14 23:59:59");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("refuses a log directory that is not private", () => {
    const home = root(0o755);
    try {
      write(home, "session-20261215.log", ["01:00:00.000  DEBUG  tools/result read_file ok 1ms"]);
      expect(readToolCallEvidence(home)).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("ignores a world-readable session file", () => {
    const home = root();
    try {
      write(home, "session-20261215.log", ["01:00:00.000  DEBUG  tools/result read_file ok 1ms"]);
      chmodSync(join(home, "logs", "session-20261215.log"), 0o644);
      expect(readToolCallEvidence(home)).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
