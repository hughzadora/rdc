import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
const renderer = await createCliRenderer({ exitOnCtrlC: true });
createRoot(renderer).render(
  <box flexDirection="column" width="100%" height="100%">
    <box flexDirection="row" height={5} gap={1}>
      <box flexDirection="column" flexGrow={1} borderStyle="rounded" paddingLeft={1}>
        <text fg="#94a3b8">SERVICE</text>
        <text fg="#4ade80"><b>running</b></text>
        <text fg="#94a3b8">uptime 5d</text>
      </box>
    </box>
  </box>
);
await new Promise(r=>setTimeout(r,500));
const lines = renderer.currentRenderBuffer.getSpanLines();
for (const l of lines) console.log(l.spans.map(s=>s.text).join(""));
renderer.destroy();
