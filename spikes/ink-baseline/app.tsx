/** Ink baseline: the same overview data rendered with the stack RDC ships
 * today, so the comparison measures like against like. Run under a PTY at
 * 120x36 and capture the frame the terminal received.
 *
 * The capture is the raw PTY output; render_png.py reads span JSON, so this
 * script instead writes the escape stream to a file and prints it. A tiny
 * parser turns it into the same span JSON shape for rasterising.
 */
import React from "react";
import { Box, Text, render } from "ink";

const C = { ok: "green", warn: "yellow", bad: "red", muted: "gray", accent: "cyan" };
const ROWS = [
  ["22:31:02", "read_file", "succeeded", "41 ms"],
  ["22:31:04", "edit_block", "succeeded", "12 ms"],
  ["22:31:07", "start_process", "succeeded", "2.0 s"],
  ["22:31:11", "read_multiple_files", "rejected", "0 ms"],
  ["22:31:14", "write_file", "failed", "8 ms"],
];

function Card({ label, value, color, hint }: { label: string; value: string; color: string; hint: string }) {
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} width={28} height={5}>
      <Text color="gray">{label}</Text>
      <Text bold color={color}>{value}</Text>
      <Text color="gray">{hint}</Text>
    </Box>
  );
}

function App() {
  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold color={C.ok}>RDC · CONTROL CENTER</Text>
      <Text color={C.muted}>source: journal · fixture</Text>
      <Box flexDirection="row" gap={1} marginTop={1}>
        <Card label="SERVICE" value="running" color={C.ok} hint="remote-commander.service" />
        <Card label="TUNNEL" value="connected" color={C.ok} hint="profile: desktop" />
        <Card label="MCP ENDPOINT" value="ready" color={C.ok} hint="guard v1 · 9 tools" />
        <Card label="LAST VERIFIED" value="never" color={C.warn} hint="arm a challenge" />
      </Box>
      <Box flexDirection="column" borderStyle="round" borderColor="gray" marginTop={1} paddingX={1}>
        <Text bold color={C.muted}>LIVE ACTIVITY</Text>
        <Box>
          <Text color={C.muted}>{"TIME      TOOL                  OUTCOME     DURATION"}</Text>
        </Box>
        {ROWS.map(([t, tool, outcome, dur]) => (
          <Box key={t}>
            <Text>{t.padEnd(10)}</Text>
            <Text>{tool.padEnd(22)}</Text>
            <Text color={outcome === "succeeded" ? C.ok : C.bad}>{outcome.padEnd(12)}</Text>
            <Text color={C.muted}>{dur}</Text>
          </Box>
        ))}
      </Box>
    </Box>
  );
}

const instance = render(<App />, { exitOnCtrlC: true, patchConsole: false });
setTimeout(() => {
  instance.unmount();
  instance.cleanup();
  process.exit(0);
}, 900);
