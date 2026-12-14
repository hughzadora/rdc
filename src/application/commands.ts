import { AsyncLocalStorage } from "node:async_hooks";
import { supervise } from "../platform/process.js";
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { mcpServerCommand } from "../tunnel/command.js";
import { createSystemdService } from "../platform/service.js";
import { installLinuxTunnelClient } from "../tunnel/installer.js";
import { resolveTunnelClient, type TunnelClient } from "../tunnel/resolve.js";
import { APP_SCHEMA, type Status } from "../contracts/status.js";
import { readAuth, removeAuth, writeAuth } from "../storage/auth.js";
import { readToolCallEvidence, type ToolCallEvidence } from "../storage/session-calls.js";
import { compensate } from "./compensation.js";
import {
  authPath,
  dataRoot,
  healthUrlPath,
  readInstallation,
  statePath,
  writeInstallation,
  type Installation,
} from "./installation.js";
import { entrypoint, cliSource, upgradeHint } from "./entrypoint.js";
import { ui } from "../core/ui/index.js";
import { journalView } from "../core/ui/journal.js";
import { formatDuration } from "../core/ui/format.js";
import { paint, symbols } from "../core/ui/theme.js";
import { toolTitle } from "../core/ui/tool-summary.js";
import { version } from "../../app-metadata.js";

type CommandName =
  | "help"
  | "status"
  | "doctor"
  | "setup"
  | "upgrade"
  | "rollback"
  | "start"
  | "stop"
  | "restart"
  | "log"
  | "uninstall"
  | "auth login"
  | "auth status"
  | "auth logout"
  | "autostart enable"
  | "autostart disable"
  | "autostart status";
export type CommandDefinition = {
  name: CommandName;
  description: string;
  run: (args?: string[]) => Promise<number>;
};
export type RunOptions = {
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
  /** The caller renders the terminal itself and keeps stdin open. */
  ownsTerminalInput?: boolean;
};
const signalContext = new AsyncLocalStorage<AbortSignal | undefined>();
const outputContext = new AsyncLocalStorage<RunOptions["onOutput"]>();
const terminalContext = new AsyncLocalStorage<boolean>();
const nonInteractiveContext = new AsyncLocalStorage<boolean>();

/**
 * Everything the CLI prints goes through the renderer.
 *
 * `stderr` stays separate because it carries upstream diagnostics and prompts;
 * the renderer owns `stdout`. A workspace sink still receives every chunk, so
 * the interactive view keeps working.
 */
function writeOutput(chunk: string, stream: NodeJS.WriteStream = process.stdout): void {
  const onOutput = outputContext.getStore();
  if (onOutput) onOutput(chunk);
  else if (stream === process.stdout) ui().write(chunk);
  else stream.write(chunk);
}

function currentSignal(): AbortSignal | undefined {
  return signalContext.getStore();
}

/**
 * The interactive workspace owns the terminal input; a plain CLI invocation
 * must leave stdin paused so the process can exit after a prompt.
 */
function hostOwnsTerminalInput(): boolean {
  return terminalContext.getStore() === true;
}

/**
 * A shell invocation without a terminal is non-interactive: it must carry its
 * answers as options and read credentials from the environment. A terminal, or
 * the optional workspace, may still answer a prompt.
 */
function nonInteractive(): boolean {
  return (
    nonInteractiveContext.getStore() === true &&
    !(process.stdin.isTTY === true && process.stdout.isTTY === true)
  );
}

function throwIfAborted(): void {
  if (currentSignal()?.aborted) throw new Error("Operation cancelled.");
}

function standalonePretty(): boolean {
  return outputContext.getStore() === undefined && ui().mode === "pretty";
}

/**
 * Upgrade staging writes a unit into a private config directory the live user
 * manager has not loaded, so setup cannot observe that service's readiness.
 * The upgrade command verifies readiness after cutover.
 */
function stagedSetup(): boolean {
  return process.env.RDC_SETUP_STAGED === "1";
}

const configHome = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
const servicePath = join(configHome, "systemd", "user", "remote-commander.service");
const platformService = createSystemdService({
  servicePath,
  executable: entrypoint(),
  run: execute,
});

type RunResult = { code: number; stdout: string };

async function execute(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  forwardStdout = true,
  timeoutMs?: number,
): Promise<RunResult> {
  const signal = currentSignal();
  if (signal?.aborted) return { code: 130, stdout: "" };
  const startedAt = performance.now();
  const target = command === "systemctl" ? "systemctl" : "tunnel-client";
  ui().verboseEvent("spawn", { target });
  const child = Bun.spawn([command, ...args], {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  const task = supervise(child, signal, timeoutMs);
  let stdout = "";
  async function pump(stream: ReadableStream<Uint8Array>, error: boolean) {
    const decoder = new TextDecoder();
    function consume(chunk: string) {
      if (!chunk) return;
      if (!error) stdout += chunk;
      if (error || forwardStdout) writeOutput(chunk, error ? process.stderr : process.stdout);
    }
    for await (const bytes of stream) consume(decoder.decode(bytes, { stream: true }));
    consume(decoder.decode());
  }
  try {
    await Promise.all([pump(child.stdout, false), pump(child.stderr, true)]);
  } catch (error) {
    task.stop();
    await task.finish();
    throw error;
  }
  const code = await task.finish();
  ui().verboseEvent("spawn-exit", {
    target,
    code,
    durationMs: Math.round(performance.now() - startedAt),
  });
  return { code, stdout };
}

async function confirm(question: string, args: string[] = []): Promise<boolean> {
  if (args.includes("--yes")) return true;
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error(`Non-interactive confirmation required: ${question} Pass --yes.`);
  const ownsTerminal = hostOwnsTerminalInput();
  const signal = currentSignal();
  try {
    const confirmed = await ui().confirm({ message: question, ...(signal ? { signal } : {}) });
    throwIfAborted();
    return confirmed;
  } finally {
    if (ownsTerminal) {
      process.stdin.setRawMode?.(true);
      process.stdin.resume();
    }
  }
}

function requireTarget(): void {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw new Error("RDC supports Linux x86-64 (linux-x64).");
}

/**
 * Read a value without echoing it.
 *
 * The prompt is fail-closed: a cancellation never resolves with the partial
 * input, and the terminal keeps the mode and flow state it had before the
 * prompt, so the workspace input still works afterwards.
 */
async function readHidden(prompt: string): Promise<string> {
  if (!process.stdin.isTTY)
    throw new Error("Use RDC_API_KEY or CONTROL_PLANE_API_KEY in non-interactive mode.");
  // Capture ownership now: the abort listener runs in the aborting caller's
  // async context, where the workspace's terminal flag is not visible.
  const ownsTerminal = hostOwnsTerminalInput();
  process.stderr.write(prompt);
  const wasRaw = process.stdin.isRaw === true;
  process.stdin.setRawMode?.(true);
  process.stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    let settled = false;
    const restore = (): void => {
      currentSignal()?.removeEventListener("abort", abort);
      process.stdin.off("data", onData);
      process.stdin.setRawMode?.(wasRaw);
      if (ownsTerminal) process.stdin.resume();
      else process.stdin.pause();
      process.stderr.write("\n");
    };
    const finish = (): void => {
      if (settled) return;
      settled = true;
      restore();
      resolve(value);
    };
    const abort = (): void => {
      if (settled) return;
      settled = true;
      restore();
      reject(new Error("Operation cancelled."));
    };
    const onData = (chunk: Buffer): void => {
      for (const character of chunk.toString()) {
        if (character === "\u0003") {
          abort();
          return;
        }
        if (character === "\u0004") {
          if (value.length === 0) {
            abort();
            return;
          }
          continue;
        }
        if (character === "\r" || character === "\n") {
          finish();
          return;
        }
        if (character === "\u007f" || character === "\b") {
          value = Array.from(value).slice(0, -1).join("");
          continue;
        }
        if (character < " ") continue;
        value += character;
      }
    };
    currentSignal()?.addEventListener("abort", abort, { once: true });
    process.stdin.on("data", onData);
  });
}

async function login(args: string[] = []): Promise<number> {
  const positional = args.find((value) => !value.startsWith("--"));
  const provided = positional ?? process.env.RDC_API_KEY ?? process.env.CONTROL_PLANE_API_KEY;
  if (!provided && nonInteractive())
    throw new Error("Set RDC_API_KEY in the environment before non-interactive login.");
  const value = provided ?? (await readHidden("Tunnel runtime API key: "));
  throwIfAborted();
  if (!value.trim()) throw new Error("Tunnel runtime API key cannot be empty.");
  if (readAuth(authPath) && !(await confirm("Replace the saved Tunnel runtime API key?", args)))
    return 0;
  writeAuth(authPath, value);
  if (standalonePretty()) ui().log("运行时密钥已保存（权限 0600）", { tone: "success" });
  else writeOutput(`Saved Tunnel runtime API key to ${authPath} (0600).\n`);
  return 0;
}

async function healthComponent(name: "control-plane" | "mcp") {
  try {
    const base = (await Bun.file(healthUrlPath).text()).trim();
    const url = new URL(base);
    if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "::1"].includes(url.hostname))
      return null;
    const response = await fetch(new URL(APP_SCHEMA.paths[name], url), {
      redirect: "error",
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return APP_SCHEMA.health.safeParse(body).data ?? null;
  } catch {
    return null;
  }
}

/**
 * A missing, rotated, or unreachable health listener means the service is not
 * ready at this instant; the caller retries until its deadline.
 */
async function probeReady(previousUrl?: string): Promise<boolean> {
  try {
    const currentUrl = (await Bun.file(healthUrlPath).text()).trim();
    if (previousUrl !== undefined && currentUrl === previousUrl.trim()) return false;
    const url = new URL(currentUrl);
    if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "::1"].includes(url.hostname))
      return false;
    const response = await fetch(new URL(APP_SCHEMA.paths.ready, url), {
      redirect: "error",
      signal: AbortSignal.timeout(500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitReady(timeout: number, previousUrl?: string): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (currentSignal()?.aborted) return false;
    if (await probeReady(previousUrl)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

async function autostartState(): Promise<Status["autostart"]> {
  const result = await platformService.autostartState();
  return result;
}

async function status(args: string[] = []): Promise<number> {
  requireTarget();
  const record = readInstallation();
  const serviceState = record ? await platformService.currentRuntimeState() : "stopped";
  const normalizedState = serviceState;
  const failed = serviceState === "failed";
  const ready = normalizedState === "running" && (await waitReady(1500));
  const [controlPlane, mcp] =
    normalizedState === "running"
      ? await Promise.all([healthComponent("control-plane"), healthComponent("mcp")])
      : [null, null];
  const serviceVersion = record ? await platformService.serviceVersion() : null;
  const source = cliSource();
  const observedCalls = readToolCallEvidence(dataRoot());
  const result: Status = APP_SCHEMA.status.parse({
    installed: record !== null,
    version,
    cliSource: source,
    upgradeHint: upgradeHint(source),
    serviceVersion,
    profile: record?.profile ?? null,
    profileManagedByRdc: record?.ownedProfiles?.includes(record.profile) ?? false,
    service: !record
      ? "not-installed"
      : failed || (normalizedState === "running" && !ready)
        ? "failed"
        : normalizedState,
    autostart: record ? await autostartState() : "unknown",
    ready,
    tunnelPoll: typeof controlPlane?.state === "string" ? controlPlane.state : "not-observed",
    tunnelPollStatus: typeof controlPlane?.status === "string" ? controlPlane.status : "unknown",
    mcpDiscovery: typeof mcp?.state === "string" ? mcp.state : "not-observed",
    discoveredTools: mcp?.details?.tools_list?.tool_names ?? [],
    observedToolCalls: observedCalls,
  });
  const code = record !== null && normalizedState === "running" && ready ? 0 : 1;
  if (args.includes("--json")) {
    writeOutput(`${JSON.stringify(result, null, 2)}\n`);
    return code;
  }
  const hint = !record
    ? "运行 rdc setup 配置服务"
    : result.service === "stopped"
      ? "运行 rdc start 启动服务"
      : "运行 rdc doctor 检查配置，或用 rdc log 查看日志";
  // The stdio channel skips the startup `tools/list` probe, so an empty list is
  // "not probed", not "no tools". Completed calls RDC itself recorded are the
  // stronger evidence and answer the question the list was standing in for.
  const toolsLine = discoveredToolsSummary(result, observedCalls);
  const callsLine = observedCallsSummary(observedCalls);
  const channel = mcpChannelSummary(result);
  if (hostOwnsTerminalInput() && ui().mode === "pretty") {
    const mark = result.ready
      ? paint(symbols.success, "success")
      : paint(symbols.warning, "warning");
    writeOutput(`${mark}  Service: ${result.service}   ·   Local ready: ${ready ? "yes" : "no"}\n`);
    writeOutput(
      `   CLI version: ${version}   ·   Service version: ${result.serviceVersion ?? "unknown"}   ·   Autostart: ${result.autostart}\n`,
    );
    writeOutput(`   Install source: ${result.cliSource}   ·   Upgrade: ${result.upgradeHint}\n`);
    writeOutput(
      `   Profile: ${result.profile ?? "none"}   ·   Profile owner: ${result.profileManagedByRdc ? "RDC" : "Tunnel client/user"}\n`,
    );
    writeOutput(`   Tunnel polling: ${pollSummary(result)}   ·   MCP channel: ${channel}\n`);
    writeOutput(`   ${toolsLine}\n   ${callsLine}\n`);
    if (!ready) writeOutput(`   ${paint(hint.replaceAll("rdc ", "/"), "accent")}\n`);
    return code;
  }
  if (standalonePretty()) {
    const stateTone = result.ready
      ? "success"
      : result.service === "failed"
        ? "failure"
        : "warning";
    ui().intro(`RDC ${result.version ?? "unknown"}`, "Desktop Commander over Secure MCP Tunnel");
    ui().section("服务状态");
    ui().fields([
      { label: "服务", value: result.service, tone: stateTone },
      { label: "服务版本", value: result.serviceVersion ?? "unknown" },
      { label: "自启动", value: result.autostart },
      {
        label: "本地就绪",
        value: result.ready ? "yes" : "no",
        tone: stateTone,
      },
    ]);
    ui().section("Tunnel");
    ui().fields([
      {
        label: "Profile",
        value: !result.profile
          ? "未选择"
          : `${result.profile}（${result.profileManagedByRdc ? "RDC 管理" : "Tunnel 客户端/用户"}）`,
      },
      { label: "轮询状态", value: pollSummary(result) },
      { label: "MCP 通道", value: channel },
      {
        label: "已观察调用",
        value: observedCallsText(observedCalls),
        ...(observedCalls ? { tone: "success" as const } : {}),
      },
    ]);
    ui().section("CLI");
    ui().fields([
      { label: "安装来源", value: result.cliSource },
      { label: "升级方式", value: result.upgradeHint, tone: "muted" },
    ]);
    ui().log(
      observedCalls
        ? "已完成调用来自本机 RDC 记录的 Tunnel 通道，未包含调用方身份"
        : "外部 Plugin 调用未验证——本地就绪不等于远端已调用",
      { tone: "muted" },
    );
    ui().outro(result.ready ? "本地服务正常" : hint, stateTone);
    return code;
  }
  writeOutput(
    `CLI version: ${result.version ?? "unknown"}\nCLI install source: ${result.cliSource}\nUpgrade with: ${result.upgradeHint}\nService version: ${result.serviceVersion ?? "unknown"}\nProfile: ${result.profile ?? "none"}\nProfile owner: ${result.profileManagedByRdc ? "RDC" : "Tunnel client/user"}\nService: ${result.service}\nAutostart: ${result.autostart}\nLocal ready: ${result.ready ? "yes" : "no"}\nTunnel polling: ${pollState(result, true)}\nMCP channel: ${mcpChannel(result, true)}\n${toolsLine}\n${callsLine}\n`,
  );
  return code;
}

/** The tool list the Tunnel reported, or why it is empty. */
function discoveredToolsSummary(result: Status, calls: ToolCallEvidence | null): string {
  if (result.discoveredTools.length > 0) return `Tools: ${result.discoveredTools.join(", ")}`;
  // A stdio channel skips its startup `tools/list` probe, so the Tunnel's health
  // snapshot keeps an empty list. Recorded calls prove the tools exist, and an
  // initialized channel proves the probe was skipped; "not observed" would
  // claim otherwise in both cases.
  return result.mcpDiscovery === "initialized" || calls !== null
    ? "Tools: not listed (stdio channel skips the startup probe)"
    : "Tools: not observed";
}

/**
 * The MCP channel in words, without the Tunnel's own state names.
 *
 * A stdio channel never lists its tools, so "no tools" would be wrong; what
 * the state does say is whether a call has initialized the channel yet.
 */
function mcpChannelSummary(result: Status): string {
  return mcpChannel(result, false);
}

/** The MCP channel state; `plain` keeps the label line in English. */
function mcpChannel(result: Status, plain: boolean): string {
  if (result.discoveredTools.length > 0) {
    const names = result.discoveredTools;
    if (plain) return `${names.length} tools: ${names.join(", ")}`;
    return `${names.length} 个工具  ${names.slice(0, 6).join(", ")}${names.length > 6 ? " …" : ""}`;
  }
  switch (result.mcpDiscovery) {
    case "initialized":
      return plain
        ? "initialized (stdio channel lists no tools)"
        : "已初始化（stdio 通道不列出工具）";
    case "not_observed":
    case "not-observed":
      // The health snapshot starts over with the service, so this says nothing
      // about calls recorded before the current process started.
      return plain ? "no call yet since this start" : "本次启动后尚无调用";
    default:
      return result.mcpDiscovery;
  }
}

/** The control-plane poll state in words. */
function pollSummary(result: Status): string {
  return pollState(result, false);
}

/** The same state for the English label lines. */
function pollState(result: Status, plain: boolean): string {
  const state =
    result.tunnelPoll === "polling"
      ? plain
        ? "polling"
        : "轮询中"
      : result.tunnelPoll === "not-observed"
        ? plain
          ? "not observed"
          : "未观察"
        : result.tunnelPoll;
  const health =
    result.tunnelPollStatus === "ok"
      ? plain
        ? "ok"
        : "正常"
      : result.tunnelPollStatus === "unknown"
        ? ""
        : result.tunnelPollStatus;
  return health ? (plain ? `${health} (${state})` : `${health}（${state}）`) : state;
}

/** Completed calls RDC recorded, or an explicit absence. */
function observedCallsSummary(calls: ToolCallEvidence | null): string {
  if (!calls?.last) return "Calls: none recorded yet";
  const { name, ok, elapsedMs, at } = calls.last;
  const more = calls.total > 1 ? ` of ${calls.total}` : "";
  return `Calls: last ${name} ${ok ? "ok" : "failed"} ${elapsedMs}ms at ${at}${more}`;
}

/** The same evidence for a reader of the Chinese terminal view. */
function observedCallsText(calls: ToolCallEvidence | null): string {
  if (!calls?.last) return "尚无记录";
  const { name, ok, elapsedMs, at } = calls.last;
  const outcome = ok ? "成功" : "失败";
  const total = calls.total > 1 ? `  累计 ${calls.total} 次` : "";
  return `最近 ${toolTitle(name)} (${name}) ${outcome} ${formatDuration(elapsedMs)} · ${at}${total}`;
}

/**
 * The tunnel-client executable persisted by a previous setup, if any.
 */
function recordedTunnelClient(): string | null {
  return readInstallation()?.tunnelClient?.path ?? null;
}

/**
 * Resolve the tunnel client without installing anything. Returns null when no
 * client is available; a broken explicit configuration is an error.
 */
function tunnelClient(): TunnelClient | null {
  const resolution = resolveTunnelClient({ recorded: recordedTunnelClient() });
  if (resolution.status === "invalid") throw new Error(resolution.reason);
  if (resolution.status === "missing") return null;
  return { source: resolution.source, path: resolution.path };
}

async function doctor(): Promise<number> {
  requireTarget();
  const record = readInstallation();
  const key = readAuth(authPath);
  const client = tunnelClient();
  if (!client) throw new Error("Official tunnel-client is unavailable.");
  const checked = await execute(client.path, ["--version"], process.env, false);
  if (checked.code !== 0) throw new Error("Official tunnel-client is unavailable.");
  if (!record || !key) {
    if (standalonePretty())
      ui().log("Tunnel 客户端可用。运行 rdc setup 完成配置。", { tone: "warning" });
    else writeOutput("Tunnel client is available; RDC is not yet configured.\n");
    return 0;
  }
  return (
    await execute(
      client.path,
      ["doctor", "--profile", record.profile, "--mcp.command", mcpServerCommand()],
      {
        ...process.env,
        CONTROL_PLANE_API_KEY: key,
      },
    )
  ).code;
}

function removeUnchangedProfile(
  profile: { path: string; inode: number; contents: Buffer } | undefined,
): void {
  if (!profile) return;
  try {
    const current = lstatSync(profile.path);
    if (
      current.isFile() &&
      !current.isSymbolicLink() &&
      current.ino === profile.inode &&
      readFileSync(profile.path).equals(profile.contents)
    )
      rmSync(profile.path);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

function profileName(value: unknown): string {
  if (typeof value !== "object" || value === null)
    throw new Error("tunnel-client returned an incomplete profile list.");
  const entry = value as Record<string, unknown>;
  const name = entry.name ?? entry.profile_name ?? entry.profile;
  const parsed = APP_SCHEMA.profileName.safeParse(name);
  if (!parsed.success) throw new Error("tunnel-client returned an unsafe profile name.");
  return parsed.data;
}

/**
 * Resolve the tunnel client for setup, installing the official client when no
 * usable client exists. An explicitly configured client is never replaced.
 */
async function ensureTunnelClient(): Promise<TunnelClient> {
  const resolution = resolveTunnelClient({ recorded: recordedTunnelClient() });
  if (resolution.status === "invalid") throw new Error(resolution.reason);
  if (resolution.status === "resolved") {
    const usable = await execute(resolution.path, ["--version"], process.env, false).catch(() => ({
      code: 127,
      stdout: "",
    }));
    if (usable.code === 0) return { source: resolution.source, path: resolution.path };
    if (resolution.source === "configured")
      throw new Error(`The configured tunnel client did not start: ${resolution.path}`);
  }
  const installed = await installLinuxTunnelClient({
    onProgress: (message) => writeOutput(message),
  });
  return { source: "managed", path: installed };
}

async function setup(args: string[] = []): Promise<number> {
  requireTarget();
  if (!readAuth(authPath)) {
    const key =
      process.env.RDC_API_KEY ??
      process.env.CONTROL_PLANE_API_KEY ??
      (nonInteractive() ? undefined : await readHidden("Tunnel runtime API key: "));
    if (!key) throw new Error("Set RDC_API_KEY in the environment before non-interactive setup.");
    throwIfAborted();
    writeAuth(authPath, key);
    writeOutput("Saved Tunnel runtime API key.\n");
  }
  const banner = standalonePretty();
  if (banner) ui().intro("RDC 安装向导", "检查 Tunnel、注册 systemd 用户服务");
  if (!banner) writeOutput("Step 1/3: check official Tunnel client and profiles.\n");
  const clientStep = banner ? ui().step("检查官方 Tunnel 客户端与配置") : null;
  clientStep?.update("正在检查官方 Tunnel 客户端…");
  const client = await ensureTunnelClient();
  clientStep?.succeed(`官方 Tunnel 客户端就绪（${client.source}）`);
  const tunnelBinary = client.path;
  const listed = await execute(tunnelBinary, ["profiles", "list", "--json"], process.env, false);
  if (listed.code !== 0)
    throw new Error(
      "Could not list local Tunnel profiles; use official tunnel-client setup first.",
    );
  const value: unknown = JSON.parse(listed.stdout);
  const raw = Array.isArray(value) ? value : (value as { profiles?: unknown }).profiles;
  if (!Array.isArray(raw)) throw new Error("tunnel-client returned an unsupported profile list.");
  let ownedProfile: string | undefined;
  let initializedProfile: { path: string; inode: number; contents: Buffer } | undefined;
  let names = raw.map(profileName);
  if (names.length === 0) {
    const profile =
      args.find((value) => value.startsWith("--profile="))?.slice("--profile=".length) ??
      process.env.RDC_PROFILE ??
      (nonInteractive()
        ? (() => {
            throw new Error("Pass --profile=<name> for non-interactive setup.");
          })()
        : await readHidden("New Tunnel profile name: "));
    const parsed = APP_SCHEMA.profileName.safeParse(profile);
    if (!parsed.success) throw new Error("Tunnel profile name format is invalid.");
    const tunnelId =
      args.find((value) => value.startsWith("--tunnel-id="))?.slice("--tunnel-id=".length) ??
      (nonInteractive()
        ? (() => {
            throw new Error("Pass --tunnel-id=<id> when creating a profile non-interactively.");
          })()
        : await readHidden("Existing OpenAI Tunnel ID: "));
    if (!/^tunnel_[A-Za-z0-9_-]+$/.test(tunnelId)) throw new Error("Tunnel ID format is invalid.");
    const profileDirectory =
      process.env.TUNNEL_CLIENT_PROFILE_DIR ?? join(configHome, "tunnel-client");
    const profileFile = join(profileDirectory, `${profile}.yaml`);
    if (existsSync(profileFile))
      throw new Error(`Refusing to replace an existing Tunnel profile: ${profileFile}`);
    const initialized = await execute(tunnelBinary, [
      "init",
      "--sample",
      "sample_mcp_stdio_local",
      "--profile",
      profile,
      "--tunnel-id",
      tunnelId,
      "--mcp-command",
      mcpServerCommand(),
    ]);
    if (initialized.code !== 0)
      throw new Error("Official tunnel-client init failed; existing profiles were preserved.");
    names = [profile];
    ownedProfile = profile;
    const createdStat = lstatSync(profileFile);
    if (!createdStat.isFile() || createdStat.isSymbolicLink())
      throw new Error("Tunnel init did not create a regular profile file.");
    initializedProfile = {
      path: profileFile,
      inode: createdStat.ino,
      contents: readFileSync(profileFile),
    };
  }
  const namesList = names;
  const profile = namesList.length === 1 ? namesList[0]! : await chooseProfile(namesList, args);
  let checked: RunResult;
  try {
    checked = await execute(
      tunnelBinary,
      ["doctor", "--profile", profile, "--mcp.command", mcpServerCommand()],
      {
        ...process.env,
        CONTROL_PLANE_API_KEY: readAuth(authPath) ?? "",
      },
    );
  } catch (error) {
    removeUnchangedProfile(initializedProfile);
    throw error;
  }
  if (checked.code !== 0) {
    removeUnchangedProfile(initializedProfile);
    throw new Error("Tunnel profile doctor check failed.");
  }
  let registrationConfirmed: boolean;
  try {
    registrationConfirmed = await confirm(
      `Register and start the RDC user service using profile “${profile}”?`,
      args,
    );
  } catch (error) {
    removeUnchangedProfile(initializedProfile);
    throw error;
  }
  if (!registrationConfirmed) {
    removeUnchangedProfile(initializedProfile);
    return 0;
  }
  let autostart: boolean;
  try {
    autostart = args.includes("--autostart")
      ? true
      : args.includes("--no-autostart")
        ? false
        : await confirm("Start RDC with the user manager?", args);
  } catch (error) {
    removeUnchangedProfile(initializedProfile);
    throw error;
  }
  if (!banner) writeOutput(`Step 2/3: write ${servicePath} and register the service.\n`);
  const serviceStep = banner ? ui().step("写入单元文件并注册服务") : null;
  serviceStep?.update("正在注册 systemd 用户服务…");
  let prior: Installation | null = null;
  let previousService: Buffer | null = null;
  let previousReceipt: Buffer | null = null;
  let previousHealthUrl: Buffer | null = null;
  let previousAutostart: Status["autostart"] = "unknown";
  let previousRunning: boolean | null = null;
  try {
    prior = readInstallation();
    try {
      const serviceStat = lstatSync(servicePath);
      if (!serviceStat.isFile() || serviceStat.isSymbolicLink())
        throw new Error(`Refusing to replace an unsafe service file: ${servicePath}`);
      if (!prior || !readFileSync(servicePath, "utf8").includes("RDC Managed Service"))
        throw new Error(`Refusing to replace an unowned service file: ${servicePath}`);
      previousService = readFileSync(servicePath);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    previousReceipt = existsSync(statePath) ? readFileSync(statePath) : null;
    previousHealthUrl = existsSync(healthUrlPath) ? readFileSync(healthUrlPath) : null;
    previousAutostart = prior ? await autostartState() : "disabled";
    if (previousAutostart === "unknown")
      throw new Error(
        "Could not determine current autostart state; setup made no service changes.",
      );
    previousRunning = await platformService.isRunning();
    if (previousRunning === null)
      throw new Error(
        "Could not determine the current service state; setup made no service changes.",
      );
  } catch (error) {
    removeUnchangedProfile(initializedProfile);
    throw error;
  }
  const wasRunning = previousRunning === true;
  let serviceWriteAttempted = false;
  let serviceActionAttempted = false;
  let autostartAttempted = false;
  let healthUrlCleared = false;
  try {
    platformService.write(profile, client.path, version);
    serviceWriteAttempted = true;
    if (!stagedSetup()) {
      if ((await platformService.reload(15_000)) !== 0)
        throw new Error("Could not reload the user service manager.");
      healthUrlCleared = true;
      rmSync(healthUrlPath, { force: true });
      serviceActionAttempted = true;
      const started = await platformService.action(wasRunning ? "restart" : "start", 15_000);
      if (started !== 0) throw new Error("The RDC service did not start.");
      autostartAttempted = true;
      if ((await platformService.setAutostart(autostart, 15_000)) !== 0)
        throw new Error("Could not apply RDC autostart state.");
      const progress = ui().mode === "pretty" ? ui().spinner("等待本地 Tunnel 就绪") : undefined;
      if (!(await waitReady(10_000, previousHealthUrl?.toString("utf8")))) {
        progress?.fail("本地 Tunnel 尚未就绪");
        throwIfAborted();
        throw new Error("RDC service did not become locally ready.");
      }
      progress?.succeed("本地 Tunnel 已就绪");
    }
    throwIfAborted();
    writeInstallation({
      product: "rdc",
      version,
      serviceVersion: version,
      serviceExecutable: entrypoint(),
      serviceRuntime: process.execPath,
      profile,
      expectedState: "running",
      ownedProfiles: [
        ...new Set([...(prior?.ownedProfiles ?? []), ...(ownedProfile ? [ownedProfile] : [])]),
      ],
      autostart,
      tunnelClient: { path: client.path, source: client.source },
    });
  } catch (error) {
    const { restored, errors } = await compensate([
      {
        label: "the stopped service instance",
        run: async () => {
          if (!serviceActionAttempted) return false;
          const stopped = await signalContext.run(undefined, () =>
            platformService.action("stop", 5000),
          );
          if (stopped !== 0) throw new Error("Could not stop the attempted service instance.");
          return true;
        },
      },
      {
        label: "the previous autostart state",
        run: async () => {
          if (!autostartAttempted) return false;
          const restored = await signalContext.run(undefined, () =>
            platformService.setAutostart(previousAutostart === "enabled", 5000),
          );
          if (restored !== 0) throw new Error("Could not restore previous autostart state.");
          return true;
        },
      },
      {
        label: "the previous unit definition",
        run: async () => {
          if (!serviceWriteAttempted) return false;
          if (previousService) {
            const temporary = `${servicePath}.${process.pid}.rollback.tmp`;
            writeFileSync(temporary, previousService, { flag: "wx", mode: 0o600 });
            renameSync(temporary, servicePath);
          } else rmSync(servicePath, { force: true });
          return true;
        },
      },
      {
        label: "the systemd manager state",
        run: async () => {
          if (!serviceWriteAttempted) return false;
          const reloaded = await signalContext.run(undefined, () => platformService.reload(5000));
          if (reloaded !== 0) throw new Error("Could not restore systemd manager state.");
          return true;
        },
      },
      {
        label: "the previous health address",
        run: async () => {
          if (!healthUrlCleared) return false;
          if (wasRunning) rmSync(healthUrlPath, { force: true });
          else if (previousHealthUrl)
            writeFileSync(healthUrlPath, previousHealthUrl, { mode: 0o600 });
          else rmSync(healthUrlPath, { force: true });
          return true;
        },
      },
      {
        label: "the previous running service state",
        run: async () => {
          if (!serviceActionAttempted || !wasRunning) return false;
          const started = await signalContext.run(undefined, () =>
            platformService.action("start", 5000),
          );
          if (started !== 0) throw new Error("Could not restore previous running service state.");
          return true;
        },
      },
      {
        label: "the previous installation receipt",
        run: async () => {
          if (previousReceipt) writeFileSync(statePath, previousReceipt, { mode: 0o600 });
          else rmSync(statePath, { force: true });
          return true;
        },
      },
    ]);
    try {
      removeUnchangedProfile(initializedProfile);
    } catch (rollbackError) {
      errors.push(rollbackError);
    }
    if (errors.length > 0)
      throw new AggregateError(
        [error, ...errors],
        `Setup failed and rollback was incomplete; restored ${restored.join(", ") || "nothing"}. Inspect RDC service state before retrying.`,
      );
    throw error;
  }
  serviceStep?.succeed(stagedSetup() ? "已暂存服务定义" : "服务已注册并通过本地就绪检查");
  if (banner) {
    ui().log("本地就绪由 status 查看；外部 Plugin 调用仍未验证", { tone: "muted" });
    ui().outro(`安装完成——profile ${profile}`);
  } else {
    writeOutput(
      "Step 3/3: service registered. Local readiness is reported by /status; external plugin call is not verified.\n",
    );
  }
  return 0;
}

async function chooseProfile(names: string[], args: string[] = []): Promise<string> {
  const chosen =
    args.find((value) => value.startsWith("--profile="))?.slice("--profile=".length) ??
    process.env.RDC_PROFILE;
  if (chosen && names.includes(chosen)) return chosen;
  if (!process.stdin.isTTY || nonInteractive())
    throw new Error(
      "Set RDC_PROFILE or pass --profile=<name> when more than one Tunnel profile exists.",
    );
  writeOutput(`Profiles: ${names.join(", ")}\n`);
  const answer = await readHidden("Tunnel profile name: ");
  if (!names.includes(answer)) throw new Error("Selected Tunnel profile does not exist.");
  return answer;
}

async function setAutostart(enabled: boolean): Promise<number> {
  return platformService.setAutostart(enabled);
}

async function serviceAction(action: "start" | "stop" | "restart"): Promise<number> {
  requireTarget();
  const record = readInstallation();
  if (!record) throw new Error("RDC is not set up. Run `rdc setup`.");
  if (action !== "stop") {
    const key = readAuth(authPath);
    if (!key) throw new Error("Tunnel runtime API key is missing; run `rdc auth login`.");
    const client = tunnelClient();
    if (!client) throw new Error("Official tunnel-client is unavailable.");
    if (
      (
        await execute(
          client.path,
          ["doctor", "--profile", record.profile, "--mcp.command", mcpServerCommand()],
          {
            ...process.env,
            CONTROL_PLANE_API_KEY: key,
          },
        )
      ).code !== 0
    )
      throw new Error("Tunnel profile is not ready.");
  }
  const code = await platformService.action(action);
  if (code === 0) {
    // Starting or stopping a service changes its state, not the version it
    // runs. The receipt records what setup registered, not the CLI in use.
    writeInstallation({
      ...record,
      expectedState: action === "stop" ? "stopped" : "running",
    });
    const result = { start: "已启动", stop: "已停止", restart: "已重启" };
    if (standalonePretty())
      ui().log(`RDC 服务${result[action]} · ${record.profile}`, { tone: "success" });
  }
  return code;
}

async function autostart(action: "enable" | "disable" | "status"): Promise<number> {
  requireTarget();
  if (!readInstallation()) throw new Error("RDC is not set up. Run `rdc setup`.");
  if (action === "status") {
    const state = await platformService.autostartState();
    if (standalonePretty()) ui().fields([{ label: "自启动", value: state }]);
    else writeOutput(`Start with user manager: ${state}\n`);
    return 0;
  }
  const code = await setAutostart(action === "enable");
  if (code === 0) {
    const message = `Autostart ${action === "enable" ? "enabled" : "disabled"}. The current service state is unchanged.\n`;
    if (standalonePretty())
      ui().log(`自启动已${action === "enable" ? "开启" : "关闭"}（当前服务状态不变）`, {
        tone: "success",
      });
    else writeOutput(message);
  }
  return code;
}

async function uninstall(args: string[] = []): Promise<number> {
  requireTarget();
  if (!readInstallation()) throw new Error("RDC is not set up.");
  if (
    !(await confirm(
      "Remove the RDC service and RDC-owned data? Reused or unowned Tunnel profiles and upstream configuration/history are preserved.",
      args,
    ))
  )
    return 0;
  const priorAutostart = await autostartState();
  if (priorAutostart === "unknown")
    throw new Error(
      "Could not determine the current autostart state; no service data was removed.",
    );
  const priorState = await platformService.currentRuntimeState();
  if (priorState === "unknown")
    throw new Error("Could not determine the current service state; no service data was removed.");
  const savedService = existsSync(servicePath) ? readFileSync(servicePath) : null;
  let stopped = false;
  let disabled = false;
  let unitRemoved = false;
  try {
    if (priorState !== "absent") {
      const code = await platformService.action("stop", 15_000);
      if (code !== 0) throw new Error("Could not stop RDC; no service data was removed.");
      stopped = true;
    }
    if ((await platformService.setAutostart(false, 15_000)) !== 0)
      throw new Error("Could not disable RDC autostart; no service data was removed.");
    disabled = true;
    rmSync(servicePath, { force: true });
    unitRemoved = true;
    if ((await platformService.reload(15_000)) !== 0)
      throw new Error("Could not reload the user service manager; no service data was removed.");
    rmSync(dataRoot(), { recursive: true, force: true });
  } catch (error) {
    const { restored, errors } = await compensate([
      {
        label: "the previous unit definition",
        run: async () => {
          if (!unitRemoved) return false;
          if (savedService) {
            const temporary = `${servicePath}.${process.pid}.rollback.tmp`;
            writeFileSync(temporary, savedService, { flag: "wx", mode: 0o600 });
            renameSync(temporary, servicePath);
          } else rmSync(servicePath, { force: true });
          if ((await platformService.reload(5000)) !== 0)
            throw new Error("Could not restore the systemd manager state.");
          return true;
        },
      },
      {
        label: "the previous autostart state",
        run: async () => {
          if (!disabled) return false;
          if ((await platformService.setAutostart(priorAutostart === "enabled", 5000)) !== 0)
            throw new Error("Could not restore the previous autostart state.");
          return true;
        },
      },
      {
        label: "the previous running service state",
        run: async () => {
          if (!stopped) return false;
          if ((await platformService.action("start", 5000)) !== 0)
            throw new Error("Could not restore the previous running service state.");
          return true;
        },
      },
    ]);
    if (errors.length > 0)
      throw new AggregateError(
        [error, ...errors],
        `Uninstall failed and its rollback was incomplete; restored ${restored.join(", ") || "nothing"}. Inspect the RDC service state before retrying.`,
      );
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      restored.length > 0
        ? `${message} Restored ${restored.join(", ")}.`
        : `${message} No service data was changed.`,
    );
  }
  if (standalonePretty())
    ui().log("RDC service and RDC-owned data removed. 已保留用户的 Tunnel 配置和上游数据。", {
      tone: "success",
    });
  else
    writeOutput(
      "RDC service and RDC-owned data removed. Tunnel profiles and upstream state were preserved.\n",
    );
  return 0;
}

async function logout(args: string[] = []): Promise<number> {
  if (!readAuth(authPath)) {
    if (standalonePretty()) ui().log("没有已保存的运行时密钥", { tone: "muted" });
    else writeOutput("No Tunnel runtime API key is saved.\n");
    return 0;
  }
  if (!(await confirm("Stop RDC and remove the saved runtime API key?", args))) return 0;
  const installed = readInstallation();
  const priorAutostart = installed ? await autostartState() : "disabled";
  const priorState = installed ? await platformService.currentRuntimeState() : "absent";
  if (installed && (priorState === "unknown" || priorAutostart === "unknown"))
    throw new Error(
      "Could not determine the current service state; the runtime API key was preserved.",
    );
  let stopped = false;
  let disabled = false;
  try {
    if (installed) {
      if (priorState !== "absent") {
        const code = await platformService.action("stop", 15_000);
        if (code !== 0) throw new Error("Could not stop RDC; the runtime API key was preserved.");
        stopped = true;
      }
      if ((await platformService.setAutostart(false, 15_000)) !== 0)
        throw new Error("Could not disable RDC autostart; the runtime API key was preserved.");
      disabled = true;
    }
    removeAuth(authPath);
  } catch (error) {
    const { restored, errors } = await compensate([
      {
        label: "the previous autostart state",
        run: async () => {
          if (!disabled) return false;
          if ((await platformService.setAutostart(priorAutostart === "enabled", 5000)) !== 0)
            throw new Error("Could not restore the previous autostart state.");
          return true;
        },
      },
      {
        label: "the previous running service state",
        run: async () => {
          if (!stopped) return false;
          if ((await platformService.action("start", 5000)) !== 0)
            throw new Error("Could not restore the previous running service state.");
          return true;
        },
      },
    ]);
    const key = existsSync(authPath)
      ? "The runtime API key was preserved."
      : "The runtime API key could not be removed.";
    if (errors.length > 0)
      throw new AggregateError(
        [error, ...errors],
        `Logout failed and its rollback was incomplete; restored ${restored.join(", ") || "nothing"}. ${key}`,
      );
    throw error;
  }
  if (standalonePretty())
    ui().log("已移除运行时密钥，保留 Tunnel 配置和上游数据", { tone: "success" });
  else writeOutput("Runtime API key removed. Tunnel profile and upstream state were preserved.\n");
  return 0;
}

async function help(): Promise<number> {
  const workspace = hostOwnsTerminalInput();
  if (standalonePretty() || (workspace && ui().mode === "pretty")) {
    if (!workspace) {
      ui().intro(`RDC ${version}`, "Desktop Commander over Secure MCP Tunnel");
      ui().log("用法  rdc <command> [options]   ·   rdc <command> --help 查看选项");
    }
    for (const [title, names] of [
      ["状态与诊断", ["status", "log", "doctor", "help"]],
      ["服务管理", ["setup", "start", "stop", "restart", "upgrade", "rollback", "uninstall"]],
      ["身份与自启动", commands.filter(({ name }) => name.includes(" ")).map(({ name }) => name)],
    ] as const) {
      const entries = names.map((name) => ({
        label: name,
        value: resolveCommand(name)!.description,
      }));
      if (workspace) {
        writeOutput(`${paint(symbols.action, "accent")}  ${title}\n`);
        for (const { label, value } of entries)
          writeOutput(`   ${paint(`/${label}`.padEnd(20), "accent")} ${value}\n`);
      } else {
        ui().section(title);
        ui().fields(entries);
      }
    }
    if (workspace) {
      writeOutput("   /exit                Leave the interactive workspace\n");
      return 0;
    }
    ui().section("全局选项");
    ui().fields([
      { label: "-V, --version", value: "显示当前 CLI 版本" },
      { label: "-v, --verbose", value: "在 stderr 输出诊断信息" },
      { label: "--demo", value: "离线预览交互" },
      { label: "-h, --help", value: "显示帮助" },
    ]);
    ui().outro("直接运行 rdc 进入工作区，输入 / 选择命令", "muted");
    return 0;
  }
  writeOutput(
    `RDC ${version} — Desktop Commander over Secure MCP Tunnel\n\n${commands.map(({ name, description }) => `/${name.padEnd(18)} ${description}`).join("\n")}\n/exit               Leave the interactive workspace\n`,
  );
  return 0;
}

const commands: CommandDefinition[] = [
  { name: "help", description: "Show command help", run: help },
  { name: "status", description: "Show service and readiness", run: status },
  { name: "doctor", description: "Check local dependencies", run: doctor },
  { name: "setup", description: "Configure the local RDC service", run: setup },
  {
    name: "upgrade",
    description: "Upgrade the RDC service to this CLI version",
    run: async () => (await import("./upgrade.js")).upgrade(),
  },
  {
    name: "rollback",
    description: "Restore the previous verified RDC service",
    run: async () => (await import("./upgrade.js")).rollback(),
  },
  { name: "start", description: "Start the local service", run: () => serviceAction("start") },
  { name: "stop", description: "Stop the local service", run: () => serviceAction("stop") },
  {
    name: "restart",
    description: "Restart the local service",
    run: () => serviceAction("restart"),
  },
  {
    name: "log",
    description: "Follow RDC service logs",
    run: async (args = []) => {
      requireTarget();
      const requestedText = args.find((value) => value !== "--no-follow") ?? "100";
      if (!/^\d+$/.test(requestedText))
        throw new Error("Log line count must be an integer from 0 to 10000.");
      const requested = Number(requestedText);
      if (!Number.isInteger(requested) || requested < 0 || requested > 10000)
        throw new Error("Log line count must be an integer from 0 to 10000.");
      const follow = !args.includes("--no-follow");
      const pretty = standalonePretty() || (hostOwnsTerminalInput() && ui().mode === "pretty");
      if (!pretty)
        return platformService.log(
          requested,
          follow,
          currentSignal(),
          outputContext.getStore(),
          undefined,
        );
      const hint = follow ? "实时跟随 · Ctrl+C 停止" : "单次查看";
      writeOutput(
        `${paint(symbols.action, "accent")}  RDC 服务日志  ${paint(`最近 ${requested} 条 · ${hint} · -v 显示原始条目`, "muted")}\n`,
      );
      await ui().flushLog();
      const view = journalView({ verbose: ui().verbose, follow });
      // The workspace owns stdin and cancels commands itself. A standalone
      // terminal has no such owner: its end signal is how a closed window is
      // detected, so pause the idle stream again on the way out.
      let endFollow: (() => void) | undefined;
      let followSignal = currentSignal();
      if (follow && process.stdin.isTTY && !hostOwnsTerminalInput()) {
        const controller = new AbortController();
        const original = followSignal;
        const forward = () => controller.abort();
        original?.addEventListener("abort", forward, { once: true });
        followSignal = controller.signal;
        const end = () => controller.abort();
        process.stdin.once("end", end);
        process.stdin.once("close", end);
        endFollow = () => {
          process.stdin.off("end", end);
          process.stdin.off("close", end);
          original?.removeEventListener("abort", forward);
          process.stdin.pause();
        };
        process.stdin.resume();
      }
      try {
        return await platformService.log(
          requested,
          follow,
          followSignal,
          outputContext.getStore(),
          view,
        );
      } finally {
        endFollow?.();
        writeOutput(view.finish());
        await ui().flushLog();
      }
    },
  },
  { name: "uninstall", description: "Remove RDC-owned service and data", run: uninstall },
  { name: "auth login", description: "Save the Tunnel runtime key", run: login },
  {
    name: "auth status",
    description: "Show key configuration state",
    run: async () => {
      const configured = readAuth(authPath) !== null;
      if (standalonePretty()) {
        ui().intro("Tunnel runtime key", configured ? "configured" : "not configured");
        ui().fields([
          {
            label: "运行时密钥",
            value: configured ? "已配置" : "未配置",
            tone: configured ? "success" : "warning",
          },
        ]);
        if (!configured)
          ui().log("运行 auth login 保存密钥，或在环境变量提供 RDC_API_KEY", { tone: "muted" });
        ui().outro(
          configured ? "已保存密钥，尚未验证有效性" : "尚未配置凭据",
          configured ? "muted" : "warning",
        );
        return 0;
      }
      writeOutput(`Tunnel runtime API key: ${configured ? "configured" : "not configured"}\n`);
      return 0;
    },
  },
  { name: "auth logout", description: "Stop service and remove runtime key", run: logout },
  {
    name: "autostart enable",
    description: "Enable service autostart",
    run: () => autostart("enable"),
  },
  {
    name: "autostart disable",
    description: "Disable service autostart",
    run: () => autostart("disable"),
  },
  { name: "autostart status", description: "Show autostart state", run: () => autostart("status") },
];

export function commandRegistry(): readonly CommandDefinition[] {
  return commands;
}

function resolveCommand(input: string): CommandDefinition | undefined {
  const normalized = input.trim().replace(/^\//, "").replaceAll(/\s+/g, " ");
  return commands.find((entry) => entry.name === normalized);
}

export async function runCommand(
  input: string,
  args: string[] = [],
  options: RunOptions = {},
): Promise<number> {
  const command = resolveCommand(input);
  if (!command) throw new Error(`Unknown command: ${input}. Run /help to list commands.`);
  ui().verboseEvent("command", { name: command.name });
  return signalContext.run(options.signal, () =>
    outputContext.run(options.onOutput, () =>
      terminalContext.run(options.ownsTerminalInput === true, () =>
        nonInteractiveContext.run(options.ownsTerminalInput !== true, () => command.run(args)),
      ),
    ),
  );
}
