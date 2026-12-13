import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const root = join(import.meta.dir, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  name: string;
  version: string;
};
const expected = [
  "package/LICENSE",
  "package/README.md",
  "package/THIRD_PARTY_NOTICES.md",
  "package/bin/rdc",
  "package/dist/bin/mcp-guard.js",
  "package/dist/bin/rdc.js",
  "package/package.json",
  ...readdirSync(join(root, "patches")).map((name) => `package/patches/${name}`),
].sort();

function fail(message: string): never {
  throw new Error(message);
}

function run(argv: string[], cwd: string): string {
  const result = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    fail(`${argv.join(" ")} failed:\n${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

const destination = resolve(
  process.env.RDC_RELEASE_DIR ?? mkdtempSync(join(tmpdir(), "rdc-package-")),
);
const ownsDestination = process.env.RDC_RELEASE_DIR === undefined;
const extract = mkdtempSync(join(tmpdir(), "rdc-consumer-"));
try {
  mkdirSync(destination, { recursive: true });
  const tarball = join(destination, `${pkg.name}-${pkg.version}.tgz`);
  const archive = join(destination, `${pkg.name}-${pkg.version}-linux-x64.tar.gz`);
  const existingTarball = existsSync(tarball);
  const existingArchive = existsSync(archive);
  if (existingTarball !== existingArchive)
    fail("Release output contains only one artifact; refusing a partial provenance set.");
  if (!existingTarball) run(["bun", "pm", "pack", "--destination", destination], root);
  const tarballDigest = createHash("sha256").update(readFileSync(tarball)).digest("hex");
  const actual = run(["tar", "-tzf", tarball], root).split("\n").filter(Boolean).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(
      `Unexpected packlist:\n  expected ${expected.join(", ")}\n  actual   ${actual.join(", ")}`,
    );
  }
  if (!existingArchive) run(["bash", join(root, "scripts", "package-mise.sh"), destination], root);
  const actualTarballDigest = createHash("sha256").update(readFileSync(tarball)).digest("hex");
  if (actualTarballDigest !== tarballDigest)
    fail("Bun consumer verification changed the release tarball bytes.");
  const actualArchiveDigest = createHash("sha256").update(readFileSync(archive)).digest("hex");
  const miseConsumer = join(extract, "mise-consumer");
  mkdirSync(miseConsumer);
  const unpack = spawnSync("tar", ["-xzf", archive, "--strip-components=1", "-C", miseConsumer], {
    cwd: root,
    encoding: "utf8",
  });
  if (unpack.status !== 0) fail(`mise archive extraction failed:\n${unpack.stderr}`);
  const utilities = join(extract, "utilities");
  mkdirSync(utilities);
  for (const tool of ["bash", "dirname", "readlink"]) {
    symlinkSync(
      Bun.which(tool) ?? fail(`Missing platform utility: ${tool}`),
      join(utilities, tool),
    );
  }
  const executable = join(miseConsumer, "rdc");
  const launch = () =>
    spawnSync(executable, ["--version"], {
      cwd: miseConsumer,
      env: { ...process.env, PATH: utilities },
      encoding: "utf8",
    });
  const missing = launch();
  if (missing.status !== 127 || !missing.stderr.includes("Install one"))
    fail(`Missing runtime did not produce installation guidance: ${missing.stderr}`);
  for (const runtime of ["node", "bun"]) {
    const runtimeLink = join(utilities, runtime);
    symlinkSync(Bun.which(runtime) ?? fail(`Missing test runtime: ${runtime}`), runtimeLink);
    const result = launch();
    if (result.status !== 0 || result.stdout.trim() !== pkg.version)
      fail(`Extracted mise executable failed with ${runtime}: ${result.stderr}`);
    rmSync(runtimeLink);
  }
  process.stderr.write(
    `Extracted ${pkg.name}@${pkg.version} verified with Node, Bun, and no runtime.\n`,
  );
  if (process.env.RDC_RELEASE_DIR) {
    const provenance = {
      version: pkg.version,
      tarball: { name: `${pkg.name}-${pkg.version}.tgz`, sha256: tarballDigest },
      archive: { name: `${pkg.name}-${pkg.version}-linux-x64.tar.gz`, sha256: actualArchiveDigest },
    };
    const provenancePath = join(destination, "provenance.json");
    const contents = `${JSON.stringify(provenance, null, 2)}\n`;
    if (existsSync(provenancePath)) {
      if (readFileSync(provenancePath, "utf8") !== contents)
        fail("Existing release provenance does not match the verified artifact bytes.");
    } else writeFileSync(provenancePath, contents, { flag: "wx", mode: 0o600 });
  }
  process.stderr.write(
    `Release artifacts: tarball sha256 ${tarballDigest}, mise archive sha256 ${actualArchiveDigest}.\n`,
  );
  if (process.env.RDC_SKIP_CONSUMER_INSTALL === "1") {
    process.stderr.write(
      `Package ${pkg.name}@${pkg.version}: packlist verified; isolated consumer installation explicitly skipped.\n`,
    );
  } else {
    const consumer = join(extract, "consumer");
    mkdirSync(consumer);
    writeFileSync(
      join(consumer, "package.json"),
      JSON.stringify({ private: true, name: "rdc-isolated-consumer", version: "1.0.0" }),
    );
    const install = spawnSync("bun", ["add", "--ignore-scripts", tarball], {
      cwd: consumer,
      encoding: "utf8",
    });
    if (install.status !== 0) fail(`Isolated Bun consumer installation failed:\n${install.stderr}`);
    const installedBin = join(consumer, "node_modules", ".bin", "rdc");
    const versionOutput = spawnSync(installedBin, ["--version"], {
      cwd: consumer,
      encoding: "utf8",
    });
    if (versionOutput.status !== 0 || versionOutput.stdout.trim() !== pkg.version)
      fail(`Isolated Bun consumer executable failed: ${versionOutput.stderr}`);
    const helpOutput = spawnSync(installedBin, ["--help"], { cwd: consumer, encoding: "utf8" });
    if (helpOutput.status !== 0 || !helpOutput.stdout.includes("setup"))
      fail(`Isolated Bun consumer help failed: ${helpOutput.stderr}`);
    process.stderr.write(
      `Package ${pkg.name}@${pkg.version}: packlist and isolated Bun consumer entry point/help verified (lifecycle scripts skipped).\n`,
    );
  }
} finally {
  rmSync(extract, { recursive: true, force: true });
  if (ownsDestination) rmSync(destination, { recursive: true, force: true });
}
