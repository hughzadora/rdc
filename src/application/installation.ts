import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateRoot, runtimeHome } from "../platform/xdg.js";
import type { TunnelClientSource } from "../tunnel/resolve.js";

export const authPath = (): string => join(stateRoot(), "auth.json");
export const statePath = (): string => join(stateRoot(), "installation.json");
export function healthUrlPath(create = false): string {
  const root = runtimeHome();
  const fallback = join(stateRoot(), "health-url");
  if (!root || process.env.RDC_HOME || process.env.RDC_SETUP_STAGED === "1") return fallback;
  const dir = join(root, "rdc");
  // User managers and isolated consumers can share one runtime directory.
  // Scope ephemeral pointers to the same state identity as their receipt.
  const scope = createHash("sha256").update(stateRoot()).digest("hex").slice(0, 24);
  const path = join(dir, "health-" + scope + ".url");
  let prepared = false;
  try {
    const parent = lstatSync(root);
    if (!parent.isDirectory() || parent.uid !== process.getuid?.() || parent.mode & 0o077)
      return fallback;
    if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.uid !== parent.uid || st.mode & 0o077)
      throw new Error("Insecure RDC runtime directory.");
    prepared = true;
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.uid !== parent.uid)
      throw new Error("Unexpected RDC runtime health file.");
    return path;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return create && prepared ? path : fallback;
    throw error;
  }
}

export type Installation = {
  product: "rdc";
  /** The CLI version that registered the service. */
  version: string;
  /** The version the registered unit runs. */
  serviceVersion?: string;
  /** The executable the registered unit runs. */
  serviceExecutable?: string;
  /** The runtime the registered unit runs. */
  serviceRuntime?: string;
  profile: string;
  expectedState: "running" | "stopped";
  ownedProfiles?: string[];
  autostart?: boolean;
  /** The exact tunnel-client executable the registered service runs. */
  tunnelClient?: { path: string; source: TunnelClientSource };
};

export function readInstallation(path: string = statePath()): Installation | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (
      typeof value !== "object" ||
      value === null ||
      (value as { product?: unknown }).product !== "rdc"
    )
      throw new Error(`Unrecognized installation receipt: ${path}`);
    return value as Installation;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

export function writeInstallation(value: Installation, path: string = statePath()): void {
  mkdirSync(stateRoot(), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  renameSync(temporary, path);
}
