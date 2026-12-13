# ADR 0001 — Interactive workspace UI platform

- **Status:** Proposed — awaiting Owner decision
- **Date:** 2026-12-13
- **Issue:** [#50](https://github.com/hughzadora/rdc/issues/50)
- **Evidence:** [platform comparison](../platform-comparison.md),
  [raw measurements](../evidence/platform-matrix.md), [`../evidence/screens/`](../evidence/screens/)

## Context

RDC's interactive workspace is an Ink 8 / React 19 terminal UI (`src/tui/workspace.tsx`, 183
lines) that renders a header, a command input, a command list and status messages. v0.0.4
requires a GUI-first operator experience: a control center showing service health, MCP tool
activity, event detail and Plugin verification, with mouse and keyboard interaction.

The Owner has authorised replacing the stack entirely if evidence supports it. Issue #50
fixed the evaluation criteria: visual quality, GUI-like interaction, terminal support,
runtime compatibility, distribution, reliability, security, engineering cost and product fit.

## Decision

Adopt **OpenTUI** (`@opentui/core` + `@opentui/react`) as the rendering platform for the
interactive workspace, while keeping Ink as the fallback until the new workspace passes the
full gate. Do not adopt Textual, Tauri, or a local web UI for the operator surface.

This decision is **conditional** on resolving the LGPL-2.1 static-link question for
`libopentui.so` (§Consequences). If that cannot be resolved, the fallback is Ratatui.

## Evidence summary

| Fact                        | Measurement                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------ |
| Runs on the release target  | Bun 1.4.5 ✓, Node 26.15 ✓, Node 22.20 ✗ (hard FFI error)                                               |
| Startup                     | 54 ms (Bun), 94 ms (Node 26) — faster than or comparable to the incumbent                              |
| Steady memory               | 74 MB (Bun), 92 MB (Node 26) vs 69 MB incumbent                                                        |
| Render throughput           | 1020 fps at 200 rows; 40 fps at 5000 rows (incumbent: 1124 / 5)                                        |
| Install size                | 75 MB `node_modules`, 8.6 MB native library                                                            |
| Native deps                 | libc, libm, libdl, libpthread only — no X11, Wayland, or WebKit                                        |
| CJK / combining / ZWJ width | correct on all probed cases                                                                            |
| 60-column layout            | reflows cleanly; the incumbent's borders overlap at 60 columns                                         |
| Mouse                       | driven through a real PTY: three SGR clicks hit three rows on Bun and Node 26                          |
| Crash safety                | exit/SIGTERM/SIGINT restore every mode; an uncaught exception does not unless RDC handles it           |
| NO_COLOR                    | ignored by both; must be implemented by RDC                                                            |
| Packaging                   | plain `bun install --ignore-scripts`, 3.1 s, no build step; the `--target=node` bundle runs on Node 26 |

## Alternatives considered

### Ink 8 + React (incumbent) — rejected as the target

Retained only because it already exists. Reproduced defects: card borders and labels
overlap at 60 columns; no mouse support; 16-colour output only. It stays in the tree until
the OpenTUI workspace is accepted, so a failed migration leaves a working product.

### Textual (Python) — rejected

Scores well on terminal behaviour (honours NO_COLOR, reflows at 72x24) and memory (37 MB),
but requires a Python 3.11+ runtime that RDC does not otherwise ship. The release pipeline
is a Bun tarball plus a mise archive that selects Node or Bun; adding Python means a second
runtime, a second dependency audit, and a second supply chain for a UI-only benefit.

### Local web UI (Bun.serve + HTML) — rejected for the operator surface

Best visual ceiling and the smallest artifact (16 KB, no dependencies). Rejected because
the Owner operates this host over SSH on a headless VM with no display server: using it
requires an SSH port forward and a browser on the client, and it adds a local HTTP surface
that needs authentication, origin checks and CSRF protection. Kept documented as an
alternative if a remote/browser surface is ever wanted.

### Tauri 2 — rejected on evidence

No `DISPLAY`, no `WAYLAND_DISPLAY`, `graphical-session.target` inactive, and zero
`webkit2gtk` libraries installed. The application cannot run on the release target.

### Ratatui (Rust) / Bubble Tea (Go) — not adopted, recorded as fallback

Credible and mature, but neither was prototyped: the acceptance bar is a working proof on
the release target, and both add a compiled language and toolchain to a repository whose
entire gate is TypeScript/Bun. Ratatui is the designated fallback because it produces a
single static binary with no runtime dependency at all, which sidesteps the licensing and
runtime constraints that make OpenTUI conditional.

## Consequences

### Positive

- Truecolour, Flexbox layout, mouse and focus support in a terminal, in the existing
  language and build pipeline.
- Fixes two reproduced incumbent defects (60-column corruption, no mouse).
- Native renderer keeps frame times low even at thousands of rows.

### Negative and risks

1. **LGPL-2.1 static link.** `libopentui.so` statically links a decode-only FFmpeg 9.0.2
   under LGPL-2.1-or-later, plus libwebp, Yoga, Ghostty-derived code and others. RDC ships
   MIT. Notice retention is clearly required; whether static linking triggers relinking
   obligations is a legal question this ADR does not answer. **Owner or counsel must decide
   before any release contains the library.**
2. **Node 22 is excluded.** The failure is a hard runtime error, not a degraded render.
   `engines.node` already declares `>=26`, so nothing changes today, but the release notes
   must say it explicitly.
3. **Install size grows from ~1.5 MB to ~75 MB** of `node_modules`, and the mise archive
   grows by an 8.6 MB shared object. `scripts/verify-package.ts` and
   `scripts/package-mise.sh` must be re-verified against the larger tree.
4. **The React binding has less upstream CI evidence than Core.** Verified by hand on Node
   26.15 and Bun 1.4.5 only.
5. **NO_COLOR is not handled.** RDC must implement it: drop all colour attributes and carry
   state with text, not hue.
6. **An uncaught exception leaves the terminal in alternate-screen mode.** Measured, not
   assumed. RDC must own the handler that destroys the renderer first.

### Obligations this ADR creates

- `THIRD_PARTY_NOTICES.md` must list every bundled native component with its licence.
- The workspace must render usefully at 60 columns.
- Every table cell must truncate with an explicit ellipsis inside a fixed cell budget.
- Empty and error states must name their cause and their source of truth.
- The workspace must install an `uncaughtException` handler that destroys the renderer
  before exiting; without it the operator's terminal is left in alternate-screen mode.
  Tested: with the handler, every mode is reset; SIGKILL is the one path no process can
  recover from, and the design must tell the operator to run `reset`.

## Follow-up

- Owner decision on the LGPL question.
- If approved: re-verify the packaged archive path (mise archive and Bun tarball) with the
  native library present, and confirm `scripts/verify-package.ts` still passes on the larger
  tree.
- If rejected: re-run this ADR with Ratatui as the decision, reusing the same evaluation
  criteria and the same fixture.
