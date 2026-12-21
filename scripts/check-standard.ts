import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { StandardEvidenceSchema } from "@rill/standard";

const path = "docs/rebuild-evidence.json";
const report = StandardEvidenceSchema.parse(JSON.parse(readFileSync(path, "utf8")));
const candidate = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

const required = [
  "product-correctness",
  "code-quality",
  "testing",
  "security",
  "privacy",
  "reliability-recovery",
  "accessibility-usability",
  "compatibility-migration",
  "delivery-integrity",
  "external-plugin-delivery",
  "transport-matrix",
  "independent-review",
  "documentation",
  "commit-policy",
  "metrics",
];
for (const key of required)
  if (!Object.hasOwn(report.outcomes, key)) throw new Error("Missing outcome " + key);
const { documentation, commitPolicy, metrics } = report.contract;
for (const file of [
  documentation.readme,
  documentation.repositoryIndex,
  ...documentation.authoritativeDocs,
  ...documentation.languageMirrors,
  commitPolicy.configPath,
]) {
  if (!file || !readFileSync(file, "utf8").trim()) throw new Error("Missing Standard input");
}
const checks = metrics.qualityChecks;
const rows = Object.values(report.outcomes);
if (
  checks.required !== rows.length ||
  checks.passed !== rows.filter((row) => row.status === "PASS").length ||
  checks.failed !== rows.filter((row) => row.status === "BLOCKED").length ||
  checks.skipped !== rows.filter((row) => row.status === "UNVERIFIED").length ||
  checks.required !== checks.passed + checks.failed + checks.skipped
)
  throw new Error("Incorrect Standard totals");
if (!/^[a-f0-9]{40}$/.test(report.candidate)) throw new Error("Invalid candidate SHA");
execFileSync("git", ["merge-base", "--is-ancestor", report.candidate, candidate]);
execFileSync("git", [
  "diff",
  "--exit-code",
  "--quiet",
  report.candidate,
  "--",
  ".",
  ":(exclude)docs/rebuild-evidence.json",
]);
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
