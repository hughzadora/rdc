import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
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
  "package/README.zh-CN.md",
  "package/THIRD_PARTY_NOTICES.md",
  "package/bin/rdc",
  ...readdirSync(join(root, "dist/bin"))
    .filter((file) => /^[a-z][a-z0-9-]*-[0-9a-f]{8}\.js$/.test(file))
    .map((file) => `package/dist/bin/${file}`),
  "package/dist/bin/mcp-guard.js",
  "package/dist/bin/rdc.js",
  "package/package.json",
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
  if (!existingArchive) run(["bash", join(root, "scripts", "package-linux.sh"), destination], root);
  const actualTarballDigest = createHash("sha256").update(readFileSync(tarball)).digest("hex");
  if (actualTarballDigest !== tarballDigest)
    fail("Bun consumer verification changed the release tarball bytes.");
  const actualArchiveDigest = createHash("sha256").update(readFileSync(archive)).digest("hex");
  const repeatOutput = mkdtempSync(join(tmpdir(), "rdc-package-repeat-"));
  try {
    run(["bash", join(root, "scripts", "package-linux.sh"), repeatOutput], root);
    const repeatedArchive = join(repeatOutput, `${pkg.name}-${pkg.version}-linux-x64.tar.gz`);
    const repeatedDigest = createHash("sha256").update(readFileSync(repeatedArchive)).digest("hex");
    if (repeatedDigest !== actualArchiveDigest)
      fail("Standalone package archive is not byte-reproducible.");
  } finally {
    rmSync(repeatOutput, { recursive: true, force: true });
  }
  const standaloneConsumer = join(extract, "standalone-consumer");
  mkdirSync(standaloneConsumer);
  const unpack = spawnSync(
    "tar",
    ["-xzf", archive, "--strip-components=1", "-C", standaloneConsumer],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  if (unpack.status !== 0) fail(`standalone archive extraction failed:\n${unpack.stderr}`);
  const utilities = join(extract, "utilities");
  mkdirSync(utilities);
  const executable = join(standaloneConsumer, "rdc");
  const isolated = join(extract, "standalone");
  mkdirSync(isolated);
  const standalone = join(isolated, "rdc");
  await Bun.write(standalone, Bun.file(executable), { mode: 0o755 });
  const result = Bun.spawnSync([standalone, "--version"], {
    cwd: isolated,
    env: { HOME: isolated, PATH: utilities },
  });
  if (!result.success || result.stdout.toString().trim() !== pkg.version)
    fail(`Standalone executable failed without a runtime: ${result.stderr.toString()}`);
  const protocol = Bun.spawnSync(
    ["bun", "test", "tests/mcp-guard.test.ts", "-t", "consumer-smoke:compiled"],
    {
      cwd: root,
      env: { ...process.env, RDC_TEST_BINARY: standalone },
      timeout: 40000,
    },
  );
  if (!protocol.success) fail(`Standalone MCP test failed: ${protocol.stderr.toString()}`);
  process.stderr.write(
    `Extracted ${pkg.name}@${pkg.version} verified without Bun or node_modules.\n`,
  );
  if (process.env.RDC_RELEASE_DIR) {
    const provenance = {
      repository: "hughzadora/rdc",
      sourceSha: process.env.RDC_SOURCE_SHA ?? "0".repeat(40),
      version: pkg.version,
      tag: `v${pkg.version}`,
      ciRunId: process.env.RDC_CI_RUN_ID ?? "0",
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
    `Release artifacts: tarball sha256 ${tarballDigest}, standalone archive sha256 ${actualArchiveDigest}.\n`,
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
    const guard = join(consumer, "node_modules", pkg.name, "dist/bin/mcp-guard.js");
    const smoke = Bun.spawnSync(
      ["bun", "test", "tests/mcp-guard.test.ts", "-t", "consumer-smoke:script"],
      {
        cwd: root,
        env: { ...process.env, RDC_TEST_GUARD: guard },
        timeout: 40000,
      },
    );
    if (!smoke.success) fail(`Installed MCP test failed: ${smoke.stderr.toString()}`);
    process.stderr.write(
      `Package ${pkg.name}@${pkg.version}: packlist, MCP and isolated Bun consumer entry point/help verified (lifecycle scripts skipped).\n`,
    );
  }
} finally {
  rmSync(extract, { recursive: true, force: true });
  if (ownsDestination) rmSync(destination, { recursive: true, force: true });
}
