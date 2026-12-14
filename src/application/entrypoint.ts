import { realpathSync } from "node:fs";

/**
 * The absolute path of the CLI entry point, recorded in the service unit.
 *
 * A standalone binary runs from Bun's virtual filesystem, where the script
 * path does not exist on disk; the executable itself is the entry point.
 */
export function entrypoint(): string {
  if (import.meta.url.includes("$bunfs")) return process.execPath;
  const script = process.argv[1];
  if (!script) return "";
  try {
    return realpathSync(script);
  } catch {
    return script;
  }
}

/** How this CLI copy was installed. */
export type CliSource = "mise" | "npm" | "standalone" | "source";

/**
 * Classify an installed CLI path.
 *
 * The order matters: mise keeps the executable under its own installs tree,
 * the standalone installer uses `~/.local/share/rdc/<version>`, and a package
 * manager copy sits under `node_modules`. Anything else is a checkout build.
 *
 * mise can move its data directory with `MISE_DATA_DIR`, and it exports that
 * variable to every tool it launches, so a relocated install is recognised
 * from the variable rather than from the default location alone.
 */
export function classifyCliPath(path: string, miseDataDir = process.env.MISE_DATA_DIR): CliSource {
  if (/(?:^|\/)mise\/(?:installs|shims)\//.test(path)) return "mise";
  if (miseDataDir) {
    const base = miseDataDir.replace(/\/+$/, "");
    if (path.startsWith(`${base}/installs/`) || path.startsWith(`${base}/shims/`)) return "mise";
  }
  if (path.includes("/node_modules/")) return "npm";
  if (path.includes("/.local/share/rdc/")) return "standalone";
  return "source";
}

/** The install source of the running CLI. */
export function cliSource(): CliSource {
  return classifyCliPath(entrypoint() || process.execPath);
}

/** The upgrade command that matches the install source. */
export function upgradeHint(source: CliSource): string {
  switch (source) {
    case "mise":
      // `mise upgrade` walks mise's shared release mirror, which lags behind
      // GitHub and, for this repository, has resolved `@latest` to an older
      // release than the installed one. Naming the exact version asks for that
      // release directly and cannot install something older.
      return "mise use -g github:hughzadora/rdc@<version>";
    case "npm":
      return "bun add --global ./rdc-<version>.tgz from the release page";
    case "standalone":
      return "rerun the versioned installer from the release page";
    case "source":
      return "git pull && bun install && bun run build";
  }
}
