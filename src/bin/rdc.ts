#!/usr/bin/env bun
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { withSignals } from "../platform/process.js";
import { runCli } from "../cli/entry.js";
import { safeMessage, isTerminalGone } from "../core/ui/redact.js";
import { setUi, Ui } from "../core/ui/index.js";

let renderer: Ui | null = null;

export async function main(args: string[] = process.argv.slice(2)): Promise<number> {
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
  return withSignals((signal) =>
    runCli(args, {
      signal,
      beforeCommand: async ({ verbose, color, json }) => {
        if (color === false) process.env.NO_COLOR = "1";
        renderer = new Ui({
          verbose: verbose === true,
          ...(json === true ? { mode: "raw" as const } : {}),
        });
        setUi(renderer);
        const { migrateStateRoot } = await import("../application/migration.js");
        migrateStateRoot();
      },
    }),
  );
}

async function reportFailure(error: unknown): Promise<void> {
  const message = safeMessage(error instanceof Error ? error.message : String(error));
  if (renderer?.mode === "pretty") {
    renderer.error({
      what: message,
      fix: "Resolve the reported issue and retry; add --verbose for diagnostics.",
    });
    renderer.verboseEvent("failure", { message });
    renderer.outro("Command failed", "failure");
    await renderer.dispose();
  } else process.stderr.write(`RDC: ${message}\n`);
}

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
    if (isTerminalGone(error) || /setRawMode/i.test(String(error))) process.exitCode = 0;
    else {
      await reportFailure(error);
      process.exitCode = 1;
    }
  }
}
