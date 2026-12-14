import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { redactMessage } from "./redact.js";

/**
 * The verbose session log.
 *
 * RDC keeps one file per day and only the newest five, so a long-lived install
 * cannot accumulate logs. Writes are queued and never awaited by the caller: a
 * log failure must not change the outcome of a command.
 */

const KEEP_SESSIONS = 5;

function logsDirectory(): string {
  const override = process.env.RDC_HOME;
  return join(
    override && override.startsWith("/") ? override : join(homedir(), ".mcp-cli"),
    "logs",
  );
}

function stamp(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function clock(date: Date): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

export class SessionLog {
  readonly path: string;
  readonly #directory: string;
  #queue: Promise<void> = Promise.resolve();
  #pruned = false;

  constructor(directory: string = logsDirectory(), now: Date = new Date()) {
    this.#directory = directory;
    this.path = join(directory, `session-${stamp(now)}.log`);
  }

  /** Append one line. Returns immediately; the write happens in order. */
  append(level: string, message: string): void {
    const line = `${clock(new Date())}  ${level.padEnd(5)}  ${redactMessage(message)}\n`;
    this.#queue = this.#queue
      .then(async () => {
        const parent = dirname(this.#directory);
        mkdirSync(parent, { recursive: true, mode: 0o700 });
        if (!lstatSync(parent).isDirectory()) return;
        mkdirSync(this.#directory, { mode: 0o700, recursive: true });
        const dir = lstatSync(this.#directory);
        if (!dir.isDirectory() || dir.mode & 0o077) return;
        // 追加必须跨进程原子化，并且不能跟随符号链接或更改已有文件的权限。
        const fd = openSync(
          this.path,
          constants.O_CREAT |
            constants.O_APPEND |
            constants.O_WRONLY |
            constants.O_NOFOLLOW |
            constants.O_NONBLOCK,
          0o600,
        );
        try {
          const file = fstatSync(fd);
          if (!file.isFile() || file.nlink !== 1 || file.mode & 0o077) return;
          writeSync(fd, line);
        } finally {
          closeSync(fd);
        }
        if (!this.#pruned) {
          this.#pruned = true;
          await this.#prune();
        }
      })
      .catch(() => {
        // A full disk or a read-only home must not fail a command.
      });
  }

  /** Resolve once every queued line is on disk. */
  async flush(): Promise<void> {
    await this.#queue;
  }

  async #prune(): Promise<void> {
    const glob = new Bun.Glob("session-*.log");
    const files: string[] = [];
    for await (const file of glob.scan({ cwd: this.#directory, onlyFiles: true }))
      if (/^session-\d{8}\.log$/.test(file)) files.push(file);
    if (files.length <= KEEP_SESSIONS) return;
    files.sort();
    for (const file of files.slice(0, files.length - KEEP_SESSIONS))
      await Bun.file(join(this.#directory, file))
        .delete()
        .catch(() => {});
  }
}
