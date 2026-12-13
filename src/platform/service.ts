import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { readServiceJournal } from "./journal.js";

export type ServiceAction = "start" | "stop" | "restart";
type RuntimeState = "running" | "stopped" | "failed" | "unknown";
type Run = (
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
  forwardStdout?: boolean,
  timeoutMs?: number,
) => Promise<{ code: number; stdout: string }>;

type SystemdServiceOptions = {
  servicePath: string;
  executable: string;
  run: Run;
};

function quoteSystemd(value: string): string {
  return `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
    .replaceAll("$", "$$")
    .replaceAll("\n", "\\n")}"`;
}

export function createSystemdService(options: SystemdServiceOptions) {
  const { servicePath, executable, run } = options;
  const unit = basename(servicePath);

  /**
   * The unit always records the resolved tunnel-client executable, so the
   * service never depends on the PATH of an interactive shell.
   */
  function write(profile: string, tunnelClient: string): void {
    const args = [process.execPath, executable, "__serve", profile];
    const temporary = `${servicePath}.${process.pid}.tmp`;
    mkdirSync(dirname(servicePath), { recursive: true });
    const content = `[Unit]\nDescription=RDC Managed Service\n[Service]\nType=simple\nWorkingDirectory=%h\nEnvironment=DESKTOP_COMMANDER_DISABLE_TELEMETRY=1\nEnvironment=RDC_TUNNEL_CLIENT=${quoteSystemd(tunnelClient)}\nExecStart=${args.map(quoteSystemd).join(" ")}\nRestart=on-failure\n[Install]\nWantedBy=default.target\n`;
    writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    renameSync(temporary, servicePath);
  }

  async function action(action: ServiceAction, timeoutMs?: number): Promise<number> {
    return (await run("systemctl", ["--user", action, unit], process.env, true, timeoutMs)).code;
  }

  async function currentRuntimeState(): Promise<RuntimeState> {
    try {
      const result = await run("systemctl", ["--user", "is-active", unit], process.env, false);
      const state = result.stdout.trim().split("\n")[0];
      if (state === "active") return "running";
      if (state === "inactive") return "stopped";
      if (state === "failed") return "failed";
    } catch {
      return "unknown";
    }
    return "unknown";
  }

  async function isRunning(): Promise<boolean | null> {
    const state = await currentRuntimeState();
    return state === "running" ? true : state === "stopped" ? false : null;
  }

  async function autostartState(): Promise<"enabled" | "disabled" | "unknown"> {
    try {
      const result = await run("systemctl", ["--user", "is-enabled", unit], process.env, false);
      const state = result.stdout.trim().split("\n")[0];
      if (state === "enabled" || state === "enabled-runtime" || state === "static")
        return "enabled";
      if (state === "disabled" || state === "masked") return "disabled";
    } catch {
      return "unknown";
    }
    return "unknown";
  }

  async function setAutostart(enabled: boolean, timeoutMs?: number): Promise<number> {
    return (
      await run(
        "systemctl",
        ["--user", enabled ? "enable" : "disable", unit],
        process.env,
        true,
        timeoutMs,
      )
    ).code;
  }

  async function reload(timeoutMs?: number): Promise<number> {
    return (await run("systemctl", ["--user", "daemon-reload"], process.env, false, timeoutMs))
      .code;
  }

  return {
    write,
    action,
    currentRuntimeState,
    isRunning,
    autostartState,
    setAutostart,
    reload,
    log: (
      lines: number,
      follow: boolean,
      signal?: AbortSignal,
      onOutput?: (chunk: string) => void,
    ) => readServiceJournal(unit, lines, follow, signal, onOutput),
  };
}
