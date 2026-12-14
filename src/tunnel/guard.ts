import { SessionLog } from "../core/ui/logfile.js";
import { toolTitle } from "../core/ui/tool-summary.js";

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
  const log = new SessionLog();
  server.connect = async (transport) => {
    const calls = new Map<string | number, { name: string; start: number }>();
    const receive = transport.onmessage;
    const send = transport.send.bind(transport);
    transport.onmessage = (message, extra) => {
      if ("id" in message && "method" in message && message.method === "tools/call") {
        const name = message.params?.name;
        if (typeof name === "string" && toolTitle(name) !== name && calls.size < 1024) {
          calls.set(message.id, { name, start: performance.now() });
          log.append("DEBUG", `tools/call ${name}`);
        }
      }
      receive?.(message, extra);
    };
    transport.send = (message, options) => {
      if ("id" in message && message.id !== undefined && !("method" in message)) {
        const call = calls.get(message.id);
        if (call) {
          calls.delete(message.id);
          const ok = "result" in message && !message.result.isError;
          const elapsed = Math.round(performance.now() - call.start);
          log.append("DEBUG", `tools/result ${call.name} ${ok ? "ok" : "failed"} ${elapsed}ms`);
          process.stderr.write(
            `rdc-mcp: tool=${printableToolName(call.name)} ${ok ? "ok" : "failed"} elapsed=${elapsed}ms\n`,
          );
        }
      }
      return send(message, options);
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
