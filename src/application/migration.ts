import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { dataRoot } from "./installation.js";

/**
 * One-time state-root migration from the legacy `~/.rdc` to `~/.mcp-cli`.
 *
 * The legacy root is never renamed or removed: the rolled-back binary that
 * `upgrade-backup` exists for only understands `~/.rdc`. The new root starts
 * as a copy; the legacy root freezes in place for that binary. Copies are
 * per-file `COPYFILE_EXCL` so a boot-time `__serve` start and an interactive
 * CLI call racing the migration converge instead of corrupting each other.
 *
 * Staged lifecycle verification (RDC_HOME, RDC_SETUP_STAGED) skips migration:
 * a stage must see exactly the paths the test wrote, never a copy of the real
 * home directory. The presence of an installation receipt in the new root is
 * the idempotency marker — a migration interrupted before a file copy retries
 * on the next launch.
 *
 * The migration never fails a command: every refusal is reported on stderr as
 * a diagnostic line and the launch continues. A failed copy retries on the
 * next launch because the receipt-based marker only lands once the copy
 * succeeded.
 */

const LEGACY_SEGMENT = ".rdc";

function legacyRoot(): string {
  const override = process.env.RDC_HOME;
  if (override && isAbsolute(override)) return join(override, "..", LEGACY_SEGMENT);
  return join(homedir(), LEGACY_SEGMENT);
}

/**
 * Staged lifecycle verification (RDC_HOME, RDC_SETUP_STAGED) skips migration:
 * a stage holds its own `.rdc` and must see exactly the paths the test wrote,
 * never a copy of the real home directory. Outside a stage the legacy root is
 * always `~/.rdc`. The presence of an installation receipt in the new root is
 * the idempotency marker — a migration interrupted before a file copy retries
 * on the next launch.
 */
function migrationRequired(): boolean {
  if (process.env.RDC_SETUP_STAGED === "1") return false;
  if (!existsSync(join(legacyRoot(), "installation.json"))) return false;
  if (existsSync(join(dataRoot(), "installation.json"))) return false;
  return true;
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
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "EEXIST"
    )
      return "raced";
    throw error;
  }
}

function copySessionLogs(sourceDirectory: string, destinationDirectory: string): number {
  const names = readdirSync(sourceDirectory);
  let copied = 0;
  for (const name of names) {
    if (!/^session-\d{8}\.log$/.test(name)) continue;
    const outcome = copyRegularFile(join(sourceDirectory, name), join(destinationDirectory, name));
    if (outcome === "copied") copied += 1;
  }
  return copied;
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
  const legacy = legacyRoot();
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
  for (const name of ["auth.json", "installation.json", "health-url"]) {
    const source = join(legacy, name);
    if (!existsSync(source)) continue;
    try {
      const outcome = copyRegularFile(source, join(root, name));
      if (outcome === "skipped")
        process.stderr.write(`RDC migration: skipped ${source} (not a regular file).\n`);
    } catch (error) {
      process.stderr.write(
        `RDC migration: could not copy ${source} (${error instanceof Error ? error.message : String(error)}); it retries on the next launch.\n`,
      );
    }
  }
  try {
    const logs = join(root, "logs");
    mkdirSync(logs, { mode: 0o700, recursive: true });
    const stat = lstatSync(logs);
    if (stat.isDirectory() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0)
      copySessionLogs(join(legacy, "logs"), logs);
    else process.stderr.write(`RDC migration: skipped the logs directory (insecure or missing).\n`);
  } catch (error) {
    process.stderr.write(
      `RDC migration: could not copy session logs (${error instanceof Error ? error.message : String(error)}).\n`,
    );
  }
}
