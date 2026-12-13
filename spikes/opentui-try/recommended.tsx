/** #49 recommended direction ("Instrument panel", refined) — full screen set.
 *
 * Screens: overview, activity, event, diagnostics, palette.
 * States:  empty, loading, read-error, unknown-source.
 *
 * Every screen names its data source. The fixture is the event contract from
 * docs/design/v0.0.4/observability.md; it is never presented as live data.
 * `noColor` is the RDC-implemented NO_COLOR path: colour attributes are omitted
 * and state is carried by glyph and word instead of hue.
 */
import { EVENTS, OUTCOME, type Outcome } from "./directions.tsx";

export type Theme = {
  bg: string;
  panel: string;
  raised: string;
  border: string;
  text: string;
  muted: string;
  dim: string;
  accent: string;
  focus: string;
  ok: string;
  bad: string;
  warn: string;
  info: string;
};

export const DARK: Theme = {
  bg: "#0b0f14",
  panel: "#111827",
  raised: "#0f1621",
  border: "#334155",
  text: "#e5e7eb",
  muted: "#94a3b8",
  dim: "#64748b",
  accent: "#38bdf8",
  focus: "#60a5fa",
  ok: OUTCOME.succeeded,
  bad: OUTCOME.failed,
  warn: OUTCOME.cancelled,
  info: "#a78bfa",
};

/** NO_COLOR theme: one foreground, state carried by text and glyphs. */
export const MONO: Theme = {
  bg: "#000000",
  panel: "#000000",
  raised: "#000000",
  border: "#808080",
  text: "#e5e5e5",
  muted: "#a3a3a3",
  dim: "#737373",
  accent: "#e5e5e5",
  focus: "#e5e5e5",
  ok: "#e5e5e5",
  bad: "#e5e5e5",
  warn: "#e5e5e5",
  info: "#e5e5e5",
};

export const outcomeTone = (theme: Theme, outcome: Outcome) =>
  outcome === "succeeded"
    ? theme.ok
    : outcome === "cancelled"
      ? theme.warn
      : outcome === "unknown"
        ? theme.muted
        : theme.bad;

/** In the NO_COLOR path the outcome must be readable without colour. */
export const outcomeMark = (outcome: Outcome) =>
  outcome === "succeeded"
    ? "✓"
    : outcome === "cancelled"
      ? "⊘"
      : outcome === "rejected"
        ? "!"
        : outcome === "unknown"
          ? "?"
          : "✗";

/** Truncate to one terminal row; the ellipsis is one cell. */
function clip(value: string, cells: number) {
  return value.length <= cells ? value : `${value.slice(0, cells - 1)}…`;
}

function Header({
  theme,
  screen,
  tab,
  source,
  narrow = false,
}: {
  theme: Theme;
  screen: string;
  tab: number;
  source: string;
  narrow?: boolean;
}) {
  const tabs = ["Overview", "Activity", "Diagnostics"];
  if (narrow) {
    return (
      <box flexDirection="column" backgroundColor={theme.panel} paddingLeft={1}>
        <box flexDirection="row" gap={1} height={1}>
          <text fg={theme.accent}>
            <b>RDC</b>
          </text>
          <text fg={theme.text}>{screen}</text>
          <text fg={theme.dim}>· source: {source}</text>
        </box>
        <box flexDirection="row" gap={2} height={1}>
          {tabs.map((label, index) => (
            <text key={label} fg={index === tab ? theme.accent : theme.muted}>
              {index === tab ? <b>{` ${label} `}</b> : ` ${label} `}
            </text>
          ))}
          <text fg={theme.dim}>{"  v verify   ? help"}</text>
        </box>
      </box>
    );
  }
  return (
    <box flexDirection="column" backgroundColor={theme.panel} paddingLeft={1}>
      <box flexDirection="row" gap={1} height={1}>
        <text fg={theme.accent}>
          <b>RDC</b>
        </text>
        <text fg={theme.muted}>Control Center</text>
        <text fg={theme.dim}>·</text>
        <text fg={theme.text}>{screen}</text>
        <text fg={theme.dim}> source: {source}</text>
      </box>
      <box flexDirection="row" gap={2} height={1}>
        {tabs.map((label, index) => (
          <text key={label} fg={index === tab ? theme.accent : theme.muted}>
            {index === tab ? <b>{` ${label} `}</b> : ` ${label} `}
          </text>
        ))}
        <text fg={theme.dim}>{"  v verify   ctrl+p palette   ? help"}</text>
      </box>
    </box>
  );
}

function Stat({
  theme,
  label,
  value,
  hint,
  tone,
}: {
  theme: Theme;
  label: string;
  value: string;
  hint: string;
  tone: string;
}) {
  return (
    <box
      flexDirection="column"
      flexGrow={1}
      borderStyle="rounded"
      borderColor={theme.border}
      backgroundColor={theme.raised}
      paddingLeft={1}
      paddingRight={1}
    >
      <text fg={theme.muted}>{label}</text>
      <text fg={tone} attributes={1}>
        {value}
      </text>
      <text fg={theme.dim}>{hint}</text>
    </box>
  );
}

function Sparkline({ theme }: { theme: Theme }) {
  return <text fg={theme.accent}>▁▂▃▅▇█▇▅▃▂▁▂▄▆█▆▄▂▁▃▂▄▅▇█▇▄▂▁</text>;
}

function OutcomeBar({ theme, mono }: { theme: Theme; mono: boolean }) {
  if (mono) {
    return <text fg={theme.text}>{"████████░░░░░▒▒▒"}</text>;
  }
  return (
    <text>
      <span fg={theme.ok}>████████</span>
      <span fg={theme.bad}>██</span>
      <span fg={theme.warn}>█</span>
      <span fg={theme.dim}>░</span>
    </text>
  );
}

export function Overview({
  width,
  theme,
  mono = false,
  source,
  zh = false,
}: {
  width: number;
  theme: Theme;
  mono?: boolean;
  source: string;
  zh?: boolean;
}) {
  const compact = width < 92;
  const narrow = width < 70;
  const t = zh
    ? {
        service: "服务",
        tunnel: "隧道",
        mcp: "MCP 端点",
        plugin: "插件验证",
        live: "实时活动",
        calls: "每分钟调用",
        mix: "结果构成",
        hints: ["运行 5天 04时", "2秒前轮询", "24 个工具", "按 v 开始验证"],
        head: "时间       工具                 结果         耗时",
      }
    : {
        service: "SERVICE",
        tunnel: "TUNNEL",
        mcp: "MCP ENDPOINT",
        plugin: "PLUGIN",
        live: "Live activity",
        calls: "Calls / minute",
        mix: "Outcome mix",
        hints: ["uptime 5d 04h", "poll 2s ago", "24 tools", "press v to arm"],
        head: "time      tool                 outcome    duration",
      };
  const values = zh
    ? ["运行中", "已连接", "就绪", "未验证"]
    : ["running", "connected", "ready", "unverified"];
  const labels = narrow ? ["SERVICE", "TUNNEL", "MCP", "PLUGIN"] : [t.service, t.tunnel, t.mcp, t.plugin];
  const hints = narrow
    ? ["5d 04h", "2s ago", "24 tools", "press v"]
    : t.hints;
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Overview" tab={0} source={source} narrow={narrow} />
      <box flexDirection="row" paddingLeft={1} gap={1} height={5} marginTop={1}>
        <Stat theme={theme} label={labels[0]!} value={values[0]!} hint={hints[0]!} tone={theme.ok} />
        <Stat theme={theme} label={labels[1]!} value={values[1]!} hint={hints[1]!} tone={theme.ok} />
        <Stat theme={theme} label={labels[2]!} value={values[2]!} hint={hints[2]!} tone={theme.ok} />
        <Stat theme={theme} label={labels[3]!} value={values[3]!} hint={hints[3]!} tone={theme.warn} />
      </box>
      <box flexDirection={compact ? "column" : "row"} flexGrow={1} padding={1} gap={1}>
        <box
          flexDirection="column"
          flexGrow={2}
          borderStyle="rounded"
          borderColor={theme.border}
          paddingLeft={1}
        >
          <text fg={theme.text}>
            <b>{t.live}</b>
          </text>
          <text fg={theme.muted}>
            {narrow ? "time     tool         outcome   duration" : t.head}
          </text>
          {EVENTS.slice(0, compact ? 4 : 6).map((event, index) => (
            <box key={index} flexDirection="row" gap={narrow ? 1 : 2}>
              <text fg={theme.dim}>{event.time}</text>
              <text fg={index === 3 ? theme.focus : theme.text}>
                {clip(event.tool, narrow ? 12 : 20).padEnd(narrow ? 12 : 20)}
              </text>
              <text fg={outcomeTone(theme, event.outcome)}>
                {`${outcomeMark(event.outcome)} ${event.outcome}`.padEnd(12)}
              </text>
              <text fg={theme.text}>{event.duration}</text>
            </box>
          ))}
        </box>
        <box
          flexDirection="column"
          flexGrow={1}
          borderStyle="rounded"
          borderColor={theme.border}
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={theme.text}>
            <b>{t.calls}</b>
          </text>
          <Sparkline theme={theme} />
          <text fg={theme.muted}>{zh ? "p50 41 毫秒 · p95 2.0 秒" : "p50 41 ms · p95 2.0 s"}</text>
          {narrow ? null : <text> </text>}
          <text fg={theme.text}>
            <b>{t.mix}</b>
          </text>
          <OutcomeBar theme={theme} mono={mono} />
          <text fg={theme.muted}>{zh ? "73 成功 · 18 失败 · 9 其他" : "73 ok · 18 failed · 9 other"}</text>
        </box>
      </box>
    </box>
  );
}

function DetailPane({ theme, compact }: { theme: Theme; compact: boolean }) {
  return (
    <box
      flexDirection="column"
      flexGrow={compact ? 0 : 2}
      borderStyle="rounded"
      borderColor={theme.border}
      paddingLeft={1}
      backgroundColor={theme.raised}
    >
      <text fg={theme.text}>
        <b>Event detail</b>
      </text>
      <text fg={theme.accent}>write_file</text>
      <text fg={theme.bad}>{"✗ failed · 8 ms"}</text>
      <text> </text>
      <text fg={theme.muted}>request id</text>
      <text fg={theme.text}>15</text>
      <text fg={theme.muted}>session</text>
      <text fg={theme.text}>3f2a</text>
      <text fg={theme.muted}>error code</text>
      <text fg={theme.text}>-32603</text>
      <text> </text>
      <text fg={theme.dim}>Arguments and file contents are</text>
      <text fg={theme.dim}>not recorded by design.</text>
      <text> </text>
      <text fg={theme.accent}>[o] journal  [c] copy id  [esc] back</text>
    </box>
  );
}

export function Activity({
  width,
  theme,
  source,
}: {
  width: number;
  theme: Theme;
  source: string;
}) {
  const compact = width < 100;
  const narrow = width < 70;
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Activity" tab={1} source={source} narrow={narrow} />
      <box flexDirection="row" flexGrow={1} padding={1} gap={1}>
        <box
          flexDirection="column"
          flexGrow={3}
          borderStyle="rounded"
          borderColor={theme.border}
          paddingLeft={1}
        >
          <text fg={theme.text}>
            <b>Activity</b>
            <span fg={theme.muted}>
              {narrow ? "  filter: all · outcome: any" : "  filter: all · outcome: any · session: all"}
            </span>
          </text>
          <text fg={theme.muted}>
            {narrow
              ? "time     tool        outcome    duration"
              : "time      tool                 outcome       duration  id"}
          </text>
          {EVENTS.map((event, index) => (
            <box
              key={index}
              flexDirection="row"
              gap={narrow ? 1 : 2}
              backgroundColor={index === 4 ? theme.panel : undefined}
            >
              <text fg={theme.dim}>{event.time}</text>
              <text fg={index === 4 ? theme.focus : theme.text}>
                {clip(event.tool, narrow ? 12 : 20).padEnd(narrow ? 12 : 20)}
              </text>
              <text fg={outcomeTone(theme, event.outcome)}>
                {`${outcomeMark(event.outcome)} ${event.outcome}`.padEnd(narrow ? 12 : 14)}
              </text>
              <text fg={theme.text}>{event.duration.padEnd(narrow ? 6 : 9)}</text>
              {narrow ? null : <text fg={theme.dim}>{event.requestId}</text>}
            </box>
          ))}
        </box>
        {compact ? null : <DetailPane theme={theme} compact={false} />}
      </box>
    </box>
  );
}

export function EventDetail({
  theme,
  source,
  width = 120,
}: {
  theme: Theme;
  source: string;
  width?: number;
}) {
  const narrow = width < 70;
  const phases = [
    ["request.started", "22:31:14.012", "ok"],
    ["tool.started", "22:31:14.012", "ok"],
    ["request.completed", "22:31:14.020", "failed"],
  ] as const;
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Event detail" tab={1} source={source} narrow={narrow} />
      <box flexDirection="column" flexGrow={1} padding={1} gap={1}>
        <box
          flexDirection="column"
          borderStyle="rounded"
          borderColor={theme.border}
          paddingLeft={1}
          backgroundColor={theme.raised}
        >
          <box flexDirection="row" gap={narrow ? 1 : 2}>
            <text fg={theme.accent}>
              <b>write_file</b>
            </text>
            <text fg={theme.bad}>{"✗ failed"}</text>
            <text fg={theme.muted}>{narrow ? "8 ms · id 15" : "8 ms · id 15 · session 3f2a"}</text>
          </box>
          <text fg={theme.dim}>
            {narrow
              ? "source: proxy → journal · contract v1"
              : "source: proxy stderr → systemd journal · event contract v1"}
          </text>
        </box>
        <box
          flexDirection="column"
          borderStyle="rounded"
          borderColor={theme.border}
          paddingLeft={1}
          flexGrow={1}
        >
          <text fg={theme.text}>
            <b>Lifecycle</b>
          </text>
          {phases.map(([name, time, state], index) => (
            <box key={index} flexDirection="row" gap={2}>
              <text fg={theme.dim}>{time}</text>
              <text fg={state === "failed" ? theme.bad : theme.ok}>
                {state === "failed" ? "✗" : "✓"}
              </text>
              <text fg={theme.text}>{name}</text>
            </box>
          ))}
          <text fg={theme.dim}>
            {narrow
              ? "  └ 8 ms across both sides of the proxy"
              : "         └ duration 8 ms measured across both sides of the proxy"}
          </text>
          <text> </text>
          <text fg={theme.text}>
            <b>Shape and provenance</b>
          </text>
          <text fg={theme.muted}>
            {narrow
              ? "shape  keys: path, content · values never recorded"
              : "argument shape  keys: path, content · elements: 2 · values never recorded"}
          </text>
          <text fg={theme.muted}>
            {narrow
              ? "progress 0 · stream 42 · contract v1"
              : "progress events 0 · stream sequence 42 · event contract v1"}
          </text>
          <text fg={theme.muted}>
            {narrow
              ? "session 3f2a · started 22:30:58 · unit rdc.service"
              : "session 3f2a · proxy started 22:30:58 · journal unit rdc.service"}
          </text>
        </box>
        <box
          flexDirection="column"
          borderStyle="rounded"
          borderColor={theme.bad}
          paddingLeft={1}
        >
          <text fg={theme.bad}>
            <b>Failure</b>
          </text>
          <text fg={theme.text}>{"error code -32603 · Tool execution failed"}</text>
          <text fg={theme.dim}>
            {narrow
              ? "Arguments, contents and output are not recorded."
              : "Arguments, file contents and command output are not recorded."}
          </text>
        </box>
        <text fg={theme.accent}>
          {narrow
            ? "[j] journal  [c] copy id  [esc] back"
            : "[j] open journal at this time  [c] copy id  [esc] back"}
        </text>
      </box>
    </box>
  );
}

export function Diagnostics({
  theme,
  source,
  width = 120,
}: {
  theme: Theme;
  source: string;
  width?: number;
}) {
  const narrow = width < 70;
  const rows: [string, string, string, string][] = [
    ["service", "running", "ok", "systemd user unit active"],
    ["tunnel", "connected", "ok", "poll ok, 2s ago"],
    ["mcp init", "ready", "ok", "initialize + tools/list"],
    ["plugin verified", "never", "warn", "no external call observed"],
    ["cli", "0.0.3", "info", "installed"],
    ["service version", "0.0.3", "info", "unit marker"],
  ];
  const tone = (state: string) =>
    state === "ok" ? theme.ok : state === "warn" ? theme.warn : theme.info;
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Diagnostics" tab={2} source={source} narrow={narrow} />
      <box flexDirection="column" flexGrow={1} padding={1} gap={1}>
        <box
          flexDirection="column"
          borderStyle="rounded"
          borderColor={theme.border}
          paddingLeft={1}
        >
          <text fg={theme.text}>
            <b>Health — each line is independent evidence</b>
          </text>
          {rows.map(([name, value, state, hint], index) => (
            <box key={index} flexDirection="row" gap={narrow ? 1 : 2}>
              <text fg={theme.muted}>{name.padEnd(narrow ? 14 : 16)}</text>
              <text fg={tone(state)}>
                {`${state === "ok" ? "✓" : state === "warn" ? "!" : "·"} ${value}`.padEnd(
                  narrow ? 12 : 13,
                )}
              </text>
              <text fg={theme.dim}>{hint}</text>
            </box>
          ))}
        </box>
        <box
          flexDirection="column"
          borderStyle="rounded"
          borderColor={theme.warn}
          paddingLeft={1}
        >
          <text fg={theme.warn}>
            <b>{"! Plugin verification"}</b>
          </text>
          <text fg={theme.text}>A health check is not a tool call.</text>
          <text fg={theme.muted}>Arm a challenge, then ask the external Plugin to read:</text>
          <text fg={theme.accent}>/tmp/rdc-verify-7k2p/probe.txt</text>
          <text fg={theme.dim}>expires in 04:59 · [a] arm  [r] refresh</text>
        </box>
        <box
          flexDirection="column"
          borderStyle="rounded"
          borderColor={theme.border}
          paddingLeft={1}
          flexGrow={1}
        >
          <text fg={theme.text}>
            <b>Recent journal</b>
            <span fg={theme.dim}>
              {narrow
                ? "  source: journalctl · last 3"
                : "  source: journalctl --user -u rdc.service · last 3"}
            </span>
          </text>
          <text fg={theme.muted}>{"22:31:26 rdc.service  start_process cancelled · id 17"}</text>
          <text fg={theme.muted}>{"22:31:19 rdc.service  list_directory succeeded · 6 ms"}</text>
          <text fg={theme.muted}>
            {narrow
              ? "22:31:14 rdc.service  write_file failed · -32603"
              : "22:31:14 rdc.service  write_file failed · -32603 · id 15"}
          </text>
          <text fg={theme.dim}>{"[j] open the live journal"}</text>
        </box>
      </box>
    </box>
  );
}

export function Palette({ theme }: { theme: Theme }) {
  const items: [string, string][] = [
    ["Start service", "rdc start"],
    ["Stop service", "rdc stop"],
    ["Verify Plugin call", "rdc verify --arm"],
    ["Open journal", "rdc log --follow"],
    ["Upgrade", "rdc upgrade"],
  ];
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Overview" tab={0} source="local" />
      <box flexGrow={1} padding={1}>
        <box
          flexDirection="column"
          borderStyle="rounded"
          borderColor={theme.focus}
          backgroundColor={theme.raised}
          paddingLeft={1}
          width={56}
        >
          <text fg={theme.accent}>{"ctrl+p  Actions"}</text>
          <box flexDirection="row">
            <text fg={theme.text}>{"> "}</text>
            <text fg={theme.muted}>verif</text>
            <text fg={theme.text}>▏</text>
          </box>
          {items.map(([label, command], index) => (
            <box
              key={index}
              flexDirection="row"
              gap={2}
              backgroundColor={index === 2 ? theme.panel : undefined}
            >
              <text fg={index === 2 ? theme.accent : theme.text}>{label.padEnd(22)}</text>
              <text fg={theme.muted}>{command}</text>
            </box>
          ))}
          <text fg={theme.dim}>↑↓ move  enter run  esc close</text>
        </box>
      </box>
    </box>
  );
}

/* ------------------------------------------------------------------- states */

export function Empty({ theme, source }: { theme: Theme; source: string }) {
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Activity" tab={1} source={source} />
      <box flexGrow={1} alignItems="center" justifyContent="center" flexDirection="column">
        <text fg={theme.text}>
          <b>No tool calls observed yet</b>
        </text>
        <text fg={theme.muted}>The service is running and the Tunnel is connected.</text>
        <text fg={theme.muted}>Nothing has called a tool since this proxy session started.</text>
        <text> </text>
        <text fg={theme.accent}>[v] verify a real Plugin call   [j] open the journal</text>
        <text fg={theme.dim}>source: {source} · session 3f2a · 0 events</text>
      </box>
    </box>
  );
}

export function Loading({ theme }: { theme: Theme }) {
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Activity" tab={1} source="journal · reading" />
      <box flexGrow={1} alignItems="center" justifyContent="center" flexDirection="column">
        <text fg={theme.accent}>Reading the journal…</text>
        <text fg={theme.muted}>{"journalctl --user -u rdc.service -o json · 0 events so far"}</text>
        <text fg={theme.dim}>The view fills as events arrive; nothing is shown before it is read.</text>
      </box>
    </box>
  );
}

export function ReadError({ theme }: { theme: Theme }) {
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Activity" tab={1} source="journal · read failed" />
      <box flexDirection="column" flexGrow={1} padding={2} gap={0}>
        <text fg={theme.bad}>
          <b>Could not read the service journal</b>
        </text>
        <text fg={theme.text}>{"command: journalctl --user -u rdc.service -o json --since -1h"}</text>
        <text fg={theme.muted}>{"stderr: Failed to connect to bus: No medium found"}</text>
        <text> </text>
        <text fg={theme.text}>Service status below comes from `systemctl --user show`.</text>
        <text fg={theme.warn}>{"! Activity may be stale; the last successful read was 4 minutes ago."}</text>
        <text> </text>
        <text fg={theme.accent}>[r] retry  [s] service status  [q] quit</text>
      </box>
    </box>
  );
}

export function UnknownSource({ theme }: { theme: Theme }) {
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Overview" tab={0} source="unavailable" />
      <box flexDirection="column" flexGrow={1} padding={2} gap={0}>
        <text fg={theme.warn}>
          <b>{"! Activity source unavailable"}</b>
        </text>
        <text fg={theme.text}>The proxy has not reported a session yet.</text>
        <text fg={theme.muted}>
          Health values are shown only when their own source answers; unknown is not “ok”.
        </text>
        <text> </text>
        <text fg={theme.text}>{"service    ? unknown   (systemctl did not answer)"}</text>
        <text fg={theme.text}>{"tunnel     ? unknown   (profile state unreadable)"}</text>
        <text fg={theme.text}>{"mcp        ? unknown   (no initialize observed)"}</text>
        <text> </text>
        <text fg={theme.accent}>[r] retry  [d] diagnostics  [j] journal</text>
      </box>
    </box>
  );
}

export function Help({ theme }: { theme: Theme }) {
  const keys: [string, string][] = [
    ["ctrl+p", "command palette"],
    ["?", "this help"],
    ["g o / g a / g d", "Overview · Activity · Diagnostics"],
    ["↑ ↓ / j k", "move selection"],
    ["enter", "open the selected event"],
    ["esc", "back one level, then quit"],
    ["v", "arm Plugin verification"],
    ["j", "journal at the selected event"],
    ["/", "filter the activity table"],
  ];
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Help" tab={0} source="local" />
      <box flexGrow={1} alignItems="center" justifyContent="center">
        <box
          flexDirection="column"
          borderStyle="rounded"
          borderColor={theme.focus}
          backgroundColor={theme.raised}
          paddingLeft={1}
          paddingRight={2}
          width={62}
        >
          <text fg={theme.accent}>
            <b>Keyboard</b>
          </text>
          {keys.map(([key, action], index) => (
            <box key={index} flexDirection="row" gap={2}>
              <text fg={theme.text}>{key.padEnd(18)}</text>
              <text fg={theme.muted}>{action}</text>
            </box>
          ))}
          <text> </text>
          <text fg={theme.dim}>{"Mouse: click a row to select · wheel scrolls · resize reflows"}</text>
          <text fg={theme.dim}>{"Colour: NO_COLOR drops hue and keeps glyphs; every state is also a word."}</text>
        </box>
      </box>
    </box>
  );
}

export function VerifyDialog({ theme }: { theme: Theme }) {
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.bg}>
      <Header theme={theme} screen="Diagnostics" tab={2} source="journal · fixture" />
      <box flexGrow={1} alignItems="center" justifyContent="center">
        <box
          flexDirection="column"
          borderStyle="rounded"
          borderColor={theme.warn}
          backgroundColor={theme.raised}
          paddingLeft={1}
          paddingRight={2}
          width={70}
        >
          <text fg={theme.warn}>
            <b>{"Verify a real Plugin call"}</b>
          </text>
          <text fg={theme.text}>A local health check cannot prove an external call.</text>
          <text> </text>
          <text fg={theme.muted}>{"1  Ask the Plugin to read this exact file:"}</text>
          <text fg={theme.accent}>{"   /tmp/rdc-verify-7k2p/probe.txt"}</text>
          <text fg={theme.muted}>{"2  RDC watches for the matching read_file event."}</text>
          <text fg={theme.muted}>{"3  The claim expires in 04:59, or on restart."}</text>
          <text> </text>
          <text fg={theme.text}>{"status   armed · waiting for an external call"}</text>
          <text fg={theme.dim}>{"[c] copy path   [esc] cancel claim"}</text>
        </box>
      </box>
    </box>
  );
}

export type ScreenName =
  | "overview"
  | "activity"
  | "event"
  | "diagnostics"
  | "palette"
  | "help"
  | "verify"
  | "empty"
  | "loading"
  | "read-error"
  | "unknown";

export function renderScreen(
  screen: ScreenName,
  width: number,
  theme: Theme,
  mono: boolean,
  source: string,
  zh = false,
) {
  switch (screen) {
    case "activity":
      return <Activity width={width} theme={theme} source={source} />;
    case "event":
      return <EventDetail theme={theme} source={source} width={width} />;
    case "diagnostics":
      return <Diagnostics theme={theme} source={source} width={width} />;
    case "palette":
      return <Palette theme={theme} />;
    case "help":
      return <Help theme={theme} />;
    case "verify":
      return <VerifyDialog theme={theme} />;
    case "empty":
      return <Empty theme={theme} source={source} />;
    case "loading":
      return <Loading theme={theme} />;
    case "read-error":
      return <ReadError theme={theme} />;
    case "unknown":
      return <UnknownSource theme={theme} />;
    default:
      return <Overview width={width} theme={theme} mono={mono} source={source} zh={zh} />;
  }
}
