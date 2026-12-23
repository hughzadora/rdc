import { existsSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import {
  checkCoreToolchain,
  checkDeliveryGate,
  checkRebuildGate,
  StandardEvidenceSchema,
} from "@rill/standard";

const REPORT_PATH = "docs/rebuild-evidence.json";
const STRUCTURE_PATH = "docs/rebuild-structure.json";
const RETENTIONS_PATH = "docs/rebuild-permitted-retentions.json";
const BASELINE_COMMIT = "3832e50b364d27d42d5ecf7886c037ad03c236c3";
const STANDARD_VERSION = "0.1.42";
const STANDARD_SHA256 = "50d7761db1cc243f2a4d9f8341fdf437a4d1c4b9e286b7088ff4e970caa7a790";

const REQUIRED_OUTCOMES = [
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
  "hosted-ci",
  "documentation",
  "commit-policy",
  "metrics",
  "core-toolchain",
  "rebuild-structure",
];

const NATIVE_PROFILES = [
  "javascript",
  "typescript",
  "javascript-package",
  "python",
  "shell",
  "toml",
  "github-actions",
];

function git(args: string[], input?: Buffer): string {
  return execFileSync("git", args, { encoding: "utf8", input });
}

function snapshot(commit: string): { commit: string; files: Record<string, string> } {
  const lines = git(["ls-tree", "-r", "--full-tree", "-z", commit]).split("\0").filter(Boolean);
  const files: Record<string, string> = {};
  for (const line of lines) {
    const [meta, path] = line.split("\t");
    if (!meta || !path) throw new Error("Invalid Git tree entry for " + commit);
    files[path] = meta.split(" ").at(-1)!;
  }
  return { commit, files };
}

// Build a native Git tree of the exact candidate source inventory, independent
// of commit identity and excluding the self-referential Standard evidence files.
function candidateSnapshot(): { commit: string; files: Record<string, string>; tree: string } {
  const staged = execFileSync(
    "git",
    [
      "ls-files",
      "--stage",
      "-z",
      "--",
      ".",
      ":(exclude)docs/rebuild-evidence.json",
      ":(exclude)docs/rebuild-structure.json",
    ],
    { encoding: "utf8" },
  );
  const entries = staged
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [meta, path] = entry.split("\t");
      if (!meta || !path) throw new Error("Invalid Git index entry.");
      const [mode, , stage] = meta.split(" ");
      if (!existsSync(path)) return null;
      const oid = execFileSync("git", ["hash-object", "-w", "--", path], {
        encoding: "utf8",
      }).trim();
      return `${mode} ${oid} ${stage}\t${path}`;
    })
    .filter((entry): entry is string => entry !== null);
  const inventory = Buffer.from(entries.join("\0") + (entries.length ? "\0" : ""));
  const tree = new Bun.CryptoHasher("sha256").update(inventory).digest("hex");
  const indexFile = `/tmp/rdc-standard-${process.pid}.index`;
  try {
    const env = { ...process.env, GIT_INDEX_FILE: indexFile };
    execFileSync("git", ["read-tree", "--empty"], { env });
    execFileSync("git", ["update-index", "-z", "--index-info"], { env, input: inventory });
    const commit = execFileSync("git", ["write-tree"], { env, encoding: "utf8" }).trim();
    const { files } = snapshot(commit);
    return { commit, files, tree };
  } finally {
    rmSync(indexFile, { force: true });
  }
}

const report = StandardEvidenceSchema.parse(JSON.parse(readFileSync(REPORT_PATH, "utf8")));
const structure = JSON.parse(readFileSync(STRUCTURE_PATH, "utf8"));
const permittedRetentions = JSON.parse(readFileSync(RETENTIONS_PATH, "utf8")) as string[];
const candidate = candidateSnapshot();

if (report.candidate !== "sha256:" + candidate.tree)
  throw new Error("Stale source inventory: " + candidate.tree);
if (structure.baseline !== BASELINE_COMMIT || structure.candidate !== candidate.commit)
  throw new Error("Stale structural evidence: " + candidate.commit);

for (const key of REQUIRED_OUTCOMES)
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
const readme = readFileSync(documentation.readme, "utf8");
for (const heading of [documentation.aboutHeading, documentation.acknowledgmentsHeading]) {
  if (!readme.includes(heading)) throw new Error("Missing required README heading: " + heading);
}

const core = checkCoreToolchain(report.contract.coreToolchain, {}, NATIVE_PROFILES);
const structureResult = checkRebuildGate(
  structure,
  snapshot(BASELINE_COMMIT),
  { commit: candidate.commit, files: candidate.files },
  { kind: "whole-product" },
  permittedRetentions,
);

const stage = process.argv[2] === "--draft" ? "draft" : "acceptance";
const result = checkDeliveryGate(report, REQUIRED_OUTCOMES, stage);
console.log({
  standardVersion: STANDARD_VERSION,
  standardSha256: STANDARD_SHA256,
  candidateTree: candidate.commit,
  sourceInventory: "sha256:" + candidate.tree,
  coreRequired: core.required.length,
  structure: structureResult,
  stage,
  ...result,
});
