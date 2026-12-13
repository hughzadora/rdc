/** Strict width test: every row places a marker after a fixed-width prefix.
 * If the renderer computes display width correctly, every marker lands on the
 * same terminal column (20). Also probes a real combining sequence.
 */
import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
import { writeFileSync } from "node:fs";

const MARK = "◀";
const cases: [string, string][] = [
  ["ascii", "abcdefghij"],
  ["cjk", "中文备注内容"],
  ["fullwidth", "ＡＢＣ１２３"],
  ["emoji", "🚀🚀🚀"],
  ["combining", "ééééé"],
  ["mixed", "混合ab中文"],
  ["zwj", "👨‍👩‍👧"],
  ["box", "┌─┬─┐"],
];

function App() {
  return (
    <box flexDirection="column" width={60}>
      <text>COLUMN ALIGNMENT PROBE (marker should sit at col 20)</text>
      {cases.map(([name, s]) => (
        <text key={name}>
          <span fg="#e5e7eb">{(name + ":").padEnd(12)}</span>
          <span fg="#4ade80">{s}</span>
          <span fg="#f87171">{MARK}</span>
        </text>
      ))}
      <text>RULE</text>
      <text>{"0123456789012345678901234567890123456789"}</text>
    </box>
  );
}

const out = process.argv[2] ?? "align.json";
const renderer = await createCliRenderer({ exitOnCtrlC: true });
createRoot(renderer).render(<App />);
await new Promise((r) => setTimeout(r, 600));
writeFileSync(out, JSON.stringify({ lines: renderer.currentRenderBuffer.getSpanLines() }));
renderer.destroy();
