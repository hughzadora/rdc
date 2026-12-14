// 每个长任务独占进程组，取消时连同 Tunnel 启动的 stdio 服务一起回收。
export function supervise(child: Bun.Subprocess, signal?: AbortSignal, timeoutMs?: number) {
  let stopping = false;
  let force: ReturnType<typeof setTimeout> | undefined;
  function kill(name: "SIGTERM" | "SIGKILL") {
    try {
      process.kill(-child.pid, name);
    } catch {
      if (child.exitCode === null && !child.signalCode) child.kill(name);
    }
  }
  function stop() {
    if (stopping) return;
    stopping = true;
    kill("SIGTERM");
    force = setTimeout(() => kill("SIGKILL"), 1000);
  }
  const timeout = timeoutMs === undefined ? undefined : setTimeout(stop, timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  return {
    stop,
    async finish() {
      const code = await child.exited;
      clearTimeout(timeout);
      clearTimeout(force);
      signal?.removeEventListener("abort", stop);
      if (stopping) kill("SIGKILL");
      return stopping || child.signalCode === "SIGTERM" ? 130 : code;
    },
  };
}

export async function withSignals(run: (signal: AbortSignal) => Promise<number>): Promise<number> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.on("SIGINT", abort);
  process.on("SIGTERM", abort);
  // A terminal that hangs up sends SIGHUP, and a closed pipe sends SIGPIPE.
  // Without handlers the process dies before its `finally` blocks can reap a
  // detached child.
  process.on("SIGHUP", abort);
  process.on("SIGPIPE", abort);
  try {
    return await run(controller.signal);
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
    process.off("SIGHUP", abort);
    process.off("SIGPIPE", abort);
  }
}
