/** Ink render throughput with the same row counts as the OpenTUI probe. */
import React, { useState, useEffect } from "react";
import { Box, Text, render } from "ink";
import { writeFileSync } from "node:fs";

const N = Number(process.argv[2] ?? 200);
const rows = Array.from({ length: N }, (_, i) => ({
  t: `22:${String(31 + (i % 20)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`,
  tool: ["read_file", "edit_block", "start_process", "write_file"][i % 4],
  outcome: ["succeeded", "failed", "rejected", "cancelled"][i % 4],
  dur: `${(i * 7) % 900} ms`,
}));

function App() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const started = performance.now();
    let i = 0;
    const step = () => {
      if (i < 60) { i++; setTick(i); setImmediate(step); return; }
      const elapsed = performance.now() - started;
      const msPerFrame = +(elapsed / 60).toFixed(2);
      writeFileSync(process.argv[3] ?? "perf.json", JSON.stringify({ rows: N, frames: 200, ms: Math.round(elapsed), msPerFrame, fps: +(1000 / msPerFrame).toFixed(0) }));
      instance.unmount();
      process.exit(0);
    };
    setImmediate(step);
  }, []);
  return (
    <Box flexDirection="column">
      <Text>{`rows=${N} tick=${tick}`}</Text>
      {rows.map((r, i) => (
        <Text key={i}>{`${r.t}  ${r.tool.padEnd(22)}${r.outcome.padEnd(12)}${r.dur}`}</Text>
      ))}
    </Box>
  );
}
const instance = render(<App />, { exitOnCtrlC: true, patchConsole: false });
