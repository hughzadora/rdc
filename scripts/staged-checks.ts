import { spawnSync } from "node:child_process";

function git(args: string[]): string[] {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`);
  return result.stdout.split("\n").filter(Boolean);
}

const staged = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR"]);
const unstaged = new Set(git(["diff", "--name-only"]));
const supported = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|ya?ml)$/;
const generated = new Set(["README.md", "README.zh-CN.md", "docs/openapi.json"]);
const partial = staged.filter((file) => supported.test(file) && unstaged.has(file));
const files = staged.filter(
  (file) => supported.test(file) && !generated.has(file) && !unstaged.has(file),
);

if (partial.length > 0) {
  process.stderr.write(
    `Skipping partially staged files; stage the complete file or run uv run --locked just ci:\n${partial.join("\n")}\n`,
  );
}

if (files.length === 0) {
  process.stdout.write("No fully staged files to check.\n");
} else {
  const format = spawnSync("bun", ["--bun", "run", "oxfmt", "--check", ...files], {
    stdio: "inherit",
  });
  if (format.status !== 0) process.exit(format.status ?? 1);
  const lintable = files.filter((file) => /\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(file));
  if (lintable.length > 0) {
    const lint = spawnSync("bun", ["--bun", "run", "oxlint", "--deny-warnings", ...lintable], {
      stdio: "inherit",
    });
    if (lint.status !== 0) process.exit(lint.status ?? 1);
  }
}
