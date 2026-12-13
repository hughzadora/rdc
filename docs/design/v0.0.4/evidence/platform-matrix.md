# Platform measurements — raw evidence

Collected 2026-12-13 on the release target:

- Debian 13 (trixie), Linux 6.12.117+deb13-amd64, x86-64, glibc
- Node 26.15.0 and Node 22.20.0 (both via mise), Bun 1.4.5
- Python 3.15 (mise), textual 8.2.8, Pillow 13.0.0
- No `DISPLAY`, no `WAYLAND_DISPLAY`, `graphical-session.target` inactive
- `ldconfig -p | grep -c webkit2gtk` → `0`

Every number below was produced by a script in this repository's `spikes/` directory, not
copied from documentation. Frames were captured through a real PTY at the stated size.

## Startup: time to first output byte

Measured by forking a PTY, exec'ing the prototype, and timing the first readable chunk.

| Route                 | Command                              | Run 1 | Run 2 | Run 3 |
| --------------------- | ------------------------------------ | ----- | ----- | ----- |
| Ink 8 + Bun           | `bun app.tsx`                        | 69 ms | 70 ms | 69 ms |
| OpenTUI + Bun         | `bun shot.tsx overview 120 36`       | 54 ms | 54 ms | 54 ms |
| OpenTUI + Node 26.15  | `node shot.node.mjs overview 120 36` | 94 ms | 94 ms | 94 ms |
| Textual + Python 3.15 | `.venv/bin/python probe.py`          | 89 ms | 89 ms | 90 ms |
| Local web + Bun       | `bun server.ts` → `url.txt` written  | 6 ms  | 5 ms  | 6 ms  |

OpenTUI + Node 22.20.0 fails before producing output:

```
Error: Failed to initialize OpenTUI render library: OpenTUI native FFI is not available for this runtime yet
```

## Steady-state resident memory (VmRSS, sampled at 0.5 / 1.0 / 2.0 / 2.9 s)

| Route                 | 0.5 s | 1.0 s | 2.0 s | 2.9 s |
| --------------------- | ----- | ----- | ----- | ----- |
| Ink 8 + Bun           | 69 MB | 69 MB | 69 MB | 69 MB |
| OpenTUI + Bun         | 74 MB | 74 MB | 74 MB | 74 MB |
| OpenTUI + Node 26.15  | 92 MB | 92 MB | 92 MB | 92 MB |
| Textual + Python 3.15 | 37 MB | 37 MB | 37 MB | 37 MB |

Web server RSS while serving (Bun.serve, HTML preloaded): ~28 MB for the serving process.
The viewer's browser process is separate and not counted.

## Render throughput

200 successive re-renders of an N-row table inside a tight loop with one `setImmediate`
between frames — no artificial sleep, so this measures achievable frame rate.

| Rows | OpenTUI (Bun)            | Ink (Bun)                              |
| ---- | ------------------------ | -------------------------------------- |
| 50   | 0.34 ms/frame — 2941 fps | 0.31 ms/frame — 3226 fps               |
| 200  | 0.98 ms/frame — 1020 fps | 0.89 ms/frame — 1124 fps               |
| 1000 | 4.45 ms/frame — 225 fps  | 5.37 ms/frame — 186 fps                |
| 5000 | 25.09 ms/frame — 40 fps  | 181.87 ms/frame — 5 fps (60-frame run) |

## Install and artifact size

| Route                                             | Size                     | Detail                                           |
| ------------------------------------------------- | ------------------------ | ------------------------------------------------ |
| Ink + React (production deps already in the repo) | ink 1.2 MB, react 268 KB | No native code                                   |
| OpenTUI                                           | 75 MB `node_modules`     | `@opentui` subtree 27 MB; `libopentui.so` 8.6 MB |
| Textual                                           | 61 MB venv               | `textual` package 7.7 MB; requires Python 3.11+  |
| Local web prototype                               | 16 KB HTML/CSS           | No dependencies                                  |

`bun install --ignore-scripts` of `@opentui/core@0.9.17`, `@opentui/react@0.9.17`,
`react@19.3.1` in an empty directory: 19 packages, 3.07 s, working `libopentui.so`, no
build step.

`ldd libopentui.so` → `linux-vdso`, `libm`, `libc`, `ld-linux`, `libpthread`, `libdl`.
No WebKit, no X11, no Wayland client library.

## Terminal behaviour

### Unicode width (OpenTUI, real PTY, 60x16)

Each row places a `◀` marker after a fixed 12-cell prefix. Correct width calculation puts
every marker on the same column.

| Input        | Content                 | Rendered width | Marker column |
| ------------ | ----------------------- | -------------- | ------------- |
| `ascii:`     | `abcdefghij`            | 10             | 22            |
| `cjk:`       | `中文备注内容`          | 12             | 24            |
| `fullwidth:` | `ＡＢＣ１２３`          | 12             | 24            |
| `emoji:`     | `🚀🚀🚀`                | 6              | 18            |
| `combining:` | `ééééé` (e + U+0301 x5) | 5              | 17            |
| `mixed:`     | `混合ab中文`            | 10             | 22            |
| `zwj:`       | `👨‍👩‍👧`                    | 2              | 14            |
| `box:`       | `┌─┬─┐`                 | 5              | 17            |

Wide characters are two cells, combining marks are zero cells, and the ZWJ family sequence
is a single two-cell grapheme. All correct.

### NO_COLOR

| Route          | `NO_COLOR=1` | Result                                                          |
| -------------- | ------------ | --------------------------------------------------------------- |
| Ink 8          | set          | **Ignored** — 155 SGR sequences emitted                         |
| OpenTUI 0.9.17 | set          | **Ignored** — spans keep their `fg` colour                      |
| Textual 8.2.8  | set          | **Honoured** — SVG fill palette falls back to terminal defaults |

### Narrow windows

- **Ink at 60 cols**: card borders and their labels overlap; the bottom border of a card is
  drawn through its wrapped text. Captured in `screens/ink-baseline-60x30.png`.
- **OpenTUI at 60 and 80 cols**: the same fixture reflows without overlap. Captured in
  `screens/opentui-overview-60x30.png` and `opentui-overview-80x30.png`.
- **Textual at 72x24**: columns drop, layout stays legible. Captured in
  `screens/textual-overview-72x24.png`.
- **Web at 560 and 400 px**: media queries collapse cards to two columns then one; tables
  scroll horizontally rather than clipping. Captured in `screens/web-overview-560x760.png`
  and `web-overview-400x760.png`.

### Mouse hit-testing (OpenTUI, real PTY, 100x30)

`spikes/opentui-try/mouse_probe.py` spawns the app, waits for the first frame, and writes
SGR press/release sequences at column 5 of the rows the app drew. The app logs the element
each `down` event reached.

| Runtime | Target row  | Event received   |
| ------- | ----------- | ---------------- |
| Bun     | overview    | down at x=4, y=1 |
| Bun     | activity    | down at x=4, y=2 |
| Bun     | diagnostics | down at x=4, y=3 |
| Node 26 | overview    | down at x=4, y=1 |
| Node 26 | activity    | down at x=4, y=2 |
| Node 26 | diagnostics | down at x=4, y=3 |

Coordinates are 0-based in the app, so a click at terminal column 5 / row 2 arrives as
x=4, y=1 on the correct element. All six clicks hit the intended row.

### Terminal restoration (OpenTUI, real PTY)

`spikes/opentui-try/restore.py` records which modes the app enables — alternate screen,
cursor hidden, mouse button/drag/any-motion/SGR reporting, bracketed paste — and whether the
matching reset sequence is emitted before the process dies.

| Shutdown path                   | Result                                   |
| ------------------------------- | ---------------------------------------- |
| Normal exit                     | all modes reset                          |
| SIGTERM                         | all modes reset                          |
| SIGINT                          | all modes reset                          |
| Uncaught exception, no handler  | **every mode left enabled**              |
| Uncaught exception, RDC handler | all modes reset (handler destroys first) |
| SIGKILL                         | **every mode left enabled**              |

SIGKILL cannot be handled by any process, so that row is a limitation of the operating
system, not of the library. The unhandled-exception row is actionable: RDC must install an
`uncaughtException` handler that destroys the renderer before exiting.

### Node 26 packaging path

`bun build --target=node mouse_app.tsx --outfile=mouse_app.node.mjs --external @opentui/core
--external @opentui/react` produced a 1.29 KB bundle that runs under Node 26.15 and passes
the same mouse probe. This is the shape RDC's `build` script already uses (`--target=node`
with externals), so the native library is resolved at runtime from `node_modules` rather
than inlined.

## Native library licensing

`@opentui/core-linux-x64@0.9.17` bundles `libopentui.so` (8.6 MB) with these notices in the
package: `LICENSE-FFMPEG` (GNU LGPL 2.1), `LICENSE-LIBWEBP`, `LICENSE-GHOSTTY`,
`LICENSE-YOGA`, `LICENSE-LLVM`, `LICENSE-ZIG`, `LICENSE-ZLIB`, `LICENSE-WUFFS`,
`LICENSE-STB`, `LICENSE-LCMS2`, `LICENSE-MINGW-W64`, `LICENSE-GDTOA`.

`FFMPEG-SOURCE.md` states: _"Native video statically links a minimal decode-only FFmpeg
9.0.2 build … GPL and nonfree components are disabled … License: LGPL-2.1-or-later."_

RDC is MIT (`package.json`, `LICENSE`). A statically linked LGPL-2.1 library inside a
distributed MIT binary carries obligations (notice retention, and depending on the reading,
relinking ability). This is not resolved by this spike and is recorded as an Owner/counsel
decision.

## Tauri 2 feasibility

| Check                                                 | Result                    |
| ----------------------------------------------------- | ------------------------- |
| `DISPLAY`                                             | unset                     |
| `WAYLAND_DISPLAY`                                     | unset                     |
| `systemctl --user is-active graphical-session.target` | `inactive`                |
| `ldconfig -p \| grep -c webkit2gtk`                   | `0`                       |
| Owner access path                                     | SSH (Tailscale addresses) |

No WebView runtime, no display server, no local session. A Tauri window cannot be opened,
screenshotted, or accepted on this host.
