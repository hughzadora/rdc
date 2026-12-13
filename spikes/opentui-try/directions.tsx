/** #49 visual directions: three genuinely different operator experiences over the
 * same fixture, plus the full screen set for the recommended direction.
 *
 *   A "Instrument panel"  — card grid, gauges, sparklines; btop-adjacent density.
 *   B "Workbench"         — table-first master/detail, minimal chrome, log-explorer feel.
 *   C "Signal timeline"   — chronological river, event-centric, provenance-forward.
 *
 * Every screen labels its data source. The fixture mirrors the event contract in
 * docs/design/v0.0.4/observability.md and is never presented as live data.
 */
export const OUTCOME = {
  succeeded: "#4ade80",
  failed: "#f87171",
  tool_error: "#f87171",
  cancelled: "#fbbf24",
  rejected: "#fb923c",
  unknown: "#94a3b8",
} as const;

export type Outcome = keyof typeof OUTCOME;

export type Event = {
  time: string;
  tool: string;
  outcome: Outcome;
  duration: string;
  requestId: string;
};

export const EVENTS: Event[] = [
  { time: "22:31:02", tool: "read_file", outcome: "succeeded", duration: "41 ms", requestId: "9" },
  { time: "22:31:04", tool: "edit_block", outcome: "succeeded", duration: "12 ms", requestId: "10" },
  {
    time: "22:31:07",
    tool: "start_process",
    outcome: "succeeded",
    duration: "2.0 s",
    requestId: "11",
  },
  {
    time: "22:31:11",
    tool: "read_multiple_files",
    outcome: "rejected",
    duration: "0 ms",
    requestId: "12",
  },
  { time: "22:31:14", tool: "write_file", outcome: "failed", duration: "8 ms", requestId: "15" },
  {
    time: "22:31:19",
    tool: "list_directory",
    outcome: "succeeded",
    duration: "6 ms",
    requestId: "16",
  },
  {
    time: "22:31:26",
    tool: "start_process",
    outcome: "cancelled",
    duration: "1.2 s",
    requestId: "17",
  },
];

export const SOURCE = "journal · fixture";

/* ------------------------------------------------------------------ A: cards */

export const A = {
  bg: "#0b0f14",
  panel: "#111827",
  raised: "#0f1621",
  border: "#334155",
  text: "#e5e7eb",
  muted: "#94a3b8",
  accent: "#38bdf8",
  focus: "#60a5fa",
};

function ACard({
  label,
  value,
  color,
  hint,
}: {
  label: string;
  value: string;
  color: string;
  hint: string;
}) {
  return (
    <box
      flexDirection="column"
      flexGrow={1}
      borderStyle="rounded"
      borderColor={A.border}
      backgroundColor={A.raised}
      paddingLeft={1}
      paddingRight={1}
    >
      <text fg={A.muted}>{label}</text>
      <text fg={color}>
        <b>{value}</b>
      </text>
      <text fg={A.muted}>{hint}</text>
    </box>
  );
}

export function DirectionA({ width }: { width: number }) {
  const compact = width < 92;
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={A.bg}>
      <box flexDirection="row" backgroundColor={A.panel} paddingLeft={1} height={1} gap={1}>
        <text fg={A.accent}>
          <b>RDC</b>
        </text>
        <text fg={A.muted}>Control Center</text>
        <text fg={A.muted}> · Overview · Activity · Diagnostics</text>
        <text fg={A.muted}> source: {SOURCE}</text>
      </box>
      <box flexDirection="row" paddingLeft={1} paddingTop={1} gap={1} height={5}>
        <ACard label="SERVICE" value="running" color={OUTCOME.succeeded} hint="uptime 5d 04h" />
        <ACard label="TUNNEL" value="connected" color={OUTCOME.succeeded} hint="poll 2s ago" />
        <ACard label="MCP ENDPOINT" value="ready" color={OUTCOME.succeeded} hint="24 tools" />
        <ACard
          label="PLUGIN VERIFIED"
          value="never"
          color={OUTCOME.cancelled}
          hint="press v to arm"
        />
      </box>
      <box flexDirection={compact ? "column" : "row"} flexGrow={1} padding={1} gap={1}>
        <box
          flexDirection="column"
          flexGrow={2}
          borderStyle="rounded"
          borderColor={A.border}
          paddingLeft={1}
        >
          <text fg={A.text}>
            <b>Live activity</b>
          </text>
          <text fg={A.muted}>time tool outcome duration</text>
          {EVENTS.slice(0, compact ? 3 : 6).map((event, index) => (
            <box key={index} flexDirection="row" gap={2}>
              <text fg={A.muted}>{event.time}</text>
              <text fg={index === 3 ? A.accent : A.text}>{event.tool.padEnd(20)}</text>
              <text fg={OUTCOME[event.outcome]}>{event.outcome.padEnd(9)}</text>
              <text fg={A.text}>{event.duration}</text>
            </box>
          ))}
        </box>
        <box
          flexDirection="column"
          flexGrow={1}
          borderStyle="rounded"
          borderColor={A.border}
          paddingLeft={1}
        >
          <text fg={A.text}>
            <b>Calls / minute</b>
          </text>
          <text fg={A.accent}>▁▂▃▅▇█▇▅▃▂▁▂▄▆█▆▄▂▁▃▂</text>
          <text fg={A.muted}>p50 41 ms · p95 2.0 s</text>
          <text> </text>
          <text fg={A.text}>
            <b>Outcome mix</b>
          </text>
          <text>
            <span fg={OUTCOME.succeeded}>████████</span>
            <span fg={OUTCOME.failed}>██</span>
            <span fg={OUTCOME.cancelled}>█</span>
          </text>
          <text fg={A.muted}>73 ok · 18 failed · 9 other</text>
        </box>
      </box>
    </box>
  );
}

/* -------------------------------------------------------------- B: workbench */

export const B = {
  bg: "#0d0d0f",
  line: "#26262b",
  text: "#e8e8ea",
  muted: "#8a8a93",
  dim: "#5b5b63",
  accent: "#d7e3ff",
  focus: "#7aa2ff",
};

export function DirectionB({ width }: { width: number }) {
  const compact = width < 92;
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={B.bg}>
      <box flexDirection="row" paddingLeft={1} height={1} gap={2}>
        <text fg={B.accent}>
          <b>rdc</b>
        </text>
        <text fg={B.muted}>overview</text>
        <text fg={B.dim}>activity</text>
        <text fg={B.dim}>diagnostics</text>
        <text fg={B.dim}>source {SOURCE}</text>
      </box>
      <box flexDirection="row" paddingLeft={1} height={1} gap={2}>
        <text fg={B.text}>● service</text>
        <text fg={B.muted}>running 5d</text>
        <text fg={B.text}>● tunnel</text>
        <text fg={B.muted}>connected</text>
        <text fg={B.text}>○ plugin</text>
        <text fg={B.muted}>unverified</text>
      </box>
      <box flexDirection="row" flexGrow={1} paddingLeft={1} paddingTop={1} gap={2}>
        <box flexDirection="column" flexGrow={3}>
          <text fg={B.muted}>TIME TOOL OUTCOME DURATION ID</text>
          <text fg={B.line}>{"─".repeat(compact ? 44 : 68)}</text>
          {EVENTS.map((event, index) => (
            <box
              key={index}
              flexDirection="row"
              gap={2}
              backgroundColor={index === 4 ? "#1a1a1f" : undefined}
            >
              <text fg={B.muted}>{event.time}</text>
              <text fg={index === 4 ? B.focus : B.text}>{event.tool.padEnd(20)}</text>
              <text fg={OUTCOME[event.outcome]}>{event.outcome.padEnd(9)}</text>
              <text fg={B.text}>{event.duration.padEnd(7)}</text>
              <text fg={B.dim}>{event.requestId}</text>
            </box>
          ))}
        </box>
        {compact ? null : (
          <box flexDirection="column" flexGrow={2} borderStyle={["left"]} borderColor={B.line} paddingLeft={2}>
            <text fg={B.accent}>
              <b>write_file</b>
            </text>
            <text fg={OUTCOME.failed}>failed · 8 ms · id 15</text>
            <text> </text>
            <text fg={B.muted}>session 3f2a</text>
            <text fg={B.muted}>error code -32603</text>
            <text fg={B.muted}>arguments not recorded</text>
            <text> </text>
            <text fg={B.dim}>[o] journal [c] copy id [esc] back</text>
          </box>
        )}
      </box>
    </box>
  );
}

/* --------------------------------------------------------- C: signal timeline */

export const C = {
  bg: "#101012",
  rail: "#2a2a30",
  text: "#f2f2f4",
  muted: "#9a9aa4",
  dim: "#64646e",
  ok: "#7ee2a8",
  bad: "#ff8a8a",
  warn: "#ffd479",
  accent: "#a5b4fc",
};

export function DirectionC({ width }: { width: number }) {
  const compact = width < 92;
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={C.bg}>
      <box flexDirection="row" paddingLeft={1} height={1} gap={1}>
        <text fg={C.accent}>
          <b>RDC</b>
        </text>
        <text fg={C.text}>signal</text>
        <text fg={C.dim}>· last 24h · source {SOURCE}</text>
      </box>
      <box flexDirection="row" paddingLeft={1} height={1} gap={2}>
        <text fg={C.ok}>service up</text>
        <text fg={C.ok}>tunnel up</text>
        <text fg={C.warn}>plugin unverified</text>
        <text fg={C.muted}>3 outcomes need attention</text>
      </box>
      <box flexDirection="row" flexGrow={1} paddingLeft={1} paddingTop={1} gap={2}>
        <box flexDirection="column" flexGrow={3}>
          <text fg={C.muted}>22:30 ──────────────────────────────────────────</text>
          {EVENTS.map((event, index) => {
            const attention =
              event.outcome === "failed" ||
              event.outcome === "rejected" ||
              event.outcome === "cancelled";
            return (
              <box key={index} flexDirection="row" gap={1}>
                <text fg={C.dim}>{event.time}</text>
                <text fg={attention ? OUTCOME[event.outcome] : C.rail}>
                  {attention ? "◆" : "·"}
                </text>
                <text fg={index === 4 ? C.text : C.muted}>{event.tool.padEnd(compact ? 16 : 20)}</text>
                <text fg={OUTCOME[event.outcome]}>{event.outcome}</text>
                <text fg={C.dim}>{event.duration}</text>
              </box>
            );
          })}
          <text fg={C.muted}>22:32 ──────────────────────────────────────────</text>
        </box>
        {compact ? null : (
          <box flexDirection="column" flexGrow={2} backgroundColor="#17171b" paddingLeft={2} paddingRight={1}>
            <text fg={C.accent}>needs attention</text>
            <text> </text>
            <text fg={OUTCOME.failed}>write_file failed</text>
            <text fg={C.muted}>id 15 · 8 ms · error -32603</text>
            <text fg={OUTCOME.rejected}>read_multiple_files rejected</text>
            <text fg={C.muted}>id 12 · argument budget</text>
            <text fg={OUTCOME.cancelled}>start_process cancelled</text>
            <text fg={C.muted}>id 17 · by client</text>
            <text> </text>
            <text fg={C.dim}>[enter] inspect [o] journal</text>
          </box>
        )}
      </box>
    </box>
  );
}
