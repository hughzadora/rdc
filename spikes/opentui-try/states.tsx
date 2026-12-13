/** Edge states: long tool names and log lines, an empty activity feed, and a
 * failed read. Renders each state at a fixed width so the layout can be judged
 * from a captured frame. Usage: bun states.tsx <state> <cols> <rows> <out>
 */
import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
import { writeFileSync } from "node:fs";

const C = {
  bg: "#0b0f14", panel: "#111827", border: "#334155", text: "#e5e7eb",
  muted: "#94a3b8", ok: "#4ade80", warn: "#fbbf24", bad: "#f87171", accent: "#38bdf8",
};

const LONG_TOOL = "read_multiple_files_with_a_deliberately_overlong_upstream_tool_name";
const LONG_LINE =
  "/srv/projects/very/deeply/nested/directory/structure/that/keeps/going/and/going/" +
  "components/some-really-long-component-name/source/index.tsx:1284:17 — " +
  "this line is deliberately longer than the viewport so the truncation rule is visible";

function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={C.bg}>
      <box backgroundColor={C.panel} paddingLeft={1} height={1}>
        <text>
          <span fg={C.ok} attributes={1}>RDC</span>
          <span fg={C.text}>{`  ·  ${title}`}</span>
        </text>
      </box>
      <box flexDirection="column" padding={1} gap={1}>{children}</box>
    </box>
  );
}

/** Truncate to a fixed cell budget with an explicit ellipsis. Terminal text has
 * no reflow, so a silent cut looks like a corrupt value. */
function fit(value: string, cells: number): string {
  if (value.length <= cells) return value.padEnd(cells);
  return `${value.slice(0, cells - 1)}…`;
}

function LongRows() {
  const rows = [
    ["22:31:02", LONG_TOOL, "succeeded", "41 ms"],
    ["22:31:04", "read_file", "succeeded", "12 ms"],
    ["22:31:07", "start_process", "failed", "2.0 s"],
  ];
  return (
    <Frame title="Activity · long values">
      <box flexDirection="column" border borderColor={C.border} paddingLeft={1} paddingRight={1}>
        <text fg={C.muted}>{"TIME      TOOL                                       OUTCOME     DURATION"}</text>
        {rows.map(([t, tool, o, d]) => (
          <text key={t}>
            <span fg={C.text}>{t.padEnd(10)}</span>
            <span fg={C.text}>{fit(tool, 43)}</span>
            <span fg={o === "succeeded" ? C.ok : C.bad}>{o.padEnd(12)}</span>
            <span fg={C.muted}>{d}</span>
          </text>
        ))}
      </box>
      <box flexDirection="column" border borderColor={C.border} padding={1}>
        <text fg={C.muted}>DETAIL · error text</text>
        <text fg={C.text}>{fit(LONG_LINE, 92)}</text>
        <text fg={C.muted}>{"… truncated · full text available with [o] open in pager"}</text>
      </box>
    </Frame>
  );
}

function Empty() {
  return (
    <Frame title="Activity · empty">
      <box flexDirection="column" border borderColor={C.border} padding={2} alignItems="center" gap={1}>
        <text fg={C.muted} attributes={1}>No tool calls yet</text>
        <text fg={C.muted}>The service is running and the Tunnel is connected.</text>
        <text fg={C.muted}>Ask the Plugin to call a Desktop Commander tool to see activity here.</text>
        <text fg={C.accent}>{"[v] verify a Plugin call   [j] open the journal"}</text>
      </box>
    </Frame>
  );
}

function ErrorState() {
  return (
    <Frame title="Activity · read failed">
      <box flexDirection="column" border borderColor={C.bad} padding={1} gap={1}>
        <text fg={C.bad} attributes={1}>Could not read the service journal</text>
        <text fg={C.text}>journalctl exited with status 1</text>
        <text fg={C.muted}>{"stderr: Failed to connect to bus: No such file or directory"}</text>
        <text fg={C.muted}>The service state below was read from the unit file and may be stale.</text>
        <text fg={C.accent}>{"[r] retry   [c] copy diagnostic   [l] view raw journal"}</text>
      </box>
      <box flexDirection="column" border borderColor={C.border} paddingLeft={1}>
        <text>
          <span fg={C.muted}>{"service   "}</span>
          <span fg={C.ok}>{"active"}</span>
          <span fg={C.muted}>{"   last event 4m ago   source "}</span>
          <span fg={C.warn}>{"unit file"}</span>
        </text>
      </box>
    </Frame>
  );
}

const [state, colsArg, rowsArg, out] = process.argv.slice(2);
const width = Number(colsArg ?? 120);
const height = Number(rowsArg ?? 24);
const renderer = await createCliRenderer({ exitOnCtrlC: true });
const Screen = state === "empty" ? <Empty /> : state === "error" ? <ErrorState /> : <LongRows />;
createRoot(renderer).render(<box width={width} height={height}>{Screen}</box>);
await new Promise((r) => setTimeout(r, 600));
writeFileSync(
  out ?? `states-${state}.json`,
  JSON.stringify({ width, height, lines: renderer.currentRenderBuffer.getSpanLines() }),
);
renderer.destroy();
