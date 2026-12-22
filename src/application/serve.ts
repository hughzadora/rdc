import { supervise, withSignals } from "../platform/process.js";
import { mcpServerCommand } from "../tunnel/command.js";
import { resolveTunnelClient } from "../tunnel/resolve.js";
import { readAuth } from "../storage/auth.js";
import { authPath, healthUrlPath, readInstallation } from "./installation.js";

export async function serve(profile: string): Promise<number> {
  const key = readAuth(authPath());
  if (!key) throw new Error("Tunnel runtime API key is missing.");
  const resolution = resolveTunnelClient({
    recorded: readInstallation()?.tunnelClient?.path ?? null,
  });
  if (resolution.status === "invalid") throw new Error(resolution.reason);
  if (resolution.status === "missing") throw new Error("Official tunnel-client is unavailable.");
  return withSignals(async (signal) => {
    const child = Bun.spawn(
      [
        resolution.path,
        "run",
        "--profile",
        profile,
        "--mcp.command",
        mcpServerCommand(),
        "--control-plane.initial-poll-timeout",
        "5s",
        "--health.listen-addr",
        "127.0.0.1:0",
        "--health.url-file",
        healthUrlPath(true),
      ],
      {
        detached: true,
        stdio: ["ignore", "inherit", "inherit"],
        env: { ...process.env, CONTROL_PLANE_API_KEY: key },
      },
    );
    const code = await supervise(child, signal).finish();
    return signal.aborted ? 0 : code;
  });
}
