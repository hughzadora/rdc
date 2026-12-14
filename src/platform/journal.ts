import { supervise } from "./process.js";
import { Readable } from "node:stream";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { z } from "zod";
import { isTerminalGone, redactRecord, safeMessage } from "../core/ui/redact.js";

import type { JournalRow } from "../core/ui/journal.js";

const JournalEntry = z.object({
  __REALTIME_TIMESTAMP: z.string().regex(/^\d{1,16}$/),
  PRIORITY: z.string().optional().catch(undefined),
  MESSAGE_ID: z.string().optional().catch(undefined),
  MESSAGE: z.string().optional().catch(undefined),
});
const TunnelMessage = z.object({
  level: z.string(),
  msg: z.string(),
  cmd_request_id: z.string().optional(),
});
/**
 * An MCP JSON-RPC frame as the Tunnel client logs it.
 *
 * Only routing fields are read. `params`, `_meta` and `result` are never copied:
 * they carry the caller's identity and the tool's arguments and output.
 */
const RpcFrame = z.object({
  direction: z.string().optional(),
  type: z.string().optional(),
  method: z.string().optional(),
  tool: z.string().optional(),
  durationMs: z.number().optional(),
  ok: z.boolean().optional(),
});
const systemdEvents = new Map([
  ["7d4958e842da4a758f6c1cdc7b36dcc5", "RDC service starting"],
  ["39f53479d3a045ac8e11786248231fbf", "RDC service started"],
  ["de5b426a63be47a7b6ac3eaac82e2f6f", "RDC service stopping"],
  ["9d1aaa27d60140bd96365438aad20286", "RDC service stopped"],
  ["be02cf6855d2428ba40df7e9d022f03d", "RDC service failed to start"],
  ["d9b373ed55a64feb8242e02dbe79a49c", "RDC service failed"],
  ["ae8f7b866b0347b9af31fe1c80b127c0", "RDC service exited successfully"],
]);
const tunnelLevels = new Set(["TRACE", "DEBUG", "INFO", "WARN", "ERROR"]);
const journalLevels = ["EMERG", "ALERT", "CRIT", "ERROR", "WARN", "NOTICE", "INFO", "DEBUG"];

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseJournalEntry(line: string, clock: Intl.DateTimeFormat): JournalRow | undefined {
  const parsed = JournalEntry.safeParse(parseJson(line));
  if (!parsed.success) return undefined;
  const entry = parsed.data;
  const date = new Date(Math.floor(Number(entry.__REALTIME_TIMESTAMP) / 1000));
  const parts = Object.fromEntries(
    clock.formatToParts(date).map(({ type, value }) => [type, value]),
  );
  const offset = parts.timeZoneName?.replace(/^GMT$/, "GMT+00:00").slice(3);
  const timestamp = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}${offset}`;
  const priority =
    entry.PRIORITY && /^[0-7]$/.test(entry.PRIORITY)
      ? journalLevels[Number(entry.PRIORITY)]
      : undefined;
  const systemdEvent = entry.MESSAGE_ID && systemdEvents.get(entry.MESSAGE_ID);
  const message = entry.MESSAGE ?? "";
  const tunnel = TunnelMessage.safeParse(parseJson(message));
  const level = priority ?? "INFO";
  if (tunnel.success) {
    const severity = tunnel.data.level.toUpperCase();
    const detail = redactRecord(parseJson(message)) as Record<string, unknown>;
    return {
      timestamp,
      level: tunnelLevels.has(severity) ? severity : level,
      message: JSON.stringify(detail),
      tunnel: detail,
    };
  }
  if (systemdEvent)
    return {
      timestamp,
      level,
      message: `${systemdEvent}${message ? ` — ${safeMessage(message)}` : ""}`,
    };
  if (message) {
    const frame = RpcFrame.safeParse(parseJson(message));
    // 帧的 `message` 只保留路由字段：管道输出仍是每行一条的机器可读形式，但
    // 参数与调用方身份（`params._meta` 里的 subject、session、位置）不进入它。
    if (frame.success)
      return { timestamp, level, message: JSON.stringify(frame.data), frame: frame.data };
    return { timestamp, level, message: safeMessage(message) };
  }
  // systemd 记录了一条没有正文的条目（上游进程写空行时会出现）。它没有可读
  // 内容，也没有值得转述的字段，直接跳过而不是渲染成一行空白。
  return undefined;
}

export async function readServiceJournal(
  unit: string,
  lines: number,
  follow: boolean,
  signal?: AbortSignal,
  onOutput?: (chunk: string) => void,
  render?: (row: JournalRow) => string,
): Promise<number> {
  if (signal?.aborted) return 130;
  const clock = new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  });
  const executable = Bun.which("journalctl");
  if (!executable) throw new Error("Could not start journalctl to read RDC service logs.");
  const child = Bun.spawn(
    [
      executable,
      "--user",
      "--unit",
      unit,
      "--no-pager",
      "--quiet",
      "--output=json",
      `--lines=${lines}`,
      ...(follow ? ["--follow"] : []),
    ],
    { detached: true, stdin: "ignore", stdout: "pipe", stderr: "ignore" },
  );
  const task = supervise(child, signal);
  const reader = createInterface({ input: Readable.from(child.stdout), crlfDelay: Infinity });
  // A terminal gone during a write raises EIO as an event. Its `drain` never
  // arrives then, so a followed read needs an explicit way to leave the wait.
  let outputGone = false;
  const onOutputError = (error: unknown): void => {
    if (!isTerminalGone(error)) return;
    outputGone = true;
    if (follow) task.stop();
  };
  let stopWaiting: (() => void) | undefined;
  const gone = new Promise<void>((resolve) => {
    const onError = (error: unknown): void => {
      if (isTerminalGone(error)) finish();
    };
    const finish = (): void => {
      process.stdout.off("error", onError);
      stopWaiting = undefined;
      resolve();
    };
    stopWaiting = finish;
    process.stdout.on("error", onError);
  });
  process.stdout.on("error", onOutputError);
  try {
    let showedEntry = false;
    for await (const line of reader) {
      if (signal?.aborted || outputGone) break;
      const entry = parseJournalEntry(line, clock);
      if (!entry) continue;
      showedEntry = true;
      const rendered = render
        ? render(entry)
        : `${entry.timestamp}  ${entry.level}  ${entry.message}\n`;
      if (onOutput) onOutput(rendered);
      else if (!process.stdout.write(rendered)) {
        const drained = once(process.stdout, "drain", { signal });
        await Promise.race([
          drained.catch((error: unknown) => {
            if (isTerminalGone(error) || signal?.aborted) return undefined;
            throw error;
          }),
          gone,
        ]);
      }
    }
    const code = await child.exited;
    if (signal?.aborted || outputGone) return 130;
    if (code !== 0)
      throw new Error(`Could not read RDC service logs (journalctl exit ${code ?? "unknown"}).`);
    if (!showedEntry && lines > 0) {
      const message = "No RDC service log entries were found.\n";
      if (onOutput) onOutput(message);
      else process.stdout.write(message);
    }
    return 0;
  } catch (error) {
    task.stop();
    if (signal?.aborted || outputGone || isTerminalGone(error)) return 130;
    throw error;
  } finally {
    stopWaiting?.();
    process.stdout.off("error", onOutputError);
    reader.close();
    await task.finish();
  }
}
