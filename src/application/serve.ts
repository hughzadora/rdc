import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { mcpServerCommand } from "../tunnel/command.js";
import { readAuth } from "../storage/auth.js";

export async function serve(profile: string): Promise<number> {
  const key = readAuth(join(homedir(), ".rdc", "auth.json"));
  if (!key) throw new Error("Tunnel runtime API key is missing.");
  const binary = process.env.RDC_TUNNEL_CLIENT ?? "tunnel-client";
  const result = spawnSync(
    binary,
    [
      "run",
      "--profile",
      profile,
      "--mcp.command",
      mcpServerCommand(),
      "--health.listen-addr",
      "127.0.0.1:0",
      "--health.url-file",
      join(homedir(), ".rdc", "health-url"),
    ],
    { stdio: "inherit", env: { ...process.env, CONTROL_PLANE_API_KEY: key } },
  );
  if (result.error) throw result.error;
  return result.status ?? 1;
}
