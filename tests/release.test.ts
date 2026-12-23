import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as {
  name: string;
  version: string;
  license: string;
  bin: Record<string, string>;
  files: string[];
  engines: { bun: string };
  os: string[];
  cpu: string[];
  dependencies: Record<string, string>;
};

describe("release metadata", () => {
  test("uses one npm package version and executable contract", () => {
    expect(pkg.name).toBe("rdc");
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.license).toBe("MIT");
    expect(pkg.bin.rdc).toBe("bin/rdc");
    expect(pkg.engines.bun).toBe(">=1.5.0");
  });

  test("ships the built CLI, notices, license and dual-language README", () => {
    expect(pkg.files).toEqual([
      "dist/bin",
      "bin",
      "THIRD_PARTY_NOTICES.md",
      "LICENSE",
      "README.md",
      "README.zh-CN.md",
    ]);
  });

  test("declares Linux x86-64 without a distribution restriction and pins upstream", () => {
    expect(pkg.os).toEqual(["linux"]);
    expect(pkg.cpu).toEqual(["x64"]);
    expect(pkg.dependencies["@wonderwhy-er/desktop-commander"]).toBe("0.3.7");
  });
});
