/**
 * Build a synthetic RDC CLI artifact with a chosen version for upgrade and
 * rollback verification. The fixture is built from the working tree source
 * with the same esbuild command as `bun run build`; only package.json's
 * version differs. It is a test tool, not a release artifact.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [version, output] = process.argv.slice(2);
if (!version || !/^\d+\.\d+\.\d+$/.test(version) || !output) {
  process.stderr.write("usage: bun scripts/build-version-fixture.ts <version> <output-dir>\n");
  process.exit(2);
}
const root = resolve(import.meta.dir, "..");
const staging = mkdtempSync(join(tmpdir(), "rdc-version-fixture-"));
try {
  for (const name of ["src", "tsconfig.json", "bun.lock"]) {
    cpSync(join(root, name), join(staging, name), { recursive: true });
  }
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<
    string,
    unknown
  >;
  pkg.version = version;
  writeFileSync(join(staging, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  const result = Bun.spawnSync(
    [
      "bun",
      "build",
      "./src/bin/rdc.ts",
      "--target=node",
      "--outdir=dist/bin",
      "--external",
      "ink",
      "--external",
      "react",
      "--external",
      "commander",
      "--external",
      "zod",
      "--external",
      "@wonderwhy-er/desktop-commander",
    ],
    { cwd: staging, stdout: "inherit", stderr: "inherit" },
  );
  if (result.exitCode !== 0) process.exit(result.exitCode);
  const destination = resolve(output);
  cpSync(join(staging, "dist"), join(destination, "dist"), { recursive: true });
  cpSync(join(staging, "package.json"), join(destination, "package.json"));
  // Node resolves the external runtime dependencies from node_modules. Keep
  // the fixture beside a real checkout's node_modules via a relative link.
  try {
    cpSync(join(root, "node_modules"), join(destination, "node_modules"), {
      recursive: true,
      dereference: true,
    });
  } catch {
    writeFileSync(join(destination, ".fixture-needs-node_modules"), "");
  }
} finally {
  rmSync(staging, { recursive: true, force: true });
}
