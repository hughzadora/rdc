/** Terminal-restoration probe app: enters the modes a real workspace uses,
 * renders a marker line, then exits or crashes according to argv[2].
 *   exit   — normal teardown (Ctrl-C path)
 *   hold   — stay alive so the probe can send a signal
 *   throw  — uncaught exception after the first frame
 *   throw-handled — same exception, but RDC-owned handler tears down first
 */
import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";

const action = process.argv[2] ?? "exit";
const renderer = await createCliRenderer({ exitOnCtrlC: true, useMouse: true });
const root = createRoot(renderer);

if (action === "throw-handled") {
  process.on("uncaughtException", (error) => {
    renderer.destroy();
    process.stderr.write(`handled: ${error.message}\n`);
    process.exit(70);
  });
}

root.render(
  <box flexDirection="column" width="100%" height="100%">
    <text>RDC restore probe</text>
    <text>mode: {action}</text>
    <text>mouse and keyboard are enabled while this screen is shown</text>
  </box>,
);

await new Promise((resolve) => setTimeout(resolve, 300));

if (action === "exit") {
  root.unmount();
  renderer.destroy();
  process.exit(0);
} else if (action === "throw" || action === "throw-handled") {
  // An uncaught exception is the realistic crash path; the question is whether
  // the library restores the terminal before the process dies.
  setTimeout(() => {
    throw new Error("restore probe: deliberate uncaught exception");
  }, 50);
} else {
  setInterval(() => {}, 1000);
}
