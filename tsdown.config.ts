import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/bin/rdc.ts", "src/bin/mcp-guard.ts"],
  outDir: "dist/bin",
  platform: "neutral",
  target: "esnext",
  format: "esm",
  fixedExtension: false,
  clean: true,
  deps: { neverBundle: [/^node:/] },
});
