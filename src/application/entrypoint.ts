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
