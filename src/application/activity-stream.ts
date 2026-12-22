import { watch, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ActivityEvent } from "../contracts/events.js";

const safe = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, "?");
export function formatActivity(event: ActivityEvent, details = false): string {
  const date = new Date(event.timestamp);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 23)
    .replace("T", " ");
  const label =
    event.outcome === "received"
      ? "START"
      : event.outcome === "local_succeeded"
        ? "LOCAL OK"
        : event.outcome === "local_failed"
          ? "FAILED"
          : event.outcome.toUpperCase();
  const id = event.callId ? safe(details ? event.callId : event.callId.slice(0, 8)) : "-";
  const target = event.target ? "  " + safe(event.target) : "";
  const elapsed = event.elapsedMs === undefined ? "" : "  " + event.elapsedMs + "ms";
  const trace = details ? "  " + safe(event.generation) + ":" + event.seq : "";
  return (
    local +
    "  " +
    label.padEnd(9) +
    "  " +
    (event.tool ?? event.source) +
    target +
    elapsed +
    (event.errorCode ? "  " + event.errorCode : "") +
    "  [" +
    id +
    "]" +
    trace +
    "\n"
  );
}

export function followActivity(
  root: string,
  initial: ActivityEvent[],
  history: () => ActivityEvent[],
  show: (event: ActivityEvent) => void,
  fail: (error: unknown) => void,
) {
  const dir = join(root, "activity");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = (event: ActivityEvent) => event.generation + ":" + event.seq;
  let seen = new Set(initial.map(key));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    timer = undefined;
    try {
      const events = history();
      for (const event of events) if (!seen.has(key(event))) show(event);
      seen = new Set(events.map(key));
    } catch (error) {
      fail(error);
    }
  };
  const watcher = watch(dir, () => {
    timer ??= setTimeout(refresh, 40);
  });
  watcher.on("error", fail);
  refresh();
  return () => {
    watcher.close();
    clearTimeout(timer);
  };
}
