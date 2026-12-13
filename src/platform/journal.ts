import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { z } from "zod";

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
const secretPatterns = [
  /(CONTROL_PLANE_API_KEY\s*[=:]\s*)[^\s,}"']+/gi,
  /(authorization\s*[:=]\s*bearer\s+)[^\s,}"']+/gi,
  /(bearer\s+)[A-Za-z0-9._~+-]+=*/gi,
  /((?:api[_-]?key|token|secret|password)\s*[=:]\s*)[^\s,}"']+/gi,
];

function safeMessage(value: string): string {
  let message = value;
  for (const pattern of secretPatterns) message = message.replace(pattern, "$1[REDACTED]");
  return Array.from(message, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f
      ? "�"
      : character;
  }).join("");
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function cleanRecord(value: unknown): unknown {
  if (typeof value === "string") return safeMessage(value);
  if (Array.isArray(value)) return value.map(cleanRecord);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      /(?:api[_-]?key|authorization|credential|password|secret|token)/i.test(key)
        ? "[REDACTED]"
        : cleanRecord(item),
    ]),
  );
}

function formatJournalEntry(line: string, clock: Intl.DateTimeFormat): string | undefined {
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
  if (tunnel.success) {
    const level = tunnel.data.level.toUpperCase();
    const detail = cleanRecord(parseJson(message));
    const rendered =
      typeof detail === "object" && detail !== null ? JSON.stringify(detail) : safeMessage(message);
    return `${timestamp}  ${tunnelLevels.has(level) ? level : (priority ?? "INFO")}  ${rendered}\n`;
  }
  if (systemdEvent)
    return `${timestamp}  ${priority ?? "INFO"}  ${systemdEvent}${message ? ` — ${safeMessage(message)}` : ""}\n`;
  if (message) return `${timestamp}  ${priority ?? "INFO"}  ${safeMessage(message)}\n`;
  const fields = Object.entries(entry)
    .filter(([key]) => key !== "__REALTIME_TIMESTAMP" && key !== "PRIORITY")
    .map(([key, value]) => `${key}=${safeMessage(String(value))}`);
  return `${timestamp}  ${priority ?? "INFO"}  ${fields.join(" ") || "(empty journal entry)"}\n`;
}

export async function readServiceJournal(
  unit: string,
  lines: number,
  follow: boolean,
  signal?: AbortSignal,
  onOutput?: (chunk: string) => void,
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
  const child = spawn(
    "journalctl",
    [
      "--user",
      "--unit",
      unit,
      "--no-pager",
      "--quiet",
      "--output=json",
      `--lines=${lines}`,
      ...(follow ? ["--follow"] : []),
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  let failedToSpawn = false;
  child.on("error", () => {
    failedToSpawn = true;
  });
  const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const abort = (): void => {
    child.kill("SIGTERM");
    killTimer = setTimeout(() => child.kill("SIGKILL"), 1000);
    killTimer.unref();
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    let showedEntry = false;
    for await (const line of reader) {
      if (signal?.aborted) break;
      const entry = formatJournalEntry(line, clock);
      if (!entry) continue;
      showedEntry = true;
      if (onOutput) onOutput(entry);
      else if (!process.stdout.write(entry)) await once(process.stdout, "drain", { signal });
    }
    const code = await closed;
    if (signal?.aborted) return 130;
    if (failedToSpawn) throw new Error("Could not start journalctl to read RDC service logs.");
    if (code !== 0)
      throw new Error(`Could not read RDC service logs (journalctl exit ${code ?? "unknown"}).`);
    if (!showedEntry && lines > 0) {
      const message = "No RDC service log entries were found.\n";
      if (onOutput) onOutput(message);
      else process.stdout.write(message);
    }
    return 0;
  } catch (error) {
    if (signal?.aborted) return 130;
    child.kill("SIGTERM");
    throw error;
  } finally {
    reader.close();
    await closed;
    clearTimeout(killTimer);
    signal?.removeEventListener("abort", abort);
  }
}
