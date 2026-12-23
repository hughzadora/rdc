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
  [
    /^Main process exited, code=exited, status=(\S+)$/,
    "Service process exited  status=$1",
    "warning",
  ],
  [/^Failed with result '([^']+)'$/, "Service exited abnormally  result=$1", "failure"],
  [
    /^Scheduled restart job, restart counter is at (\d+)\.?$/,
    "systemd scheduled restart (attempt $1)",
    "warning",
  ],
  [
    /^Start request repeated too quickly\.?$/,
    "Start request repeated too quickly; systemd stopped restarting",
    "failure",
  ],
  [/^Consumed (.+)$/, "Resource use  $1", "muted"],
];

const UNIT_PREFIX = /^remote-commander\.service: /;

const LIFECYCLE: [string, string, Tone][] = [
  ["RDC service failed to start", "Service failed to start", "failure"],
  ["RDC service failed", "Service failed", "failure"],
  ["RDC service starting", "Service starting", "accent"],
  ["RDC service started", "Service started", "success"],
  ["RDC service stopping", "Service stopping", "muted"],
  ["RDC service stopped", "Service stopped", "muted"],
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
  return ms === undefined ? "" : ` · retry in ${formatDuration(ms)}`;
}

/** Upstream Go client cancellation reasons; other text is kept verbatim. */
const REASONS: Record<string, string> = {
  "context canceled": "request cancelled",
  "context deadline exceeded": "request timed out",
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
      return {
        tone: "accent",
        text: `tunnel-client process started${version ? `  v${version}` : ""}`,
      };
    }
    case "tunnel-client startup summary": {
      const profile = str(detail.profile_name);
      const kind = str(detail.mcp_target_kind);
      const ui = str(detail.ui_url);
      const facts = [profile ? `profile ${profile}` : "", kind ? `mcp ${kind}` : "", ui]
        .filter(Boolean)
        .join(" · ");
      return { tone: "success", text: `tunnel-client ready${facts ? `  ${facts}` : ""}` };
    }
    case "tunnel metadata fetched": {
      const name = str(detail.name);
      return { tone: "accent", text: `tunnel metadata fetched${name ? `  ${name}` : ""}` };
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
        text: `control-plane poll failed${reason ? `  ${reason}` : ""}${retrySuffix(num(detail.retry_in_ms))}`,
      };
    }
    case "poll timed out; backing off":
      return {
        tone: "warning",
        text: `control-plane poll timed out${retrySuffix(num(detail.retry_in_ms))}`,
      };
    case "poller recovered; polling operational":
      return { tone: "success", text: "control-plane polling recovered" };
    case "poller stopped":
      return {
        tone: "muted",
        text: `control-plane polling stopped${str(detail.reason) ? `  ${reason(str(detail.reason))}` : ""}`,
      };
    case "Codex detected without Tunnel MCP plugin":
      return {
        tone: "warning",
        text: `Codex is installed without the Tunnel MCP plugin${str(detail.next_step) ? `  → ${str(detail.next_step)}` : ""}`,
      };
    case "stdio MCP command started":
      return { tone: "accent", text: "MCP child process started (stdio)" };
    case "stdio MCP command exited": {
      const code = num(detail.exit_code);
      return {
        tone: "muted",
        text: `MCP child process exited${code === undefined ? "" : `  exit=${code}`}`,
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
      ? { tone: "failure", text: `${label ?? "Tool call"}  failed${elapsed}` }
      : { tone: "success", text: `${label ?? "Tool call"}${elapsed}` };
  if (frame.method === "tools/call")
    return { tone: "muted", text: `${label ?? "Tool call"}  request` };
  switch (frame.method) {
    case "initialize":
      return {
        tone: "muted",
        text: frame.direction === "server-to-client" ? "MCP handshake complete" : "MCP handshake",
      };
    case "notifications/initialized":
      return { tone: "muted", text: "MCP client initialized" };
    case "notifications/message":
      return { tone: "muted", text: "Desktop Commander log" };
    case "resources/read":
      return { tone: "muted", text: "MCP resource read" };
    default:
      return { tone: "muted", text: `MCP frame  ${frame.method ?? frame.type ?? ""}`.trim() };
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
    const line = `${paint(`⋯ previous line repeated ${repeated} times`, "muted")}\n`;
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
        text: ok ? `${label}  ${elapsed}` : `${label}  failed  ${elapsed}`,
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
    if (folded.framework) parts.push(`${folded.framework} framework/startup details`);
    if (folded.transport) parts.push(`${folded.transport} command forwards`);
    if (folded.frames) parts.push(`${folded.frames} MCP protocol frames`);
    if (parts.length === 0) return repeatedLine;
    return `${repeatedLine}${paint(`… folded ${parts.join(", ")} (rdc logs --details shows all)`, "muted")}\n`;
  };

  return view;
}
