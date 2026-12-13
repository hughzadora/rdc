/** Keeps the overview on screen so steady-state memory can be sampled. */
import { createRoot } from "@opentui/react";
import { createCliRenderer } from "@opentui/core";
import { Overview } from "./screens.tsx";
const renderer = await createCliRenderer({ exitOnCtrlC: true });
createRoot(renderer).render(<Overview width={120} />);
await new Promise((r) => setTimeout(r, 4000));
renderer.destroy();
