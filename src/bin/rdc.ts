#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCommand } from "../application/commands.js";
import { runCli } from "../cli/entry.js";
import { startWorkspace } from "../tui/workspace.js";
import manifest from "../../package.json" with { type: "json" };

const { version } = manifest;

export async function main(args: string[] = process.argv.slice(2)): Promise<number> {
  if (args[0] === "__serve") {
    const profile = args[1];
    if (!profile) throw new Error("The internal service requires a Tunnel profile name.");
    const { serve } = await import("../application/serve.js");
    return serve(profile);
  }
  if (args.length > 0) return runCli(args);
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stdout.write(
      `RDC ${version} — Desktop Commander over Secure MCP Tunnel\nRun \`rdc --help\` for commands.\n`,
    );
    return 0;
  }
  return startWorkspace(runCommand);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    process.exitCode = await main();
  } catch (error: unknown) {
    process.stderr.write(`RDC: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
