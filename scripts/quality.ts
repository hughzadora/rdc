#!/usr/bin/env bun
/**
 * RDC quality gate: runs local Semgrep with anti-bypass rules.
 *
 *   scripts/quality.ts [--root <dir>] [--config <yaml>] [--command <semgrep>]
 *                    [--exclude <dir>]... [--json]
 *
 * Exit codes: 0 pass, 1 check failure, 2 usage error.
 */
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { extname, join, relative, resolve as resolvePath, sep } from "node:path";

/** The scanner version the rules were qualified against. */
const SEMGREP_VERSION = "1.189.0";

/** The rule ids this runner knows how to qualify. */
const RULES = [
  "rdc-no-swallowed-error",
  "rdc-no-fake-success",
  "rdc-no-fake-success-expression",
  "rdc-no-test-weakening",
  "rdc-no-type-bypass",
  "rdc-no-inline-suppression",
  "rdc-no-project-path-in-reusable-code",
  "rdc-no-floating-promise",
];

/** The rule config shipped with this repository. */
const DEFAULT_RULES_CONFIG = join(import.meta.dir, "..", "security", "semgrep-rules.yaml");

type Finding = { rule: string; path: string; line: number; message: string };
type ScanOutcome = { findings: Finding[]; error?: string };

type ScanOptions = {
  root?: string;
  config?: string;
  exclude?: string[];
  env?: NodeJS.ProcessEnv;
  command?: string;
};

type SemgrepError = { message?: unknown; code?: unknown; type?: unknown };
type SemgrepResult = {
  check_id?: unknown;
  path?: unknown;
  start?: { line?: unknown };
  extra?: { message?: unknown };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function describeError(error: SemgrepError): string {
  const code = typeof error.code === "number" ? ` (code ${error.code})` : "";
  const message = typeof error.message === "string" ? error.message : JSON.stringify(error);
  return `${message}${code}`;
}

function describeTargets(targets: string[], root: string): string {
  const scanned = targets.map((target) => resolvePath(root, target));
  return scanned.length === 0 ? "(no targets)" : scanned.join(", ");
}

/**
 * Interpret one Semgrep run. This is pure so controlled failure cases can be
 * exercised without a real scanner; `scan` supplies the process result.
 *
 * Clean outcomes are exactly:
 *   - exit 0, no findings, no errors, no skipped rules, nonempty scanned scope;
 *   - exit 1, findings, no errors, no skipped rules, nonempty scanned scope.
 *
 * Everything else is an error. In particular a nonempty `errors` array is
 * fatal even when Semgrep exits 0: `PartialParsing` means a target was not
 * fully analyzed, so a clean-looking result cannot be trusted.
 */
function interpretScan(
  status: number | null,
  stdout: string,
  stderr: string,
  targets: string[],
  options: ScanOptions = {},
): ScanOutcome {
  const root = options.root ?? process.cwd();
  if (status === null) {
    return {
      findings: [],
      error: `semgrep did not run: ${stderr.trim() || "no process status"}`,
    };
  }
  const output = stdout.trim();
  if (!output.startsWith("{")) {
    return {
      findings: [],
      error: `semgrep produced no JSON (exit ${status}): ${stderr.trim() || output || "empty output"}`,
    };
  }

  let body: unknown;
  try {
    body = JSON.parse(output);
  } catch (error) {
    return {
      findings: [],
      error: `semgrep JSON parse failed: ${(error as Error).message}`,
    };
  }
  if (!isRecord(body)) {
    return { findings: [], error: "semgrep JSON is not an object" };
  }
  if (body.version !== SEMGREP_VERSION) {
    return {
      findings: [],
      error: `semgrep version ${JSON.stringify(body.version)} does not match the pinned ${SEMGREP_VERSION}; upgrade deliberately and re-qualify the rule set`,
    };
  }

  const results = body.results;
  const errors = body.errors;
  const paths = body.paths;
  const skippedRules = body.skipped_rules;
  if (!Array.isArray(results)) {
    return { findings: [], error: "semgrep JSON has no results array" };
  }
  if (!Array.isArray(errors)) {
    return { findings: [], error: "semgrep JSON has no errors array" };
  }
  if (!isRecord(paths) || !Array.isArray(paths.scanned)) {
    return { findings: [], error: "semgrep JSON has no paths.scanned array" };
  }
  if (!Array.isArray(skippedRules)) {
    return { findings: [], error: "semgrep JSON has no skipped_rules array" };
  }

  if (errors.length > 0) {
    return {
      findings: [],
      error: `semgrep reported ${errors.length} error(s): ${errors
        .map((error) => describeError(isRecord(error) ? error : { message: error }))
        .join("; ")}`,
    };
  }
  if (skippedRules.length > 0) {
    return {
      findings: [],
      error: `semgrep skipped ${skippedRules.length} rule(s): ${skippedRules.join(", ")}`,
    };
  }
  if (status !== 0 && status !== 1) {
    return {
      findings: [],
      error: `semgrep exited ${status}: ${stderr.trim() || "unexpected scanner failure"}`,
    };
  }
  if (status === 0 && results.length > 0) {
    return {
      findings: [],
      error: `semgrep exited 0 but reported ${results.length} finding(s); the exit status and results contradict each other`,
    };
  }
  if (status === 1 && results.length === 0) {
    return {
      findings: [],
      error:
        "semgrep exited 1 but reported no findings; the exit status and results contradict each other",
    };
  }

  const findings: Finding[] = [];
  for (const [index, raw] of results.entries()) {
    if (!isRecord(raw)) {
      return { findings: [], error: `semgrep result ${index} is not an object` };
    }
    const result = raw as SemgrepResult;
    const rule =
      typeof result.check_id === "string" ? (result.check_id.split(".").pop() ?? "") : "";
    const path = result.path;
    const line = result.start?.line;
    if (!rule) return { findings: [], error: `semgrep result ${index} has no check_id` };
    if (typeof path !== "string" || path.length === 0) {
      return { findings: [], error: `semgrep result ${index} has no path` };
    }
    if (typeof line !== "number" || !Number.isInteger(line) || line < 1) {
      return { findings: [], error: `semgrep result ${index} has no positive start.line` };
    }
    findings.push({
      rule,
      path,
      line,
      message: typeof result.extra?.message === "string" ? result.extra.message : "",
    });
  }

  const scanned = paths.scanned.map(String);
  if (scanned.length === 0) {
    return {
      findings: [],
      error: `semgrep scanned no files for ${describeTargets(targets, root)}; an empty scan is not a pass`,
    };
  }
  const skipped = paths.skipped;
  if (skipped !== undefined) {
    if (!Array.isArray(skipped)) {
      return { findings: [], error: "semgrep JSON paths.skipped is not an array" };
    }
    if (skipped.length > 0) {
      return {
        findings: [],
        error: `semgrep skipped ${skipped.length} file(s): ${skipped
          .map((entry) =>
            isRecord(entry) ? String(entry.path ?? JSON.stringify(entry)) : String(entry),
          )
          .join(", ")}`,
      };
    }
  }

  const scannedAbs = scanned.map((path) => resolvePath(root, path));
  for (const target of targets) {
    const targetAbs = resolvePath(root, target);
    if (!existsSync(targetAbs)) {
      return { findings: [], error: `scan target does not exist: ${target}` };
    }
    if (lstatSync(targetAbs).isFile() !== true) {
      return {
        findings: [],
        error: `scan target must be a regular file, not a directory or symbolic link: ${target}; enumerate its source files`,
      };
    }
    if (!scannedAbs.includes(targetAbs)) {
      return {
        findings: [],
        error: `scan target was not scanned: ${target} (scanned ${scanned.length} file(s))`,
      };
    }
  }

  return { findings };
}

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

const MAX_STDERR_BYTES = 1024 * 1024;
const REPORT_SNIPPET_BYTES = 500;

const GIT_LIST = ["ls-files", "--cached", "--others", "--exclude-standard", "-z"];
const GIT_NOT_A_REPOSITORY = 128;

function isSourceFile(path: string): boolean {
  return SOURCE_EXTENSIONS.has(extname(path));
}

function enumerate(
  rootAbs: string,
  exclude: string[],
): { files: string[]; repositories: string[] } {
  const excluded = exclude.map((path) => resolvePath(rootAbs, path));
  const isExcluded = (absolute: string) =>
    excluded.some((path) => absolute === path || absolute.startsWith(`${path}${sep}`));
  const listed = listGitFiles(rootAbs);
  const files: string[] = [];
  for (const absolute of listed.files) {
    if (isExcluded(absolute) || !isSourceFile(absolute)) continue;
    if (lstatSync(absolute, { throwIfNoEntry: false })?.isFile() !== true) continue;
    files.push(absolute);
  }
  const repositories = [...listed.repositories, ...listGitLinks(rootAbs)].filter(
    (absolute) => !isExcluded(absolute),
  );
  return { files: files.sort(), repositories: [...new Set(repositories)].sort() };
}

function listGitFiles(rootAbs: string): { files: string[]; repositories: string[] } {
  let raw: string;
  try {
    raw = execFileSync("git", [...GIT_LIST, "--", rootAbs], {
      cwd: rootAbs,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const status = (error as { status?: number }).status;
    const stderr = String((error as { stderr?: Buffer | string }).stderr ?? "").trim();
    if (status === GIT_NOT_A_REPOSITORY) {
      throw new Error(
        `${rootAbs} is not a git work tree, so the repository's own ignore rules cannot decide what is source; ` +
          "point --root at a Git checkout",
      );
    }
    throw new Error(
      `git could not list files under ${rootAbs}: ${stderr || (error as Error).message}`,
    );
  }
  const files: string[] = [];
  const repositories: string[] = [];
  for (const entry of raw.split("\0")) {
    if (entry.length === 0) continue;
    if (entry.endsWith("/")) repositories.push(resolvePath(rootAbs, entry));
    else files.push(resolvePath(rootAbs, entry));
  }
  return { files, repositories };
}

const GIT_STAGE = ["ls-files", "--stage", "-z"];
const GITLINK_MODE = "160000";

function listGitLinks(rootAbs: string): string[] {
  let raw: string;
  try {
    raw = execFileSync("git", [...GIT_STAGE, "--", rootAbs], {
      cwd: rootAbs,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    throw new Error(`git could not list submodules under ${rootAbs}: ${(error as Error).message}`);
  }
  const links: string[] = [];
  for (const entry of raw.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0 || entry.slice(0, GITLINK_MODE.length) !== GITLINK_MODE) continue;
    links.push(resolvePath(rootAbs, entry.slice(tab + 1)));
  }
  return links.sort();
}

function readRuleIds(configPath: string, options: Pick<ScanOptions, "root"> = {}): string[] {
  const root = options.root ?? process.cwd();
  const text = readFileSync(resolvePath(root, configPath), "utf8");
  const matches = [...text.matchAll(/^\s*-\s*id:\s*([A-Za-z0-9_-]+)\s*$/gm)];
  return matches.map((match) => match[1]!);
}

function ruleConfigMismatch(
  config: string,
  options: Pick<ScanOptions, "root"> = {},
): { ok: boolean; message: string } | null {
  let configured: string[];
  try {
    configured = readRuleIds(config, options);
  } catch (error) {
    return {
      ok: false,
      message: `rule config ${config} is unreadable: ${(error as Error).message}`,
    };
  }
  const missing = RULES.filter((id) => !configured.includes(id));
  const extra = configured.filter((id) => !RULES.includes(id));
  if (missing.length === 0 && extra.length === 0) return null;
  return {
    ok: false,
    message: `rule config and RULES disagree: missing [${missing.join(", ")}], extra [${extra.join(", ")}]`,
  };
}

/**
 * Run the rules against targets and return findings.
 */
function scan(targets: string[], options: ScanOptions = {}): ScanOutcome {
  const root = options.root ?? process.cwd();
  const reportDir = mkdtempSync(join(tmpdir(), "rdc-quality-"));
  const report = join(reportDir, "semgrep.json");
  try {
    const args = [
      "scan",
      "--config",
      options.config ?? DEFAULT_RULES_CONFIG,
      "--json",
      "--output",
      report,
      "--quiet",
      "--error",
      "--disable-version-check",
      ...(options.exclude ?? []).flatMap((path) => ["--exclude", path]),
      ...targets,
    ];
    const res = spawnSync(options.command ?? "semgrep", args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, SEMGREP_SEND_METRICS: "off", ...options.env },
      maxBuffer: MAX_STDERR_BYTES,
    });
    if (res.error) return { findings: [], error: res.error.message };
    const stdout = res.stdout ?? "";
    let body: string;
    try {
      body = readFileSync(report, "utf8");
    } catch (error) {
      return {
        findings: [],
        error: `scanner wrote no report (exit ${res.status ?? "unknown"}): ${(error as Error).message}${
          stdout.trim() || res.stderr?.trim()
            ? `; output: ${(stdout.trim() || res.stderr?.trim() || "").slice(0, REPORT_SNIPPET_BYTES)}`
            : ""
        }`,
      };
    }
    return interpretScan(res.status, body, res.stderr ?? "", targets, { ...options, root });
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
}

/**
 * Scan a project's own source.
 *
 * The target set already excludes generated output, dependencies, and ignored
 * files, because it is what Git reports: only an explicit exclusion the caller
 * passes removes anything further. A gitlink is a failure rather than a silent
 * skip: Git lists the link and not the files inside it, so dropping it would
 * make an unscanned tree read as a clean one. Excluding the path records that
 * the separate repository is out of this gate's scope.
 */
function checkRepository(
  available = semgrepAvailable(),
  options: ScanOptions = {},
): { ok: boolean; message: string }[] {
  if (!available) {
    return [
      {
        ok: false,
        message:
          "semgrep is not installed; install Semgrep Community Edition (e.g. `uv tool install semgrep`) before running the quality gate",
      },
    ];
  }
  const root = options.root ?? process.cwd();
  const rootAbs = resolvePath(root);
  const config = options.config ?? DEFAULT_RULES_CONFIG;
  const mismatch = ruleConfigMismatch(config, { root });
  if (mismatch) return [mismatch];
  let listed: { files: string[]; repositories: string[] };
  try {
    listed = enumerate(rootAbs, options.exclude ?? []);
  } catch (error) {
    return [
      {
        ok: false,
        message: `cannot enumerate source files under ${root}: ${(error as Error).message}`,
      },
    ];
  }
  if (listed.repositories.length > 0) {
    return listed.repositories.map((absolute) => {
      const path = relative(rootAbs, absolute);
      return {
        ok: false,
        message:
          `${path} is a separate repository (a submodule or embedded checkout); this gate cannot vouch for content it did not scan. ` +
          `Run the gate in that repository, or pass --exclude ${path} to record it as out of scope`,
      };
    });
  }
  const files = listed.files;
  if (files.length === 0) {
    return [{ ok: false, message: "no source files found to scan" }];
  }
  const scanResult = scan(files, { ...options, root, config, exclude: [] });
  if (scanResult.error) {
    return [{ ok: false, message: `repository scan failed: ${scanResult.error}` }];
  }
  if (scanResult.findings.length > 0) {
    return scanResult.findings.map((f) => ({
      ok: false,
      message: `${f.path}:${f.line} ${f.rule}: ${f.message}`,
    }));
  }
  return [{ ok: true, message: "no anti-hardcoding or anti-bypass findings in the repository" }];
}

/** Whether the semgrep binary is runnable here. */
function semgrepAvailable(command = "semgrep"): boolean {
  const probe = spawnSync(command, ["--version"], { encoding: "utf8" });
  return !probe.error && probe.status === 0;
}

function usage(): number {
  console.error(
    "usage: scripts/quality.ts [--root <dir>] [--config <yaml>] [--command <semgrep>] [--exclude <dir>]... [--json]",
  );
  return 2;
}

function flagValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${flag} needs a value`);
  }
  return value;
}

function report(
  groups: Array<[string, { ok: boolean; message: string }[]]>,
  json: boolean,
): number {
  if (json) {
    const findings = groups.flatMap(([name, results]) =>
      results.map((r) => ({ gate: name, ...r })),
    );
    console.log(JSON.stringify({ ok: findings.every((r) => r.ok), findings }, null, 2));
    return findings.every((r) => r.ok) ? 0 : 1;
  }
  let anyFailed = false;
  for (const [name, results] of groups) {
    console.log(`\n--- ${name} ---`);
    for (const result of results) {
      if (result.ok) {
        console.log(`  OK  ${result.message}`);
      } else {
        console.log(`  FAIL  ${result.message}`);
        anyFailed = true;
      }
    }
  }
  return anyFailed ? 1 : 0;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) process.exit(usage());

  const options: ScanOptions = { exclude: [] };
  let json = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    switch (arg) {
      case "--root":
        options.root = flagValue(args, i, "--root");
        i++;
        break;
      case "--config":
        options.config = flagValue(args, i, "--config");
        i++;
        break;
      case "--command":
        options.command = flagValue(args, i, "--command");
        i++;
        break;
      case "--exclude":
        options.exclude!.push(flagValue(args, i, "--exclude"));
        i++;
        break;
      case "--json":
        json = true;
        break;
      default:
        console.error(`Unknown flag: ${arg}`);
        process.exit(usage());
    }
  }

  const result = checkRepository(semgrepAvailable(options.command), options);
  process.exit(report([["RDC anti-bypass rules", result]], json));
}
