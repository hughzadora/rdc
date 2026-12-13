/** Mouse-interaction probe: renders three clickable rows, logs every mouse event
 * it receives to stdout as JSON so a PTY driver can prove that a real SGR mouse
 * sequence from the terminal reaches the right element.
 * Usage: bun mouse_app.tsx
 */
import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";

const renderer = await createCliRenderer({ exitOnCtrlC: true, useMouse: true });
const root = createRoot(renderer);

const log = (name: string, type: string, x: number, y: number) =>
  process.stdout.write(`${JSON.stringify({ probe: "mouse", target: name, type, x, y })}\n`);

root.render(
  <box flexDirection="column" width="100%" height="100%">
    <text>RDC mouse probe — click a row</text>
    <box id="row-overview" onMouseDown={(e) => log("overview", e.type, e.x, e.y)}>
      <text>Overview</text>
    </box>
    <box id="row-activity" onMouseDown={(e) => log("activity", e.type, e.x, e.y)}>
      <text>Activity</text>
    </box>
    <box id="row-diagnostics" onMouseDown={(e) => log("diagnostics", e.type, e.x, e.y)}>
      <text>Diagnostics</text>
    </box>
  </box>,
);

setInterval(() => {}, 1000);
