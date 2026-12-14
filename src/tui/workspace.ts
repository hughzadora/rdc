import {
  commandRegistry,
  type CommandDefinition,
  type RunOptions,
} from "../application/commands.js";
import { isTerminalGone } from "../core/ui/redact.js";
import { paint, symbols } from "../core/ui/theme.js";
import { version } from "../../app-metadata.js";

type Runner = (args: string[], options?: RunOptions) => Promise<number>;

const HINT = "Type / to discover commands. Ctrl+C cancels the active operation.";
const MAX_SUGGESTIONS = 8;

/** A key the editor understands. */
type Key =
  | { kind: "text"; value: string }
  | { kind: "tab" }
  | { kind: "enter" }
  | { kind: "backspace" }
  | { kind: "up" }
  | { kind: "down" }
  | { kind: "escape" }
  | { kind: "interrupt" };

/**
 * Parses a stdin chunk into keys.
 *
 * Escape sequences arrive as whole chunks on a terminal; a bare escape is a
 * lone `\x1b`. Anything unrecognised is ignored rather than echoed.
 */
function parseKeys(chunk: string): Key[] {
  const keys: Key[] = [];
  let index = 0;
  while (index < chunk.length) {
    const character = chunk[index]!;
    if (character === "\u001b") {
      const next = chunk[index + 1];
      const third = chunk[index + 2];
      if (next === "[" && (third === "A" || third === "B" || third === "C" || third === "D")) {
        keys.push(
          third === "A"
            ? { kind: "up" }
            : third === "B"
              ? { kind: "down" }
              : { kind: "text", value: "" },
        );
        index += 3;
        continue;
      }
      keys.push({ kind: "escape" });
      index += 1;
      continue;
    }
    if (character === "\r" || character === "\n") {
      keys.push({ kind: "enter" });
      index += 1;
      continue;
    }
    if (character === "\u007f" || character === "\b") {
      keys.push({ kind: "backspace" });
      index += 1;
      continue;
    }
    if (character === "\u0003") {
      keys.push({ kind: "interrupt" });
      index += 1;
      continue;
    }
    if (character === "\t") keys.push({ kind: "tab" });
    if (character < " ") {
      index += 1;
      continue;
    }
    keys.push({ kind: "text", value: character });
    index += 1;
  }
  return keys;
}

/**
 * The interactive workspace.
 *
 * It draws one prompt and a live suggestion list, and lets a command own the
 * terminal while it runs. Every command is the same registry the shell uses,
 * so the workspace cannot drift from the CLI.
 */
export function startWorkspace(run: Runner): Promise<number> {
  return new Workspace(run).start();
}

class Workspace {
  readonly #run: Runner;
  readonly #definitions = commandRegistry();
  #input = "";
  #selected = 0;
  #busy = false;
  #closed = false;
  #liveLines = 0;
  #controller: AbortController | null = null;
  #resolve: ((code: number) => void) | null = null;
  readonly #onData = (chunk: Buffer): void => this.#handle(chunk.toString("utf8"));
  readonly #onResize = (): void => this.#render();
  /** The terminal closed: no keys will ever arrive again. */
  readonly #onEnd = (): void => {
    this.#controller?.abort();
    this.#finish(0);
  };

  constructor(run: Runner) {
    this.#run = run;
  }

  async start(): Promise<number> {
    process.stdout.write(`${paint("┌", "muted")}  ${paint(`RDC ${version}`, "accent")}\n`);
    process.stdout.write(
      `${paint("│", "muted")}  ${paint("/status", "accent")} 服务状态    ${paint("/log", "accent")} 实时日志    ${paint("/setup", "accent")} 配置服务\n`,
    );
    process.stdout.write(`${paint("│", "muted")}  ${paint(HINT, "muted")}\n`);
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", this.#onData);
    // Closing the terminal ends stdin; without this the workspace keeps waiting
    // for keys that can never arrive and the process never exits.
    process.stdin.on("end", this.#onEnd);
    process.stdin.on("close", this.#onEnd);
    process.stdout.on("resize", this.#onResize);
    this.#render();
    return new Promise<number>((resolve) => {
      this.#resolve = resolve;
    });
  }

  #matching(): readonly CommandDefinition[] {
    const typed = this.#commandText();
    if (!this.#input.startsWith("/")) return [];
    return this.#definitions.filter(({ name }) => name.startsWith(typed));
  }

  #commandText(): string {
    return this.#input.trim().replace(/^\//, "").replaceAll(/\s+/g, " ");
  }

  #handle(chunk: string): void {
    for (const key of parseKeys(chunk)) this.#apply(key);
  }

  #apply(key: Key): void {
    if (this.#busy) {
      // A running command may own stdin (hidden prompts). The workspace only
      // watches for cancellation so the two never fight over the keys.
      if (key.kind === "interrupt" || key.kind === "escape") this.#controller?.abort();
      return;
    }
    if (key.kind === "interrupt") {
      this.#finish(0);
      return;
    }
    const matching = this.#matching();
    switch (key.kind) {
      case "text":
        this.#input += key.value;
        this.#selected = 0;
        break;
      case "tab": {
        const selected = matching[this.#selected];
        if (selected) this.#input = `/${selected.name} `;
        this.#selected = 0;
        break;
      }
      case "backspace":
        this.#input = Array.from(this.#input).slice(0, -1).join("");
        this.#selected = 0;
        break;
      case "up":
        if (matching.length > 0)
          this.#selected = (this.#selected - 1 + matching.length) % matching.length;
        break;
      case "down":
        if (matching.length > 0) this.#selected = (this.#selected + 1) % matching.length;
        break;
      case "escape":
        this.#input = "";
        this.#selected = 0;
        break;
      case "enter":
        this.#submit(matching);
        return;
    }
    this.#render();
  }

  #submit(matching: readonly CommandDefinition[]): void {
    const raw = this.#input;
    const typed = this.#commandText();
    if (!typed && !matching.length) return;
    if (typed === "exit") {
      this.#finish(0);
      return;
    }
    const definition = this.#definitions.find(
      ({ name }) => typed === name || typed.startsWith(`${name} `),
    );
    const command = definition ?? (raw.startsWith("/") ? matching[this.#selected] : undefined);
    if (!command) {
      this.#input = "";
      this.#selected = 0;
      this.#writeAbove(
        `${paint(symbols.failure, "failure")}  Unknown command: /${typed}. Type /help to list commands.\n`,
      );
      this.#render();
      return;
    }
    const args = definition ? typed.split(" ") : command.name.split(" ");
    if (command.name === "auth login" && args.length > 2 && !args[2]?.startsWith("--")) {
      this.#input = "";
      this.#selected = 0;
      this.#writeAbove(`Use /auth login to enter the key in the hidden prompt.\n`);
      this.#render();
      return;
    }
    void this.#execute(command.name, args);
  }

  async #execute(name: string, args: string[]): Promise<void> {
    this.#input = "";
    this.#selected = 0;
    this.#busy = true;
    this.#clearLive();
    this.#writeAbove(`${paint(symbols.action, "accent")}  Running /${name}…\n`);
    const controller = new AbortController();
    this.#controller = controller;
    try {
      const code = await this.#run(args, {
        signal: controller.signal,
        onOutput: (chunk) => this.#stream(chunk),
        ownsTerminalInput: true,
      });
      this.#resultLine(
        controller.signal.aborted
          ? `/${name} cancelled. The detached service was not stopped.`
          : `/${name} finished with exit status ${code}.`,
        controller.signal.aborted ? "muted" : code === 0 ? "success" : "failure",
      );
    } catch (error) {
      this.#resultLine(
        controller.signal.aborted
          ? `/${name} cancelled. The detached service was not stopped.`
          : `/${name} failed: ${error instanceof Error ? error.message : String(error)}`,
        controller.signal.aborted ? "muted" : "failure",
      );
    } finally {
      this.#controller = null;
      this.#busy = false;
      this.#render();
    }
  }

  #stream(chunk: string): void {
    if (!chunk) return;
    try {
      process.stdout.write(chunk.endsWith("\n") ? chunk : `${chunk}\n`);
    } catch (error) {
      // The terminal closed mid-command: stop drawing, keep the exit clean.
      if (!isTerminalGone(error)) throw error;
      this.#onEnd();
    }
  }

  #resultLine(message: string, tone: "success" | "muted" | "failure"): void {
    const mark =
      tone === "success" ? symbols.success : tone === "failure" ? symbols.failure : symbols.last;
    process.stdout.write(`${paint(mark, tone)}  ${paint(message, tone)}\n`);
  }

  #writeAbove(chunk: string): void {
    if (this.#busy) {
      process.stdout.write(chunk);
      return;
    }
    this.#clearLive();
    process.stdout.write(chunk.endsWith("\n") ? chunk : `${chunk}\n`);
  }

  #clearLive(): void {
    if (this.#liveLines === 0) return;
    process.stdout.write(`\u001b[${this.#liveLines}A\r\u001b[J`);
    this.#liveLines = 0;
  }

  #render(): void {
    if (this.#closed || this.#busy) return;
    this.#clearLive();
    const lines: string[] = [];
    const bar = paint("│", "muted");
    lines.push("");
    const input = this.#input.replace(/^(\/?auth\s+login\s+)(?!-).*$/i, "$1••••");
    lines.push(`${bar}  ${paint("›", "accent")} ${input}`);
    const matching = this.#matching();
    const count = Math.min(MAX_SUGGESTIONS, Math.max(1, (process.stdout.rows || 24) - 5));
    const offset = Math.max(0, this.#selected - count + 1);
    for (const [index, { name, description }] of matching.slice(offset, offset + count).entries()) {
      const selected = offset + index === this.#selected;
      const marker = selected ? paint("◆", "accent") : paint("◇", "muted");
      const label = `/${name}`.padEnd(20);
      lines.push(
        `${bar}  ${marker} ${selected ? paint(label, "accent") : label} ${paint(description, "muted")}`,
      );
    }
    if (matching.length)
      lines.push(
        `${bar}  ${paint(`${this.#selected + 1}/${matching.length}  ↑↓ 选择  Tab 补全  Enter 执行  Esc 清空`, "muted")}`,
      );
    const columns = process.stdout.columns || 80;
    process.stdout.write(`${lines.join("\n")}\n`);
    this.#liveLines = lines.reduce(
      (sum, line) => sum + Math.max(1, Math.ceil(Bun.stringWidth(line) / columns)),
      0,
    );
  }

  #finish(code: number): void {
    if (this.#closed) return;
    this.#closed = true;
    process.stdin.off("data", this.#onData);
    process.stdin.off("end", this.#onEnd);
    process.stdin.off("close", this.#onEnd);
    process.stdout.off("resize", this.#onResize);
    try {
      process.stdin.setRawMode?.(false);
      process.stdin.pause();
      this.#clearLive();
      process.stdout.write(`${paint("└", "muted")}  ${paint("已退出工作区", "muted")}\n`);
    } catch (error) {
      // The terminal is gone, so there is nothing left to restore or draw.
      if (!isTerminalGone(error)) throw error;
    }
    this.#resolve?.(code);
  }
}
