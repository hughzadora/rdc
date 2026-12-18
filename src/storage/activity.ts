import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ActivityEventSchema, type ActivityEvent } from "../contracts/events.js";

const KEEP_FILES = 5;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_READ_BYTES = 512 * 1024;
const DATE_FILE = /^activity-(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.jsonl$/;

function stateRoot(): string {
  const override = process.env.RDC_HOME;
  if (override?.startsWith("/")) return override;
  const stateHome = process.env.XDG_STATE_HOME;
  return join(stateHome?.startsWith("/") ? stateHome : join(homedir(), ".local", "state"), "rdc");
}

function localDate(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function secureDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o077)
    throw new Error("Activity history directory is not private.");
}

function nextPath(directory: string, now: Date, requiredBytes: number): string {
  const base = `activity-${localDate(now)}`;
  for (let index = 0; ; index += 1) {
    const suffix = index === 0 ? "" : `-${index}`;
    const path = join(directory, `${base}${suffix}.jsonl`);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.mode & 0o077)
        throw new Error("Activity history file is not private.");
      if (stat.size + requiredBytes <= MAX_FILE_BYTES) return path;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return path;
      throw error;
    }
  }
}

export function appendActivity(event: ActivityEvent, root = stateRoot()): boolean {
  const parsed = ActivityEventSchema.safeParse(event);
  if (!parsed.success) return false;
  try {
    const directory = join(root, "activity");
    secureDirectory(root);
    secureDirectory(directory);
    const line = `${JSON.stringify(parsed.data)}\n`;
    const path = nextPath(directory, new Date(event.timestamp), Buffer.byteLength(line));
    const fd = openSync(
      path,
      constants.O_CREAT |
        constants.O_APPEND |
        constants.O_WRONLY |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    );
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077 || stat.size >= MAX_FILE_BYTES)
        return false;
      if (Buffer.byteLength(line) + stat.size > MAX_FILE_BYTES) return false;
      writeSync(fd, line);
    } finally {
      closeSync(fd);
    }
    prune(directory);
    return true;
  } catch {
    return false;
  }
}

export function readActivity(root = stateRoot(), limit = 50): ActivityEvent[] | null {
  const directory = join(root, "activity");
  try {
    const dir = lstatSync(directory);
    if (!dir.isDirectory() || dir.isSymbolicLink() || dir.mode & 0o077) return null;
    const files = readdirSync(directory)
      .map((name) => ({ name, match: DATE_FILE.exec(name) }))
      .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
      .sort((left, right) => {
        const dateOrder = right.match[1]!.localeCompare(left.match[1]!);
        return dateOrder || Number(right.match[2] ?? 0) - Number(left.match[2] ?? 0);
      });
    const events: ActivityEvent[] = [];
    let remaining = MAX_READ_BYTES;
    for (const { name } of files) {
      if (remaining <= 0 || events.length >= limit) break;
      const fd = openSync(
        join(directory, name),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077) return null;
        const length = Math.min(stat.size, remaining);
        const buffer = Buffer.alloc(length);
        if (length) readSync(fd, buffer, 0, length, stat.size - length);
        remaining -= length;
        const lines = buffer.toString("utf8").split("\n").reverse();
        for (const line of lines) {
          if (!line) continue;
          try {
            const parsed = ActivityEventSchema.safeParse(JSON.parse(line));
            if (parsed.success) events.push(parsed.data);
          } catch (error) {
            // Malformed or partial lines are excluded from retained history.
            if (!(error instanceof SyntaxError)) return null;
          }
          if (events.length >= limit) break;
        }
      } finally {
        closeSync(fd);
      }
    }
    return events.reverse();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    return null;
  }
}

function prune(directory: string): void {
  const files = readdirSync(directory)
    .map((name) => ({ name, match: DATE_FILE.exec(name) }))
    .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
    .sort((left, right) => {
      const dateOrder = right.match[1]!.localeCompare(left.match[1]!);
      if (dateOrder !== 0) return dateOrder;
      return Number(right.match[2] ?? 0) - Number(left.match[2] ?? 0);
    })
    .map(({ name }) => name);
  for (const name of files.slice(KEEP_FILES)) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && !(stat.mode & 0o077))
      unlinkSync(path);
  }
}
