import { readFileSync } from "node:fs";
import { join } from "node:path";

type Advisory = {
  package: string;
  advisory: string;
  severity: string;
  status: string;
  reason: string;
};
type Policy = { expiresAt: string; advisories: Advisory[] };
type AuditReport = Record<string, { url: string; severity: string }[]>;

const root = join(import.meta.dir, "..");
const policy = JSON.parse(readFileSync(join(root, "security/audit-policy.json"), "utf8")) as Policy;
const today = new Date().toISOString().slice(0, 10);
if (today > policy.expiresAt) {
  process.stderr.write(
    `Dependency audit policy expired on ${policy.expiresAt}; qualify the upstream dependency closure.\n`,
  );
  process.exit(1);
}
const audit = Bun.spawnSync(["bun", "audit", "--json"], {
  cwd: root,
  stdout: "pipe",
  stderr: "inherit",
});
// bun audit exits 1 when it reports advisories; anything else is a failed run.
if (audit.exitCode !== 0 && audit.exitCode !== 1) {
  process.stderr.write(`Dependency audit failed with exit code ${audit.exitCode}.\n`);
  process.exit(1);
}
let report: AuditReport;
try {
  report = JSON.parse(audit.stdout.toString()) as AuditReport;
} catch {
  process.stderr.write("Dependency audit did not produce a JSON report.\n");
  process.exit(1);
}
if (typeof report !== "object" || report === null || Array.isArray(report)) {
  process.stderr.write("Dependency audit report is not an advisory map.\n");
  process.exit(1);
}
if (audit.exitCode === 1 && Object.keys(report).length === 0) {
  process.stderr.write("Dependency audit failed but reported no advisories.\n");
  process.exit(1);
}
const known = new Map(
  policy.advisories.map((entry) => [`${entry.package}:${entry.advisory}`, entry]),
);
const unexpected: string[] = [];
const seen = new Set<string>();
for (const [name, advisories] of Object.entries(report)) {
  for (const advisory of advisories) {
    const id = advisory.url.split("/").pop() ?? "";
    const key = `${name}:${id}`;
    seen.add(key);
    if (!known.has(key)) unexpected.push(`${name} ${id} (${advisory.severity}) ${advisory.url}`);
  }
}
const stale = [...known.keys()].filter((key) => !seen.has(key));
for (const entry of policy.advisories)
  process.stderr.write(
    `upstream-blocked ${entry.severity.padEnd(8)} ${entry.package} ${entry.advisory}\n`,
  );
if (unexpected.length > 0) {
  process.stderr.write(
    `Unlisted dependency advisories:\n${unexpected.map((line) => `  ${line}`).join("\n")}\n`,
  );
  process.exit(1);
}
if (stale.length > 0)
  process.stderr.write(
    `Policy entries no longer reported (review and remove): ${stale.join(", ")}\n`,
  );
process.stderr.write(
  `${policy.advisories.length} upstream-blocked advisories disclosed; no unlisted advisories; policy valid until ${policy.expiresAt}.\n`,
);
