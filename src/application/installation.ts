import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TunnelClientSource } from "../tunnel/resolve.js";

export const dataRoot = join(homedir(), ".rdc");
export const authPath = join(dataRoot, "auth.json");
export const statePath = join(dataRoot, "installation.json");
export const healthUrlPath = join(dataRoot, "health-url");

export type Installation = {
  product: "rdc";
  version: string;
  profile: string;
  expectedState: "running" | "stopped";
  ownedProfiles?: string[];
  autostart?: boolean;
  /** The exact tunnel-client executable the registered service runs. */
  tunnelClient?: { path: string; source: TunnelClientSource };
};

export function readInstallation(path: string = statePath): Installation | null {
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

export function writeInstallation(value: Installation, path: string = statePath): void {
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  renameSync(temporary, path);
}
