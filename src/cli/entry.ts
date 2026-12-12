import { Command, CommanderError } from "commander";
import { commandRegistry, runCommand, type RunOptions } from "../application/commands.js";
import manifest from "../../package.json" with { type: "json" };

const { version } = manifest;

export async function runCli(args: string[], options: RunOptions = {}): Promise<number> {
  const program = new Command();
  program
    .name("rdc")
    .description("Desktop Commander over OpenAI Secure MCP Tunnel")
    .version(version);
  if (options.onOutput) {
    program
      .exitOverride()
      .configureOutput({ writeOut: options.onOutput, writeErr: options.onOutput });
  }
  let code = 0;
  for (const definition of commandRegistry()) {
    const [group, sub] = definition.name.split(" ") as [string, string?];
    let parent = program;
    if (sub) {
      parent = program.commands.find((entry) => entry.name() === group) ?? program.command(group);
      if (!parent.description())
        parent.description(`${group[0]!.toUpperCase()}${group.slice(1)} commands`);
    }
    const command = parent
      .command(sub ?? group)
      .description(definition.description)
      .allowExcessArguments(false);
    const run = (commandArgs: string[] = []) => runCommand(definition.name, commandArgs, options);
    switch (definition.name) {
      case "status":
        command.option("--json").action(async ({ json }: { json?: boolean }) => {
          code = await run(json ? ["--json"] : []);
        });
        break;
      case "log":
        command
          .option("-n, --lines <count>", "Recent service log entries to show")
          .option("--no-follow", "Print the recent service logs once")
          .action(async ({ lines, follow }: { lines?: string; follow: boolean }) => {
            const logArgs = [
              ...(lines === undefined ? [] : [lines]),
              ...(follow ? [] : ["--no-follow"]),
            ];
            if (options.signal) {
              code = await run(logArgs);
              return;
            }
            const controller = new AbortController();
            const abort = (): void => controller.abort();
            process.once("SIGINT", abort);
            process.once("SIGTERM", abort);
            try {
              code = await runCommand("log", logArgs, { ...options, signal: controller.signal });
            } finally {
              process.off("SIGINT", abort);
              process.off("SIGTERM", abort);
            }
          });
        break;
      case "auth login":
        command.option("--env <name>", "Read the key from a named environment variable");
        if (!options.onOutput) command.argument("[api-key]");
        command.action(async (...actionArgs: unknown[]) => {
          const [key, flags] = options.onOutput ? [undefined, actionArgs[0]] : actionArgs;
          const { env } = flags as { env?: string };
          const value = env ? process.env[env] : (key as string | undefined);
          if (env && !value) throw new Error(`Environment variable ${env} is not set.`);
          code = await run(value === undefined ? [] : [value]);
        });
        break;
      default:
        command.action(async () => {
          code = await run();
        });
    }
  }
  try {
    await program.parseAsync(args, { from: "user" });
    return code;
  } catch (error) {
    if (error instanceof CommanderError && options.onOutput) return error.exitCode;
    throw error;
  }
}
