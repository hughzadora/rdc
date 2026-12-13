import { spawnSync } from "node:child_process";
import { mcpServerCommand } from "../tunnel/command.js";
import { resolveTunnelClient } from "../tunnel/resolve.js";
import { readAuth } from "../storage/auth.js";
import { authPath, healthUrlPath, readInstallation } from "./installation.js";

export async function serve(profile: string): Promise<number> {
  const key = readAuth(authPath);
  if (!key) throw new Error("Tunnel runtime API key is missing.");
  const resolution = resolveTunnelClient({
    recorded: readInstallation()?.tunnelClient?.path ?? null,
  });
  if (resolution.status === "invalid") throw new Error(resolution.reason);
  if (resolution.status === "missing") throw new Error("Official tunnel-client is unavailable.");
  const result = spawnSync(
    resolution.path,
    [
      "run",
      "--profile",
      profile,
      "--mcp.command",
      mcpServerCommand(),
      "--health.listen-addr",
      "127.0.0.1:0",
      "--health.url-file",
      healthUrlPath,
    ],
    { stdio: "inherit", env: { ...process.env, CONTROL_PLANE_API_KEY: key } },
  );
  if (result.error) throw result.error;
  return result.status ?? 1;
}
