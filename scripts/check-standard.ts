import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { checkDeliveryGate, StandardEvidenceSchema } from "@rill/standard";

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
const { documentation, commitPolicy } = report.contract;
for (const file of [
  documentation.readme,
  documentation.repositoryIndex,
  ...documentation.authoritativeDocs,
  ...documentation.languageMirrors,
  commitPolicy.configPath,
]) {
  if (!file || !readFileSync(file, "utf8").trim()) throw new Error("Missing Standard input");
}
// A squash changes commit identity. Bind every tracked path and mode except the report.
const tracked = execFileSync("git", [
  "ls-files",
  "--stage",
  "-z",
  "--",
  ".",
  ":(exclude)docs/rebuild-evidence.json",
]);
const tree = new Bun.CryptoHasher("sha256").update(tracked).digest("hex");
execFileSync("git", ["diff", "--quiet", "HEAD", "--", ".", ":(exclude)docs/rebuild-evidence.json"]);
if (report.candidate !== "sha256:" + tree) throw new Error("Stale source inventory: " + tree);
const stage = process.argv[2] === "--draft" ? "draft" : "acceptance";
const result = checkDeliveryGate(report, required, stage);
console.log({ candidate, tree, stage, ...result });
