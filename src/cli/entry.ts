import { Command, CommanderError, InvalidArgumentError } from "commander";
import {
  commandRegistry,
  runCommand,
  type CommandOptions,
  type RunOptions,
} from "../application/commands.js";
import { version } from "../../app-metadata.js";

export async function runCli(args: string[], options: RunOptions = {}): Promise<number> {
  const program = new Command()
    .name("rdc")
    .description("Desktop Commander over OpenAI Secure MCP Tunnel")
    .version(version)
    .option("-v, --verbose", "Write diagnostic events to stderr")
    .option("--no-color", "Disable color output")
    .exitOverride();
  const writeOut = options.onOutput ?? ((text: string) => process.stdout.write(text));
  const writeErr = options.onOutput ?? ((text: string) => process.stderr.write(text));
  program.configureOutput({ writeOut, writeErr });
  let code = 0;
  const parents = new Map<string, Command>();
  for (const definition of commandRegistry()) {
    const words = definition.name.split(" ");
    let parent = program;
    if (words.length === 2) {
      const group = words[0]!;
      parent = parents.get(group) ?? program.command(group).description(`${group} operations`);
      parents.set(group, parent);
    }
    const command = parent
      .command(words.at(-1)!)
      .description(definition.description)
      .allowExcessArguments(false);
    switch (definition.name) {
      case "setup":
        command
          .option("--yes")
          .option("--profile <name>")
          .option("--tunnel-id <id>")
          .option("--no-autostart")
          .option("--autostart");
        break;
      case "status":
      case "doctor":
        command.option("--json");
        break;
      case "logs":
        command
          .option("-n, --lines <count>", "Number of activity events", (value) => {
            if (!/^\d+$/.test(value))
              throw new InvalidArgumentError("must be an integer from 0 to 10000");
            const lines = Number(value);
            if (!Number.isSafeInteger(lines) || lines > 10000)
              throw new InvalidArgumentError("must be an integer from 0 to 10000");
            return lines;
          })
          .option("-f, --follow", "Stream tool activity and service events")
          .option("--since <time>", "Filter events since an ISO timestamp", (value) => {
            if (!Number.isFinite(Date.parse(value)))
              throw new InvalidArgumentError("must be a valid date or ISO timestamp");
            return value;
          })
          .option("--level <level>", "Filter by error, success, or info", (value) => {
            if (!["error", "success", "info"].includes(value))
              throw new InvalidArgumentError("must be error, success, or info");
            return value;
          })
          .option("--source <source>", "Filter by event source", (value) => {
            if (!["mcp", "tunnel", "systemd", "rdc"].includes(value))
              throw new InvalidArgumentError("must be mcp, tunnel, systemd, or rdc");
            return value;
          })
          .option("--tool <name>", "Filter by MCP tool name")
          .option("--call-id <id>", "Filter by local activity call ID")
          .option("--json", "Write NDJSON")
          .option("--details", "Include full call IDs and generation sequence");
        break;
      case "auth login":
      case "auth logout":
      case "uninstall":
        command.option("--yes");
        break;
      default:
        break;
    }
    command.action(async () => {
      const parsed = command.optsWithGlobals<CommandOptions & { color?: boolean }>();
      if (parsed.color === false) process.env.NO_COLOR = "1";
      const commandOptions = Object.fromEntries(
        Object.entries(parsed).filter(([key]) => !["verbose", "color"].includes(key)),
      ) as CommandOptions;
      await options.beforeCommand?.(parsed);
      code = await runCommand(definition.name, commandOptions, options);
    });
  }
  if (args.length === 0) {
    program.outputHelp();
    return 0;
  }
  try {
    await program.parseAsync(args, { from: "user" });
    return code;
  } catch (error) {
    if (error instanceof CommanderError)
      return error.code === "commander.helpDisplayed" || error.code === "commander.version" ? 0 : 2;
    throw error;
  }
}
