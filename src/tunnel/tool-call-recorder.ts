import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { appendActivity } from "../storage/activity.js";
import type { ActivityEvent } from "../contracts/events.js";

export type ToolCallMessage = {
  id?: string | number | undefined;
  method?: string | undefined;
  params?: Record<string, unknown> | undefined;
  result?: Record<string, unknown> | undefined;
};

type PendingCall = {
  name: string;
  start: number;
  callId: string;
  target?: string;
  jsonRpcId: string | number;
  timer: ReturnType<typeof setTimeout>;
};

export type RecorderOptions = {
  generation?: string;
  timeoutMs?: number;
  capacity?: number;
  home?: string;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
  append?: (event: ActivityEvent) => boolean;
  onComplete?: (name: string, ok: boolean, elapsedMs: number) => void;
};

function printableToolName(name: string): string {
  return /^[A-Za-z0-9_-]{1,64}$/.test(name) ? name : "unknown-tool";
}

function safeTarget(name: string, arguments_: unknown, home: string): string | undefined {
  if (arguments_ === null || typeof arguments_ !== "object" || Array.isArray(arguments_))
    return undefined;
  const fields = arguments_ as Record<string, unknown>;
  const targets: string[] = [];
  const paths: unknown[] = [];
  switch (name) {
    case "start_process":
      paths.push(process.cwd());
      break;
    case "move_file":
      paths.push(fields.source, fields.destination);
      break;
    case "read_multiple_files":
      if (Array.isArray(fields.paths)) paths.push(...fields.paths.slice(0, 4));
      break;
    case "edit_block":
      paths.push(fields.file_path);
      break;
    case "read_file":
    case "write_file":
    case "write_pdf":
    case "get_file_info":
    case "create_directory":
    case "list_directory":
    case "start_search":
      paths.push(fields.path);
      break;
    default:
      return undefined;
  }
  for (const value of paths) {
    if (targets.length >= 4) break;
    if (typeof value !== "string" || value.length === 0) continue;
    const segments = value.split(/[\\/]/).filter(Boolean);
    if (
      /(?:^|[/\\])(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.password-store)(?:[/\\]|$)/i.test(
        value,
      ) ||
      /(?:^|[/\\])\.config[/\\]gcloud(?:[/\\]|$)/i.test(value) ||
      /(?:^|[/\\])\.local[/\\]share[/\\]keyrings(?:[/\\]|$)/i.test(value) ||
      /(?:^|[._-])(?:private[-_]?key|id_(?:rsa|ed25519)|authorized_keys|known_hosts)(?:$|[._-])/i.test(
        segments.at(-1) ?? "",
      )
    ) {
      targets.push("[sensitive path]");
      continue;
    }
    if (
      /^[a-z][a-z0-9+.-]*:|[?#]|(?:^|[/\\])(?:auth|credentials?|secrets?|tokens?)(?:[.][^/\\]+)?(?:[/\\]|$)/i.test(
        value,
      )
    ) {
      targets.push("[redacted]");
      continue;
    }
    let safe = value.replaceAll(/[\p{Cc}\p{Cf}]/gu, "?").slice(0, 512);
    if (home !== "" && home !== "/") {
      if (safe === home) safe = "~";
      else if (safe.startsWith(`${home}/`)) safe = `~/${safe.slice(home.length + 1)}`;
    }
    safe = safe.replace(
      /(^|[/\\])(?:\.env(?:\.[^/\\]*)?|credentials?|secrets?|tokens?|auth)(?:[/\\].*)?$/i,
      (_match, separator: string) => `${separator}[redacted]`,
    );
    if (!targets.includes(safe)) targets.push(safe);
    if (targets.length === 4) break;
  }
  return targets.length ? targets.join(", ").slice(0, 512) : undefined;
}

export function createToolCallRecorder(options: RecorderOptions = {}) {
  const generation = options.generation ?? randomUUID();
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
  const capacity = options.capacity ?? 1024;
  const rawHome = options.home ?? process.env.HOME ?? homedir();
  const normalizedHome = rawHome.replace(/\/+$/, "");
  const home = normalizedHome || (rawHome === "/" ? "/" : homedir().replace(/\/+$/, ""));
  const now = options.now ?? (() => performance.now());
  const schedule = options.schedule ?? ((callback, delay) => setTimeout(callback, delay));
  const cancel = options.cancel ?? clearTimeout;
  const append = options.append ?? appendActivity;
  const onComplete = options.onComplete ?? (() => {});
  const calls = new Map<string | number, PendingCall>();
  let sequence = 0;
  let droppedEvents = 0;
  const record = (event: Omit<ActivityEvent, "seq">): void => {
    if (droppedEvents > 0) {
      const loss: ActivityEvent = {
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        source: "mcp",
        generation,
        seq: ++sequence,
        phase: "delivery",
        outcome: "delivery_unknown",
        errorCode: "activity_events_dropped",
        progressCount: droppedEvents,
        deliveryEvidence: "unobserved",
      };
      if (append(loss)) droppedEvents = 0;
    }
    if (!append({ ...event, seq: ++sequence })) droppedEvents += 1;
  };
  const unknown = (
    call: PendingCall | Omit<PendingCall, "start" | "timer">,
    code: string,
    rejected = false,
  ) =>
    record({
      schemaVersion: 1,
      timestamp: new Date().toISOString(),
      source: "mcp",
      generation,
      callId: call.callId,
      jsonRpcId: call.jsonRpcId,
      tool: call.name,
      phase: rejected ? "rejected" : "completed",
      outcome: rejected ? "rejected" : "interrupted_unknown",
      errorCode: code,
      deliveryEvidence: "none",
      ...(call.target ? { target: call.target } : {}),
    });
  return {
    generation,
    pendingCount: () => calls.size,
    receive(message: ToolCallMessage) {
      if (
        message.id === undefined ||
        message.method !== "tools/call" ||
        typeof message.params?.name !== "string"
      )
        return;
      const name = printableToolName(message.params.name);
      const callId = randomUUID();
      const summary = safeTarget(name, message.params.arguments, home);
      const target = name === "start_process" && summary ? "cwd " + summary.slice(0, 508) : summary;
      const call = { name, callId, jsonRpcId: message.id, ...(target ? { target } : {}) };
      record({
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        source: "mcp",
        generation,
        callId,
        jsonRpcId: message.id,
        tool: name,
        phase: "received",
        outcome: "received",
        deliveryEvidence: "none",
        ...(target ? { target } : {}),
      });
      const previous = calls.get(message.id);
      if (previous) {
        cancel(previous.timer);
        calls.delete(message.id);
        unknown(previous, "duplicate_request_id", true);
        unknown(call, "duplicate_request_id", true);
        return;
      }
      if (calls.size >= capacity) {
        unknown(call, "pending_capacity", true);
        return;
      }
      const timer = schedule(() => {
        const pending = calls.get(message.id!);
        if (pending?.callId !== callId) return;
        calls.delete(message.id!);
        unknown(pending, "pending_timeout");
      }, timeoutMs);
      if (timer && typeof timer === "object" && "unref" in timer) timer.unref();
      calls.set(message.id, { ...call, start: now(), timer });
    },
    respond(message: ToolCallMessage) {
      if (message.id === undefined || message.method !== undefined) return undefined;
      const call = calls.get(message.id);
      if (!call) return undefined;
      cancel(call.timer);
      calls.delete(message.id);
      const ok = message.result !== undefined && !message.result.isError;
      const elapsedMs = Math.max(0, Math.round(now() - call.start));
      record({
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        source: "mcp",
        generation,
        callId: call.callId,
        jsonRpcId: message.id,
        tool: call.name,
        phase: "completed",
        outcome: ok ? "local_succeeded" : "local_failed",
        elapsedMs,
        deliveryEvidence: "none",
        ...(call.target ? { target: call.target } : {}),
      });
      onComplete(call.name, ok, elapsedMs);
      return call;
    },
    deliveryFailed(
      call: PendingCall | undefined,
      errorCode: "transport_send_failed" | "response_budget_exceeded" = "transport_send_failed",
    ) {
      if (!call) return;
      record({
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        source: "mcp",
        generation,
        callId: call.callId,
        jsonRpcId: call.jsonRpcId,
        tool: call.name,
        phase: "delivery",
        outcome: "delivery_unknown",
        errorCode,
        deliveryEvidence: "unobserved",
        ...(call.target ? { target: call.target } : {}),
      });
    },
    close() {
      for (const call of calls.values()) {
        cancel(call.timer);
        unknown(call, "child_restarted");
      }
      calls.clear();
    },
  };
}
