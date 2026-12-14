import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";

/**
 * Tool calls RDC itself observed on the Tunnel's MCP channel.
 *
 * The guard in `src/tunnel/guard.ts` writes one `tools/result` line per
 * completed call to the private daily session log: the tool name, the outcome
 * and the elapsed time, never arguments or responses. That record is the only
 * local proof that a real client called a tool, because the Tunnel skips the
 * startup `tools/list` probe for a stdio channel and its health snapshot then
 * reports an empty tool list even while calls succeed.
 *
 * Reading is best-effort and bounded: status must never fail or stall because
 * of a log file.
 */

type ObservedToolCall = {
  /** The MCP tool name, e.g. `read_file`. */
  name: string;
  ok: boolean;
  elapsedMs: number;
  /** Local `YYYY-MM-DD HH:MM:SS`, built from the file's date and the line's clock. */
  at: string;
};

export type ToolCallEvidence = {
  /** Distinct tool names, most recently observed first, at most 12. */
  names: string[];
  /** Completed calls found in the retained session logs. */
  total: number;
  last: ObservedToolCall | null;
};

const LINE =
  /^(\d{2}:\d{2}:\d{2})\.\d{3}\s+DEBUG\s+tools\/result ([A-Za-z0-9_-]{1,64}) (ok|failed) (\d+)ms$/;
const SESSION = /^session-(\d{4})(\d{2})(\d{2})\.log$/;
const KEEP_FILES = 5;
const MAX_BYTES = 512 * 1024;
const MAX_NAMES = 12;

/** Read at most the tail of a file, so a long-running day stays cheap. */
function readTail(path: string, size: number): string | null {
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(descriptor);
    // The writer creates these files 0600 with a single link; anything else
    // was placed there by someone else and is not evidence.
    if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077) return null;
    const length = Math.min(stat.size, Math.min(size, MAX_BYTES));
    if (length === 0) return "";
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, stat.size - length);
    return buffer.toString("utf8");
  } catch {
    return null;
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Collect the completed calls in the retained session logs, newest first.
 * Returns null when there is nothing to read.
 */
export function readToolCallEvidence(root: string): ToolCallEvidence | null {
  const directory = join(root, "logs");
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o077) return null;
  } catch {
    return null;
  }
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    return null;
  }
  const files = entries
    .map((name) => ({ name, match: SESSION.exec(name) }))
    .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
    .sort((left, right) => right.name.localeCompare(left.name))
    .slice(0, KEEP_FILES);
  const names: string[] = [];
  let total = 0;
  let last: ObservedToolCall | null = null;
  for (const { name, match } of files) {
    const date = `${match[1]}-${match[2]}-${match[3]}`;
    const text = readTail(join(directory, name), MAX_BYTES);
    if (text === null) continue;
    const lines = text.split("\n");
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const parsed = LINE.exec(lines[index] ?? "");
      if (!parsed) continue;
      total += 1;
      const call: ObservedToolCall = {
        name: parsed[2]!,
        ok: parsed[3] === "ok",
        elapsedMs: Number(parsed[4]),
        at: `${date} ${parsed[1]}`,
      };
      last ??= call;
      if (!names.includes(call.name) && names.length < MAX_NAMES) names.push(call.name);
    }
  }
  if (total === 0) return null;
  return { names, total, last };
}
