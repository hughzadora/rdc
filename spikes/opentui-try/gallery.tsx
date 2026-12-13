/** Render one gallery frame to a span dump. Run under a PTY at the target size:
 *   python3 ../mcp-observe/pty-run.py 120 38 bun gallery.tsx overview dark 120 38 out.json
 * Args: <screen|directionA|directionB|directionC> <theme> <width> <height> <out>
 */
import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
import { writeFileSync } from "node:fs";
import { DirectionA, DirectionB, DirectionC } from "./directions.tsx";
import { DARK, MONO, renderScreen, type ScreenName } from "./recommended.tsx";

const [which, themeArg, widthArg, heightArg, out] = process.argv.slice(2);
const width = Number(widthArg);
const height = Number(heightArg);
const zh = themeArg.startsWith("zh");
const theme = themeArg === "mono" ? MONO : DARK;
const mono = themeArg === "mono";
const source = mono ? "journal · fixture" : "journal · fixture";

const renderer = await createCliRenderer({ exitOnCtrlC: true, useMouse: true });
const root = createRoot(renderer);

const screen =
  which === "directionA" ? (
    <DirectionA width={width} />
  ) : which === "directionB" ? (
    <DirectionB width={width} />
  ) : which === "directionC" ? (
    <DirectionC width={width} />
  ) : (
    renderScreen(which as ScreenName, width, theme, mono, source, zh)
  );

root.render(screen);
await new Promise((resolve) => setTimeout(resolve, 600));
const lines = renderer.currentRenderBuffer.getSpanLines();
writeFileSync(out, JSON.stringify({ width, height, lines }));
root.unmount();
renderer.destroy();
