import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The release queue allocates versions in an inline GitHub Actions script. The
// policy under test: release units follow SemVer from 0.0.100, development
// increments the patch digit, minor and major never move during development,
// and the package.json manifest is not a released version. The test executes
// the shipped allocation block itself so an accidental edit to the workflow
// fails here instead of mislabeling a release.

const workflow = readFileSync(
  join(import.meta.dir, "..", ".github", "workflows", "auto-release.yml"),
  "utf8",
);
const lines = workflow.split("\n");
const begin = lines.findIndex((line) =>
  line.trimStart().startsWith("const parseTag = name => /^v0\\.0\\."),
);
const finish = lines.findIndex((line) => line.trimStart().startsWith("const tag = `v${version}`;"));
if (begin < 0 || finish <= begin) {
  throw new Error("the release version allocation block is missing from auto-release.yml");
}
const allocation = lines
  .slice(begin, finish)
  .map((line) => {
    if (!line.startsWith(" ".repeat(12))) {
      throw new Error("the release version allocation block has unexpected indentation");
    }
    return line.slice(12);
  })
  .join("\n");
const allocate = new Function("tags", `${allocation}\nreturn version;`) as (
  tags: { name: string }[],
) => string;

const tag = (name: string) => ({ name });

describe("release version allocation", () => {
  test("allocates from the v0.0.N tag line, not the manifest", () => {
    expect(allocation).not.toContain("packageJson");
  });

  test("starts the line at 0.0.100 when no release tags exist", () => {
    expect(allocate([])).toBe("0.0.100");
  });

  test("reaches 0.0.100 above historical releases and stray lower tags", () => {
    expect(allocate([tag("v0.0.1"), tag("v0.0.2"), tag("v0.0.3")])).toBe("0.0.100");
    expect(allocate([tag("v0.0.3"), tag("v0.0.5")])).toBe("0.0.100");
  });

  test("increments the patch digit from the highest published patch", () => {
    expect(allocate([tag("v0.0.100")])).toBe("0.0.101");
    expect(allocate([tag("v0.0.100"), tag("v0.0.101"), tag("v0.0.103")])).toBe("0.0.104");
  });

  test("orders patches numerically, not lexically", () => {
    expect(allocate([tag("v0.0.99"), tag("v0.0.100")])).toBe("0.0.101");
  });

  test("ignores tags outside the 0.0 line", () => {
    expect(allocate([tag("v1.2.3"), tag("v0.1.9"), tag("v0.0.3")])).toBe("0.0.100");
    expect(allocate([tag("v1.2.3"), tag("v0.1.9")])).toBe("0.0.100");
  });

  test("ignores malformed tags", () => {
    expect(allocate([tag("v0.0.4-rc1"), tag("v00.0.1"), tag("v0.0.03"), tag("not-a-tag")])).toBe(
      "0.0.100",
    );
    // Above the 99 floor, a malformed tag would otherwise move the release
    // line: a loosened regex would number the next release from it.
    expect(allocate([tag("v0.0.100"), tag("v0.0.150-rc1")])).toBe("0.0.101");
    expect(allocate([tag("v0.0.100"), tag("v0.0.0100")])).toBe("0.0.101");
    expect(allocate([tag("v0.0.100"), tag("v0.0.0150")])).toBe("0.0.101");
  });

  test("repeated allocation is stable and never moves minor or major", () => {
    const tags = [tag("v0.0.3"), tag("v0.0.100")];
    const first = allocate(tags);
    expect(first).toBe("0.0.101");
    expect(allocate(tags)).toBe(first);
    expect(allocate([tag("v0.0.100"), tag("v0.0.150")]).startsWith("0.0.")).toBe(true);
  });
});
