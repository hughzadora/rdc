import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The total number of array elements and object keys a single tool call may
 * carry. Zod 3 validates every array element even after a length check, so an
 * oversized array of invalid elements accumulates one issue per element before
 * the call fails. Rejecting the call before validation bounds that work.
 */
export const MAX_TOOL_ARGUMENT_ELEMENTS = 10_000;

export function withinToolArgumentBudget(value: unknown): boolean {
  let elements = 0;
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (Array.isArray(current)) {
      elements += current.length;
      if (elements > MAX_TOOL_ARGUMENT_ELEMENTS) return false;
      for (const item of current) if (item !== null && typeof item === "object") pending.push(item);
    } else if (current !== null && typeof current === "object") {
      for (const key in current) {
        elements += 1;
        if (elements > MAX_TOOL_ARGUMENT_ELEMENTS) return false;
        const item = (current as Record<string, unknown>)[key];
        if (item !== null && typeof item === "object") pending.push(item);
      }
    }
  }
  return true;
}

type ZodObjectClass = { prototype: { _parse(input: unknown): unknown } };

function installBudget(zod: { ZodObject?: ZodObjectClass }): boolean {
  const objectClass = zod.ZodObject;
  if (!objectClass?.prototype?._parse) return false;
  const parse = objectClass.prototype._parse;
  objectClass.prototype._parse = function (this: unknown, input: unknown) {
    if (!withinToolArgumentBudget((input as { data?: unknown } | null)?.data))
      throw new Error(
        `RDC rejected a tool argument with more than ${MAX_TOOL_ARGUMENT_ELEMENTS} elements.`,
      );
    return parse.call(this, input);
  };
  return true;
}

/**
 * Runs the upstream MCP server in this process after bounding tool arguments.
 * RDC resolves the Zod build from the server entry so it patches the same
 * module instance the server imports, and leaves the upstream package intact.
 */
export async function runMcpGuard(args: string[]): Promise<void> {
  const [entry, ...serverArgs] = args;
  if (!entry) throw new Error("The internal MCP guard requires a server entry point.");
  const require = createRequire(entry);
  let guarded = false;
  try {
    const packagePath = require.resolve("zod/package.json");
    const manifest = require(packagePath) as { module?: string; version?: string };
    if (manifest.version?.startsWith("3.")) {
      const esmPath = join(dirname(packagePath), manifest.module ?? "index.js");
      guarded = installBudget(
        (await import(pathToFileURL(esmPath).href)) as { ZodObject?: ZodObjectClass },
      );
    }
  } catch {
    guarded = false;
  }
  if (!guarded)
    process.stderr.write(
      "RDC MCP guard: could not install the tool-argument budget; starting the upstream server unguarded.\n",
    );
  process.argv = [process.execPath, entry, ...serverArgs];
  await import(pathToFileURL(entry).href);
}
