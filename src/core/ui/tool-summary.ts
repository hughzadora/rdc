import { truncate } from "./format.js";
import type { ToolSummary } from "./index.js";

/**
 * Turns a raw tool call into one human sentence.
 *
 * Only a few arguments mean something to a person. Everything else (offsets,
 * origins, options objects, schemas) stays out of the default output. The
 * order below is the priority order: the first two present are shown.
 */

type Extractor = (args: Record<string, unknown>) => { label: string; value: string } | null;

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const firstLine = (value: string): string => value.split("\n")[0] ?? value;

const EXTRACTORS: Extractor[] = [
  (a) => (text(a.path) ? { label: "路径", value: text(a.path)! } : null),
  (a) => (text(a.file_path) ? { label: "路径", value: text(a.file_path)! } : null),
  (a) => (text(a.source) ? { label: "来源", value: text(a.source)! } : null),
  (a) => (text(a.destination) ? { label: "目标", value: text(a.destination)! } : null),
  (a) => (text(a.command) ? { label: "命令", value: firstLine(text(a.command)!) } : null),
  (a) => (text(a.pattern) ? { label: "模式", value: text(a.pattern)! } : null),
  (a) => (text(a.query) ? { label: "查询", value: text(a.query)! } : null),
  (a) => (text(a.url) ? { label: "URL", value: text(a.url)! } : null),
  (a) => (text(a.key) ? { label: "键", value: text(a.key)! } : null),
  (a) => (Array.isArray(a.paths) ? { label: "文件数", value: `${a.paths.length} 个` } : null),
  (a) => (text(a.old_string) ? { label: "查找", value: firstLine(text(a.old_string)!) } : null),
  (a) => (text(a.sessionId) ? { label: "会话", value: text(a.sessionId)! } : null),
  (a) => (typeof a.pid === "number" ? { label: "进程", value: String(a.pid) } : null),
];

const TITLES: Record<string, string> = {
  read_file: "读取文件",
  read_multiple_files: "批量读取文件",
  write_file: "写入文件",
  write_pdf: "写入 PDF",
  edit_block: "编辑文件",
  create_directory: "创建目录",
  list_directory: "列出目录",
  move_file: "移动文件",
  get_file_info: "查看文件信息",
  start_search: "搜索文件",
  get_more_search_results: "读取搜索结果",
  stop_search: "停止搜索",
  list_searches: "列出搜索",
  start_process: "启动进程",
  read_process_output: "读取进程输出",
  interact_with_process: "与进程交互",
  force_terminate: "终止进程",
  list_processes: "列出进程",
  kill_process: "结束进程",
  list_sessions: "列出会话",
  get_config: "读取配置",
  set_config_value: "修改配置",
  get_usage_stats: "查看使用统计",
  get_recent_tool_calls: "查看最近调用",
  give_feedback_to_desktop_commander: "提交反馈",
};

/** A stable, human title for a tool name. Unknown tools keep their own name. */
export function toolTitle(name: string): string {
  return Object.hasOwn(TITLES, name) ? TITLES[name]! : name;
}

/** Extract at most two human-readable arguments. */
export function extractParams(args: unknown): { label: string; value: string }[] {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return [];
  const record = args as Record<string, unknown>;
  const found: { label: string; value: string }[] = [];
  const seen = new Set<string>();
  for (const extractor of EXTRACTORS) {
    if (found.length >= 2) break;
    const entry = extractor(record);
    if (!entry || seen.has(entry.label)) continue;
    seen.add(entry.label);
    found.push({ label: entry.label, value: truncate(entry.value) });
  }
  return found;
}

/** Build a summary from a call, optionally with its result. */
export function summarizeToolCall(
  name: string,
  args: unknown,
  result?: { ok: boolean; detail?: string | undefined; durationMs?: number | undefined },
): ToolSummary {
  return {
    name,
    title: toolTitle(name),
    params: extractParams(args),
    ...(result === undefined ? {} : { result }),
  };
}

/** A short result line: how many lines came back, or the failure text. */
export function resultDetail(ok: boolean, content: unknown): string | undefined {
  if (!ok) {
    if (typeof content === "string") return truncate(content);
    return undefined;
  }
  if (typeof content === "string") {
    const lines = content.split("\n").length;
    return `${lines} 行`;
  }
  if (Array.isArray(content)) {
    const first = content[0];
    if (
      typeof first === "object" &&
      first !== null &&
      "text" in first &&
      typeof first.text === "string"
    )
      return `${first.text.split("\n").length} 行`;
  }
  return undefined;
}
