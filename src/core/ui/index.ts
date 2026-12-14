import * as clack from "@clack/prompts";
import { redactRecord } from "./redact.js";
import { SessionLog } from "./logfile.js";
import { formatDuration, truncate } from "./format.js";
import { guide, paint, symbols, toneForSymbol, type Tone } from "./theme.js";

/**
 * How the renderer is allowed to decorate its output.
 *
 * - `pretty` is an interactive terminal: symbols, guides, and spinners.
 * - `plain` is a pipe or a workspace sink: the same messages, no glyphs, so
 *   scripted output and the workspace stay stable.
 * - `raw` is machine output (`status --json`): only the payload, ever.
 */
export type UiMode = "pretty" | "plain" | "raw";

export type UiOptions = {
  mode?: UiMode;
  verbose?: boolean;
  /** A workspace owns the terminal and receives chunks instead of stdout. */
  sink?: (chunk: string) => void;
};

export type ToolSummary = {
  /** The MCP tool name, e.g. `read_file`. */
  name: string;
  /** A human title, e.g. `读取本地文件`. */
  title: string;
  /** Extracted human-readable arguments. */
  params?: { label: string; value: string }[];
  /** The outcome once the call settles. */
  result?: { ok: boolean; detail?: string | undefined; durationMs?: number | undefined };
};

export type ErrorReport = {
  /** What went wrong, in one sentence. */
  what: string;
  /** The concrete next action. */
  fix: string;
  /** A command or setting to highlight. */
  command?: string;
};

const CANCEL = Symbol("cancel");

function defaultMode(): UiMode {
  return process.stdout.isTTY === true ? "pretty" : "plain";
}

function isCancel(value: unknown): boolean {
  return value === CANCEL || clack.isCancel(value) === true;
}

/**
 * The terminal went away while a prompt was open.
 *
 * Clack 的提示在 stdin 结束时不会自行结束（raw 模式无法复位），进程会一直占着
 * CPU 空转。用 stdin 的 end/close 与提示竞速，让调用方像取消一样收尾。
 */
function stdinClosed(): Promise<null> {
  // The terminal may have closed before the prompt existed; `once("end")`
  // would then wait forever, so the current state decides first.
  if (process.stdin.readableEnded || process.stdin.destroyed) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (): void => resolve(null);
    process.stdin.once("end", done);
    process.stdin.once("close", done);
    process.stdin.once("error", done);
  });
}

/**
 * The write failed because the terminal is gone.
 *
 * A closed window surfaces as EPIPE, EIO or ENXIO depending on when the write
 * lands, and clack's own raw-mode call fails with EIO once the terminal is
 * gone. The process has nothing left to render, so the caller stops writing
 * rather than reporting a failure the user cannot act on.
 */
export function isTerminalGone(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code: unknown }).code) : "";
  if (["EPIPE", "EIO", "ENXIO", "EBADF", "ERR_STREAM_DESTROYED"].includes(code)) return true;
  // Node's readline raises a bare Error for a raw-mode restore, with the errno
  // only in the message: "setRawMode failed with errno: 5" is EIO.
  const message = "message" in error ? String((error as { message: unknown }).message) : "";
  return /setRawMode failed with errno: (?:5|EIO)\b/.test(message);
}

/**
 * Make a closed terminal harmless.
 *
 * Node's readline restores cooked mode when its input ends. If the terminal is
 * already gone, `setRawMode` throws EIO from inside an event handler, which
 * Bun reports as an uncaught exception and turns into a non-zero exit. There is
 * nothing to restore on a closed terminal, so the failure is swallowed and the
 * stream error handlers keep an EIO write from crashing the process too.
 *
 * Bun reports a failed write to a closed terminal as an `error` event on the
 * stream rather than a throw from `write`, so the listener is what keeps the
 * process alive — and it has to be installed for every mode, because a pipe
 * output or a demo started after the window closed writes in `plain` mode too.
 *
 * Installed once, and only for the terminal-gone codes; a real I/O fault still
 * surfaces.
 */
let terminalGuards = false;
function installTerminalGuards(): void {
  if (terminalGuards) return;
  terminalGuards = true;
  // `setRawMode` is typed as returning the stream; a closed terminal returns
  // false from the same call, so the wrapper keeps the original signature and
  // only replaces the failure with that false.
  const stdin = process.stdin as typeof process.stdin & {
    setRawMode?: (mode: boolean) => typeof process.stdin;
  };
  // Piped input has no terminal to configure; only a tty exposes setRawMode.
  if (typeof stdin.setRawMode === "function") {
    const setRawMode = stdin.setRawMode.bind(stdin);
    stdin.setRawMode = ((mode: boolean) => {
      try {
        return setRawMode(mode);
      } catch (error) {
        if (isTerminalGone(error)) return false;
        throw error;
      }
    }) as typeof stdin.setRawMode;
  }
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (error: unknown) => {
      if (!isTerminalGone(error)) throw error;
    });
  }
}

/** Wait for a prompt, but give up when its terminal disappears. */
async function prompted<T>(prompt: Promise<T>): Promise<T | null> {
  if (!process.stdin.isTTY) return prompt;
  // A prompt that fails because raw mode could not be entered is a closed
  // terminal, not a user error: treat it like a cancel.
  const settled = prompt.catch((error: unknown) => {
    if (isTerminalGone(error) || /setRawMode/i.test(String(error))) return null;
    throw error;
  });
  return Promise.race([settled, stdinClosed()]);
}

/**
 * The one writer for everything the CLI prints.
 *
 * Every write goes through a promise queue so two concurrent operations (two
 * Tunnel checks, a spinner and a log line) can never interleave on the same
 * row. At most one spinner exists at a time; starting another suspends the
 * first instead of drawing a second row.
 */
export class Ui {
  readonly mode: UiMode;
  readonly verbose: boolean;
  readonly #sink: ((chunk: string) => void) | null;
  readonly #log: SessionLog;
  #queue: Promise<void> = Promise.resolve();
  #spinner: ReturnType<typeof clack.spinner> | null = null;
  #spinnerLabel: string | null = null;
  #closed = false;
  #gone = false;

  constructor(options: UiOptions = {}) {
    this.mode = options.mode ?? defaultMode();
    // 部分伪终端未设置窗口大小，Clack 在零列时会逐字换行。
    if (this.mode === "pretty" && process.stdout.columns === 0) process.stdout.columns = 80;
    this.verbose = options.verbose ?? false;
    this.#sink = options.sink ?? null;
    this.#log = new SessionLog();
    installTerminalGuards();
  }

  /** The path of the session log, shown when a command fails. */
  get logPath(): string {
    return this.#log.path;
  }

  /** Write one chunk of already-formatted text. */
  write(chunk: string): void {
    // Piped output must stay byte-identical and synchronous, so a command's
    // return value cannot outrun its own stdout.
    if (this.mode !== "pretty") {
      this.#emit(chunk);
      return;
    }
    this.#enqueue(() => this.#emit(chunk));
  }

  intro(title: string, subtitle?: string): void {
    if (this.mode !== "pretty") return;
    this.#enqueue(() => {
      this.#suspendSpinner();
      clack.intro(paint(title, "accent"));
      if (subtitle) this.#emit(`${guide()}  ${paint(subtitle, "muted")}\n`);
    });
  }

  outro(message: string, tone: Tone = "success"): void {
    if (this.mode !== "pretty") return;
    this.#enqueue(() => {
      this.#suspendSpinner();
      clack.outro(paint(message, tone));
      this.#closed = true;
    });
  }

  /** A neutral line inside the current block. */
  log(
    message: string,
    options: { tone?: "plain" | "muted" | "success" | "warning" | "failure" } = {},
  ): void {
    if (this.mode !== "pretty") {
      this.write(`${message}\n`);
      return;
    }
    this.#enqueue(() => {
      this.#suspendSpinner();
      const tone = options.tone ?? "plain";
      const glyph =
        tone === "success"
          ? symbols.success
          : tone === "failure"
            ? symbols.failure
            : tone === "warning"
              ? symbols.warning
              : symbols.info;
      this.#emit(`${guide()}\n${paint(glyph, toneForSymbol(glyph))}  ${paint(message, tone)}\n`);
      this.#resumeSpinner();
    });
  }

  /**
   * A step that updates in place. Returns a handle; `succeed`/`fail` close it.
   */
  step(label: string): StepHandle {
    if (this.mode !== "pretty") return new StepHandle(this, label, false);
    return new StepHandle(this, label, true);
  }

  /** A spinner that refreshes one row. Only one is drawn at a time. */
  spinner(label: string): StepHandle {
    if (this.mode !== "pretty") return new StepHandle(this, label, false);
    this.#enqueue(() => {
      if (this.#spinner) this.#spinner.stop();
      this.#spinner = clack.spinner();
      this.#spinnerLabel = label;
      this.#spinner.start(paint(label, "muted"));
    });
    return new StepHandle(this, label, true, this);
  }

  /** A tool call, rendered as a titled block with extracted arguments. */
  tool(summary: ToolSummary): void {
    if (this.mode !== "pretty") {
      const params = (summary.params ?? [])
        .map(({ label, value }) => `${label}: ${truncate(value)}`)
        .join(", ");
      const outcome = summary.result
        ? ` → ${summary.result.ok ? "ok" : "failed"}${summary.result.durationMs === undefined ? "" : ` (${formatDuration(summary.result.durationMs)})`}`
        : "";
      this.write(`${summary.title} (${summary.name})${params ? ` — ${params}` : ""}${outcome}\n`);
      return;
    }
    this.#enqueue(() => {
      this.#suspendSpinner();
      this.#emit(
        `${guide()}\n${paint(symbols.action, "accent")}  ${summary.title} ${paint(`(${summary.name})`, "muted")}\n`,
      );
      const params = summary.params ?? [];
      params.forEach(({ label, value }, index) => {
        const branch =
          index === params.length - 1 && !summary.result ? symbols.last : symbols.branch;
        this.#emit(
          `${guide()}  ${paint(branch, "muted")} ${label}: ${paint(truncate(value), "muted")}\n`,
        );
      });
      if (summary.result) {
        const { ok, detail, durationMs } = summary.result;
        const mark = ok ? symbols.success : symbols.failure;
        const timing =
          durationMs === undefined ? "" : paint(` (${formatDuration(durationMs)})`, "muted");
        const body = detail ? `${detail}${timing}` : timing.trim();
        this.#emit(
          `${guide()}  ${paint(symbols.last, "muted")} ${paint("结果", "muted")}: ${paint(mark, ok ? "success" : "failure")} ${body}\n`,
        );
      }
      this.#resumeSpinner();
    });
  }

  /**
   * A destructive-action confirmation. Returns false on cancel so the caller
   * can skip the action instead of throwing.
   */
  async confirm(options: {
    message: string;
    detail?: string;
    danger?: boolean;
    signal?: AbortSignal;
  }): Promise<boolean> {
    if (this.mode === "raw") return false;
    // An interactive prompt must not overtake queued output.
    await this.#drain();
    if (this.mode === "plain") {
      if (!process.stdin.isTTY)
        throw new Error(`Non-interactive confirmation required: ${options.message} Pass --yes.`);
      this.write(`${options.message}${options.detail ? `\n${options.detail}` : ""}\n`);
      return (await this.#plainConfirm()) === true;
    }
    this.#endSpinner();
    const answer = await prompted(
      clack.confirm({
        message: `${paint(options.message, options.danger ? "warning" : "plain")}${options.detail ? `\n${paint(options.detail, "muted")}` : ""}`,
        ...(options.signal ? { signal: options.signal } : {}),
        initialValue: false,
        active: "是",
        inactive: "否",
      }),
    );
    return isCancel(answer) ? false : answer === true;
  }

  /** Ask for a value. Returns null when the user cancels. */
  async text(options: {
    message: string;
    placeholder?: string;
    secret?: boolean;
  }): Promise<string | null> {
    if (this.mode !== "pretty") return null;
    await this.#drain();
    this.#suspendSpinner();
    const answer = options.secret
      ? await prompted(clack.password({ message: options.message }))
      : await prompted(
          clack.text({
            message: options.message,
            ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
          }),
        );
    this.#resumeSpinner();
    if (isCancel(answer)) return null;
    return String(answer);
  }

  /** A failure with a concrete fix, and the log path when a session exists. */
  error(report: ErrorReport): void {
    const command = report.command ? ` ${paint(`\`${report.command}\``, "accent")}` : "";
    // Diagnostics go to stderr so a pipe can keep stdout machine-readable.
    const emit = (chunk: string): void => {
      if (this.#sink) this.#sink(chunk);
      else process.stderr.write(chunk);
    };
    if (this.mode !== "pretty") {
      emit(
        `${report.what}\nHow to fix: ${report.fix}${report.command ? ` (${report.command})` : ""}\n`,
      );
      return;
    }
    this.#enqueue(() => {
      this.#suspendSpinner();
      emit(`${guide()}\n${paint(symbols.failure, "failure")}  ${paint("操作失败", "failure")}\n`);
      emit(`${guide()}  ${paint(symbols.branch, "muted")} 发生了什么: ${report.what}\n`);
      emit(`${guide()}  ${paint(symbols.last, "muted")} 怎么解决: ${report.fix}${command}\n`);
      emit(`${guide()}\n`);
      this.#resumeSpinner();
    });
  }

  /** 详细信息仅用于终端，避免把路径、参数或错误正文写入会话日志。 */
  verboseEvent(event: string, payload?: unknown): void {
    this.#log.append("DEBUG", event);
    if (!this.verbose) return;
    const clean = redactRecord(payload);
    const detail =
      clean === undefined ? "" : ` ${typeof clean === "string" ? clean : JSON.stringify(clean)}`;
    const stamp = new Date().toISOString().slice(11, 23);
    const line = `${stamp} ${event}${detail}\n`;
    if (this.mode !== "pretty") {
      process.stderr.write(line);
      return;
    }
    this.#enqueue(() => {
      this.#suspendSpinner();
      process.stderr.write(`${guide()}  ${paint(line.trimEnd(), "muted")}\n`);
      this.#resumeSpinner();
    });
  }

  /** A status block: label column and tone-colored value column. */
  fields(rows: { label: string; value: string; tone?: Tone }[]): void {
    if (this.mode !== "pretty") {
      this.write(`${rows.map(({ label, value }) => `${label}: ${value}`).join("\n")}\n`);
      return;
    }
    this.#enqueue(() => {
      this.#suspendSpinner();
      const width = Math.max(...rows.map(({ label }) => Bun.stringWidth(label))) + 2;
      for (const { label, value, tone } of rows) {
        const mark =
          tone === "success"
            ? paint(symbols.success, "success")
            : tone === "failure"
              ? paint(symbols.failure, "failure")
              : tone === "warning"
                ? paint(symbols.warning, "warning")
                : null;
        const glyph = mark ? `${mark}  ` : `${paint(symbols.branch, "muted")} `;
        this.#emit(
          `${guide()}  ${glyph}${paint(label + " ".repeat(width - Bun.stringWidth(label)), "muted")}${paint(value, tone ?? "plain")}\n`,
        );
      }
      this.#resumeSpinner();
    });
  }

  /** A titled section header inside the current block. */
  section(title: string): void {
    if (this.mode !== "pretty") return;
    this.#enqueue(() => {
      this.#suspendSpinner();
      this.#emit(`${guide()}\n${paint(symbols.action, "accent")}  ${paint(title, "accent")}\n`);
      this.#resumeSpinner();
    });
  }

  /** Wait until every queued log line is on disk. */
  async flushLog(): Promise<void> {
    await this.#drain();
    await this.#log.flush();
  }

  /** Close the spinner and the guide so no line is left hanging. */
  async dispose(): Promise<void> {
    this.#enqueue(() => {
      if (this.#spinner) {
        this.#spinner.stop();
        this.#spinner = null;
        this.#spinnerLabel = null;
      }
      if (this.mode === "pretty" && !this.#closed) {
        this.#emit(`${guide()}\n`);
        this.#closed = true;
      }
    });
    await this.#queue;
    await this.#log.flush();
  }

  /** @internal Used by step handles. */
  stepSucceed(message: string, durationMs?: number): void {
    if (this.mode !== "pretty") {
      this.write(
        `${message}${durationMs === undefined ? "" : ` (${formatDuration(durationMs)})`}\n`,
      );
      return;
    }
    this.#enqueue(() => {
      const timing =
        durationMs === undefined ? "" : ` ${paint(`(${formatDuration(durationMs)})`, "muted")}`;
      this.#emit(`${paint(symbols.success, "success")}  ${message}${timing}\n`);
    });
  }

  stepFail(message: string, durationMs?: number): void {
    if (this.mode !== "pretty") {
      this.write(
        `${message}${durationMs === undefined ? "" : ` (${formatDuration(durationMs)})`}\n`,
      );
      return;
    }
    this.#enqueue(() => {
      const timing =
        durationMs === undefined ? "" : ` ${paint(`(${formatDuration(durationMs)})`, "muted")}`;
      this.#emit(`${paint(symbols.failure, "failure")}  ${message}${timing}\n`);
    });
  }

  stepUpdate(label: string, message: string): void {
    if (this.mode !== "pretty") return;
    this.#enqueue(() => {
      if (this.#spinner && this.#spinnerLabel === label)
        this.#spinner.message(paint(message, "muted"));
      else this.#emit(`${guide()}  ${paint(message, "muted")}\n`);
    });
  }

  /** @internal Erase the live spinner so its own line cannot linger. */
  stopSpinner(): void {
    this.#enqueue(() => this.#endSpinner());
  }

  #enqueue(task: () => void): void {
    this.#queue = this.#queue.then(task).catch(() => {});
  }

  /** Wait until every queued write has run. */
  #drain(): Promise<void> {
    return this.#queue;
  }

  #emit(chunk: string): void {
    if (this.#sink) {
      this.#sink(chunk);
      return;
    }
    // A closed terminal is not a failure: the user closed the window or the
    // reader went away. Rendering stops instead of throwing from a write.
    if (this.#gone) return;
    try {
      process.stdout.write(chunk);
    } catch (error) {
      if (!isTerminalGone(error)) throw error;
      this.#gone = true;
    }
  }

  #suspendSpinner(): void {
    if (!this.#spinner) return;
    this.#spinner.clear();
  }

  #resumeSpinner(): void {
    if (!this.#spinner) return;
    this.#spinner.start(paint(this.#spinnerLabel ?? "", "muted"));
  }

  /** Stop the spinner without drawing anything in its place. */
  #endSpinner(): void {
    if (!this.#spinner) return;
    this.#spinner.clear();
    this.#spinner = null;
    this.#spinnerLabel = null;
  }

  async #plainConfirm(): Promise<boolean> {
    const { createInterface } = await import("node:readline");
    const readline = createInterface({ input: process.stdin, output: process.stdout });
    return new Promise<boolean>((resolve) => {
      readline.question(" [y/N] ", (answer) => {
        readline.close();
        resolve(/^y(es)?$/i.test(answer.trim()));
      });
    });
  }
}

/** The handle a caller uses to finish a step or spinner. */
export class StepHandle {
  readonly #ui: Ui;
  readonly #label: string;
  readonly #live: boolean;
  readonly #owner: Ui | null;
  readonly #startedAt = performance.now();
  #settled = false;

  constructor(ui: Ui, label: string, live: boolean, owner: Ui | null = null) {
    this.#ui = ui;
    this.#label = label;
    this.#live = live;
    this.#owner = owner;
  }

  update(message: string): void {
    if (!this.#live) return;
    this.#ui.stepUpdate(this.#label, message);
  }

  succeed(message: string): void {
    if (this.#settled) return;
    this.#settled = true;
    const duration = performance.now() - this.#startedAt;
    this.#owner?.stopSpinner();
    this.#ui.stepSucceed(message, this.#live ? duration : undefined);
  }

  fail(message: string): void {
    if (this.#settled) return;
    this.#settled = true;
    const duration = performance.now() - this.#startedAt;
    this.#owner?.stopSpinner();
    this.#ui.stepFail(message, this.#live ? duration : undefined);
  }
}

let instance: Ui | null = null;

/** The process-wide renderer. */
export function ui(): Ui {
  instance ??= new Ui();
  return instance;
}

/** Replace the renderer (the workspace and tests install their own). */
export function setUi(next: Ui | null): void {
  instance = next;
}
