#!/usr/bin/env bun
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { withSignals } from "../platform/process.js";
import { runCli } from "../cli/entry.js";
import { startWorkspace } from "../tui/workspace.js";
import { safeMessage } from "../core/ui/redact.js";
import { isTerminalGone } from "../core/ui/redact.js";
import { setUi, Ui } from "../core/ui/index.js";
import { version } from "../../app-metadata.js";

/** The renderer installed by `main`, available to the failure path. */
let renderer: Ui | null = null;

export async function main(args: string[] = process.argv.slice(2)): Promise<number> {
  // Before any state path is read: copy the legacy ~/.rdc into ~/.mcp-cli on
  // the first launch of a rename-aware binary. Skipped for staged runs and
  // RDC_HOME overrides; the __mcp guard keeps its own silent startup.
  if (args[0] !== "__mcp") {
    const { migrateStateRoot } = await import("../application/migration.js");
    migrateStateRoot();
  }
  if (args[0] === "__mcp") {
    const { runMcpGuard } = await import("../tunnel/guard.js");
    await runMcpGuard();
    return 0;
  }
  if (args[0] === "__serve") {
    const profile = args[1];
    if (!profile) throw new Error("The internal service requires a Tunnel profile name.");
    const { serve } = await import("../application/serve.js");
    return serve(profile);
  }
  const verbose = args.includes("--verbose") || args.includes("-v");
  const rest = args.filter((argument) => argument !== "--verbose" && argument !== "-v");
  if (rest[0] === "--demo" || rest[0] === "demo") {
    const { runDemo } = await import("../application/demo.js");
    return runDemo(verbose);
  }
  renderer = new Ui({ verbose, ...(rest.includes("--json") ? { mode: "raw" } : {}) });
  setUi(renderer);
  if (rest.length > 0) return withSignals((signal) => runCli(rest, { signal }));
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stdout.write(
      `RDC ${version} — Desktop Commander over Secure MCP Tunnel\nRun \`rdc --help\` for commands.\n`,
    );
    return 0;
  }
  return startWorkspace(runCli);
}

async function reportFailure(error: unknown): Promise<void> {
  const message = safeMessage(error instanceof Error ? error.message : String(error));
  if (renderer?.mode === "pretty") {
    renderer.error({
      what: message,
      fix: "按上面的指引处理后重试；需要完整诊断时加 --verbose",
    });
    renderer.verboseEvent("failure", { message, log: renderer.logPath });
    renderer.outro(`诊断日志 ${renderer.logPath}`, "muted");
    await renderer.dispose();
  } else process.stderr.write(`RDC: ${message}\n`);
}

/**
 * True when this module is the process entry point.
 *
 * A compiled binary runs from Bun's virtual filesystem, where `argv[1]` does
 * not exist on disk and `realpathSync` throws; the binary itself is always the
 * entry point, so a failed realpath means "yes".
 */
function isEntryPoint(): boolean {
  const script = process.argv[1];
  if (!script) return false;
  if (fileURLToPath(import.meta.url) === script) return true;
  try {
    return fileURLToPath(import.meta.url) === realpathSync(script);
  } catch {
    return script.startsWith("/$bunfs/");
  }
}

if (isEntryPoint()) {
  try {
    process.exitCode = await main();
  } catch (error: unknown) {
    // A closed terminal is how a user stops an interactive command. There is
    // nowhere left to report to, and exiting non-zero would look like a fault.
    if (isTerminalGone(error) || /setRawMode/i.test(String(error))) process.exitCode = 0;
    else {
      await reportFailure(error);
      process.exitCode = 1;
    }
  }
}
