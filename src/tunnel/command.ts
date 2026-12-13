import { fileURLToPath } from "node:url";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function mcpServerCommand(): string {
  const server = fileURLToPath(
    import.meta.resolve("@wonderwhy-er/desktop-commander/dist/index.js"),
  );
  const guard = fileURLToPath(new URL("./mcp-guard.js", import.meta.url));
  return [process.execPath, guard, server, "--no-onboarding"].map(shellQuote).join(" ");
}
