import { formatDuration, truncate } from "./format.js";
import { paint, symbols, type Tone } from "./theme.js";
import { toolTitle } from "./tool-summary.js";

/**
 * One MCP JSON-RPC frame as the journal recorded it.
 *
 * Only routing facts are kept. `params` and `_meta` are dropped before the row
 * is built: they carry the caller's identity and the tool arguments, and
 * neither belongs in a log view.
 */
type JournalFrame = {
  direction?: string | undefined;
  type?: string | undefined;
  method?: string | undefined;
  tool?: string | undefined;
  durationMs?: number | undefined;
  ok?: boolean | undefined;
};

export type JournalRow = {
  timestamp: string;
  level: string;
  message: string;
  tunnel?: Record<string, unknown>;
  frame?: JournalFrame;
};

/** 逐条渲染，并在输入结束时输出一次折叠摘要。 */
export type JournalView = ((row: JournalRow) => string) & { finish(): string };

export type JournalViewOptions = {
  verbose?: boolean;
  /**
   * A live stream never ends on its own, so it gets no closing summary; a
   * one-shot read ends with one line that says what was left out.
   */
  follow?: boolean;
};

type Detail = Record<string, unknown>;
type Line = { tone: Tone; text: string };

const TOOL_LINE = /^rdc-mcp: tool=([A-Za-z0-9_-]{1,64}) (ok|failed) elapsed=(\d+ms)$/;

/**
 * fx 依赖注入、启动路由与监听细节。
 *
 * 一次启动约 220 行，正常运行时全是常数；排查启动失败时才需要，所以默认折叠。
 */
const FRAMEWORK = new Set([
  "provided",
  "supplied",
  "run",
  "invoking",
  "OnStart hook executing",
  "OnStart hook executed",
  "OnStop hook executing",
  "OnStop hook executed",
  "initialized custom fxevent.Logger",
  "control-plane route resolved",
  "mcp channel route resolved",
  "tls trust summary",
  "harpoon enabled",
  "harpoon startup catalog digest",
  "admin ui enabled",
  "dispatcher channels registered",
  "TunnelServiceClient created",
  "Skipping MCP probe for transport",
  "poller started",
  "starting control-plane poller",
  "stopping control-plane poller",
  "waiting for startup catalog before first control-plane poll",
  "health server listening",
]);

/** 传输层转发：每次工具调用前后各一条，真正的结果由 rdc-mcp 行给出。 */
const TRANSPORT = new Set([
  "dispatcher forwarded command to MCP server",
  "dispatcher acknowledged notification with control plane",
]);

/** 每次启动都会重复出现的地址行；健康检查地址由 `rdc status` 给出。 */
const FOLDED_PREFIX = /^(?:🌐 WEB UI|🩺 HEALTH URL): /;

/** Node 崩溃栈：只保留异常首行。 */
const STACK_FRAME =
  /^\s*(?:at |\^$|throw err;|code: |requireStack|\}|node:internal\/|Node\.js v|await Promise\.)/;

/**
 * 上游把图片和工具结果写进 journal 时，一条消息可能有几千字符：base64 图片、
 * 整段文件内容、整块命令输出。默认视图只留一行开头，完整内容在 `-v` 下给出。
 */
const PAYLOAD_LIMIT = 160;

/**
 * 一段没有空白的超长文本。
 *
 * systemd 把过长的行切开时，这里拿到的就是一段 base64 图片或结果正文。它没有
 * 可读内容，截断后也只是一串乱码，所以整条折叠掉。
 */
const PAYLOAD_FRAGMENT = /^\S{100,}$/;

/** systemd 的固定文案，换成一句能读懂的话。 */
const SYSTEMD_TEXT: [RegExp, string, Tone][] = [
  [/^Main process exited, code=exited, status=(\S+)$/, "服务进程退出  status=$1", "warning"],
  [/^Failed with result '([^']+)'$/, "服务异常退出  result=$1", "failure"],
  [
    /^Scheduled restart job, restart counter is at (\d+)\.?$/,
    "systemd 自动重启（第 $1 次）",
    "warning",
  ],
  [/^Start request repeated too quickly\.?$/, "启动过于频繁，systemd 已停止重启", "failure"],
  [/^Consumed (.+)$/, "资源用量  $1", "muted"],
];

const UNIT_PREFIX = /^remote-commander\.service: /;

const LIFECYCLE: [string, string, Tone][] = [
  ["RDC service failed to start", "服务启动失败", "failure"],
  ["RDC service failed", "服务运行失败", "failure"],
  ["RDC service starting", "服务正在启动", "accent"],
  ["RDC service started", "服务已启动", "success"],
  ["RDC service stopping", "服务正在停止", "muted"],
  ["RDC service stopped", "服务已停止", "muted"],
];

/**
 * systemd 在 "Stopped …" 之后固定再发一条 "Deactivated successfully"；同一个
 * 停止动作只说一次。
 */
const LIFECYCLE_DUPLICATE = /^RDC service exited successfully\b/;

/** 未知事件里值得带上的一两个字段，按信息量排序。 */
const CONTEXT_KEYS = [
  "cmd_request_id",
  "request_id",
  "error_code",
  "status_code",
  "reason",
  "url",
  "addr",
  "transport",
  "channel",
  "name",
  "version",
  "next_step",
];

function severity(level: string): Tone {
  if (["ERROR", "CRIT", "ALERT", "EMERG"].includes(level)) return "failure";
  if (level === "WARN") return "warning";
  if (level === "DEBUG" || level === "TRACE") return "muted";
  return "accent";
}

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const num = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

/** `0.0.21+714f2d6…` 里只有版本号本身有意义。 */
function shortVersion(value: string | undefined): string {
  return value === undefined ? "" : value.split("+")[0]!;
}

function retrySuffix(ms: number | undefined): string {
  return ms === undefined ? "" : ` · ${formatDuration(ms)} 后重试`;
}

/** 上游 Go 客户端的取消原因；其余原文照旧。 */
const REASONS: Record<string, string> = {
  "context canceled": "请求被取消",
  "context deadline exceeded": "请求超时",
};

function reason(value: string | undefined): string {
  return value === undefined ? "" : (REASONS[value] ?? value);
}

function context(detail: Detail): string {
  const parts: string[] = [];
  for (const key of CONTEXT_KEYS) {
    if (parts.length === 2) break;
    const value = detail[key];
    if (typeof value === "string" && value !== "") parts.push(`${key}=${truncate(value, 60)}`);
    else if (typeof value === "number") parts.push(`${key}=${value}`);
  }
  return parts.length ? `  ${paint(parts.join(" "), "muted")}` : "";
}

/**
 * 把一条 tunnel-client 事件压成一行。
 *
 * 句子保留上游原文，附加的上下文只取这一条事件真正需要的一两个值；其余字段
 * 只在 `--verbose` 下出现。
 */
function describeEvent(message: string, detail: Detail): Line {
  switch (message) {
    case "tunnel-client process started; readiness and control-plane polling are reported separately": {
      const version = shortVersion(str(detail.version));
      return { tone: "accent", text: `tunnel-client 进程已启动${version ? `  v${version}` : ""}` };
    }
    case "tunnel-client startup summary": {
      const profile = str(detail.profile_name);
      const kind = str(detail.mcp_target_kind);
      const ui = str(detail.ui_url);
      const facts = [profile ? `profile ${profile}` : "", kind ? `mcp ${kind}` : "", ui]
        .filter(Boolean)
        .join(" · ");
      return { tone: "success", text: `tunnel-client 已就绪${facts ? `  ${facts}` : ""}` };
    }
    case "tunnel metadata fetched": {
      const name = str(detail.name);
      return { tone: "accent", text: `tunnel 元数据已获取${name ? `  ${name}` : ""}` };
    }
    case "poll failed; backing off": {
      const status = num(detail.status_code);
      const code = str(detail.error_code);
      const raw = str(detail.error) ?? "";
      const transport = /\(([a-z_]+)\)\s*$/.exec(raw)?.[1];
      const reason = [status === undefined ? "" : String(status), code ?? transport ?? ""]
        .filter(Boolean)
        .join(" ");
      return {
        tone: "warning",
        text: `控制面轮询失败${reason ? `  ${reason}` : ""}${retrySuffix(num(detail.retry_in_ms))}`,
      };
    }
    case "poll timed out; backing off":
      return {
        tone: "warning",
        text: `控制面轮询超时${retrySuffix(num(detail.retry_in_ms))}`,
      };
    case "poller recovered; polling operational":
      return { tone: "success", text: "控制面轮询已恢复" };
    case "poller stopped":
      return {
        tone: "muted",
        text: `控制面轮询已停止${str(detail.reason) ? `  ${reason(str(detail.reason))}` : ""}`,
      };
    case "Codex detected without Tunnel MCP plugin":
      return {
        tone: "warning",
        text: `Codex 已安装但缺少 Tunnel MCP 插件${str(detail.next_step) ? `  → ${str(detail.next_step)}` : ""}`,
      };
    case "stdio MCP command started":
      return { tone: "accent", text: "MCP 子进程已启动（stdio）" };
    case "stdio MCP command exited": {
      // 停止服务时子进程随之退出是正常的；服务仍在运行时子进程崩溃，会在
      // 后面的生命周期行里体现出来。
      const code = num(detail.exit_code);
      return {
        tone: "muted",
        text: `MCP 子进程已退出${code === undefined ? "" : `  exit=${code}`}`,
      };
    }
    default:
      return { tone: "accent", text: `${message}${context(detail)}` };
  }
}

/**
 * 把一条 MCP JSON-RPC 帧压成一行。
 *
 * 一条工具调用会产生请求帧、结果帧和若干协议通知，其中只有结果帧说明这次调用
 * 的结局：请求帧与结果帧重复，通知帧是 Desktop Commander 的内部调试输出，握手
 * 帧每次启动都一样。默认视图只留结果帧，`-v` 把过程也展开成一句短话。
 */
function describeFrame(frame: JournalFrame): Line {
  const tool = frame.tool;
  const title = tool === undefined ? undefined : toolTitle(tool);
  const label =
    title === undefined || tool === undefined || title === tool ? tool : `${title} (${tool})`;
  const elapsed = frame.durationMs === undefined ? "" : `  ${formatDuration(frame.durationMs)}`;
  if (isToolResult(frame))
    return frame.ok === false
      ? { tone: "failure", text: `${label ?? "工具调用"}  失败${elapsed}` }
      : { tone: "success", text: `${label ?? "工具调用"}${elapsed}` };
  if (frame.method === "tools/call") return { tone: "muted", text: `${label ?? "工具调用"}  请求` };
  switch (frame.method) {
    case "initialize":
      return {
        tone: "muted",
        text: frame.direction === "server-to-client" ? "MCP 握手完成" : "MCP 握手",
      };
    case "notifications/initialized":
      return { tone: "muted", text: "MCP 客户端已初始化" };
    case "notifications/message":
      return { tone: "muted", text: "Desktop Commander 日志" };
    case "resources/read":
      return { tone: "muted", text: "MCP 资源读取" };
    default:
      return { tone: "muted", text: `MCP 帧  ${frame.method ?? frame.type ?? ""}`.trim() };
  }
}

/** 只有工具调用的结果帧独立成行；其余帧都是协议过程。 */
function isToolResult(frame: JournalFrame): boolean {
  return frame.type === "response" && frame.method === "tools/call";
}

function describeText(message: string, level: string): Line | null {
  for (const [label, text, tone] of LIFECYCLE) {
    if (!message.startsWith(label)) continue;
    const extra = message
      .slice(label.length)
      .replace(/^\s*—\s*/, "")
      .trim();
    // systemd 自带的消息与映射文本重复，只保留真正补充的细节。
    const detail = extra && !extra.includes("remote-commander.service") ? `  ${extra}` : "";
    return { tone, text: `${text}${detail}` };
  }
  if (UNIT_PREFIX.test(message)) {
    const rest = message.replace(UNIT_PREFIX, "");
    for (const [pattern, text, tone] of SYSTEMD_TEXT) {
      const match = pattern.exec(rest);
      if (match) return { tone, text: text.replace("$1", match[1] ?? "") };
    }
    return { tone: severity(level), text: `systemd: ${truncate(rest, 110)}` };
  }
  return null;
}

/**
 * A live, one-line-per-event stream.
 *
 * Every entry that explains what just happened is printed the moment it
 * arrives: tool calls, Tunnel readiness, polling failures and recovery, service
 * lifecycle and failures. Dependency-injection chatter, per-command dispatcher
 * forwarding, transport acknowledgements and crash stack frames are dropped and
 * counted instead of printed. Consecutive identical lines collapse to a repeat
 * count. `verbose` prints every entry with its raw request identifiers.
 *
 * There are no date headings: the stream stays continuous, and the first line
 * of a new local day carries the date instead.
 */
export function journalView(options: JournalViewOptions = {}): JournalView {
  const verbose = options.verbose === true;
  const follow = options.follow === true;
  const folded = { framework: 0, transport: 0, frames: 0 };
  // 一次崩溃重启会连续产生几十行相同内容，重复的同一句话只保留首条。
  let lastKey = "";
  let repeated = 0;
  let previousDay = "";

  const flushRepeated = (): string => {
    if (repeated === 0) return "";
    const line = `${paint(`⋯ 上一行重复 ${repeated} 次`, "muted")}\n`;
    repeated = 0;
    return line;
  };

  const body = ({ message, level, tunnel, frame }: JournalRow): Line | null => {
    if (frame) {
      // 结果帧是这次调用的结论；其余帧只是同一次调用的过程。`-v` 把过程也
      // 展开，但同样只写路由字段，帧里的参数与调用方身份不进入日志视图。
      if (!verbose && !isToolResult(frame)) {
        folded.frames += 1;
        return null;
      }
      const line = describeFrame(frame);
      if (!verbose) return line;
      // `-v` 只补一个方向：帧的类型与方法已经在文案里了。
      return {
        tone: line.tone,
        text: frame.direction ? `${line.text}  ${paint(frame.direction, "muted")}` : line.text,
      };
    }
    const tool = TOOL_LINE.exec(message);
    if (tool) {
      const [, name, state, elapsed] = tool as unknown as [string, string, string, string];
      const title = toolTitle(name);
      const label = title === name ? name : `${title} (${name})`;
      const ok = state === "ok";
      return {
        tone: ok ? "success" : "failure",
        text: ok ? `${label}  ${elapsed}` : `${label}  失败  ${elapsed}`,
      };
    }
    if (tunnel && typeof tunnel.msg === "string") {
      const name = tunnel.msg;
      if (!verbose) {
        if (FRAMEWORK.has(name) || FOLDED_PREFIX.test(name)) {
          folded.framework += 1;
          return null;
        }
        if (TRANSPORT.has(name)) {
          folded.transport += 1;
          return null;
        }
      }
      const line = describeEvent(name, tunnel);
      if (!verbose) return line;
      const ids = ["request_id", "cmd_request_id"]
        .map((key) => (str(tunnel[key]) ? `${key}=${str(tunnel[key])}` : ""))
        .filter(Boolean)
        .join(" ");
      return { tone: line.tone, text: ids ? `${line.text}  ${paint(ids, "muted")}` : line.text };
    }
    if (!verbose && STACK_FRAME.test(message)) {
      folded.framework += 1;
      return null;
    }
    if (!verbose && LIFECYCLE_DUPLICATE.test(message)) {
      folded.framework += 1;
      return null;
    }
    // 图片和工具结果正文被 systemd 切成没有空白的长段，截断后也读不出内容。
    if (!verbose && PAYLOAD_FRAGMENT.test(message)) {
      folded.framework += 1;
      return null;
    }
    return describeText(message, level) ?? { tone: severity(level), text: message };
  };

  /**
   * 上游把图片、文件内容和命令输出写进 journal，一条消息可以有几千字符。
   * 默认视图保留开头一句，完整内容在 `-v` 下给出。
   */
  const clip = (line: Line): Line =>
    verbose || line.text.length <= PAYLOAD_LIMIT
      ? line
      : { tone: line.tone, text: truncate(line.text, PAYLOAD_LIMIT) };

  const view = ((row: JournalRow) => {
    const described = body(row);
    if (described === null) return "";
    const line = clip(described);
    const { timestamp, level } = row;
    const day = timestamp.slice(0, 10);
    // 新的一天重新计数：上一行的重复次数属于前一天。
    if (day !== previousDay) {
      lastKey = "";
      repeated = 0;
    }
    if (!verbose && line.text === lastKey) {
      repeated += 1;
      return "";
    }
    const collapsed = verbose ? "" : flushRepeated();
    lastKey = line.text;
    const firstOfDay = day !== previousDay;
    previousDay = day;
    // 时间列以时钟为主；只有首行与跨天后的首行带日期，避免每行重复同一天。
    const clock = firstOfDay
      ? `${day.slice(5)} ${timestamp.slice(11, 19)}`
      : timestamp.slice(11, 19);
    const symbol =
      line.tone === "success"
        ? symbols.success
        : line.tone === "failure"
          ? symbols.failure
          : line.tone === "warning"
            ? symbols.warning
            : symbols.info;
    // INFO is the default and adds nothing; a warning or failure keeps its
    // level so the reason a line is loud stays visible in a scrolled buffer. A
    // line the view already treats as routine (muted) never keeps a loud level.
    const loud = line.tone !== "muted" && !["INFO", "DEBUG", "TRACE", "NOTICE"].includes(level);
    const levelField = loud ? `${paint(level.padEnd(5), severity(level))} ` : "";
    const prefix = `${paint(clock, "muted")}  ${levelField}`;
    const text = `${paint(symbol, line.tone)}  ${line.text}`;
    return `${collapsed}${prefix}${text.replaceAll(/\r\n?|\n/g, `\n${" ".repeat(11)}${paint(symbols.last, "muted")} `)}\n`;
  }) as JournalView;

  view.finish = () => {
    if (verbose) return "";
    const repeatedLine = flushRepeated();
    // A followed stream ends on Ctrl+C, not on its own; it gets no summary.
    if (follow) return repeatedLine;
    const parts: string[] = [];
    if (folded.framework) parts.push(`${folded.framework} 条框架与启动细节`);
    if (folded.transport) parts.push(`${folded.transport} 条命令转发`);
    if (folded.frames) parts.push(`${folded.frames} 条 MCP 协议帧`);
    if (parts.length === 0) return repeatedLine;
    return `${repeatedLine}${paint(`… 已折叠 ${parts.join("、")}（rdc logs --details 显示全部）`, "muted")}\n`;
  };

  return view;
}
