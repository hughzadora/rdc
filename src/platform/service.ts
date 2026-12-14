import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { readServiceJournal } from "./journal.js";

export type ServiceAction = "start" | "stop" | "restart";
/**
 * The service state contract.
 *
 * `absent` means the user manager does not know the unit, `unknown` means the
 * manager could not be reached or the unit is in a transitional state. Only
 * `unknown` forbids cleanup: it is the one state that cannot be proven safe.
 */
export type RuntimeState = "running" | "stopped" | "failed" | "absent" | "unknown";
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
   * The unit always records the resolved tunnel-client executable and the
   * version it runs, so the service never depends on the PATH of an
   * interactive shell and its version can be verified.
   */
  function write(profile: string, tunnelClient: string, version: string): void {
    const args = [
      ...(executable === process.execPath ? [] : [process.execPath]),
      executable,
      "__serve",
      profile,
    ];
    const temporary = `${servicePath}.${process.pid}.tmp`;
    mkdirSync(dirname(servicePath), { recursive: true });
    const content = `[Unit]\nDescription=RDC Managed Service\n[Service]\nType=simple\nWorkingDirectory=%h\nEnvironment=DESKTOP_COMMANDER_DISABLE_TELEMETRY=1\nEnvironment=RDC_SERVICE_VERSION=${quoteSystemd(version)}\nEnvironment=RDC_TUNNEL_CLIENT=${quoteSystemd(tunnelClient)}\nExecStart=${args.map(quoteSystemd).join(" ")}\nRestart=on-failure\n[Install]\nWantedBy=default.target\n`;
    writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    renameSync(temporary, servicePath);
  }

  async function action(action: ServiceAction, timeoutMs?: number): Promise<number> {
    return (await run("systemctl", ["--user", action, unit], process.env, true, timeoutMs)).code;
  }

  /**
   * The load state tells an absent unit apart from a stopped one: `is-active`
   * reports "inactive" for a unit the manager has never heard of.
   */
  async function loadState(): Promise<string | null> {
    try {
      const result = await run(
        "systemctl",
        ["--user", "show", unit, "--property=LoadState", "--value"],
        process.env,
        false,
      );
      if (result.code !== 0) return null;
      return result.stdout.trim().split("\n")[0] ?? "";
    } catch {
      return null;
    }
  }

  async function currentRuntimeState(): Promise<RuntimeState> {
    const load = await loadState();
    if (load === null) return "unknown";
    if (load === "not-found") return "absent";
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
    if (state === "running") return true;
    if (state === "unknown") return null;
    return false;
  }

  /**
   * The version the loaded unit runs, read from the user manager rather than
   * from the receipt. A unit without the marker reports an unknown version.
   */
  async function serviceVersion(): Promise<string | null> {
    try {
      const result = await run(
        "systemctl",
        ["--user", "show", unit, "--property=Environment", "--value"],
        process.env,
        false,
      );
      if (result.code !== 0) return null;
      const match = result.stdout.match(/RDC_SERVICE_VERSION="?([^"\s]+)"?/);
      return match?.[1] ?? null;
    } catch {
      return null;
    }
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
    serviceVersion,
    autostartState,
    setAutostart,
    reload,
    log: (
      lines: number,
      follow: boolean,
      signal?: AbortSignal,
      onOutput?: (chunk: string) => void,
      render?: Parameters<typeof readServiceJournal>[5],
    ) => readServiceJournal(unit, lines, follow, signal, onOutput, render),
  };
}
