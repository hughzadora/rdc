# v0.0.4 UI platform comparison

Issue: [#50](https://github.com/hughzadora/rdc/issues/50). All numbers below were measured
on the actual release target — this host, Debian 13 (trixie), Linux 6.12 x86-64, glibc —
on 2026-12-13, not taken from documentation.

Evidence lives beside this document:

- `evidence/screens/` — captured frames for every route and every edge state
- `evidence/platform-matrix.md` — raw measurements in machine-readable form
- `spikes/` (in the repository, not shipped) — the runnable prototypes that produced the
  frames, including the PTY harness used to capture them

## 1. What had to be proven

The decision is not "which renderer is prettiest". Four facts had to hold before any route
could be recommended:

1. It runs on the release target with the runtimes RDC actually supports
   (`engines.node >= 26`, plus Bun) — no FFI gaps, no missing shared libraries.
2. It can be packaged into the existing mise archive and Bun tarball without breaking
   `scripts/verify-package.ts` or adding an unaudited install step.
3. It renders RDC's real shapes: dense event tables, long unbreakable paths, empty and
   error states, CJK content (the Owner works in Chinese), narrow windows.
4. It fails safely: terminal restoration on crash, no secret leakage into the view layer.

## 2. Routes evaluated

| Route                            | Version                                     | How it was exercised                                                         |
| -------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------- |
| Ink 8 + React 19 (incumbent)     | ink 8.0.0, react 19.3.1                     | Baseline frame + render throughput under PTY                                 |
| OpenTUI React binding            | @opentui/core 0.9.17, @opentui/react 0.9.17 | 4 screens, 3 widths, Unicode probe, edge states, throughput, Node 26 and Bun |
| Textual (Python)                 | textual 8.2.8, Python 3.15                  | Overview at 120x34 and 72x24, NO_COLOR behaviour, startup/RSS                |
| Local web (Bun.serve + HTML/CSS) | Bun 1.4.5                                   | 4 views, 3 widths, palette, startup/RSS                                      |
| Tauri 2                          | —                                           | Feasibility check only; see §5                                               |
| Ratatui (Rust) / Bubble Tea (Go) | —                                           | Not prototyped; see §6                                                       |

The same fixture data (seven events, one `rejected`, one `cancelled`, one `failed`) is used
in every prototype, and every prototype labels its data source as a fixture in the UI so a
screenshot can never be mistaken for live evidence.

## 3. Measurements

### 3.1 Startup and memory (PTY, 120x36, measured to first output byte)

| Route                 | First output        | Steady RSS     | Notes                                                                 |
| --------------------- | ------------------- | -------------- | --------------------------------------------------------------------- |
| Ink 8 + Bun           | 69 ms               | 69 MB          | Incumbent                                                             |
| OpenTUI + Bun         | 54 ms               | 74 MB          |                                                                       |
| OpenTUI + Node 26.15  | 94 ms               | 92 MB          | Native FFI path                                                       |
| OpenTUI + Node 22.20  | —                   | —              | **Fails**: `OpenTUI native FFI is not available for this runtime yet` |
| Textual + Python 3.15 | 89 ms               | 37 MB          |                                                                       |
| Local web + Bun       | 5–6 ms to listening | ~28 MB serving | Browser process not counted                                           |

### 3.2 Render throughput (200 re-renders of an N-row table, no artificial sleep)

| Rows | OpenTUI (Bun) | Ink (Bun)                                      |
| ---- | ------------- | ---------------------------------------------- |
| 50   | 2941 fps      | 3226 fps                                       |
| 200  | 1020 fps      | 1124 fps                                       |
| 1000 | 225 fps       | 186 fps                                        |
| 5000 | 40 fps        | ~5 fps (measured with 60 frames; 182 ms/frame) |

Both are far above the 10–30 fps an operator UI needs. The divergence only appears at
absurd row counts, where OpenTUI's native renderer pulls ahead by roughly 7x.

### 3.3 Package and dependency weight

| Route           | Install size                                 | Native artifacts                                              | Second runtime                 |
| --------------- | -------------------------------------------- | ------------------------------------------------------------- | ------------------------------ |
| Ink (incumbent) | 1.2 MB + react 268 KB                        | none                                                          | none                           |
| OpenTUI         | 75 MB `node_modules`, 27 MB under `@opentui` | `libopentui.so` 8.6 MB, links only libc/libm/libdl/libpthread | none                           |
| Textual         | 61 MB venv, 7.7 MB `textual` package         | none                                                          | **Python 3.11+ required**      |
| Local web       | 16 KB of HTML/CSS                            | none                                                          | none (browser is the viewer's) |

OpenTUI's platform package declares `os: ["linux"]`, `cpu: ["x64"]` and ships prebuilt
binaries for darwin-x64/arm64, linux-x64/arm64 (glibc and musl), win32-x64/arm64. A clean
`bun install --ignore-scripts` of only the three OpenTUI packages took 3.1 s and produced a
working `libopentui.so` — no build step, no network beyond the registry.

The native library statically links a decode-only FFmpeg 9.0.2 (LGPL-2.1-or-later, GPL and
nonfree disabled), libwebp, zlib, Yoga, Ghostty-derived terminal code and Zig runtime
components. RDC ships under MIT and maintains `THIRD_PARTY_NOTICES.md`; LGPL-2.1
statically linked into a distributed binary is a real licensing question that must be
resolved by the Owner or counsel before shipping, not waved through. **This is the single
largest unresolved risk in the OpenTUI route.**

### 3.4 Terminal behaviour

| Behaviour             | Ink                                                                                      | OpenTUI                                     | Textual                                        | Web                       |
| --------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------- | ------------------------- |
| CJK / fullwidth width | correct                                                                                  | correct (probe: 12 cols for 6 CJK chars)    | correct                                        | n/a                       |
| Combining marks       | correct                                                                                  | correct (5 combining pairs = 5 cols)        | correct                                        | n/a                       |
| ZWJ emoji sequence    | not tested                                                                               | counted as 2 cols                           | not tested                                     | n/a                       |
| NO_COLOR              | **ignored** (155 SGR sequences with `NO_COLOR=1`)                                        | **ignored** (colour still written to spans) | **honoured** (falls back to terminal defaults) | n/a (CSS)                 |
| Narrow window         | **broken**: at 60 cols card borders and text overlap (`states`/`ink-baseline-60x30.png`) | reflows cleanly at 60 and 80 cols           | reflows, drops columns                         | reflows via media queries |
| Mouse                 | not exercised                                                                            | **driven**: three SGR clicks hit three rows | native                                         | native                    |

The narrow-window result is the most consequential. RDC runs over SSH on whatever terminal
the operator has; the incumbent stack visibly corrupts at 60 columns in a layout we wrote
ourselves. OpenTUI handled the same fixture at 60 columns without intervention.

Mouse support is not taken from documentation. `spikes/opentui-try/mouse_probe.py` drives a
real PTY: it writes SGR press/release sequences at the cells of three rows and the app logs
the element each event reached. All three clicks hit the intended row on both Bun and Node
26 (`x=4`, `y=1/2/3`, one `down` event each) — the coordinates are the app's own, so the
hit-test is correct, not merely wired.

NO_COLOR being ignored by both TypeScript routes means RDC must implement the fallback
itself — a design requirement, not a library feature (see §7).

### 3.5 Crash safety: terminal restoration

`spikes/opentui-try/restore.py` runs the same app under a PTY and kills it five ways,
checking that every terminal mode it enables (alternate screen, hidden cursor, the four
mouse reporting modes, bracketed paste) is reset before the process dies.

| Shutdown path                    | Modes left enabled |
| -------------------------------- | ------------------ |
| Normal exit (`renderer.destroy`) | none               |
| SIGTERM                          | none               |
| SIGINT                           | none               |
| Uncaught exception, no handler   | **all of them**    |
| Uncaught exception, RDC handler  | none               |
| SIGKILL                          | **all of them**    |

So the library cleans up on every path a process can still run code on, including SIGTERM
and SIGINT, but an unhandled exception bypasses it. The fifth row is the answer: an
`uncaughtException` handler that calls `renderer.destroy()` before exiting restores the
terminal. SIGKILL cannot be caught by any process, so that row is a terminal limitation, not
an OpenTUI defect — RDC must document that a `kill -9` leaves the operator's terminal in
alternate-screen mode and `reset` recovers it. This is a concrete obligation, now with
evidence behind it, not an open question.

### 3.5 Edge states

Captured in `evidence/screens/states-*.png` from the OpenTUI prototype:

- **Long values** — a 70-character tool name and a 150-character path. The prototype's first
  attempt silently hard-cut the tool name with no ellipsis, which looks like data
  corruption; the fix (explicit `…` within a fixed cell budget) is now a design rule.
- **Empty** — explains _why_ it is empty (service running, Tunnel connected, nothing called
  yet) and offers the two next actions, rather than showing a blank table.
- **Read failed** — names the failing command, shows its stderr, and marks the remaining
  status as possibly stale with its actual source. It does not silently fall back to a
  green "running" badge.

## 4. Scored comparison

Scores are 1–5 against RDC's constraints, weighted by how much they affect this product.
Evidence is cited per row; a score without evidence is marked as an unknown.

| Criterion             | Weight | Ink (incumbent)                                 | OpenTUI                                                 | Textual                                                | Web                                                   |
| --------------------- | ------ | ----------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------- |
| Visual quality        | 15%    | 2 — box-drawing only, no colour depth beyond 16 | 5 — truecolour, Flexbox, custom borders                 | 4 — CSS, but terminal-grid limited                     | 5 — full typography and layout                        |
| GUI-like interaction  | 15%    | 2 — keyboard only                               | 5 — mouse, focus, pointer, resize                       | 4 — mouse, focus, command palette                      | 5 — everything a browser has                          |
| Terminal support      | 15%    | 2 — broken at 60 cols, ignores NO_COLOR         | 4 — reflows, but ignores NO_COLOR                       | 5 — handles NO_COLOR and narrow windows                | 1 — needs a browser                                   |
| Runtime compatibility | 10%    | 5 — works on Node 26 and Bun                    | 3 — **fails on Node 22**, needs Node 26+ or Bun         | 2 — needs a Python runtime RDC does not otherwise ship | 5 — Bun only                                          |
| Distribution          | 15%    | 5 — 1.2 MB, no native code                      | 2 — 75 MB, 8.6 MB native library, LGPL question         | 1 — second runtime in the release                      | 3 — one HTML file, but a browser to open it           |
| Reliability           | 10%    | 4 — stable, but corrupts narrow layouts         | 4 — no crash in spikes; terminal restore not yet tested | 4 — stable                                             | 4 — browser handles it                                |
| Security              | 5%     | 5 — no new surface                              | 4 — native code in-process                              | 4 — no new surface                                     | 2 — local HTTP server needs auth, origin checks, CSRF |
| Engineering cost      | 10%    | 5 — already written                             | 3 — new renderer, new binding, sparse Node CI evidence  | 2 — second language and toolchain                      | 3 — two stacks to maintain                            |
| Product fit           | 5%     | 2 — reads as a debug console                    | 5 — reads as a control center                           | 4 — good, but off-stack                                | 4 — best visuals, wrong surface for SSH               |

Weighted totals: **Ink 3.40, OpenTUI 3.85, Web 3.60, Textual 3.30.**

The web route scores highest on pure experience and lowest on the fact that the Owner
connects over SSH to a headless VM with no `DISPLAY`, no `WAYLAND_DISPLAY`, and an inactive
`graphical-session.target`. A local web UI there means an SSH port forward plus a browser on
the client machine — a workflow change the Owner has not asked for. It stays as a documented
alternative, not a recommendation.

## 5. Tauri 2: not viable here

- No `DISPLAY`, no `WAYLAND_DISPLAY`, `graphical-session.target` inactive.
- `ldconfig -p | grep -c webkit2gtk` returns **0** — the WebView RDC would need is absent.
- The Owner's access path is SSH.

A Tauri app cannot be launched, screenshotted, or accepted on the actual release target. It
is excluded on evidence, not on preference.

## 6. Ratatui and Bubble Tea: not prototyped

Both are credible and mature. Neither was prototyped because the acceptance bar in #50 is a
working proof on the release target plus a credible packaging story, and both add a second
compiled language and toolchain to a repository whose gate is entirely TypeScript/Bun. If
the OpenTUI licensing question in §3.3 cannot be resolved, Ratatui becomes the strongest
fallback: a single statically linked binary with no runtime dependency at all, at the cost
of moving the UI out of the existing language. This is recorded as an explicit open
decision for the Owner, not as a rejected option.

## 7. Recommendation

**Adopt OpenTUI for the interactive workspace, keep Ink until migration completes, and do
not adopt Textual, Tauri, or a local web UI.**

Rationale, in order of weight:

1. It is the only route that both renders RDC's real data well _and_ stays in the existing
   TypeScript/Bun toolchain and release pipeline.
2. It fixes the incumbent's concrete, reproduced defects: 60-column corruption and no
   mouse support.
3. Its costs are bounded and known: 75 MB install, an 8.6 MB native library, Node 22
   unsupported (already true of `engines.node >= 26`), and NO_COLOR left to RDC.

The recommendation is conditional on two things the Owner must decide:

- **The LGPL-2.1 static-link question** (§3.3). If counsel says no, fall back to Ratatui.
- **The Node 22 exclusion.** `engines.node` already says `>=26`, so this changes nothing
  today, but it must be restated in the release notes because the failure mode is a hard
  runtime error, not a degraded render.

Design requirements that follow from the evidence, regardless of route:

- RDC implements NO_COLOR itself: no colour attribute, plus textual status markers so
  state is never carried by colour alone.
- Every table cell truncates with an explicit ellipsis inside a fixed cell budget.
- Every empty and error state names its cause and its source of truth.
- The UI must degrade to a usable layout at 60 columns.

## 8. Open items

| Item                                                | Status                                                                                                          |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| LGPL-2.1 static-link obligation for `libopentui.so` | **Unresolved — Owner/counsel decision**                                                                         |
| Terminal restoration after a crash in OpenTUI       | Tested (§3.5): clean on exit/signals/handled exception; SIGKILL leaves modes set — RDC must own a handler       |
| OpenTUI React binding on Node 26 in CI              | Verified by hand on Node 26.15 and Bun 1.4.5, including a `bun build --target=node` bundle; no upstream CI data |
| Mouse interaction in OpenTUI                        | Driven through a real PTY on Bun and Node 26 (§3.4); three clicks hit three rows                                |
| `@opentui/react` long-term maintenance              | Unknown; Core is the maintained surface                                                                         |
| Textual packaging if Python were adopted            | Not investigated; route not recommended                                                                         |
| Ratatui packaging and binary size                   | Not investigated; fallback only                                                                                 |
