import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

const AuthRecord = z.object({ version: z.literal(1), controlPlaneApiKey: z.string().min(1) });

function ensureDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
    throw new Error(`Refusing an insecure auth directory: ${path}`);
}

function inspectFile(path: string): boolean {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
      throw new Error(`Refusing an insecure auth file: ${path}`);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export function readAuth(path: string): string | null {
  try {
    const directory = dirname(path);
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
      throw new Error(`Refusing an insecure auth directory: ${directory}`);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  if (!inspectFile(path)) return null;
  let record: unknown;
  try {
    record = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`Auth file is invalid JSON: ${path}`);
  }
  const parsed = AuthRecord.safeParse(record);
  if (!parsed.success) throw new Error(`Auth file has an unsupported format: ${path}`);
  return parsed.data.controlPlaneApiKey;
}

export function writeAuth(path: string, apiKey: string): void {
  if (!apiKey.trim()) throw new Error("Tunnel runtime API key cannot be empty.");
  ensureDirectory(dirname(path));
  inspectFile(path);
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(
      temporary,
      `${JSON.stringify({ version: 1, controlPlaneApiKey: apiKey.trim() })}\n`,
      { flag: "wx", mode: 0o600 },
    );
    renameSync(temporary, path);
    chmodSync(path, 0o600);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export function removeAuth(path: string): boolean {
  const directory = dirname(path);
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
      throw new Error(`Refusing an insecure auth directory: ${directory}`);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
  if (!inspectFile(path)) return false;
  rmSync(path);
  return true;
}
