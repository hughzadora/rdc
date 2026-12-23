import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

function absoluteHome(variable: string, fallback: string): string {
  const configured = process.env[variable];
  // XDG Base Directory: relative values are invalid and ignored.
  return configured && isAbsolute(configured) ? configured : fallback;
}

export const configHome = (): string => absoluteHome("XDG_CONFIG_HOME", join(homedir(), ".config"));
function stateHome(): string {
  return absoluteHome("XDG_STATE_HOME", join(homedir(), ".local", "state"));
}
export const dataHome = (): string =>
  absoluteHome("XDG_DATA_HOME", join(homedir(), ".local", "share"));
export const runtimeHome = (): string | null => {
  const configured = process.env.XDG_RUNTIME_DIR;
  return configured && isAbsolute(configured) ? configured : null;
};

/**
 * RDC's durable state directory. RDC_HOME is an internal staging override used
 * by upgrade verification; it is never a user-facing installation location.
 */
export const stateRoot = (): string => {
  const override = process.env.RDC_HOME;
  if (override) {
    if (!isAbsolute(override)) throw new Error("RDC_HOME must be an absolute path.");
    return override;
  }
  return join(stateHome(), "rdc");
};
