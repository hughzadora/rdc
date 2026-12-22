import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendActivity, readActivity } from "../src/storage/activity.js";
import { followActivity, formatActivity } from "../src/application/activity-stream.js";
import type { ActivityEvent } from "../src/contracts/events.js";

test("follow prints each new call once across generations and reports local completion", async () => {
  const root = mkdtempSync(join(tmpdir(), "rdc-activity-"));
  const event: ActivityEvent = {
    schemaVersion: 1,
    timestamp: "2026-12-22T01:02:03.000Z",
    source: "mcp",
    generation: "first",
    seq: 1,
    phase: "received",
    outcome: "received",
    tool: "write_file",
    target: "~/report.txt",
    deliveryEvidence: "none",
  };
  const seen: string[] = [];
  const stop = followActivity(
    root,
    [],
    () => readActivity(root) ?? [],
    (row) => seen.push(formatActivity(row)),
    (error) => {
      throw error;
    },
  );
  try {
    expect(appendActivity(event, root)).toBe(true);
    expect(
      appendActivity(
        { ...event, seq: 2, phase: "completed", outcome: "local_succeeded", elapsedMs: 42 },
        root,
      ),
    ).toBe(true);
    expect(appendActivity({ ...event, generation: "second" }, root)).toBe(true);
    for (let i = 0; i < 40 && seen.length < 3; i++) await Bun.sleep(25);
    expect(seen).toHaveLength(3);
    expect(seen[0]).toContain("START");
    expect(seen[1]).toContain("LOCAL OK");
    expect(seen[1]).toContain("42ms");
    expect(seen[2]).toContain("write_file  ~/report.txt");
    const result = Bun.spawnSync([process.execPath, "src/bin/rdc.ts", "logs", "-n", "1"], {
      env: { ...process.env, RDC_HOME: root, TZ: "Asia/Shanghai" },
    });
    expect(result.stdout.toString()).toContain("2026-12-22 09:02:03.000");
  } finally {
    stop();
    rmSync(root, { recursive: true, force: true });
  }
});
