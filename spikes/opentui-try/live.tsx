import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
const ACTIVITY = [
  { time: "22:31:02", tool: "read_file", outcome: "succeeded", duration: "41 ms" },
  { time: "22:31:04", tool: "edit_block", outcome: "succeeded", duration: "12 ms" },
  { time: "22:31:07", tool: "start_process", outcome: "succeeded", duration: "2.0 s" },
  { time: "22:31:11", tool: "read_multiple_files", outcome: "rejected", duration: "0 ms" },
  { time: "22:31:14", tool: "write_file", outcome: "failed", duration: "8 ms" },
];
const C = { bg:"#0b0f14", panel:"#111827", border:"#334155", text:"#e5e7eb", muted:"#94a3b8", ok:"#4ade80", warn:"#fbbf24", bad:"#f87171", accent:"#38bdf8" };
const color = (o: string) => o === "succeeded" ? C.ok : (o === "failed" || o === "rejected") ? C.bad : C.warn;
const renderer = await createCliRenderer({ exitOnCtrlC: true });
const root = createRoot(renderer);
const cards = [
  { label: "SERVICE", value: "running", color: C.ok },
  { label: "TUNNEL", value: "connected", color: C.ok },
  { label: "MCP ENDPOINT", value: "ready", color: C.ok },
  { label: "LAST VERIFIED PLUGIN CALL", value: "never", color: C.warn },
];
root.render(
  <box flexDirection="column" width="100%" height="100%" backgroundColor={C.bg}>
    <box height={3} backgroundColor={C.panel} paddingLeft={1} paddingTop={1}>
      <text fg={C.ok}><b>RDC CONTROL CENTER</b></text><text fg={C.muted}>   source: journal (spike fixture)</text>
    </box>
    <box flexDirection="row" height={5} paddingLeft={1} paddingTop={1} gap={1}>
      {cards.map(c => (
        <box key={c.label} flexDirection="column" flexGrow={1} borderStyle="rounded" borderColor={C.border} paddingLeft={1}>
          <text fg={C.muted}>{c.label}</text><text fg={c.color}><b>{c.value}</b></text>
        </box>
      ))}
    </box>
    <box flexDirection="row" flexGrow={1} padding={1} gap={1}>
      <box flexDirection="column" flexGrow={2} borderStyle="rounded" borderColor={C.border} paddingLeft={1}>
        <text fg={C.text}><b>Activity</b></text>
        <box flexDirection="row" gap={2}><text fg={C.muted}>time      </text><text fg={C.muted}>tool                </text><text fg={C.muted}>outcome  </text><text fg={C.muted}>duration</text></box>
        {ACTIVITY.map((r,i)=>(
          <box key={i} flexDirection="row" gap={2}>
            <text fg={C.muted}>{r.time}  </text><text fg={C.text}>{r.tool.padEnd(20)}</text><text fg={color(r.outcome)}>{r.outcome.padEnd(9)}</text><text fg={C.text}>{r.duration}</text>
          </box>
        ))}
      </box>
      <box flexDirection="column" flexGrow={1} borderStyle="rounded" borderColor={C.border} paddingLeft={1}>
        <text fg={C.text}><b>Throughput</b></text><text fg={C.accent}>▁▂▃▅▇█▇▅▃▂▁▂▄▆█▆▄▂▁</text><text> </text>
        <text fg={C.text}><b>Selected event</b></text><text fg={C.text}>read_file</text>
        <text fg={C.muted}>outcome: succeeded</text><text fg={C.muted}>duration: 41 ms</text>
        <text fg={C.muted}>source: proxy event</text><text fg={C.muted}>session 3f2a</text>
      </box>
    </box>
  </box>,
);
setTimeout(() => { root.unmount(); renderer.destroy(); }, 4000);
