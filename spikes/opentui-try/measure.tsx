import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
const t0 = performance.now();
const renderer = await createCliRenderer({ exitOnCtrlC: true });
const root = createRoot(renderer);
root.render(
  <box flexDirection="column" borderStyle="rounded" borderColor="#4ade80" padding={1} width="100%">
    <text fg="#4ade80"><b>RDC CONTROL CENTER</b></text>
    <text fg="#94a3b8">Service: running   Tunnel: ok   MCP: ready</text>
    <box flexDirection="row" gap={2}><text fg="#38bdf8">▁▂▃▅▇█▇▅▃▂▁</text><text>CPU 12%  MEM 240MB</text></box>
  </box>,
);
await new Promise(r => setTimeout(r, 300));
process.stderr.write(`STARTUP_MS=${(performance.now() - t0).toFixed(1)} RSS_MB=${(process.memoryUsage().rss / 1048576).toFixed(1)}`);
root.unmount(); renderer.destroy();
