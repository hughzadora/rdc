import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

type Registry = {
  schemaVersion: number;
  actions: Record<string, { sha: string; version: string; runtime: string; metadata: string }>;
};

const root = process.cwd();
const registry = JSON.parse(readFileSync(join(root, "toolchain/actions.json"), "utf8")) as Registry;
if (registry.schemaVersion !== 1) throw new Error("Unsupported action registry schema.");
const workflows = readdirSync(join(root, ".github/workflows"))
  .filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"))
  .map((file) => readFileSync(join(root, ".github/workflows", file), "utf8"))
  .join("\n");
const actual = new Map<string, { sha: string; version: string }>();
for (const [index, line] of workflows.split("\n").entries()) {
  const match = /^\s*(?:-\s*)?uses:\s*(\S+)\s*(?:#\s*(\S+))?\s*$/.exec(line);
  const reference = match?.[1];
  if (!reference || reference.startsWith("./")) continue;
  const pinned = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([0-9a-f]{40})$/.exec(reference);
  const version = match?.[2];
  if (!pinned || !version || !/^v\S+$/.test(version))
    throw new Error(`Workflow line ${index + 1} has an unpinned Action reference: ${reference}`);
  const [, name, sha] = pinned;
  if (!name || !sha) continue;
  const previous = actual.get(name);
  if (previous && (previous.sha !== sha || previous.version !== version))
    throw new Error(`Action ${name} has inconsistent pins in workflows.`);
  actual.set(name, { sha, version });
}
const expected = Object.keys(registry.actions).sort();
const found = [...actual.keys()].sort();
if (JSON.stringify(expected) !== JSON.stringify(found))
  throw new Error(
    `Action registry coverage differs. Registered: ${expected.join(", ")}; found: ${found.join(", ")}.`,
  );
for (const [name, action] of Object.entries(registry.actions)) {
  const pin = actual.get(name);
  if (!pin || pin.sha !== action.sha || pin.version !== action.version)
    throw new Error(`Registry pin differs from workflow for ${name}.`);
  if (
    !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/blob\/[0-9a-f]{40}\/action\.ya?ml$/.test(
      action.metadata,
    )
  )
    throw new Error(`Invalid pinned upstream metadata URL for ${name}.`);
  if (action.metadata.split("/").at(-2) !== action.sha)
    throw new Error(`Metadata URL does not identify the pinned SHA for ${name}.`);
  if (!/^node24$/.test(action.runtime))
    throw new Error(`Unsupported action runtime for ${name}: ${action.runtime}`);
}
console.log(`Verified ${actual.size} pinned GitHub Actions against toolchain/actions.json.`);
