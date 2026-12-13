import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve as resolvePath } from "node:path";
import { managedTunnelClientPath } from "./installer.js";

export type TunnelClientSource = "configured" | "recorded" | "managed" | "path";

export type TunnelClient = {
  source: TunnelClientSource;
  path: string;
};

export type TunnelClientResolution =
  | { status: "resolved"; source: TunnelClientSource; path: string }
  | { status: "missing" }
  | { status: "invalid"; reason: string };

export type TunnelClientOptions = {
  env?: NodeJS.ProcessEnv;
  /** The executable persisted by a previous setup, if any. */
  recorded?: string | null;
  dataHome?: string;
};

/**
 * Resolve an executable to its real absolute path. Symlinks are followed
 * because a user-installed client is commonly a link into a versioned
 * directory; the caller records the resolved target, not the link.
 */
function executablePath(path: string): string | null {
  try {
    if (!statSync(path).isFile()) return null;
    accessSync(path, constants.X_OK);
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** Find an executable named `tunnel-client` on PATH. */
function pathTunnelClient(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.PATH;
  if (!raw) return null;
  for (const directory of raw.split(delimiter)) {
    if (!directory) continue;
    const found = executablePath(join(directory, "tunnel-client"));
    if (found) return found;
  }
  return null;
}

function configuredClient(configured: string, env: NodeJS.ProcessEnv): TunnelClientResolution {
  if (!configured.includes("/")) {
    const found = pathTunnelClient(env);
    if (!found)
      return {
        status: "invalid",
        reason: `The configured tunnel client "${configured}" was not found on PATH.`,
      };
    return { status: "resolved", source: "configured", path: found };
  }
  const candidate = isAbsolute(configured) ? configured : resolvePath(configured);
  const resolved = executablePath(candidate);
  if (!resolved)
    return {
      status: "invalid",
      reason: `The configured tunnel client is not an executable file: ${candidate}`,
    };
  return { status: "resolved", source: "configured", path: resolved };
}

/**
 * One resolution contract for every RDC entry point.
 *
 * An explicitly configured client wins, then the executable persisted by a
 * previous setup, then an RDC-managed client, and finally a client found on
 * PATH. The result is always an absolute path, so the systemd user service
 * never depends on the PATH of an interactive shell.
 */
export function resolveTunnelClient(options: TunnelClientOptions = {}): TunnelClientResolution {
  const env = options.env ?? process.env;
  const configured = env.RDC_TUNNEL_CLIENT;
  if (configured) return configuredClient(configured, env);
  if (options.recorded) {
    const resolved = executablePath(options.recorded);
    if (resolved) return { status: "resolved", source: "recorded", path: resolved };
  }
  const managed = managedTunnelClientPath(options.dataHome);
  if (managed) return { status: "resolved", source: "managed", path: managed };
  const found = pathTunnelClient(env);
  if (found) return { status: "resolved", source: "path", path: found };
  return { status: "missing" };
}
