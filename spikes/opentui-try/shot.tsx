/** Renders each prototype screen to a PNG using the real renderer under a PTY. */
import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
import { writeFileSync } from "node:fs";
import { Overview, Activity, Diagnostics, Palette } from "./screens.tsx";

const [screen, widthArg, heightArg, out] = process.argv.slice(2);
const width = Number(widthArg);
const height = Number(heightArg);
const renderer = await createCliRenderer({ exitOnCtrlC: true, useMouse: true });
const root = createRoot(renderer);
const Screen =
  screen === "activity" ? <Activity />
  : screen === "diagnostics" ? <Diagnostics />
  : screen === "palette" ? <Palette />
  : <Overview width={width} />;
root.render(Screen);
// Give the renderer time to lay out, then dump the presented frame as text spans
// so the screenshot pipeline can rasterise exactly what a terminal showed.
await new Promise((resolve) => setTimeout(resolve, 600));
const lines = renderer.currentRenderBuffer.getSpanLines();
writeFileSync(out, JSON.stringify({ width, height, lines }));
root.unmount();
renderer.destroy();
