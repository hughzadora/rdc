import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionLog } from "../src/core/ui/logfile.js";

describe("session log", () => {
  test("creates its directory 0700 and its file 0600", async () => {
    const home = mkdtempSync(join(tmpdir(), "rdc-log-mode-"));
    try {
      const log = new SessionLog(join(home, ".mcp-cli", "logs"));
      log.append("DEBUG", "probe");
      await log.flush();
      expect(statSync(join(home, ".mcp-cli")).mode & 0o777).toBe(0o700);
      expect(statSync(join(home, ".mcp-cli", "logs")).mode & 0o777).toBe(0o700);
      expect(statSync(log.path).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("redacts credentials before writing", async () => {
    const home = mkdtempSync(join(tmpdir(), "rdc-log-redact-"));
    try {
      const log = new SessionLog(home);
      log.append("DEBUG", "apiKey=super-secret-value");
      await log.flush();
      const written = await Bun.file(log.path).text();
      expect(written).toContain("[REDACTED]");
      expect(written).not.toContain("super-secret-value");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("keeps only the newest five session files", async () => {
    const home = mkdtempSync(join(tmpdir(), "rdc-log-prune-"));
    try {
      for (const day of ["20260101", "20260102", "20260103", "20260104", "20260105", "20260106"])
        await Bun.write(join(home, `session-${day}.log`), "old\n");
      const log = new SessionLog(home, new Date(2026, 0, 7));
      log.append("DEBUG", "newest");
      await log.flush();
      const files = [...new Bun.Glob("session-*.log").scanSync({ cwd: home })].sort();
      expect(files).toHaveLength(5);
      expect(files.at(-1)).toBe("session-20260107.log");
      expect(files).not.toContain("session-20260101.log");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
