import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stateRoot } from "../platform/xdg.js";
import { healthUrlPath, readInstallation } from "./installation.js";

// A pre-XDG service keeps rotating its own health file after migration.
// Never copy a previous generation's URL back over live XDG state.
export function activeHealthPath(pid?: string): string {
  const current = healthUrlPath();
  const record = readInstallation();
  if (!record?.tunnelClient || process.env.RDC_HOME || process.env.RDC_SETUP_STAGED === "1")
    return current;
  const legacy = [stateRoot(), join(homedir(), ".mcp-cli"), join(homedir(), ".rdc")];
  try {
    const main =
      pid ??
      Bun.spawnSync(
        ["systemctl", "--user", "show", "remote-commander.service", "-p", "MainPID", "--value"],
        { timeout: 1000 },
      )
        .stdout.toString()
        .trim();
    if (!main || !/^[1-9]\d*$/.test(main)) return current;
    const tasks = "/proc/" + main + "/task";
    for (const task of readdirSync(tasks)) {
      const children = readFileSync(join(tasks, task, "children"), "utf8")
        .trim()
        .split(/\s+/);
      for (const child of children) {
        if (!child) continue;
        const proc = "/proc/" + child;
        if (realpathSync(proc + "/exe") !== realpathSync(record.tunnelClient.path)) continue;
        const args = readFileSync(proc + "/cmdline", "utf8").split("\0");
        if (
          !args.includes("--health.url-file") ||
          !args.includes("--profile") ||
          args[args.indexOf("--profile") + 1] !== record.profile
        )
          continue;
        const target = args[args.indexOf("--health.url-file") + 1];
        for (const root of legacy) {
          if (
            target === join(root, "health-url") &&
            lstatSync(root).isDirectory() &&
            lstatSync(target).isFile()
          )
            return target;
        }
      }
    }
  } catch {
    return current;
  }
  return current;
}
