import { createToolCallRecorder } from "./tool-call-recorder.js";

/**
 * The total number of array elements and object keys a single tool call may
 * carry. Zod 3 validates every array element even after a length check, so an
 * oversized array of invalid elements accumulates one issue per element before
 * the call fails. Rejecting the call before validation bounds that work.
 */
export const MAX_TOOL_ARGUMENT_ELEMENTS = 10_000;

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
    const recorder = createToolCallRecorder({
      onComplete: (name, ok, elapsed) => {
        process.stderr.write(
          `rdc-mcp: tool=${name} ${ok ? "ok" : "failed"} elapsed=${elapsed}ms\n`,
        );
      },
    });
    const receive = transport.onmessage;
    const close = transport.onclose;
    const send = transport.send.bind(transport);
    transport.onclose = () => {
      recorder.close();
      close?.();
    };
    transport.onmessage = (message, extra) => {
      if ("id" in message && "method" in message && message.method === "tools/call")
        recorder.receive(message);
      receive?.(message, extra);
    };
    transport.send = (message, options) => {
      const completedCall = recorder.respond(message);
      // Reserve 1 MiB for routing metadata in the 10 MiB Tunnel envelope.
      if (
        "id" in message &&
        "result" in message &&
        Buffer.byteLength(JSON.stringify(message)) > 9 * 1024 * 1024
      ) {
        recorder.deliveryFailed(completedCall, "response_budget_exceeded");
        message = {
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: -32000,
            message:
              "Result exceeds the RDC 9 MiB response budget. Request a smaller range. The operation may have completed.",
          },
        };
      }
      const recordDeliveryUnknown = () => recorder.deliveryFailed(completedCall);
      try {
        return send(message, options).catch((error: unknown) => {
          recordDeliveryUnknown();
          throw error;
        });
      } catch (error) {
        recordDeliveryUnknown();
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
