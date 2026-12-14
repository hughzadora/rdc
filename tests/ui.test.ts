import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { classifyCliPath, upgradeHint } from "../src/application/entrypoint.js";
import { formatDuration, truncate } from "../src/core/ui/format.js";
import { redactMessage, redactRecord, safeMessage } from "../src/core/ui/redact.js";
import {
  extractParams,
  resultDetail,
  summarizeToolCall,
  toolTitle,
} from "../src/core/ui/tool-summary.js";
import { journalView } from "../src/core/ui/journal.js";
import { symbols } from "../src/core/ui/theme.js";

test("journal headings follow the local date and UTC offset", () => {
  const render = journalView();
  const row = (timestamp: string) =>
    render({ timestamp, level: "WARN", message: "rdc-mcp: tool=constructor failed elapsed=81ms" });
  expect(row("2026-10-24 23:59:59+02:00")).toContain("2026-10-24");
  expect(row("2026-10-25 00:00:00+02:00")).toContain("2026-10-25");
  expect(row("2026-10-25 02:00:00+02:00")).not.toContain("UTC");
  expect(row("2026-10-25 02:00:00+01:00")).toContain("UTC+01:00");
  expect(row("2026-10-25 02:00:01+01:00")).toContain("constructor");
});

describe("install source", () => {
  const home = homedir();
  test("classifies each supported install layout", () => {
    expect(
      classifyCliPath(`${home}/.local/share/mise/installs/github-hughzadora-rdc/0.0.102/rdc`),
    ).toBe("mise");
    expect(classifyCliPath(`${home}/.local/share/mise/shims/rdc`)).toBe("mise");
    expect(classifyCliPath(`${home}/.bun/install/global/node_modules/rdc/dist/bin/rdc.js`)).toBe(
      "npm",
    );
    expect(classifyCliPath(`${home}/.local/share/rdc/0.0.102/rdc`)).toBe("standalone");
    expect(classifyCliPath(join(import.meta.dir, "..", "src", "bin", "rdc.ts"))).toBe("source");
  });

  test("recognises a relocated mise data directory", () => {
    const data = join(home, "toolchains", "mise-data");
    expect(classifyCliPath(`${data}/installs/github-hughzadora-rdc/0.0.103/rdc`, data)).toBe(
      "mise",
    );
    expect(classifyCliPath(`${data}/shims/rdc`, `${data}/`)).toBe("mise");
    expect(classifyCliPath(`${data}/installs/github-hughzadora-rdc/0.0.103/rdc`, "")).toBe(
      "source",
    );
  });

  test("offers an upgrade command for each source", () => {
    expect(upgradeHint("mise")).toBe("mise upgrade github:hughzadora/rdc");
    expect(upgradeHint("npm")).toContain("bun add --global");
    expect(upgradeHint("standalone")).toContain("installer");
    expect(upgradeHint("source")).toContain("bun run build");
  });
});

describe("duration formatting", () => {
  test("uses one unit and never a bare number", () => {
    expect(formatDuration(0)).toBe("<1ms");
    expect(formatDuration(0.4)).toBe("<1ms");
    expect(formatDuration(1)).toBe("1ms");
    expect(formatDuration(42.4)).toBe("42ms");
    expect(formatDuration(999)).toBe("999ms");
    expect(formatDuration(1000)).toBe("1.0s");
    expect(formatDuration(1431)).toBe("1.4s");
    expect(formatDuration(Number.NaN)).toBe("<1ms");
  });
});

describe("truncation", () => {
  test("keeps the ellipsis inside the budget", () => {
    expect(truncate("short")).toBe("short");
    expect(truncate("x".repeat(50))).toHaveLength(50);
    const long = truncate("x".repeat(51));
    expect(long).toHaveLength(50);
    expect(long.endsWith("...")).toBe(true);
  });

  test("collapses newlines so a detail stays on one row", () => {
    expect(truncate("a\nb\tc")).toBe("a b c");
  });

  test("counts characters, not code units", () => {
    expect(truncate("文".repeat(50))).toBe("文".repeat(50));
  });
});

describe("tool summaries", () => {
  test("titles known tools and falls back to the raw name", () => {
    expect(toolTitle("read_file")).toBe("读取文件");
    expect(toolTitle("some_future_tool")).toBe("some_future_tool");
  });

  test("extracts at most two meaningful arguments in priority order", () => {
    expect(extractParams({ path: "./a.ts", offset: 0, length: 10 })).toEqual([
      { label: "路径", value: "./a.ts" },
    ]);
    expect(extractParams({ path: "./a.ts", pattern: "TODO" })).toEqual([
      { label: "路径", value: "./a.ts" },
      { label: "模式", value: "TODO" },
    ]);
    expect(extractParams({ paths: ["a", "b", "c"] })).toEqual([{ label: "文件数", value: "3 个" }]);
  });

  test("never leaks unknown or non-object arguments", () => {
    expect(extractParams(null)).toEqual([]);
    expect(extractParams([1, 2])).toEqual([]);
    expect(extractParams({ unknownKey: "value" })).toEqual([]);
  });

  test("keeps a long command on one line", () => {
    const [entry] = extractParams({ command: "npm run build\nsecond line" });
    expect(entry?.value).toBe("npm run build");
  });

  test("builds a summary with and without a result", () => {
    const pending = summarizeToolCall("write_file", { path: "/tmp/x" });
    expect(pending.title).toBe("写入文件");
    expect(pending.result).toBeUndefined();
    const done = summarizeToolCall("write_file", { path: "/tmp/x" }, { ok: true, durationMs: 4 });
    expect(done.result).toEqual({ ok: true, durationMs: 4 });
  });

  test("describes a text result by its line count", () => {
    expect(resultDetail(true, "a\nb\nc")).toBe("3 行");
    expect(resultDetail(true, [{ type: "text", text: "a\nb" }])).toBe("2 行");
    expect(resultDetail(false, "目标目录只读")).toBe("目标目录只读");
  });
});

describe("redaction", () => {
  test("redacts credential-shaped values but keeps the key", () => {
    expect(redactMessage("apiKey=abc123")).toBe("apiKey=[REDACTED]");
    expect(redactMessage("Authorization: Bearer xyz")).toContain("[REDACTED]");
    expect(redactMessage("plain message")).toBe("plain message");
  });

  test("replaces control characters that would corrupt a line", () => {
    expect(safeMessage("a\u0001b")).toBe("a�b");
    expect(safeMessage("a\tb\nc")).toBe("a\tb\nc");
  });

  test("redacts nested secret keys", () => {
    expect(redactRecord({ token: "x", nested: { password: "y", keep: "z" } })).toEqual({
      token: "[REDACTED]",
      nested: { password: "[REDACTED]", keep: "z" },
    });
  });
});

describe("symbol table", () => {
  test("has one glyph per meaning", () => {
    const values = Object.values(symbols);
    expect(new Set(values).size).toBe(values.length);
  });
});
