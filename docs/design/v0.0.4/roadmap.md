# RDC v0.0.4 — implementation roadmap

Status: proposed. **No implementation issue may start until the Owner approves the design
package in PR [#54](https://github.com/hughzadora/rdc/pull/54) and the LGPL decision in
[ADR 0001](adr/0001-ui-platform.md).**

This roadmap turns [architecture.md](architecture.md) into dependency-ordered GitHub issues.
Each issue states its scope, acceptance and dependencies; the issue, not this file, is the
working record once implementation starts.

## 1. Sequence

| #   | Issue                                                                                                     | Depends on         | Outcome                                                         |
| --- | --------------------------------------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------- |
| T1  | [#55](https://github.com/hughzadora/rdc/issues/55) Define the v1 activity event contract                  | —                  | Shared Zod schema, bounds, redaction helpers                    |
| T2  | [#56](https://github.com/hughzadora/rdc/issues/56) Run Desktop Commander behind a transparent stdio proxy | T1                 | Byte-exact relay, budget, event emission, drop counter          |
| T3  | [#57](https://github.com/hughzadora/rdc/issues/57) Read activity events from the service journal          | T2                 | `ActivitySnapshot` with ok/stale/unavailable and ring buffer    |
| T4  | [#58](https://github.com/hughzadora/rdc/issues/58) Arm and match an external Plugin verification          | T2                 | Challenge file, `rdc verify`, `verification.matched`            |
| T5  | [#59](https://github.com/hughzadora/rdc/issues/59) Expose one status snapshot to CLI and workspace        | T3                 | Extracted `application/status.ts`, additive `status --json`     |
| T6  | [#60](https://github.com/hughzadora/rdc/issues/60) Scaffold the OpenTUI workspace shell                   | T5                 | Renderer lifecycle, router, header, Help, restore handlers      |
| T7  | [#61](https://github.com/hughzadora/rdc/issues/61) Build the Overview screen                              | T6                 | Health cards, activity preview, calls/min, outcome mix          |
| T8  | [#62](https://github.com/hughzadora/rdc/issues/62) Build Activity and Event detail                        | T6, T3             | Live tail, filters, selection, detail, all states               |
| T9  | [#63](https://github.com/hughzadora/rdc/issues/63) Build Diagnostics, verification, Actions and Help      | T6, T4, T5         | Independent health rows, Verify flow, palette, key map          |
| T10 | [#64](https://github.com/hughzadora/rdc/issues/64) Switch the default workspace and remove Ink            | T7, T8, T9         | OpenTUI is `rdc`; Ink dependency and old tests removed          |
| T11 | [#65](https://github.com/hughzadora/rdc/issues/65) Package OpenTUI and disclose native licences           | T10, LGPL decision | Notices, native-asset checks, archive audit, README/design docs |
| T12 | [#66](https://github.com/hughzadora/rdc/issues/66) Physical systemd and real external Plugin acceptance   | T11                | Owner-run acceptance record                                     |

T4 and T5 can run in parallel with T3 once T2 lands. T7, T8 and T9 can run in parallel once
T6 lands. T11 must not merge before the LGPL question is answered.

## 2. Issue specifications

### T1 — Define the v1 activity event contract

- Add `src/contracts/events.ts`: `EventSchema` with `v`, `ts`, `session`, `seq`, `event`,
  `requestId`, `tool`, `method`, `outcome`, `durationMs`, `progressEvents`, `errorCode`,
  `argKeys`, `argElements`, `challengeHash`, `dropped`; enums for event names and outcomes.
- Add bounds (240-char strings), control-character sanitisation and a single encoder used by
  the proxy and tests. No payload fields.
- Tests: valid/invalid round-trip, unknown major version, oversized values, control chars,
  optional-field combinations, monotonic `seq` validation helper.
- Acceptance: contracts module has no application/platform imports; no production behavior
  changes; `mise run ci` green.

### T2 — Run Desktop Commander behind a transparent stdio proxy

- Replace the in-process Zod patch with `src/tunnel/proxy.ts`: spawn the server entry,
  forward stdin and stdout byte-exact, forward child stderr, enforce the argument budget
  before forwarding `tools/call`, and emit the contract events to stderr.
- Keep `dist/bin/mcp-guard.js` as the unit entry point and keep the current guard available
  until the proxy passes the harness.
- Implement the bounded queue, `dropped` count and `proxy.overloaded`; handle child exit and
  signals; never log payloads or argument values.
- Promote `spikes/mcp-observe/harness.mjs` into repository tests: stdout parseability and
  byte equality, 119-line fixture, concurrency by id, `start_process` + `sleep 20`
  cancellation, 2 s duration, oversized-argument rejection, sentinel secret absent, raw
  output absent, malformed-line handling.
- Acceptance: all harness checks pass; a transient systemd unit writes `proxy.started` to
  the journal; `mise run ci` green; no change to the systemd unit shape.

### T3 — Read activity events from the service journal

- Add `src/platform/journal-events.ts`: `journalctl --user -u rdc.service -o json` reader
  that preserves the raw record and extracts `MESSAGE` JSON lines; distinguish non-JSON
  child stderr from malformed events.
- Add `src/application/activity.ts`: `ActivitySnapshot` = events (bounded 500), session
  boundaries, `ok | stale | unavailable`, last successful read, failing command and stderr.
- No new store. Keep `src/platform/journal.ts` output for `rdc log` unchanged.
- Tests: fake `journalctl` with valid events, malformed lines, missing journal, permission
  failure, session restart, sequence gap, 500-event cap.
- Acceptance: UI-facing facade returns the documented states; no direct platform import
  from `src/tui/**`; tests cover read-error and stale copy inputs.

### T4 — Arm and match an external Plugin verification

- Add `rdc verify --arm | --status | --cancel` to the command registry and Commander.
- Write `~/.rdc/verify/challenge.json` atomically (`0600`, `0700` directory) with token,
  truncated hash, target path, created time and TTL. Print only the path and TTL.
- The proxy reads the challenge on `read_file`, matches the token in the path, emits
  `verification.matched` with the truncated hash, and clears the file. Start-up, expiry,
  cancellation, profile change and version change clear it.
- Tests: arm/expire/cancel, restart invalidation, token never printed or journaled, match
  requires the exact path, local health never sets `verified`.
- Acceptance: CLI and workspace share one verification state; a forged local probe cannot
  produce `verified`.

### T5 — Expose one status snapshot to CLI and workspace

- Extract status collection from `src/application/commands.ts` into
  `src/application/status.ts` without changing `rdc status` output semantics.
- Extend the status contract additively with service/tunnel/MCP evidence and ages needed by
  the four cards; keep `status --json` stable for existing fields.
- Tests: existing status tests still pass; unknown manager, absent unit, failed unit, stale
  poll and missing MCP initialization produce distinct states.
- Acceptance: CLI and workspace call the same function; timeout and unknown handling is
  covered.

### T6 — Scaffold the OpenTUI workspace shell

- Add `@opentui/core` and `@opentui/react`; create the renderer only in a TTY.
- Implement the router, header/source line, tab navigation (`g o/g a/g d`), Help (`?`),
  focus model, mouse enablement, resize handling and NO_COLOR theme selection.
- Install `uncaughtException`, `unhandledRejection`, `SIGINT`, `SIGTERM` and `SIGHUP`
  handlers that destroy the renderer and restore the terminal; test each path in a PTY.
- Refuse terminals narrower than 60 columns with a one-line message; keep the 60×30 layout
  as the floor.
- Acceptance: shell runs on Node 26.15 and Bun 1.4.5; every exit path restores the terminal
  except SIGKILL (documented `reset`); no screen imports `src/platform/**` directly.

### T7 — Build the Overview screen

- Four independent state cards with their own source and age; live activity preview; calls
  per minute; outcome mix.
- Empty/read-error/unknown variants replace derived panels rather than showing zeroes.
- Responsive rules from [screens.md](experience/screens.md): 120/76/60 columns, short card
  labels below 70, explicit truncation with `…`.
- Acceptance: PTY captures at 120×38, 76×28 and 60×30 match the design; NO_COLOR keeps
  glyphs and words; no chart restates a value without the number.

### T8 — Build Activity and Event detail

- Filter line, event table, selection preservation, detail pane at ≥100 columns, full Event
  detail below 100; live tail and backfill; empty/loading/read-error/unknown/stale states.
- Lifecycle, duration, error code and argument shape only; `o` journal in the pane, `j` on
  Event detail, `c` copy id.
- Acceptance: filtering, keyboard and mouse selection, journal handoff, stale banner and
  dropped-event notice are tested; 60-column table drops `id` and the session filter.

### T9 — Build Diagnostics, verification, Actions and Help

- Independent health rows, Plugin verification panel with the T4 state machine, recent
  journal, Actions palette generated from the command registry, Help key map.
- Destructive actions use the CLI confirmation words; disabled actions state their reason.
- Acceptance: every palette row shows its exact CLI equivalent; `verified` only follows a
  matched event; Help documents mouse, NO_COLOR and the SIGKILL `reset` caveat.

### T10 — Switch the default workspace and remove Ink

- Wire `rdc` with no arguments to the OpenTUI workspace; keep non-TTY behavior unchanged.
- Delete `src/tui/workspace.tsx`, remove `ink` from `package.json`, `bun.lock`, build
  externals and Knip configuration, and replace `tests/workspace_pty.py`.
- Update `docs/design.md`, generated README and `AGENTS.md` wording where the stack is
  described.
- Acceptance: no Ink import or dependency remains; the full PTY suite and workspace
  evidence pass on Node 26 and Bun; CLI behavior and `status --json` are unchanged.

### T11 — Package OpenTUI and disclose native licences

- Add the native library and its transitive components to `THIRD_PARTY_NOTICES.md` with
  licences and the FFmpeg/LGPL disclosure.
- Extend `scripts/verify-package.ts` to assert the native asset exists in the mise archive,
  the extracted CLI starts the workspace, and the notices cover audited components; record
  both archive sizes.
- Re-run `scripts/audit.ts`; update `rill-compiler.json`/README and release notes (Node 26,
  size, LGPL decision).
- Acceptance: both artifacts verify from clean directories; the npm-format Bun consumer
  still starts the workspace; no unlisted native component ships.
- **Blocked by the LGPL decision.** If rejected, re-run this issue with Ratatui.

### T12 — Physical systemd and real external Plugin acceptance

- On the Debian host: install the candidate, run a transient/user unit, confirm the journal
  receives proxy events, arm verification, ask the external Plugin to read the fixture, and
  confirm `verification.matched` correlates with `request.completed`.
- Record the installed version, unit state, journal evidence, request id and timestamp.
- Acceptance: Owner-signed acceptance record; local health checks are not accepted as a
  substitute. This is a separate gate from automated tests.

## 3. Migration and removal checklist

- [ ] Contracts and proxy land before any workspace default change.
- [ ] Workspace screens run behind a development entry until T10.
- [ ] `src/tui/workspace.tsx` and `ink` are removed in T10, not left as a fallback closure.
- [ ] `tests/workspace_pty.py` is replaced, not duplicated.
- [ ] The systemd unit entry (`dist/bin/mcp-guard.js`) and its absolute executable path are
      preserved.
- [ ] `docs/design.md`, README and notices are updated in the same PR as the switch.
- [ ] No user configuration, credential, Tunnel profile or upstream history is removed.

## 4. Verification gates

| Gate                     | T1  | T2  | T3  | T4  | T5  | T6  | T7  | T8  | T9  | T10 | T11 | T12 |
| ------------------------ | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `mise run ci`            | ✓   | ✓   | ✓   | ✓   | ✓   | ✓   | ✓   | ✓   | ✓   | ✓   | ✓   |     |
| Protocol harness         |     | ✓   |     |     |     |     |     |     |     | ✓   | ✓   |     |
| PTY render snapshots     |     |     |     |     |     | ✓   | ✓   | ✓   | ✓   | ✓   |     |     |
| Terminal restore paths   |     |     |     |     |     | ✓   |     |     |     | ✓   |     |     |
| Packaging + notices      |     |     |     |     |     |     |     |     |     |     | ✓   |     |
| Physical systemd         |     | ✓   |     |     |     |     |     |     |     |     | ✓   | ✓   |
| Real Plugin call (Owner) |     |     |     |     |     |     |     |     |     |     |     | ✓   |

`✓` means the gate is required before that issue closes, not that it must be re-run from
scratch; reuse cached evidence only when the candidate bytes are unchanged.

## 5. Definition of done for v0.0.4

- The OpenTUI workspace is the default interactive surface and Ink is gone from the
  production closure.
- Real external calls appear as correlated Activity rows with outcome and duration; an
  unobserved call is never shown.
- Plugin verification is two-sided, expires, and is invalidated by restart.
- 60×30, NO_COLOR, CJK, empty/loading/read-error/unknown and every terminal exit path are
  covered by committed evidence.
- Packaging, notices and the LGPL decision are resolved; both artifacts verify from clean
  directories.
- The Owner has accepted a physical systemd run and one real external Plugin call.

## 6. Risks and Owner decisions

| Risk / decision                      | Handling                                                    |
| ------------------------------------ | ----------------------------------------------------------- |
| LGPL-2.1 static link                 | Block T11; fall back to Ratatui if rejected                 |
| Node 26 floor                        | Already in `engines.node`; disclose in release notes        |
| Native asset missing from an archive | T11 asserts presence and startup from the extracted archive |
| Event flood / dropped events         | Bounded queue, `dropped` count, Diagnostics notice          |
| Trace-context correlation            | Optional follow-up; not part of v0.0.4 acceptance           |
| Visual hierarchy and chart choice    | #49 open questions; resolve before T7/T8 close              |
| Real Plugin acceptance scheduling    | Owner gate; must be a real external call, not a local probe |

No time estimates are implied by the ordering. Issues close on evidence, not on elapsed
time.
