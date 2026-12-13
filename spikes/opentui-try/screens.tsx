/** RDC OpenTUI multi-screen prototype (spike). Screens: Overview, Activity,
 * Event detail, Diagnostics, Command palette. Data is a labelled fixture that
 * mirrors the event contract in docs/design/v0.0.4/observability.md. */

export const C = {
  bg: "#0b0f14", panel: "#111827", raised: "#0f1621", border: "#334155",
  text: "#e5e7eb", muted: "#94a3b8", ok: "#4ade80", warn: "#fbbf24",
  bad: "#f87171", accent: "#38bdf8", focus: "#60a5fa",
};
export type Outcome = "succeeded" | "failed" | "tool_error" | "cancelled" | "rejected" | "unknown";
export type Row = { time: string; tool: string; outcome: Outcome; duration: string; session: string };
export const ROWS: Row[] = [
  { time: "22:31:02", tool: "read_file", outcome: "succeeded", duration: "41 ms", session: "3f2a" },
  { time: "22:31:04", tool: "edit_block", outcome: "succeeded", duration: "12 ms", session: "3f2a" },
  { time: "22:31:07", tool: "start_process", outcome: "succeeded", duration: "2.0 s", session: "3f2a" },
  { time: "22:31:11", tool: "read_multiple_files", outcome: "rejected", duration: "0 ms", session: "3f2a" },
  { time: "22:31:14", tool: "write_file", outcome: "failed", duration: "8 ms", session: "3f2a" },
  { time: "22:31:19", tool: "list_directory", outcome: "succeeded", duration: "6 ms", session: "3f2a" },
  { time: "22:31:26", tool: "start_process", outcome: "cancelled", duration: "1.2 s", session: "3f2a" },
];
export const outcomeColor = (o: string) =>
  o === "succeeded" ? C.ok : o === "failed" || o === "tool_error" || o === "rejected" ? C.bad : C.warn;

function Header({ screen, tab }: { screen: string; tab: number }) {
  const tabs = ["Overview", "Activity", "Diagnostics"];
  return (
    <box flexDirection="column" backgroundColor={C.panel} paddingLeft={1}>
      <box flexDirection="row" gap={1} height={1}>
        <text fg={C.ok}><b>RDC</b></text>
        <text fg={C.muted}>·</text>
        <text fg={C.text}>{screen}</text>
        <text fg={C.muted}>                                    source: journal · fixture</text>
      </box>
      <box flexDirection="row" gap={2} height={1}>
        {tabs.map((t, i) => (
          <text key={t} fg={i === tab ? C.accent : C.muted}>
            {i === tab ? <b>{` ${t} `}</b> : ` ${t} `}
          </text>
        ))}
        <text fg={C.muted}>                         ? help   ⌘K palette   q quit</text>
      </box>
    </box>
  );
}

function Card({ label, value, color, hint }: { label: string; value: string; color: string; hint?: string }) {
  return (
    <box flexDirection="column" flexGrow={1} borderStyle="rounded" borderColor={C.border} paddingLeft={1} backgroundColor={C.raised}>
      <text fg={C.muted}>{label}</text>
      <text fg={color}><b>{value}</b></text>
      <text fg={C.muted}>{hint ?? " "}</text>
      <text> </text>
    </box>
  );
}

export function Overview({ width }: { width: number }) {
  const compact = width < 90;
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={C.bg}>
      <Header screen="Overview" tab={0} />
      <box flexDirection="row" height={7} paddingLeft={1} paddingTop={1} gap={1}>
        <Card label="SERVICE" value="running" color={C.ok} hint="uptime 5d" />
        <Card label="TUNNEL" value="connected" color={C.ok} hint="last poll 2s" />
        <Card label="MCP ENDPOINT" value="ready" color={C.ok} hint="tools 24" />
        <Card label="PLUGIN VERIFIED" value="never" color={C.warn} hint="run verify" />
      </box>
      <box flexDirection={compact ? "column" : "row"} flexGrow={1} padding={1} gap={1}>
        <box flexDirection="column" flexGrow={2} borderStyle="rounded" borderColor={C.border} paddingLeft={1}>
          <text fg={C.text}><b>Live activity</b></text>
          <box flexDirection="row" gap={2}>
            <text fg={C.muted}>time      </text><text fg={C.muted}>tool                </text>
            <text fg={C.muted}>outcome  </text><text fg={C.muted}>duration</text>
          </box>
          {ROWS.slice(0, 6).map((r, i) => (
            <box key={i} flexDirection="row" gap={2}>
              <text fg={C.muted}>{r.time}  </text>
              <text fg={i === 3 ? C.accent : C.text}>{r.tool.padEnd(20)}</text>
              <text fg={outcomeColor(r.outcome)}>{r.outcome.padEnd(9)}</text>
              <text fg={C.text}>{r.duration}</text>
            </box>
          ))}
        </box>
        <box flexDirection="column" flexGrow={1} borderStyle="rounded" borderColor={C.border} paddingLeft={1}>
          <text fg={C.text}><b>Calls / minute</b></text>
          <text fg={C.accent}>▁▂▃▅▇█▇▅▃▂▁▂▄▆█▆▄▂▁▃▂</text>
          <text fg={C.muted}>p50 41ms · p95 2.0s</text>
          <text> </text>
          <text fg={C.text}><b>Outcome mix (1h)</b></text>
          <text><span fg={C.ok}>████████</span><span fg={C.bad}>██</span><span fg={C.warn}>█</span></text>
          <text fg={C.muted}>73 ok · 18 failed · 9 other</text>
        </box>
      </box>
    </box>
  );
}

export function Activity() {
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={C.bg}>
      <Header screen="Activity" tab={1} />
      <box flexDirection="row" flexGrow={1} padding={1} gap={1}>
        <box flexDirection="column" flexGrow={3} borderStyle="rounded" borderColor={C.border} paddingLeft={1}>
          <text fg={C.text}><b>Activity</b><span fg={C.muted}>  filter: all · outcome: any</span></text>
          <box flexDirection="row" gap={2}>
            <text fg={C.muted}>time      </text><text fg={C.muted}>tool                </text>
            <text fg={C.muted}>outcome  </text><text fg={C.muted}>duration  </text><text fg={C.muted}>session</text>
          </box>
          {ROWS.map((r, i) => (
            <box key={i} flexDirection="row" gap={2} backgroundColor={i === 4 ? "#0f2233" : undefined}>
              <text fg={C.muted}>{r.time}  </text>
              <text fg={i === 4 ? C.accent : C.text}>{r.tool.padEnd(20)}</text>
              <text fg={outcomeColor(r.outcome)}>{r.outcome.padEnd(9)}</text>
              <text fg={C.text}>{r.duration.padEnd(9)}</text>
              <text fg={C.muted}>{r.session}</text>
            </box>
          ))}
        </box>
        <box flexDirection="column" flexGrow={2} borderStyle="rounded" borderColor={C.focus} paddingLeft={1} backgroundColor={C.raised}>
          <text fg={C.text}><b>Event detail</b></text>
          <text fg={C.muted}>write_file</text>
          <text fg={C.bad}>failed · 8 ms</text>
          <text> </text>
          <text fg={C.muted}>request id</text><text fg={C.text}>15</text>
          <text fg={C.muted}>session</text><text fg={C.text}>3f2a</text>
          <text fg={C.muted}>error code</text><text fg={C.text}>-32603</text>
          <text> </text>
          <text fg={C.muted}>Arguments and file contents are not</text>
          <text fg={C.muted}>recorded by design.</text>
          <text> </text>
          <text fg={C.accent}>[o] open journal   [c] copy id   [esc] back</text>
        </box>
      </box>
    </box>
  );
}

export function Diagnostics() {
  const rows = [
    ["service", "running", C.ok, "systemd user unit active"],
    ["tunnel", "connected", C.ok, "poll ok, 2s ago"],
    ["mcp init", "ready", C.ok, "initialize + tools/list"],
    ["plugin verified", "never", C.warn, "no external call observed"],
    ["cli", "0.0.3", C.text, "installed"],
    ["service version", "0.0.3", C.text, "unit marker"],
  ];
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={C.bg}>
      <Header screen="Diagnostics" tab={2} />
      <box flexDirection="column" flexGrow={1} padding={1} gap={1}>
        <box flexDirection="column" borderStyle="rounded" borderColor={C.border} paddingLeft={1}>
          <text fg={C.text}><b>Health — each line is independent evidence</b></text>
          {rows.map(([name, value, color, hint], i) => (
            <box key={i} flexDirection="row" gap={2}>
              <text fg={C.muted}>{String(name).padEnd(16)}</text>
              <text fg={color}>{String(value).padEnd(11)}</text>
              <text fg={C.muted}>{hint}</text>
            </box>
          ))}
        </box>
        <box flexDirection="column" borderStyle="rounded" borderColor={C.warn} paddingLeft={1}>
          <text fg={C.warn}><b>Plugin verification</b></text>
          <text fg={C.text}>A health check is not a tool call.</text>
          <text fg={C.muted}>Arm a challenge, then ask the external Plugin to read:</text>
          <text fg={C.accent}>/tmp/rdc-verify-7k2p/probe.txt</text>
          <text fg={C.muted}>expires in 04:59 · [a] arm  [r] refresh</text>
        </box>
      </box>
    </box>
  );
}

export function Palette() {
  const items = [
    ["Start service", "rdc start"],
    ["Stop service", "rdc stop"],
    ["Verify Plugin call", "rdc verify --arm"],
    ["Open journal", "rdc log --follow"],
    ["Upgrade", "rdc upgrade"],
  ];
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={C.bg}>
      <Header screen="Overview" tab={0} />
      <box flexGrow={1} padding={1}>
        <box flexDirection="column" borderStyle="rounded" borderColor={C.focus} width={52} backgroundColor={C.raised} paddingLeft={1}>
          <text fg={C.accent}>{"⌘K"}</text>
          <box flexDirection="row"><text fg={C.text}>{"> "}</text><text fg={C.muted}>verif</text><text fg={C.text}>▏</text></box>
          {items.map(([label, cmd], i) => (
            <box key={i} flexDirection="row" gap={2} backgroundColor={i === 2 ? "#0f2233" : undefined}>
              <text fg={i === 2 ? C.accent : C.text}>{label.padEnd(22)}</text>
              <text fg={C.muted}>{cmd}</text>
            </box>
          ))}
          <text fg={C.muted}>↑↓ move  enter run  esc close</text>
        </box>
      </box>
    </box>
  );
}
