import { fileURLToPath } from "node:url";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function mcpServerCommand(): string {
  const guard = import.meta.url.startsWith("file:///$bunfs/")
    ? "__mcp"
    : fileURLToPath(
        new URL(
          import.meta.url.endsWith(".ts") ? "../bin/mcp-guard.ts" : "./mcp-guard.js",
          import.meta.url,
        ),
      );
  return [process.execPath, guard, "--no-onboarding"].map(shellQuote).join(" ");
}
