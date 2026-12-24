import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const packageManifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version: string;
};
const autoRelease = readFileSync(join(root, ".github/workflows/auto-release.yml"), "utf8");
const release = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
const readme = readFileSync(join(root, "README.md"), "utf8");
const readmeZhCn = readFileSync(join(root, "README.zh-CN.md"), "utf8");

describe("release version and source policy", () => {
  test("uses package.json as the sole release version source", () => {
    expect(packageManifest.version).toBe("0.0.111");
    expect(autoRelease).toContain("path: 'package.json'");
    expect(autoRelease).toContain("const tag = `v${version}`;");
    expect(release).toContain('if [[ "$tag" != "v$version" ]]');
  });

  test("documents mise as the one-command user install path", () => {
    const install = "mise use -g github:hughzadora/rdc@0.0.111";
    expect(readme).toContain(install);
    expect(readmeZhCn).toContain(install);
    expect(readme).toContain("mise exec github:hughzadora/rdc@0.0.111 -- rdc upgrade");
    expect(readmeZhCn).toContain("mise exec github:hughzadora/rdc@0.0.111 -- rdc upgrade");
    expect(readme).toContain("mise unuse -g github:hughzadora/rdc@0.0.111");
    expect(readmeZhCn).toContain("mise unuse -g github:hughzadora/rdc@0.0.111");
    expect(readme).toContain("~/.local/bin/rdc` earlier on `PATH` can shadow the mise shim");
    expect(readme).toContain(
      "verifies the downloaded asset against GitHub's published digest or the release checksum file",
    );
    expect(readmeZhCn).toContain("根据 GitHub 发布的摘要或发行版校验和文件验证下载资产");
    expect(readme).not.toContain("curl -fSLO");
    expect(readmeZhCn).not.toContain("curl -fSLO");
  });

  test("tags the exact successful main SHA without synthetic version commits", () => {
    expect(autoRelease).toContain("run.head_sha !== targetSha");
    expect(autoRelease).toContain("base: targetSha, head: 'main'");
    expect(autoRelease).toContain("object: targetSha, type: 'commit'");
    expect(autoRelease).not.toContain("touchesSource");
    expect(autoRelease).not.toContain("createCommit");
    expect(autoRelease).not.toContain("createTree");
  });

  test("builds and publishes one artifact set with exact-source provenance", () => {
    expect(release).toContain("run: uv run --locked just release-ci");
    expect(release).toContain('source_sha "$INPUT_TARGET_SHA"');
    expect(release).toContain('--arg source_sha "$TARGET_SHA"');
    expect(release).toContain('--arg repository "$GH_REPO"');
    expect(release).toContain("TAG: ${{ needs.package.outputs.tag }}");
    expect(release).toContain("TARGET_SHA: ${{ needs.package.outputs.target_sha }}");
    expect(release).toContain('test "$object_sha" = "$TARGET_SHA"');
    expect(release).toContain("actions/download-artifact@");
    expect(release).toContain("actions/upload-artifact@");
    expect(release).toContain('if [[ "$remote_digest" == missing ]]');
    expect(release).toContain('if [[ "$remote_digest" != "$local_digest" ]]');
    expect(release).toContain("refusing to replace it");
    expect(release).toContain("for attempt in $(seq 1 20)");
  });
});

test("published provenance must match the verified candidate across reruns", () => {
  const filter = release.match(/--slurpfile verified provenance.json '([^']+)'/)?.[1];
  if (!filter) throw new Error("No provenance comparison");
  const verified = {
    sourceSha: "expected",
    assets: [{ name: "package", sha256: "digest" }],
    ciRunId: "1",
  };
  const matches = (delta: object) =>
    Bun.spawnSync([
      "jq",
      "-en",
      "--argjson",
      "verified",
      JSON.stringify([verified]),
      "--argjson",
      "remote",
      JSON.stringify({ ...verified, ...delta }),
      "$remote | (" + filter + ")",
    ]).success;
  expect(matches({ ciRunId: "2" })).toBe(true);
  expect(matches({ sourceSha: "wrong" })).toBe(false);
  expect(matches({ assets: [] })).toBe(false);
  expect(matches({ assets: [{ name: "package", sha256: "wrong" }] })).toBe(false);
});
