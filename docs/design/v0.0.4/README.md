# RDC v0.0.4 design package

Status: **awaiting Owner approval**. No production implementation has started.
Tracking issue: [#52](https://github.com/hughzadora/rdc/issues/52).
Draft PR: [#54](https://github.com/hughzadora/rdc/pull/54) (`design/v0.0.4-work` → `test`).

The package replaces the Ink workspace with a GUI-first terminal control center, makes real
MCP activity observable, and separates local health from a verified external Plugin call.

| Document                                                   | What it settles                                                              |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [architecture.md](architecture.md)                         | Runtime/process model, module boundaries, data flow, security, packaging, migration |
| [observability.md](observability.md)                       | Root cause, proxy boundary, event contract v1, privacy model                  |
| [platform-comparison.md](platform-comparison.md)           | Measured comparison of Ink, OpenTUI, Textual, local web and Tauri            |
| [adr/0001-ui-platform.md](adr/0001-ui-platform.md)         | OpenTUI conditionally; Ratatui fallback; LGPL question                       |
| [adr/0002-event-observability.md](adr/0002-event-observability.md) | Transparent stdio proxy, journal-only storage, challenge verification |
| [experience/product-brief.md](experience/product-brief.md) | Goals, non-goals, jobs, journeys, information architecture, responsive rules  |
| [experience/visual-directions.md](experience/visual-directions.md) | Three directions and the recommended one                             |
| [experience/design-system.md](experience/design-system.md) | Typography, spacing, colour, panels, tables, charts, focus, dialogs, copy     |
| [experience/screens.md](experience/screens.md)             | Per-screen actions, navigation, focus and failure states                      |
| [roadmap.md](roadmap.md)                                   | Dependency-ordered implementation issues, removal plan, gates                 |

Evidence lives beside the documents:

- `evidence/design/` — 21 OpenTUI frames at 120×38, 100×26, 76×28 and 60×30, including
  Chinese, NO_COLOR and every non-happy state.
- `evidence/screens/` — platform comparison captures for Ink, OpenTUI, Textual and the web
  prototype.
- `evidence/platform-matrix.md` — raw measurements.
- `evidence/observability-harness.log` — 14/14 protocol harness checks.

Runnable, throwaway prototypes are under `spikes/` and are excluded from the production
package and the repository checks.

## Owner decisions

1. **LGPL-2.1 static link** in `libopentui.so` — approve OpenTUI, or choose the Ratatui
   fallback.
2. **Visual hierarchy** — four-card health row vs. one strip; calls/min + outcome mix vs.
   per-tool breakdown; Event detail beside the table vs. always separate.
3. **Final design approval** — required before implementation issues start.

Node 22 is already excluded by `engines.node >= 26`; the release notes must state it.
Physical systemd acceptance and a real external Plugin call are separate Owner gates.
