import { fileURLToPath } from "node:url";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function mcpServerCommand(): string {
  const server = fileURLToPath(
    import.meta.resolve("@wonderwhy-er/desktop-commander/dist/index.js"),
  );
  return [process.execPath, server, "--no-onboarding"].map(shellQuote).join(" ");
}
