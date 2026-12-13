/** Render throughput: 200-row activity table, N state updates, measure wall time. */
import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
import { writeFileSync } from "node:fs";

const N = Number(process.argv[2] ?? 200);
const rows = Array.from({ length: N }, (_, i) => ({
  t: `22:${String(31 + (i % 20)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`,
  tool: ["read_file", "edit_block", "start_process", "write_file"][i % 4],
  outcome: ["succeeded", "failed", "rejected", "cancelled"][i % 4],
  dur: `${(i * 7) % 900} ms`,
}));
const renderer = await createCliRenderer({ exitOnCtrlC: true });
const root = createRoot(renderer);
let tick = 0;
function App({ n }: { n: number }) {
  return (
    <box flexDirection="column" width={120}>
      <text>rows={n} tick={tick}</text>
      {rows.slice(0, n).map((r, i) => (
        <text key={i}>
          <span fg="#e5e7eb">{r.t}  </span>
          <span fg="#4ade80">{r.tool.padEnd(22)}</span>
          <span fg="#94a3b8">{r.outcome.padEnd(12)}</span>
          <span fg="#fbbf24">{r.dur}</span>
        </text>
      ))}
    </box>
  );
}
root.render(<App n={N} />);
await new Promise((r) => setTimeout(r, 400));
// Tight loop: no artificial sleep, one macrotask per frame so the renderer can
// present. Measures achievable frame rate rather than sleeping.
const FRAMES = 200;
const t0 = performance.now();
for (let i = 0; i < FRAMES; i++) {
  tick = i;
  root.render(<App n={N} />);
  await new Promise((r) => setImmediate(r));
}
const elapsed = performance.now() - t0;
const msPerFrame = +(elapsed / FRAMES).toFixed(2);
const fps = +(1000 / msPerFrame).toFixed(0);
writeFileSync(
  process.argv[3] ?? "perf.json",
  JSON.stringify({ rows: N, frames: FRAMES, ms: Math.round(elapsed), msPerFrame, fps }),
);
console.log(JSON.stringify({ rows: N, msPerFrame, fps }));
renderer.destroy();
