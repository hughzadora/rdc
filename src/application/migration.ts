import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stateRoot } from "../platform/xdg.js";

/**
 * Copy RDC-owned state from the former ~/.mcp-cli and ~/.rdc roots into the
 * XDG state directory. Sources remain intact for rollback; exclusive per-file
 * copies preserve any destination state and make concurrent starts converge.
 */
function legacyRoots(): string[] {
  const home = process.env.HOME || homedir();
  return [join(home, ".mcp-cli"), join(home, ".rdc")];
}

function legacySources(): string[] {
  const roots = legacyRoots();
  return roots
    .filter((candidate) => {
      try {
        const receipt = lstatSync(join(candidate, "installation.json"));
        return receipt.isFile() && !receipt.isSymbolicLink();
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
        throw error;
      }
    })
    .sort((left, right) => {
      const leftTime = lstatSync(join(left, "installation.json")).mtimeMs;
      const rightTime = lstatSync(join(right, "installation.json")).mtimeMs;
      // The most recently written receipt identifies the active legacy root;
      // equal timestamps retain the established ~/.mcp-cli precedence.
      return rightTime - leftTime || roots.indexOf(left) - roots.indexOf(right);
    });
}

/**
 * Read-only commands use this to report that a legacy root exists without
 * creating directories, copying files, or changing either source or target.
 */
export function migrationNeeded(): boolean {
  if (process.env.RDC_SETUP_STAGED === "1") return false;
  if (existsSync(join(stateRoot(), "installation.json"))) return false;
  return legacySources().length > 0;
}

/**
 * Copy the live state into the new root once, on an explicit lifecycle action
 * such as setup or upgrade. The operation is idempotent, never overwrites a
 * destination, refuses symlinked destinations, and throws when it cannot
 * safely prepare or copy into the state root so the caller fails closed.
 */
export function migrateStateRoot(): void {
  if (!migrationNeeded()) return;
  const sources = legacySources();
  if (sources.length === 0) return;
  const root = stateRoot();
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw new Error(
      `RDC migration: could not prepare ${root} (${error instanceof Error ? error.message : String(error)}); the legacy root stays intact.`,
    );
  }
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
    throw new Error(
      `RDC migration: refusing insecure state root ${root}; the legacy root stays intact.`,
    );
  for (const name of ["auth.json", "health-url", "installation.json"]) {
    const destination = join(root, name);
    try {
      const existing = lstatSync(destination);
      if (!existing.isFile() || existing.isSymbolicLink())
        throw new Error(
          `RDC migration: refusing unsafe destination ${destination}; the legacy root stays intact.`,
        );
      continue;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    for (const sourceRoot of sources) {
      const source = join(sourceRoot, name);
      try {
        const sourceStat = lstatSync(source);
        if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) continue;
        copyFileSync(source, destination, constants.COPYFILE_EXCL);
        // copyFileSync copies the source mode; logs may be 0664, so force 0600.
        chmodSync(destination, 0o600);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EEXIST") break;
        if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
        throw new Error(
          `RDC migration: could not copy ${source} (${error instanceof Error ? error.message : String(error)}); the legacy root stays intact.`,
        );
      }
      break;
    }
  }
}
