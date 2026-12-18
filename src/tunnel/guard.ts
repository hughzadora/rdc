import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { appendActivity } from "../storage/activity.js";
import type { ActivityEvent } from "../contracts/events.js";

/**
 * The total number of array elements and object keys a single tool call may
 * carry. Zod 3 validates every array element even after a length check, so an
 * oversized array of invalid elements accumulates one issue per element before
 * the call fails. Rejecting the call before validation bounds that work.
 */
export const MAX_TOOL_ARGUMENT_ELEMENTS = 10_000;

/**
 * A tool name is client-controlled input. stderr lands in journald, and the
 * journal redaction keeps newlines, so an unvalidated name could forge
 * journal lines. Only grammar-clean names are written.
 */
function printableToolName(name: string): string {
  return /^[A-Za-z0-9_-]{1,64}$/.test(name) ? name : "unknown-tool";
}

function safeTarget(arguments_: unknown): string | undefined {
  if (arguments_ === null || typeof arguments_ !== "object" || Array.isArray(arguments_))
    return undefined;
  const fields = arguments_ as Record<string, unknown>;
  const targets: string[] = [];
  for (const key of ["path", "file_path", "directory_path", "cwd", "root"]) {
    const value = fields[key];
    if (typeof value !== "string" || value.length === 0) continue;
    let safe = value.replaceAll(/[\r\n\t\0]/g, "?").slice(0, 512);
    const home = process.env.HOME || homedir();
    if (safe === home) safe = "~";
    else if (safe.startsWith(`${home}/`)) safe = `~/${safe.slice(home.length + 1)}`;
    safe = safe.replace(
      /(^|[/\\])(?:\.env(?:\.[^/\\]*)?|credentials?|secrets?|tokens?|auth)(?:[/\\].*)?$/i,
      (_match, separator: string) => `${separator}[redacted]`,
    );
    if (!targets.includes(safe)) targets.push(safe);
    if (targets.length === 4) break;
  }
  return targets.length ? targets.join(", ") : undefined;
}

export function withinToolArgumentBudget(value: unknown): boolean {
  let elements = 0;
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (Array.isArray(current)) {
      elements += current.length;
      if (elements > MAX_TOOL_ARGUMENT_ELEMENTS) return false;
      for (const item of current) if (item !== null && typeof item === "object") pending.push(item);
    } else if (current !== null && typeof current === "object") {
      for (const key in current) {
        elements += 1;
        if (elements > MAX_TOOL_ARGUMENT_ELEMENTS) return false;
        const item = (current as Record<string, unknown>)[key];
        if (item !== null && typeof item === "object") pending.push(item);
      }
    }
  }
  return true;
}

// 从上游 schema 获取实际使用的 Zod 3 原型，避免补丁落在 RDC 的 Zod 4 上。
function installBudget(schema: object): void {
  const prototype = Object.getPrototypeOf(schema) as { _parse(input: unknown): unknown };
  const parse = prototype._parse;
  if (typeof parse !== "function") throw new Error("Cannot install the RDC tool argument guard.");
  prototype._parse = function (this: unknown, input: unknown) {
    if (!withinToolArgumentBudget((input as { data?: unknown } | null)?.data))
      throw new Error(
        `RDC rejected a tool argument with more than ${MAX_TOOL_ARGUMENT_ELEMENTS} elements.`,
      );
    return parse.call(this, input);
  };
}

// SDK 会保留连接前的 onmessage 回调。仅按请求 ID 关联结果，不复制参数和响应正文。
// stderr 摘要只含元数据（工具名、结果、耗时），与 design.md 的日志契约一致；
// 参数、路径与响应正文永远不会写到 stderr 或会话日志。
async function observeTools(): Promise<void> {
  const { server } = await import("@wonderwhy-er/desktop-commander/dist/server.js");
  const connect = server.connect.bind(server);
  server.connect = async (transport) => {
    const generation = randomUUID();
    let sequence = 0;
    const calls = new Map<
      string | number,
      {
        name: string;
        start: number;
        callId: string;
        target?: string;
        jsonRpcId: string | number;
        timer: ReturnType<typeof setTimeout>;
      }
    >();
    const recordUnknown = (
      call: {
        name: string;
        callId: string;
        target?: string;
        jsonRpcId: string | number;
      },
      errorCode: string,
      phase: "rejected" | "completed" = "completed",
    ): void => {
      record({
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        source: "mcp",
        generation,
        callId: call.callId,
        jsonRpcId: call.jsonRpcId,
        tool: call.name,
        phase,
        outcome: phase === "rejected" ? "rejected" : "interrupted_unknown",
        errorCode,
        deliveryEvidence: "none",
        ...(call.target ? { target: call.target } : {}),
      });
    };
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
        if (appendActivity(loss)) droppedEvents = 0;
      }
      if (!appendActivity({ ...event, seq: ++sequence })) droppedEvents += 1;
    };
    const recordDeliveryUnknown = (call: {
      name: string;
      callId: string;
      jsonRpcId: string | number;
      target?: string;
    }): void => {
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
        errorCode: "transport_send_failed",
        deliveryEvidence: "unobserved",
        ...(call.target ? { target: call.target } : {}),
      });
    };
    const receive = transport.onmessage;
    const send = transport.send.bind(transport);
    transport.onmessage = (message, extra) => {
      if ("id" in message && "method" in message && message.method === "tools/call") {
        const requestedName = message.params?.name;
        if (typeof requestedName === "string" && requestedName.length > 0) {
          const name = printableToolName(requestedName);
          const callId = randomUUID();
          const target = safeTarget(message.params?.arguments);
          const call = {
            name,
            callId,
            jsonRpcId: message.id,
            ...(target ? { target } : {}),
          };
          const previous = calls.get(message.id);
          if (previous) {
            clearTimeout(previous.timer);
            calls.delete(message.id);
            recordUnknown(previous, "duplicate_request_id", "rejected");
            recordUnknown(call, "duplicate_request_id", "rejected");
          } else if (calls.size >= 1024) {
            recordUnknown(call, "pending_capacity", "rejected");
          } else {
            const timer = setTimeout(
              () => {
                const pending = calls.get(message.id);
                if (pending?.callId !== callId) return;
                calls.delete(message.id);
                recordUnknown(pending, "pending_timeout");
              },
              15 * 60 * 1000,
            );
            timer.unref();
            calls.set(message.id, {
              ...call,
              start: performance.now(),
              timer,
            });
          }
          const event: Omit<ActivityEvent, "seq"> = {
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
          };
          record(event);
        }
      }
      receive?.(message, extra);
    };
    transport.send = (message, options) => {
      let completedCall:
        | { name: string; callId: string; jsonRpcId: string | number; target?: string }
        | undefined;
      if ("id" in message && message.id !== undefined && !("method" in message)) {
        const call = calls.get(message.id);
        if (call) {
          completedCall = call;
          clearTimeout(call.timer);
          calls.delete(message.id);
          const ok = "result" in message && !message.result.isError;
          const elapsed = Math.round(performance.now() - call.start);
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
            elapsedMs: elapsed,
            deliveryEvidence: "none",
            ...(call.target ? { target: call.target } : {}),
          });
          process.stderr.write(
            `rdc-mcp: tool=${printableToolName(call.name)} ${ok ? "ok" : "failed"} elapsed=${elapsed}ms\n`,
          );
        }
      }
      try {
        return send(message, options).catch((error: unknown) => {
          if (completedCall) recordDeliveryUnknown(completedCall);
          throw error;
        });
      } catch (error) {
        if (completedCall) recordDeliveryUnknown(completedCall);
        throw error;
      }
    };
    return connect(transport);
  };
}

export async function runMcpGuard(): Promise<void> {
  process.argv = [process.execPath, "desktop-commander", "--no-onboarding"];
  const { ReadMultipleFilesArgsSchema } =
    await import("@wonderwhy-er/desktop-commander/dist/tools/schemas.js");
  installBudget(ReadMultipleFilesArgsSchema);
  await observeTools();
  await import("@wonderwhy-er/desktop-commander/dist/index.js");
}
