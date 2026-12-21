import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataRoot } from "./installation.js";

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

function migrationRequired(): boolean {
  if (process.env.RDC_SETUP_STAGED === "1") return false;
  if (existsSync(join(dataRoot(), "installation.json"))) return false;
  return legacySources().length > 0;
}

type CopyOutcome = "copied" | "raced" | "skipped";

/**
 * Copy a regular, non-symlink file; force the 0600 contract.
 *
 * `raced` means another process copied the file first (EEXIST); its copy is
 * just as good and the migration converges. `skipped` covers a source that is
 * not a plain file — reported, not fatal.
 */
function copyRegularFile(source: string, destination: string): CopyOutcome {
  const stat = lstatSync(source);
  if (!stat.isFile() || stat.isSymbolicLink()) return "skipped";
  try {
    copyFileSync(source, destination, constants.COPYFILE_EXCL);
    // copyFileSync copies the source mode; logs may be 0664, so force 0600.
    chmodSync(destination, 0o600);
    return "copied";
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return "raced";
    throw error;
  }
}

/**
 * Copy the live state into the new root, once per machine.
 *
 * `upgrade-backup` and staging leftovers stay in the legacy root: the backup's
 * `committed` marker names the legacy version, and a copied backup would let
 * the new binary restore a legacy receipt into the new root and then fail its
 * own health verification against the new root's health path.
 */
export function migrateStateRoot(): void {
  if (!migrationRequired()) return;
  const sources = legacySources();
  if (sources.length === 0) return;
  const root = dataRoot();
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const stat = lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
      process.stderr.write(
        `RDC migration: refusing an insecure state root ${root}; keeping the legacy root.\n`,
      );
      return;
    }
  } catch (error) {
    process.stderr.write(
      `RDC migration: could not prepare ${root} (${error instanceof Error ? error.message : String(error)}); the legacy root stays.\n`,
    );
    return;
  }
  for (const name of ["auth.json", "health-url", "installation.json"]) {
    const destination = join(root, name);
    if (existsSync(destination)) continue;
    for (const sourceRoot of sources) {
      const source = join(sourceRoot, name);
      if (!existsSync(source)) continue;
      try {
        const outcome = copyRegularFile(source, destination);
        if (outcome === "skipped")
          process.stderr.write(`RDC migration: skipped ${source} (not a regular file).\n`);
        if (outcome !== "skipped") break;
      } catch (error) {
        process.stderr.write(
          `RDC migration: could not copy ${source} (${error instanceof Error ? error.message : String(error)}); it retries on the next launch.\n`,
        );
        return;
      }
    }
  }
}
