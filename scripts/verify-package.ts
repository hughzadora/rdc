import {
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
  run(["bun", "pm", "pack", "--destination", destination], root);
  const tarball = join(destination, `${pkg.name}-${pkg.version}.tgz`);
  const actual = run(["tar", "-tzf", tarball], root).split("\n").filter(Boolean).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(
      `Unexpected packlist:\n  expected ${expected.join(", ")}\n  actual   ${actual.join(", ")}`,
    );
  }
  run(["bash", join(root, "scripts", "package-mise.sh"), destination], root);
  const archive = join(destination, `${pkg.name}-${pkg.version}-linux-x64.tar.gz`);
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
