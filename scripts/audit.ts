import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Advisory = {
  package: string;
  advisory: string;
  severity: string;
  status: string;
  reason: string;
};
type Policy = {
  reviewedAt: string;
  expiresAt: string;
  statement: string;
  advisories: Advisory[];
};
type AuditReport = Record<
  string,
  { url: string; severity: string; vulnerable_versions?: string }[]
>;
type Channel = {
  name: string;
  /** The package.json whose production closure is audited. */
  manifest: string;
  /** A read-only directory with installed dependencies, for provenance. */
  nodeModules?: string;
  /** The lockfile produced with the consumer install. */
  lockfile?: string;
};

process.on("uncaughtException", (error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

const root = join(import.meta.dir, "..");
const policyPath = join(root, "security", "audit-policy.json");
const policy = JSON.parse(readFileSync(policyPath, "utf8")) as Policy;
const today = new Date().toISOString().slice(0, 10);

class AuditFailure extends Error {}

function fail(message: string): never {
  throw new AuditFailure(message);
}

if (!/^\d{4}-\d{2}-\d{2}$/.test(policy.reviewedAt) || !/^\d{4}-\d{2}-\d{2}$/.test(policy.expiresAt))
  fail("Dependency audit policy has malformed dates.");
if (today > policy.expiresAt)
  fail(
    `Dependency audit policy expired on ${policy.expiresAt}; qualify the upstream dependency closure.`,
  );
if (!Array.isArray(policy.advisories) || policy.advisories.length === 0)
  fail("Dependency audit policy has no advisory entries.");
const known = new Map<string, Advisory>();
for (const entry of policy.advisories) {
  if (!entry || typeof entry.package !== "string" || typeof entry.advisory !== "string")
    fail("Dependency audit policy has a malformed advisory entry.");
  if (!/^GHSA-[a-z0-9-]+$/.test(entry.advisory))
    fail(`Dependency audit policy has an invalid advisory id: ${entry.advisory}`);
  if (!["critical", "high", "moderate", "low"].includes(entry.severity))
    fail(`Dependency audit policy has an invalid severity: ${entry.severity}`);
  if (entry.status !== "upstream-blocked" && entry.status !== "reachable-production")
    fail(`Dependency audit policy has an unsupported status: ${entry.status}`);
  known.set(`${entry.package}:${entry.advisory}`, entry);
}

function run(argv: string[], cwd: string): string {
  const result = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0)
    fail(`${argv.join(" ")} failed (${result.exitCode}): ${result.stderr.toString()}`);
  return result.stdout.toString();
}

function auditChannel(
  channel: Channel,
  workspace: string,
): {
  report: AuditReport;
  digest: string;
  advisoryCount: number;
} {
  const dir = join(workspace, channel.name);
  mkdirSync(dir, { recursive: true });
  if (channel.manifest !== join(dir, "package.json"))
    cpSync(channel.manifest, join(dir, "package.json"));
  if (channel.nodeModules && channel.nodeModules !== join(dir, "node_modules"))
    cpSync(channel.nodeModules, join(dir, "node_modules"), { recursive: true });
  if (channel.lockfile && channel.lockfile !== join(dir, "bun.lock")) {
    const contents = readFileSync(channel.lockfile, "utf8");
    if (channel.name === "standalone-archive") {
      const lock = Bun.JSONC.parse(contents) as {
        workspaces?: Record<
          string,
          { dependencies?: Record<string, string>; devDependencies?: unknown }
        >;
      };
      const workspace = lock.workspaces?.[""];
      if (!workspace?.dependencies)
        fail("standalone-archive: production lock importer is missing.");
      delete workspace.devDependencies;
      writeFileSync(join(dir, "bun.lock"), `${JSON.stringify(lock)}\n`);
    } else {
      writeFileSync(join(dir, "bun.lock"), contents);
    }
  } else if (!channel.lockfile) run(["bun", "install", "--ignore-scripts"], dir);
  const audit = Bun.spawnSync(["bun", "audit", "--production", "--json"], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (audit.exitCode !== 0 && audit.exitCode !== 1)
    fail(`${channel.name}: bun audit failed (${audit.exitCode}): ${audit.stderr.toString()}`);
  let report: AuditReport;
  try {
    report = JSON.parse(audit.stdout.toString()) as AuditReport;
  } catch {
    fail(`${channel.name}: bun audit did not produce a JSON report.`);
  }
  if (typeof report !== "object" || report === null || Array.isArray(report))
    fail(`${channel.name}: audit report is not an advisory map.`);
  if (audit.exitCode === 1 && Object.keys(report).length === 0)
    fail(`${channel.name}: audit failed but reported no advisories.`);
  for (const [name, advisories] of Object.entries(report)) {
    if (!Array.isArray(advisories)) fail(`${channel.name}: malformed advisories for ${name}.`);
    for (const advisory of advisories) {
      if (
        typeof advisory.url !== "string" ||
        !/^GHSA-[a-z0-9-]+$/.test(advisory.url.split("/").pop() ?? "") ||
        !["critical", "high", "moderate", "low"].includes(advisory.severity)
      )
        fail(`${channel.name}: malformed advisory for ${name}.`);
    }
  }
  const lockPath = join(dir, "bun.lock");
  if (!existsSync(lockPath)) fail(`${channel.name}: audited lockfile is missing.`);
  const digest = createHash("sha256").update(readFileSync(lockPath)).digest("hex");
  const advisoryCount = Object.values(report).reduce((sum, list) => sum + list.length, 0);
  process.stderr.write(
    `${channel.name}: sha256 ${digest}; ${advisoryCount} production advisories.\n`,
  );
  return { report, digest, advisoryCount };
}

const releaseDir = process.env.RDC_RELEASE_DIR;
if (!releaseDir)
  fail("RDC_RELEASE_DIR must point to a directory built by scripts/verify-package.ts.");
// The release workflow bumps package.json before building, so artifact names and
// the archive's top-level directory must follow the manifest, not a literal.
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version: string;
};
const npmTarball = join(releaseDir, `rdc-${version}.tgz`);
const standaloneArchive = join(releaseDir, `rdc-${version}-linux-x64.tar.gz`);
const provenancePath = join(releaseDir, "provenance.json");
if (!existsSync(provenancePath)) fail("Release artifact provenance is missing.");
const provenance = JSON.parse(readFileSync(provenancePath, "utf8")) as {
  repository?: string;
  sourceSha?: string;
  version?: string;
  tag?: string;
  ciRunId?: string;
  tarball?: { name?: string; sha256?: string };
  archive?: { name?: string; sha256?: string };
};
if (provenance.version !== version)
  fail("Artifact provenance version does not match package.json.");
if (provenance.repository !== "hughzadora/rdc")
  fail("Artifact provenance repository does not match this consumer.");
if (
  !/^[0-9a-f]{40}$/.test(provenance.sourceSha ?? "") ||
  provenance.tag !== `v${version}` ||
  !/^\d+$/.test(provenance.ciRunId ?? "")
)
  fail("Artifact provenance source commit, tag or CI run is invalid.");
for (const [name, artifact, record] of [
  [`rdc-${version}.tgz`, npmTarball, provenance.tarball],
  [`rdc-${version}-linux-x64.tar.gz`, standaloneArchive, provenance.archive],
] as const) {
  if (!existsSync(artifact) || !readFileSync(artifact).length)
    fail(`Release artifact is missing or empty: ${name}`);
  const digest = createHash("sha256").update(readFileSync(artifact)).digest("hex");
  if (record?.name !== name || record.sha256 !== digest)
    fail(`Release artifact digest does not match the verified build: ${name}`);
}
const npmDigest = provenance.tarball!.sha256!;
const standaloneDigest = provenance.archive!.sha256!;

const workspace = mkdtempSync(join(tmpdir(), "rdc-release-audit-"));
try {
  const npmConsumer = join(workspace, "npm-consumer");
  mkdirSync(npmConsumer);
  writeFileSync(
    join(npmConsumer, "package.json"),
    JSON.stringify({ private: true, name: "rdc-audit-consumer", version: "1.0.0" }),
  );
  run(["bun", "add", "--ignore-scripts", npmTarball], npmConsumer);

  const standaloneConsumer = join(workspace, "standalone-consumer");
  mkdirSync(standaloneConsumer);
  run(
    [
      "tar",
      "-xzf",
      standaloneArchive,
      "--strip-components=2",
      "-C",
      standaloneConsumer,
      `rdc-${version}/app/package.json`,
      `rdc-${version}/app/bun.lock`,
    ],
    root,
  );

  const npmLock = join(npmConsumer, "bun.lock");
  if (!existsSync(npmLock)) fail("Bun consumer lockfile is missing.");
  const channels = [
    {
      name: "npm-consumer",
      manifest: join(npmConsumer, "package.json"),
      nodeModules: join(npmConsumer, "node_modules"),
      lockfile: npmLock,
    },
    {
      name: "standalone-archive",
      manifest: join(standaloneConsumer, "package.json"),
      lockfile: join(standaloneConsumer, "bun.lock"),
    },
  ];
  const seen = new Set<string>();
  const unexpected: string[] = [];
  const digests: string[] = [];
  for (const channel of channels) {
    const result = auditChannel(channel, workspace);
    digests.push(result.digest);
    for (const [name, advisories] of Object.entries(result.report)) {
      for (const advisory of advisories) {
        const id = advisory.url.split("/").pop() ?? "";
        const key = `${name}:${id}`;
        seen.add(key);
        if (!known.has(key))
          unexpected.push(`${channel.name}: ${name} ${id} (${advisory.severity}) ${advisory.url}`);
      }
    }
  }
  for (const entry of policy.advisories)
    process.stderr.write(
      `upstream-blocked ${entry.severity.padEnd(8)} ${entry.package} ${entry.advisory}\n`,
    );
  if (unexpected.length > 0)
    fail(`Unlisted production advisories:\n${unexpected.map((line) => `  ${line}`).join("\n")}`);
  process.stderr.write(
    `Release artifacts: npm sha256 ${npmDigest}, standalone sha256 ${standaloneDigest}.\n` +
      `Production closures: ${digests.join(", ")}.\n` +
      `${known.size} policy advisories disclosed; production advisories in both channels are covered; policy valid until ${policy.expiresAt}.\n`,
  );
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
