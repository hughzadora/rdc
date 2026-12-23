import { configHome, stateRoot } from "../platform/xdg.js";
import { migrateStateRoot } from "./migration.js";
import { activeHealthPath } from "./active-health.js";
import { pollConfirmed } from "./poll.js";
import { APP_SCHEMA } from "../contracts/status.js";
import { entrypoint } from "./entrypoint.js";
import {
  lstatSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import { join } from "node:path";
import { authPath, readInstallation, statePath } from "./installation.js";
import { compensate } from "./compensation.js";
import { version } from "../../app-metadata.js";
import { ui } from "../core/ui/index.js";

const unitName = "remote-commander.service";
const unitPath = join(configHome(), "systemd", "user", unitName);
const backupRoot = join(stateRoot(), "upgrade-backup");
const pendingBackup = join(stateRoot(), `upgrade-backup-${process.pid}`);

type Snapshot = {
  receipt: Buffer;
  unit: Buffer;
  health: Buffer | null;
  autostart: boolean;
  running: boolean;
  pid: string;
  serviceVersion: string | null;
  executable: string;
};
type Runtime = { running: boolean; pid: string; state: string };

function run(
  command: string,
  args: string[],
  env = process.env,
): { code: number | null; stdout: string; stderr: string } {
  const result = Bun.spawnSync([command, ...args], {
    env,
    timeout: command === "systemctl" ? (args[1] === "show" ? 2000 : 15000) : 60000,
    killSignal: "SIGKILL",
  });
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function systemctl(...args: string[]): { code: number | null; stdout: string } {
  return run("systemctl", ["--user", ...args]);
}

function requireSuccess(args: string[], result: { code: number | null }): void {
  if (result.code !== 0) throw new Error(`systemctl --user ${args.join(" ")} failed.`);
}

function show(property: string): string {
  const result = systemctl("show", unitName, `--property=${property}`, "--value");
  if (result.code !== 0) throw new Error("Could not inspect the RDC service manager state.");
  return result.stdout.trim();
}

function runtimeState(): Runtime {
  const values = show("MainPID,ActiveState").split("\n");
  const pid = values[0] ?? "0";
  const state = values[1] ?? "unknown";
  if (!["active", "inactive", "failed"].includes(state))
    throw new Error("Could not determine the RDC service runtime state.");
  return { running: state === "active", pid, state };
}

function serviceVersion(): string | null {
  return show("Environment").match(/(?:^|\s)RDC_SERVICE_VERSION="?([^"\s]+)"?/)?.[1] ?? null;
}

function autostart(): boolean {
  const result = systemctl("is-enabled", unitName);
  const value = result.stdout.trim();
  if (result.code === 0 && ["enabled", "enabled-runtime", "static"].includes(value)) return true;
  if (["disabled", "masked"].includes(value)) return false;
  throw new Error("Could not determine the RDC autostart state.");
}

function parseExecStart(unit: string): string[] | null {
  const command = unit.match(/^ExecStart=(.*)$/m)?.[1];
  if (!command) return null;
  const args = [...command.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? "",
  );
  return args.length >= 3 ? args : null;
}

function processMatches(pid: string, executable: string): boolean {
  if (!/^\d+$/.test(pid) || pid === "0") return false;
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(executable);
  } catch {
    return false;
  }
}

/**
 * The executable a unit runs.
 *
 * A script install runs the runtime and the script separately, so the script
 * is the second word. A standalone install is the binary itself, so the first
 * word is the executable and the second is the internal subcommand.
 */
function unitExecutable(command: readonly string[]): string {
  return command[1] === "__serve" ? command[0]! : command[1]!;
}

function liveHealth(pid: string) {
  const path = activeHealthPath(pid);
  return existsSync(path) ? readFileSync(path) : null;
}

async function isReady(contents: Buffer | string | null): Promise<boolean> {
  if (!contents) return false;
  try {
    const url = new URL(contents.toString().trim());
    if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "::1"].includes(url.hostname))
      return false;
    return (
      await fetch(new URL(APP_SCHEMA.paths.ready, url), {
        redirect: "error",
        signal: AbortSignal.timeout(800),
      })
    ).ok;
  } catch {
    return false;
  }
}

function writeAtomic(path: string, contents: Buffer | string): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, contents, { flag: "wx", mode: 0o600 });
  renameSync(temporary, path);
}

async function currentSnapshot(): Promise<Snapshot> {
  const receipt = readInstallation();
  if (!receipt || !existsSync(unitPath))
    throw new Error("RDC is not set up; run `rdc setup` first.");
  const unit = readFileSync(unitPath);
  const text = unit.toString("utf8");
  if (!text.includes("RDC Managed Service"))
    throw new Error("Refusing to replace an unowned service definition.");
  const command = parseExecStart(text);
  if (!command) throw new Error("Cannot safely parse the installed RDC service command.");
  const state = runtimeState();
  const executable = receipt.serviceExecutable ?? unitExecutable(command);
  const health = liveHealth(state.pid);
  if (state.running && !processMatches(state.pid, executable))
    throw new Error("The running process does not match the installed RDC service executable.");
  if (state.running && !(await isReady(health)))
    throw new Error("The running RDC service is not ready; refusing to replace it.");
  return {
    receipt: readFileSync(statePath()),
    unit,
    health,
    autostart: autostart(),
    running: state.running,
    pid: state.pid,
    serviceVersion: serviceVersion(),
    executable,
  };
}

function saveRecovery(snapshot: Snapshot, destination: string): void {
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  writeFileSync(join(destination, "receipt.json"), snapshot.receipt, { mode: 0o600 });
  writeFileSync(join(destination, "service"), snapshot.unit, { mode: 0o600 });
  if (snapshot.health)
    writeFileSync(join(destination, "health-url"), snapshot.health, { mode: 0o600 });
  else rmSync(join(destination, "health-url"), { force: true });
  writeFileSync(
    join(destination, "state.json"),
    `${JSON.stringify({
      autostart: snapshot.autostart,
      running: snapshot.running,
      serviceVersion: snapshot.serviceVersion,
      executable: snapshot.executable,
    })}\n`,
    { mode: 0o600 },
  );
}

function stageCurrentCli(old: Snapshot, stage: string): { unit: Buffer; receipt: Buffer } {
  mkdirSync(join(stage, "home", ".local", "state", "rdc"), { recursive: true, mode: 0o700 });
  mkdirSync(join(stage, "home", ".config", "systemd", "user"), { recursive: true, mode: 0o700 });
  const stageHome = join(stage, "home");
  if (existsSync(authPath()))
    cpSync(authPath(), join(stageHome, ".local", "state", "rdc", "auth.json"));
  writeFileSync(join(stageHome, ".local", "state", "rdc", "installation.json"), old.receipt, {
    mode: 0o600,
  });
  const oldReceipt = JSON.parse(old.receipt.toString("utf8")) as Record<string, unknown>;
  const profileDir = join(configHome(), "tunnel-client");
  const profile = APP_SCHEMA.profileName.safeParse(oldReceipt.profile).data;
  if (!profile) throw new Error("The installation receipt has no Tunnel profile.");
  const profilePath = join(profileDir, `${profile}.yaml`);
  if (existsSync(profilePath)) {
    mkdirSync(join(stageHome, ".config", "tunnel-client"), { recursive: true, mode: 0o700 });
    cpSync(profilePath, join(stageHome, ".config", "tunnel-client", `${profile}.yaml`));
  }
  const client = oldReceipt.tunnelClient as { path?: unknown } | undefined;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: stageHome,
    XDG_CONFIG_HOME: join(stageHome, ".config"),
    XDG_DATA_HOME: join(stageHome, ".local", "share"),
    XDG_STATE_HOME: join(stageHome, ".local", "state"),
    RDC_SETUP_STAGED: "1",
    ...(typeof client?.path === "string" ? { RDC_TUNNEL_CLIENT: client.path } : {}),
  };
  const setup = run(
    process.execPath,
    [
      ...(entrypoint() === process.execPath ? [] : [entrypoint()]),
      "setup",
      "--yes",
      `--profile=${profile}`,
      old.autostart ? "--autostart" : "--no-autostart",
    ],
    env,
  );
  if (setup.code !== 0)
    throw new Error(
      `Could not stage the new RDC service configuration (setup exit ${setup.code}: ${setup.stderr.trim()}).`,
    );
  const nextUnit = join(stageHome, ".config", "systemd", "user", unitName);
  const nextReceipt = join(stageHome, ".local", "state", "rdc", "installation.json");
  if (!existsSync(nextUnit) || !existsSync(nextReceipt))
    throw new Error("Staging did not produce a service and receipt.");
  return { unit: readFileSync(nextUnit), receipt: readFileSync(nextReceipt) };
}

async function waitForNewService(previousHealth: Buffer | null): Promise<void> {
  const oldUrl = previousHealth?.toString();
  const deadline = Date.now() + 50_000;
  const localDeadline = Date.now() + 15000;
  let listening = false;
  while (Date.now() < deadline) {
    const state = runtimeState();
    const runningVersion = serviceVersion();
    const health = liveHealth(state.pid);
    if (
      state.running &&
      runningVersion === version &&
      processMatches(state.pid, entrypoint()) &&
      health?.toString().trim() !== oldUrl?.trim() &&
      health &&
      (await isReady(health))
    ) {
      listening = true;
      if (
        await pollConfirmed(
          new URL(health.toString().trim()),
          lstatSync(activeHealthPath(state.pid)).mtimeMs,
        )
      )
        return;
    }
    if (!listening && Date.now() >= localDeadline) break;
    await Bun.sleep(listening ? 400 : 100);
  }
  throw new Error("The new RDC process did not pass version and local readiness checks.");
}

async function restore(snapshot: Snapshot, reason: string, operation = "Upgrade"): Promise<never> {
  const steps = [
    {
      label: "stop attempted service",
      run: async (): Promise<boolean> => {
        if (runtimeState().running) requireSuccess(["stop", unitName], systemctl("stop", unitName));
        return true;
      },
    },
    {
      label: "restore service definition",
      run: async (): Promise<boolean> => {
        writeAtomic(unitPath, snapshot.unit);
        return true;
      },
    },
    {
      label: "reload restored definition",
      run: async (): Promise<boolean> => {
        requireSuccess(["daemon-reload"], systemctl("daemon-reload"));
        return true;
      },
    },
    {
      label: "restore installation receipt",
      run: async (): Promise<boolean> => {
        writeAtomic(statePath(), snapshot.receipt);
        return true;
      },
    },
    {
      label: "restore autostart state",
      run: async (): Promise<boolean> => {
        requireSuccess(
          [snapshot.autostart ? "enable" : "disable", unitName],
          systemctl(snapshot.autostart ? "enable" : "disable", unitName),
        );
        if (autostart() !== snapshot.autostart) throw new Error("autostart state mismatch");
        return true;
      },
    },
  ];
  const result = await compensate(steps);
  const failures = result.errors.map((error) => String(error));
  const recoveryPath = existsSync(pendingBackup) ? pendingBackup : backupRoot;
  if (snapshot.running) {
    try {
      requireSuccess(["start", unitName], systemctl("start", unitName));
      const deadline = Date.now() + 15_000;
      let verified = false;
      while (Date.now() < deadline) {
        const state = runtimeState();
        const exec = parseExecStart(snapshot.unit.toString("utf8"));
        const currentHealth = liveHealth(state.pid);
        if (
          state.running &&
          exec &&
          processMatches(state.pid, unitExecutable(exec)) &&
          serviceVersion() === snapshot.serviceVersion &&
          (await isReady(currentHealth))
        ) {
          verified = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!verified) throw new Error("restored service failed verification");
    } catch (error) {
      failures.push(String(error));
    }
  } else {
    try {
      if (runtimeState().running) throw new Error("service unexpectedly running");
    } catch (error) {
      failures.push(String(error));
    }
  }
  if (failures.length)
    throw new Error(
      `${operation} failed: ${reason}; rollback incomplete (${failures.length} recovery checks failed). Recovery data remains at ${recoveryPath}.`,
    );
  throw new Error(`${operation} failed: ${reason}; previous service state restored and verified.`);
}

export async function upgrade(): Promise<number> {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw new Error("RDC supports Linux x86-64 only.");
  migrateStateRoot();
  const old = await currentSnapshot();
  if (old.serviceVersion === version) throw new Error(`The RDC service already runs ${version}.`);
  const stage = mkdtempSync(join(stateRoot(), "upgrade-stage-"));
  let cutoverStarted = false;
  try {
    const staged = stageCurrentCli(old, stage);
    saveRecovery(old, pendingBackup);
    cutoverStarted = true;
    writeAtomic(unitPath, staged.unit);
    requireSuccess(["daemon-reload"], systemctl("daemon-reload"));
    requireSuccess(["restart", unitName], systemctl("restart", unitName));
    await waitForNewService(old.health);
    writeAtomic(statePath(), staged.receipt);
    writeFileSync(join(pendingBackup, "committed"), `${version}\n`, { mode: 0o600 });
    const priorBackup = join(stateRoot(), `upgrade-backup-prior-${process.pid}`);
    if (existsSync(backupRoot)) renameSync(backupRoot, priorBackup);
    try {
      renameSync(pendingBackup, backupRoot);
    } catch (error) {
      if (existsSync(priorBackup)) renameSync(priorBackup, backupRoot);
      throw error;
    }
    if (existsSync(priorBackup)) rmSync(priorBackup, { recursive: true, force: true });
    const message = `Upgraded RDC service to ${version}. Rollback data retained in ${backupRoot}.\n`;
    if (ui().mode === "pretty" && process.stdout.isTTY === true) {
      ui().log(`Upgraded RDC service to ${version}`, { tone: "success" });
      ui().outro(`Rollback data retained in ${backupRoot}`);
    } else process.stdout.write(message);
    return 0;
  } catch (error) {
    if (!cutoverStarted) throw error;
    return await restore(old, error instanceof Error ? error.message : String(error));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function rollback(): Promise<number> {
  const statePathname = join(backupRoot, "state.json");
  const committedPath = join(backupRoot, "committed");
  if (
    !existsSync(statePathname) ||
    !existsSync(committedPath) ||
    readFileSync(committedPath, "utf8").trim() !== version
  )
    throw new Error("No verified RDC rollback point is available for this service version.");
  const state = JSON.parse(readFileSync(statePathname, "utf8")) as {
    autostart: boolean;
    running: boolean;
    serviceVersion: string | null;
    executable: string;
  };
  const previous: Snapshot = {
    receipt: readFileSync(join(backupRoot, "receipt.json")),
    unit: readFileSync(join(backupRoot, "service")),
    health: existsSync(join(backupRoot, "health-url"))
      ? readFileSync(join(backupRoot, "health-url"))
      : null,
    ...state,
    pid: "0",
  };
  const attempted = await currentSnapshot();
  try {
    requireSuccess(["stop", unitName], systemctl("stop", unitName));
    writeAtomic(unitPath, previous.unit);
    requireSuccess(["daemon-reload"], systemctl("daemon-reload"));
    writeAtomic(statePath(), previous.receipt);
    requireSuccess(
      [previous.autostart ? "enable" : "disable", unitName],
      systemctl(previous.autostart ? "enable" : "disable", unitName),
    );
    if (previous.running) {
      requireSuccess(["start", unitName], systemctl("start", unitName));
      const expectedVersion =
        previous.serviceVersion ??
        previous.receipt.toString("utf8").match(/"serviceVersion"\s*:\s*"([^"]+)"/)?.[1] ??
        previous.unit.toString("utf8").match(/RDC_SERVICE_VERSION="([^"]+)"/)?.[1] ??
        null;
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const runtime = runtimeState();
        const exec = parseExecStart(previous.unit.toString("utf8"));
        const health = liveHealth(runtime.pid);
        if (
          runtime.running &&
          exec &&
          processMatches(runtime.pid, unitExecutable(exec)) &&
          serviceVersion() === expectedVersion &&
          (await isReady(health))
        ) {
          if (ui().mode === "pretty" && process.stdout.isTTY === true)
            ui().outro(`Rolled back RDC service to ${previous.serviceVersion ?? "legacy"}`);
          else
            process.stdout.write(
              `Rolled back RDC service to ${previous.serviceVersion ?? "legacy"}.\n`,
            );
          return 0;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error("Previous service did not pass rollback verification.");
    }
    if (runtimeState().running) throw new Error("Previous service should remain stopped.");
    if (ui().mode === "pretty" && process.stdout.isTTY === true)
      ui().outro("Rolled back RDC service and preserved its stopped state");
    else process.stdout.write("Rolled back RDC service and preserved its stopped state.\n");
    return 0;
  } catch (error) {
    return restore(attempted, error instanceof Error ? error.message : String(error), "Rollback");
  }
}
