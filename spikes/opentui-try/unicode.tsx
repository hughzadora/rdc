/** Unicode width + NO_COLOR probe for the OpenTUI route.
 *
 * Renders a table whose cells mix ASCII, CJK, fullwidth punctuation, an emoji
 * and a combining mark, then dumps span lines so we can measure the cell
 * columns the renderer actually produced. Run under a PTY at 100x20.
 */
import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
import { writeFileSync } from "node:fs";

const ROWS = [
  { t: "22:31:02", tool: "read_file", note: "plain ascii" },
  { t: "22:31:04", tool: "edit_block", note: "中文备注内容" },
  { t: "22:31:07", tool: "start_process", note: "全角：ＡＢＣ１２３" },
  { t: "22:31:11", tool: "read_multiple_files", note: "emoji 🚀 test" },
  { t: "22:31:14", tool: "write_file", note: "combining é vs é" },
  { t: "22:31:19", tool: "list_directory", note: "混合 mixed 文本 123" },
];

function App() {
  return (
    <box flexDirection="column" width={100}>
      <text>
        <span fg="#e5e7eb">UNICODE WIDTH PROBE  cols=100  NO_COLOR=</span>
        <span fg="#fbbf24">{process.env.NO_COLOR ?? "(unset)"}</span>
      </text>
      <text>{"".padEnd(100, "─")}</text>
      <text>
        <span fg="#94a3b8">{"TIME".padEnd(10)}</span>
        <span fg="#94a3b8">{"TOOL".padEnd(22)}</span>
        <span fg="#94a3b8">NOTE</span>
      </text>
      {ROWS.map((r) => (
        <text key={r.t}>
          <span fg="#e5e7eb">{r.t.padEnd(10)}</span>
          <span fg="#4ade80">{r.tool.padEnd(22)}</span>
          <span fg="#94a3b8">{r.note}</span>
          <span fg="#f87171">{"|"}</span>
        </text>
      ))}
      <text>{"".padEnd(100, "─")}</text>
      <text>
        <span fg="#e5e7eb">{"│".repeat(1)} end marker at col 0</span>
      </text>
    </box>
  );
}

const out = process.argv[2] ?? "unicode.json";
const renderer = await createCliRenderer({ exitOnCtrlC: true });
createRoot(renderer).render(<App />);
await new Promise((r) => setTimeout(r, 600));
const lines = renderer.currentRenderBuffer.getSpanLines();
writeFileSync(out, JSON.stringify({ lines, noColor: process.env.NO_COLOR ?? null }));
renderer.destroy();
