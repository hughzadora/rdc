import { Command } from "commander";
import { commandRegistry, runCommand } from "../application/commands.js";
import manifest from "../../package.json" with { type: "json" };

const { version } = manifest;

export async function runCli(args: string[]): Promise<number> {
  const program = new Command();
  program
    .name("rdc")
    .description("Desktop Commander over OpenAI Secure MCP Tunnel")
    .version(version);
  for (const definition of commandRegistry()) {
    const parts = definition.name.split(" ");
    if (parts.length === 1) {
      const command = program.command(parts[0]!).description(definition.description);
      if (parts[0] === "status") command.option("--json");
      if (parts[0] === "log") {
        command
          .option("-n, --lines <count>", "Recent service log entries to show", "100")
          .option("--no-follow", "Print the recent service logs once");
        command.action(async (options: { lines: string; follow: boolean }) => {
          const controller = new AbortController();
          const abort = (): void => controller.abort();
          process.once("SIGINT", abort);
          process.once("SIGTERM", abort);
          try {
            process.exitCode = await runCommand(
              "log",
              [options.lines, ...(options.follow ? [] : ["--no-follow"])],
              { signal: controller.signal },
            );
          } finally {
            process.off("SIGINT", abort);
            process.off("SIGTERM", abort);
          }
        });
        continue;
      }
      command.action(async (options: { json?: boolean } = {}) => {
        process.exitCode = await definition.run(options.json ? ["--json"] : []);
      });
      continue;
    }
    const group = parts[0]!;
    const sub = parts[1]!;
    const parent =
      program.commands.find((entry) => entry.name() === group) ?? program.command(group);
    if (parent.name() === group && !parent.description())
      parent.description(`${group[0]!.toUpperCase()}${group.slice(1)} commands`);
    const leaf = parent.command(sub).description(definition.description);
    if (definition.name === "auth login")
      leaf
        .argument("[api-key]")
        .option("--env <name>", "Read the key from a named environment variable");
    leaf.action(async (...actionArgs: unknown[]) => {
      if (definition.name === "auth login") {
        const key = actionArgs[0] as string | undefined;
        const options = actionArgs[1] as { env?: string } | undefined;
        if (options?.env) {
          const value = process.env[options.env];
          if (!value) throw new Error(`Environment variable ${options.env} is not set.`);
          process.exitCode = await definition.run([value]);
          return;
        }
        process.exitCode = await definition.run(key ? [key] : []);
        return;
      }
      process.exitCode = await definition.run();
    });
  }
  await program.parseAsync(args, { from: "user" });
  return typeof process.exitCode === "number" ? process.exitCode : 0;
}
