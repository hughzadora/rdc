/**
 * RDC OpenTUI route prototype (spike, throwaway).
 *
 * Same fixture data and same layout intent as the Textual and web prototypes.
 * Uses OpenTUI's test renderer so the frame can be captured deterministically
 * (SVG + text) without a real terminal.
 */
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot } from "@opentui/react";
import { writeFileSync } from "node:fs";

const ACTIVITY = [
  { time: "22:31:02", tool: "read_file", outcome: "succeeded", duration: "41 ms" },
  { time: "22:31:04", tool: "edit_block", outcome: "succeeded", duration: "12 ms" },
  { time: "22:31:07", tool: "start_process", outcome: "succeeded", duration: "2.0 s" },
  { time: "22:31:11", tool: "read_multiple_files", outcome: "rejected", duration: "0 ms" },
  { time: "22:31:14", tool: "write_file", outcome: "failed", duration: "8 ms" },
];
const SPARK = "▁▂▃▅▇█▇▅▃▂▁▂▄▆█▆▄▂▁";

const COLORS = {
  bg: "#0b0f14",
  panel: "#111827",
  border: "#334155",
  text: "#e5e7eb",
  muted: "#94a3b8",
  ok: "#4ade80",
  warn: "#fbbf24",
  bad: "#f87171",
  accent: "#38bdf8",
};

function outcomeColor(outcome: string): string {
  if (outcome === "succeeded") return COLORS.ok;
  if (outcome === "rejected" || outcome === "failed") return COLORS.bad;
  return COLORS.warn;
}

function App({ width, height }: { width: number; height: number }) {
  const compact = width < 90;
  const cards = [
    { label: "SERVICE", value: "running", color: COLORS.ok },
    { label: "TUNNEL", value: "connected", color: COLORS.ok },
    { label: "MCP ENDPOINT", value: "ready", color: COLORS.ok },
    { label: "LAST VERIFIED PLUGIN CALL", value: "never", color: COLORS.warn },
  ];
  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={COLORS.bg}>
      <box height={3} backgroundColor={COLORS.panel} paddingLeft={1} paddingTop={1}>
        <text fg={COLORS.ok}>
          <b>RDC CONTROL CENTER</b>
        </text>
        <text fg={COLORS.muted}>   source: journal (spike fixture)</text>
      </box>
      <box flexDirection="row" height={5} paddingLeft={1} paddingTop={1} gap={1}>
        {cards.map((card) => (
          <box
            key={card.label}
            flexDirection="column"
            flexGrow={1}
            borderStyle="rounded"
            borderColor={COLORS.border}
            paddingLeft={1}
          >
            <text fg={COLORS.muted}>{compact ? card.label.split(" ")[0] : card.label}</text>
            <text fg={card.color}>
              <b>{card.value}</b>
            </text>
          </box>
        ))}
      </box>
      <box flexDirection={compact ? "column" : "row"} flexGrow={1} padding={1} gap={1}>
        <box
          flexDirection="column"
          flexGrow={2}
          borderStyle="rounded"
          borderColor={COLORS.border}
          paddingLeft={1}
        >
          <text fg={COLORS.text}>
            <b>Activity</b>
          </text>
          <box flexDirection="row" gap={2}>
            <text fg={COLORS.muted}>time      </text>
            <text fg={COLORS.muted}>tool                </text>
            <text fg={COLORS.muted}>outcome  </text>
            <text fg={COLORS.muted}>duration</text>
          </box>
          {ACTIVITY.map((row, index) => (
            <box key={index} flexDirection="row" gap={2}>
              <text fg={COLORS.muted}>{row.time}  </text>
              <text fg={COLORS.text}>{row.tool.padEnd(20)}</text>
              <text fg={outcomeColor(row.outcome)}>{row.outcome.padEnd(9)}</text>
              <text fg={COLORS.text}>{row.duration}</text>
            </box>
          ))}
        </box>
        <box
          flexDirection="column"
          flexGrow={1}
          borderStyle="rounded"
          borderColor={COLORS.border}
          paddingLeft={1}
        >
          <text fg={COLORS.text}>
            <b>Throughput</b>
          </text>
          <text fg={COLORS.accent}>{SPARK}</text>
          <text> </text>
          <text fg={COLORS.text}>
            <b>Selected event</b>
          </text>
          <text fg={COLORS.text}>read_file</text>
          <text fg={COLORS.muted}>outcome: succeeded</text>
          <text fg={COLORS.muted}>duration: 41 ms</text>
          <text fg={COLORS.muted}>source: proxy event</text>
          <text fg={COLORS.muted}>session 3f2a</text>
        </box>
      </box>
    </box>
  );
}

async function render(width: number, height: number, name: string) {
  const setup = await createTestRenderer({ width, height, exitOnCtrlC: false });
  const root = createRoot(setup.renderer);
  root.render(<App width={width} height={height} />);
  await setup.flush();
  const text = setup.captureCharFrame();
  writeFileSync(`${name}.txt`, text);
  const spans = setup.captureSpans();
  writeFileSync(`${name}.spans.json`, JSON.stringify(spans));
  await setup.dispose();
  return text;
}

const text = await render(120, 34, "overview-120x34");
await render(72, 24, "overview-72x24");
console.log(text);
