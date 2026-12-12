import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { spawnSync } from "node:child_process";

const latestRelease = "https://github.com/openai/tunnel-client/releases/latest";
const maxArchiveBytes = 128 * 1024 * 1024;

function managedTunnelRoot(dataHome = defaultDataHome()): string {
  return join(dataHome, "rdc", "tunnel-client");
}
function defaultDataHome(): string {
  return isAbsolute(process.env.XDG_DATA_HOME ?? "")
    ? process.env.XDG_DATA_HOME!
    : join(homedir(), ".local", "share");
}
export function managedTunnelClientPath(dataHome = defaultDataHome()): string | null {
  const root = managedTunnelRoot(dataHome);
  try {
    const versionPath = join(root, "current-version");
    const stat = lstatSync(versionPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const version = readFileSync(versionPath, "utf8").trim();
    if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
    const binary = join(root, "versions", version, "tunnel-client");
    const binaryStat = lstatSync(binary);
    return binaryStat.isFile() && !binaryStat.isSymbolicLink() ? binary : null;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}
function linuxReleaseVersion(url: string): string {
  const match = url.match(
    /^https:\/\/github\.com\/openai\/tunnel-client\/releases\/tag\/v(\d+\.\d+\.\d+)$/,
  );
  if (!match) throw new Error("OpenAI Tunnel returned an unsupported release tag.");
  return match[1]!;
}
export function tunnelAssetChecksum(contents: string, name: string): string {
  const matches = contents
    .split(/\r?\n/)
    .map((line) => line.match(/^([a-f0-9]{64}) [ *](.+)$/))
    .filter((match) => match?.[2] === name);
  if (matches.length !== 1)
    throw new Error(`OpenAI Tunnel checksum manifest must contain one entry for ${name}.`);
  return matches[0]![1]!;
}
function extractArchive(archive: string, destination: string, version: string): void {
  let tool: string | undefined;
  let args: string[] = [];
  let listing: string[] = [];
  for (const candidate of ["bsdtar", "unzip"]) {
    const result =
      candidate === "bsdtar"
        ? spawnSync(candidate, ["-tf", archive], { encoding: "utf8" })
        : spawnSync(candidate, ["-Z1", archive], { encoding: "utf8" });
    if (result.error && "code" in result.error && result.error.code === "ENOENT") continue;
    if (result.error)
      throw new Error(`Could not inspect the OpenAI Tunnel archive: ${result.error.message}`);
    if (result.status === 0) {
      tool = candidate;
      args = candidate === "bsdtar" ? ["-xOf", archive] : ["-p", archive];
      listing = result.stdout.trim().split(/\r?\n/);
      break;
    }
    throw new Error("Could not inspect the OpenAI Tunnel Linux archive.");
  }
  if (!tool) throw new Error("Linux tunnel-client installation requires bsdtar or unzip.");
  const stem = `tunnel-client-v${version}-linux-amd64`;
  const allowed = new Set([
    "tunnel-client",
    "cloudflared",
    "cloudflared-manifest.json",
    "LICENSE",
    "NOTICE",
    `${stem}-licenses.txt`,
    `${stem}.spdx.json`,
  ]);
  if (
    listing.length !== allowed.size ||
    listing.some((name) => !allowed.has(name)) ||
    new Set(listing).size !== listing.length
  )
    throw new Error("OpenAI Tunnel Linux archive has an unexpected file layout.");
  for (const name of listing) {
    const fd = openSync(
      join(destination, name),
      "wx",
      ["tunnel-client", "cloudflared"].includes(name) ? 0o700 : 0o600,
    );
    let result;
    try {
      result = spawnSync(tool, [...args, name], { stdio: ["ignore", fd, "pipe"] });
    } finally {
      closeSync(fd);
    }
    if (result.error || result.status !== 0)
      throw new Error(`Could not extract ${name} from the OpenAI Tunnel archive.`);
  }
}
async function responseFor(fetchImpl: typeof fetch, url: string): Promise<Response> {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(5 * 60 * 1000) });
  if (!response.ok) throw new Error(`OpenAI Tunnel download failed (${response.status}).`);
  return response;
}
function selectInstalledVersion(root: string, version: string): void {
  const pointer = join(root, `.current-version-${process.pid}`);
  writeFileSync(pointer, `${version}\n`, { mode: 0o600 });
  renameSync(pointer, join(root, "current-version"));
}
export async function installLinuxTunnelClient(
  options: {
    dataHome?: string;
    fetchImpl?: typeof fetch;
    extract?: typeof extractArchive;
    onProgress?: (message: string) => void;
  } = {},
): Promise<string> {
  const {
    dataHome = defaultDataHome(),
    fetchImpl = fetch,
    extract = extractArchive,
    onProgress = () => {},
  } = options;
  const releasePage = await responseFor(fetchImpl, latestRelease);
  const finalUrl = releasePage.headers.get("x-final-url") || releasePage.url;
  const version = linuxReleaseVersion(finalUrl);
  const name = `tunnel-client-v${version}-linux-amd64.zip`;
  onProgress(`Downloading OpenAI tunnel-client ${version} for Linux x86_64.\n`);
  const sums = await (
    await responseFor(
      fetchImpl,
      `https://github.com/openai/tunnel-client/releases/download/v${version}/SHA256SUMS.txt`,
    )
  ).text();
  const expectedDigest = tunnelAssetChecksum(sums, name);
  const archiveResponse = await responseFor(
    fetchImpl,
    `https://github.com/openai/tunnel-client/releases/download/v${version}/${name}`,
  );
  const bytes = Buffer.from(await archiveResponse.arrayBuffer());
  if (bytes.length > maxArchiveBytes)
    throw new Error("OpenAI Tunnel archive exceeds the 128 MiB installation limit.");
  if (createHash("sha256").update(bytes).digest("hex") !== expectedDigest)
    throw new Error("OpenAI Tunnel archive checksum mismatch.");
  const root = managedTunnelRoot(dataHome);
  const versionDir = join(root, "versions", version);
  const binary = join(versionDir, "tunnel-client");
  if (existsSync(binary)) {
    selectInstalledVersion(root, version);
    return binary;
  }
  mkdirSync(join(root, "versions"), { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(root, "versions", ".install-"));
  const archivePath = join(staging, name);
  const payload = join(staging, "payload");
  mkdirSync(payload, { mode: 0o700 });
  writeFileSync(archivePath, bytes, { mode: 0o600, flag: "wx" });
  try {
    extract(archivePath, payload, version);
    const versionOutput = spawnSync(join(payload, "tunnel-client"), ["--version"], {
      encoding: "utf8",
      timeout: 10000,
    });
    if (versionOutput.error || versionOutput.status !== 0)
      throw new Error("The downloaded OpenAI tunnel-client did not start.");
    try {
      renameSync(payload, versionDir);
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "EEXIST" &&
        existsSync(binary)
      ))
        throw error;
    }
    selectInstalledVersion(root, version);
    onProgress(`Installed OpenAI tunnel-client ${version} in ${versionDir}.\n`);
    return binary;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
