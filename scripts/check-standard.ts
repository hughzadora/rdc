import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { StandardEvidenceSchema } from "@rill/standard";

const path = "docs/rebuild-evidence.json";
const report = StandardEvidenceSchema.parse(JSON.parse(readFileSync(path, "utf8")));
const candidate = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

try {
  execFileSync("git", ["merge-base", "--is-ancestor", report.candidate, candidate], {
    stdio: "ignore",
  });
} catch {
  throw new Error(
    `Standard evidence candidate ${report.candidate} is not an ancestor of HEAD ${candidate}`,
  );
}

const entries = Object.entries(report.outcomes);
if (entries.length === 0 || entries.some(([, outcome]) => outcome.status !== "PASS")) {
  const blocked = entries
    .filter(([, outcome]) => outcome.status !== "PASS")
    .map(([name, outcome]) => `${name}=${outcome.status}`)
    .join(", ");
  throw new Error(`Standard evidence has non-passing outcomes: ${blocked || "none"}`);
}

for (const [name, outcome] of entries) {
  if (outcome.evidence.length === 0)
    throw new Error(`Standard evidence has no evidence for ${name}`);
}

console.log(`Rill Standard evidence PASS: ${entries.length} outcomes at ${candidate}`);
