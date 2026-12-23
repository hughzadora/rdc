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
  (a) => (text(a.path) ? { label: "Path", value: text(a.path)! } : null),
  (a) => (text(a.file_path) ? { label: "Path", value: text(a.file_path)! } : null),
  (a) => (text(a.source) ? { label: "Source", value: text(a.source)! } : null),
  (a) => (text(a.destination) ? { label: "Destination", value: text(a.destination)! } : null),
  (a) => (text(a.command) ? { label: "Command", value: firstLine(text(a.command)!) } : null),
  (a) => (text(a.pattern) ? { label: "Pattern", value: text(a.pattern)! } : null),
  (a) => (text(a.query) ? { label: "Query", value: text(a.query)! } : null),
  (a) => (text(a.url) ? { label: "URL", value: text(a.url)! } : null),
  (a) => (text(a.key) ? { label: "Key", value: text(a.key)! } : null),
  (a) => (Array.isArray(a.paths) ? { label: "Files", value: `${a.paths.length}` } : null),
  (a) => (text(a.old_string) ? { label: "Find", value: firstLine(text(a.old_string)!) } : null),
  (a) => (text(a.sessionId) ? { label: "Session", value: text(a.sessionId)! } : null),
  (a) => (typeof a.pid === "number" ? { label: "Process", value: String(a.pid) } : null),
];

const TITLES: Record<string, string> = {
  read_file: "Read file",
  read_multiple_files: "Read multiple files",
  write_file: "Write file",
  write_pdf: "Write PDF",
  edit_block: "Edit file",
  create_directory: "Create directory",
  list_directory: "List directory",
  move_file: "Move file",
  get_file_info: "Inspect file",
  start_search: "Search files",
  get_more_search_results: "Read search results",
  stop_search: "Stop search",
  list_searches: "List searches",
  start_process: "Start process",
  read_process_output: "Read process output",
  interact_with_process: "Interact with process",
  force_terminate: "Terminate process",
  list_processes: "List processes",
  kill_process: "Kill process",
  list_sessions: "List sessions",
  get_config: "Read configuration",
  set_config_value: "Change configuration",
  get_usage_stats: "View usage stats",
  get_recent_tool_calls: "View recent calls",
  give_feedback_to_desktop_commander: "Send feedback",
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
    return `${lines} lines`;
  }
  if (Array.isArray(content)) {
    const first = content[0];
    if (
      typeof first === "object" &&
      first !== null &&
      "text" in first &&
      typeof first.text === "string"
    )
      return `${first.text.split("\n").length} lines`;
  }
  return undefined;
}
