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

test("the stream keeps the date only on the first line of a new day", () => {
  const render = journalView();
  const row = (timestamp: string, message = "rdc-mcp: tool=constructor failed elapsed=81ms") =>
    render({ timestamp, level: "WARN", message });
  expect(row("2026-10-24 23:59:59+02:00")).toContain("10-24 23:59:59");
  // The next line of the same day carries the clock alone.
  const sameDay = row("2026-10-24 23:59:58+02:00", "rdc-mcp: tool=write_file ok elapsed=1ms");
  expect(sameDay).toContain("23:59:58");
  expect(sameDay).not.toContain("10-24");
  // A new day prints its date again, with no separate heading row.
  const nextDay = row("2026-10-25 00:00:00+02:00", "rdc-mcp: tool=read_file ok elapsed=2ms");
  expect(nextDay).toContain("10-25 00:00:00");
  expect(nextDay).not.toContain("─");
  expect(row("2026-10-25 02:00:01+01:00", "rdc-mcp: tool=list_sessions ok elapsed=1ms")).toContain(
    "list_sessions",
  );
});

describe("service journal", () => {
  const row = (message: string, tunnel?: Record<string, unknown>, level = "INFO") => ({
    timestamp: "2026-12-15 01:31:17+08:00",
    level,
    message,
    ...(tunnel === undefined ? {} : { tunnel }),
  });

  test("summarises a tool call instead of echoing the guard line", () => {
    const render = journalView();
    const line = render(row("rdc-mcp: tool=get_config ok elapsed=6ms"));
    expect(line).toContain("读取配置 (get_config)");
    expect(line).toContain("6ms");
    expect(line).not.toContain("rdc-mcp:");
  });

  test("renders an MCP tool result and folds the rest of the protocol", () => {
    const render = journalView();
    const frameRow = (frame: Record<string, unknown>) => ({
      timestamp: "2026-12-15 01:31:17+08:00",
      level: "INFO",
      message: JSON.stringify(frame),
      frame,
    });
    const result = render(
      frameRow({
        direction: "server-to-client",
        type: "response",
        method: "tools/call",
        tool: "start_process",
        durationMs: 424,
        ok: true,
      }),
    );
    expect(result).toContain("启动进程 (start_process)");
    expect(result).toContain("424ms");
    // The request frame repeats the result frame, so it is not printed again.
    expect(
      render(frameRow({ direction: "client-to-server", type: "request", method: "tools/call" })),
    ).toBe("");
    expect(
      render(
        frameRow({
          direction: "server-to-client",
          type: "notification",
          method: "notifications/message",
        }),
      ),
    ).toBe("");
    expect(render.finish()).toContain("2 条 MCP 协议帧");
  });

  test("folds a payload fragment instead of printing base64", () => {
    const render = journalView();
    const fragment =
      "YamZqcO7fjZu3Rs/+SBr76+HpXTs3uXU2dKyqE48717v1vnzhwAfEbK271dvXpVM1NT4ZdU1STEXLfOHb//cfLsGdNPnD7buGF9wW0XN2/bue/gYWdHR0tL89zcvPzSO9ZmmaaGhtRJ5R4OT27dR04bGRmZta5C5e8a9d2crTnAOAzomQk8d3b8k9f36eukaHBtRs3z1641P/rPvzIp89frN+09cThfVRdoqer";
    expect(render(row(fragment))).toBe("");
    expect(render.finish()).toContain("1 条框架与启动细节");
  });

  test("clips a long readable line to one row", () => {
    const render = journalView();
    const line = render(row("x".repeat(80) + " " + "word ".repeat(200)));
    expect(line.length).toBeLessThan(260);
    expect(line).toContain("...");
  });

  test("keeps only the fields that explain a poll failure", () => {
    const render = journalView();
    const line = render(
      row(
        JSON.stringify({ msg: "poll failed; backing off" }),
        {
          msg: "poll failed; backing off",
          level: "WARN",
          status_code: 503,
          error_code: "tunnel_transport_unavailable",
          retry_in_ms: 10000,
          client_instance_id: "a5643c2caef573b42aabbe787cdc223a",
          tunnel_id: "tunnel_6b04bc78fddc8191bd514d85778772fe",
          tunnel_url: "https://api.openai.com/v1/tunnel/tunnel_6b04bc78fddc8191bd514d85778772fe",
          stacktrace: { "0": "runtime.main (runtime/proc.go:269)" },
        },
        "WARN",
      ),
    );
    expect(line).toContain("控制面轮询失败");
    expect(line).toContain("503 tunnel_transport_unavailable");
    expect(line).toContain("10.0s 后重试");
    expect(line).not.toContain("client_instance_id");
    expect(line).not.toContain("tunnel_6b04bc78");
    expect(line).not.toContain("stacktrace");
  });

  test("folds framework noise and counts what it hid", () => {
    const render = journalView();
    const provided = {
      msg: "provided",
      constructor: "github.com/openai/tunnel-client/pkg/controlplane.NewDeliveryHealth()",
      stacktrace: { "0": "runtime.main (runtime/proc.go:269)" },
    };
    expect(render(row("{}", provided))).toBe("");
    expect(
      render(row("{}", { msg: "dispatcher forwarded command to MCP server", channel: "main" })),
    ).toBe("");
    expect(render.finish()).toContain("1 条框架与启动细节");
    expect(render.finish()).toContain("1 条命令转发");
  });

  test("a followed stream has no closing summary", () => {
    const render = journalView({ follow: true });
    expect(render(row("{}", { msg: "provided" }))).toBe("");
    expect(render.finish()).toBe("");
  });

  test("drops the INFO level and keeps a loud one", () => {
    const render = journalView();
    const info = render(row("rdc-mcp: tool=get_config ok elapsed=6ms"));
    expect(info).not.toContain("INFO");
    const warn = render(row("rdc-mcp: tool=start_search failed elapsed=120ms", undefined, "WARN"));
    expect(warn).toContain("WARN");
  });

  test("keeps every entry in verbose mode", () => {
    const render = journalView({ verbose: true });
    const line = render(
      row("{}", {
        msg: "dispatcher forwarded command to MCP server",
        request_id: "cmd_5c36fab3_7e1b_46e4_ac71_0d6180b6a617",
        cmd_request_id: "f7540198-7b1e-4281-adc4-37e7727a5f78/pxa3",
      }),
    );
    expect(line).toContain("dispatcher forwarded command to MCP server");
    expect(line).toContain("cmd_request_id=f7540198");
    expect(render.finish()).toBe("");
  });

  test("collapses a repeated crash line", () => {
    const render = journalView();
    const crash = `Error: Cannot find module '${join(homedir(), ".bun", "install", "global", "node_modules", "rdc", "dist", "bin", "rdc.js")}'`;
    expect(render(row(crash, undefined, "ERROR"))).toContain("Cannot find module");
    expect(render(row(crash, undefined, "ERROR"))).toBe("");
    expect(render.finish()).toContain("重复 1 次");
  });

  test("translates systemd lifecycle and failure lines", () => {
    const render = journalView();
    expect(render(row("RDC service started"))).toContain("服务已启动");
    expect(
      render(
        row(
          "remote-commander.service: Main process exited, code=exited, status=203/EXEC",
          undefined,
          "NOTICE",
        ),
      ),
    ).toContain("服务进程退出  status=203/EXEC");
    expect(
      render(
        row(
          "remote-commander.service: Failed at step EXEC spawning /x/rdc: No such file or directory",
          undefined,
          "ERROR",
        ),
      ),
    ).toContain("systemd:");
  });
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
    // `mise upgrade` resolves through mise's release mirror, which can report an
    // older release than the installed one, so the hint names the exact version.
    expect(upgradeHint("mise")).toBe("mise use -g github:hughzadora/rdc@<version>");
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
