#!/usr/bin/env bun
import { runMcpGuard } from "../tunnel/guard.js";

try {
  await runMcpGuard();
} catch (error) {
  process.stderr.write(
    `RDC MCP guard: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
