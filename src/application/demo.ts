import { journalView, type JournalRow } from "../core/ui/journal.js";
import { Ui } from "../core/ui/index.js";
import {
  extractParams,
  resultDetail,
  summarizeToolCall,
  toolTitle,
} from "../core/ui/tool-summary.js";
import { formatLines, formatDuration } from "../core/ui/format.js";

/**
 * A scripted preview of the renderer.
 *
 * The demo never touches a Tunnel, a profile, a service, or a credential. It
 * drives the same `Ui` methods a real command uses, so what it shows is the
 * production rendering path with fixed input.
 *
 * Without a terminal there is nothing to prompt, so the confirmation step is
 * shown as text and skipped instead of waiting on stdin forever.
 */
export async function runDemo(verbose: boolean): Promise<number> {
  const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
  const renderer = new Ui({ mode: interactive ? "pretty" : "plain", verbose });
  const started = performance.now();

  renderer.intro("RDC 演示", "无需真实配置即可预览完整交互");

  renderer.verboseEvent("session", { mode: "demo", pid: process.pid });
  renderer.verboseEvent("tools", {
    names: ["read_file", "start_search", "write_file"].map(toolTitle),
  });

  const connect = renderer.spinner("连接官方 Tunnel 客户端");
  await pause(180);
  connect.update("校验客户端版本");
  await pause(140);
  connect.succeed("Tunnel 客户端已就绪");

  const profile = renderer.spinner("检查 Tunnel 配置");
  await pause(220);
  profile.succeed("已选择配置 default");

  const discovery = renderer.spinner("拉取工具列表");
  await pause(260);
  discovery.succeed("发现 25 个工具");

  renderer.tool(
    summarizeToolCall(
      "read_file",
      { path: "./src/config.ts", offset: 0, length: 2000 },
      {
        ok: true,
        detail: formatLines(42),
        durationMs: 18,
      },
    ),
  );
  await pause(120);

  renderer.verboseEvent("extract", {
    tool: "start_search",
    params: extractParams({ path: "./project", pattern: "TODO" }),
  });

  renderer.tool(
    summarizeToolCall(
      "start_search",
      { path: "./project", pattern: "TODO" },
      {
        ok: true,
        detail: "7 个匹配",
        durationMs: 143,
      },
    ),
  );
  await pause(120);

  const running = renderer.spinner("执行命令");
  await pause(200);
  running.fail("命令退出码 127");

  renderer.log("配置文件缺少可选字段，已使用默认值", { tone: "warning" });
  await pause(80);

  renderer.tool(
    summarizeToolCall(
      "write_file",
      { path: "./project/notes.md", content: "x".repeat(120) },
      {
        ok: false,
        detail: resultDetail(false, "目标目录只读"),
        durationMs: 4,
      },
    ),
  );

  const confirmed = interactive
    ? await renderer.confirm({
        message: "允许写入 ./project/notes.md？",
        detail: "该操作会覆盖已有内容",
        danger: true,
      })
    : (renderer.log("需要终端才能预览确认框；已跳过写入。", { tone: "muted" }), false);
  if (confirmed) renderer.log("已确认写入", { tone: "success" });
  else renderer.log("已跳过写入，继续后续步骤", { tone: "muted" });

  renderer.error({
    what: "找不到 Tunnel runtime key",
    fix: "运行 auth login 保存密钥，或设置环境变量",
    command: "rdc auth login",
  });

  if (interactive) {
    renderer.section("服务日志示例");
    const render = journalView();
    for (const row of [
      {
        timestamp: "2026-01-01 09:32:09+00:00",
        level: "INFO",
        message: "tunnel-client startup summary",
        tunnel: {
          msg: "tunnel-client startup summary",
          profile_name: "default",
          mcp_target_kind: "stdio",
          ui_url: "http://127.0.0.1:45959/ui",
        },
      },
      {
        timestamp: "2026-01-01 09:32:14+00:00",
        level: "INFO",
        message: "rdc-mcp: tool=read_file ok elapsed=24ms",
      },
      {
        timestamp: "2026-01-01 09:32:15+00:00",
        level: "ERROR",
        message: "rdc-mcp: tool=start_search failed elapsed=317ms",
      },
      {
        timestamp: "2026-01-01 09:32:31+00:00",
        level: "WARN",
        message: "poll failed; backing off",
        tunnel: {
          msg: "poll failed; backing off",
          status_code: 503,
          error_code: "tunnel_transport_unavailable",
          retry_in_ms: 10000,
        },
      },
    ] satisfies JournalRow[]) {
      renderer.write(render(row));
    }
    renderer.write(render.finish());
  }
  renderer.verboseEvent("journal", "journalctl --user --unit remote-commander.service");

  const elapsed = performance.now() - started;
  renderer.outro(`演示结束，用时 ${formatDuration(elapsed)}`);
  await renderer.dispose();
  return 0;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
