#!/usr/bin/env node
import { runMcpGuard } from "../tunnel/guard.js";

try {
  await runMcpGuard(process.argv.slice(2));
} catch (error) {
  process.stderr.write(
    `RDC MCP guard: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
