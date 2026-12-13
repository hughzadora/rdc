# RDC v0.0.4 — consolidated architecture

Status: proposed for Owner approval. No production implementation has started.
Issues: [#52](https://github.com/hughzadora/rdc/issues/52) (this package),
[#49](https://github.com/hughzadora/rdc/issues/49) (experience),
[#50](https://github.com/hughzadora/rdc/issues/50) (platform),
[#51](https://github.com/hughzadora/rdc/issues/51) (observability).

Companion documents: [product brief](experience/product-brief.md),
[screens](experience/screens.md), [design system](experience/design-system.md),
[platform comparison](platform-comparison.md), [observability findings](observability.md),
[ADR 0001](adr/0001-ui-platform.md), [ADR 0002](adr/0002-event-observability.md),
[roadmap](roadmap.md).

## 1. Decision summary

| Decision              | Choice                                                                                       | Evidence                                     |
| --------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Human interface       | Terminal control center rendered with OpenTUI (conditional on the LGPL decision in ADR 0001) | #50 matrix, 21 captures, mouse/restore tests |
| Capture boundary      | Out-of-process stdio proxy as the Tunnel's direct child, replacing the in-process Zod patch  | #51 harness, 14/14 checks                    |
| Durable event store   | systemd journal only; one JSON object per stderr line; no database or second history store   | #51 contract, `docs/design.md`               |
| Workspace data access | In-process application facade; no local HTTP server or socket                                | #49 brief, §6 below                          |
| Plugin verification   | Short-lived challenge file read by the proxy; hashes and outcomes only, never the token      | #51 §6, ADR 0002                             |
| Runtime               | Existing Node 26 / Bun selection; OpenTUI verified on Node 26.15 and Bun 1.4.5               | #50 matrix                                   |
| Distribution          | Keep the npm-format Bun tarball and the mise archive; add native-asset and licence checks    | `scripts/verify-package.ts`, ADR 0001        |
| Automation surface    | Every screen action remains a CLI command; non-TTY behavior is unchanged                     | `docs/design.md`, `src/bin/rdc.ts`           |

Open Owner decisions are listed in §11 and in [roadmap.md](roadmap.md).

## 2. Process and runtime model

```
systemd user unit (remote-commander.service)
  └─ tunnel-client run --profile … --mcp.command "node dist/bin/mcp-guard.js … "
       │  stdin/stdout: MCP JSON-RPC
       └─ mcp-guard (proxy, direct child of the Tunnel)
            ├─ stdin  ← Tunnel            (forwarded to child)
            ├─ stdout → Tunnel            (child stdout, byte-exact)
            ├─ stderr → Tunnel → journal  (child stderr, then event JSON lines)
            └─ Desktop Commander child (stdio)
                 └─ tools: read_file, start_process, …

operator terminal
  └─ rdc  (no arguments, TTY)
       └─ OpenTUI workspace, same process
            ├─ application facade → journal reader (journalctl --user -u …)
            ├─ application facade → status probe (systemctl --user show / Tunnel poll)
            └─ application command registry (rdc start/stop/verify/…)
```

The workspace and the CLI share one process and one command registry. There is no daemon,
IPC endpoint, or privileged helper. The service path is unchanged: `serve()` still spawns the
official Tunnel client with `--mcp.command` built by `src/tunnel/command.ts`; only the guard's
implementation changes from an in-process patch to a relay.

The proxy is the only component that sees both the request and the response. It does not
parse or reserialize the MCP payload for forwarding. It parses only enough of each line to
enforce the argument budget and derive the event fields defined in ADR 0002.

## 3. Modules and boundaries

| Module                           | Responsibility                                                                     | May import                             |
| -------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------- |
| `src/contracts/events.ts`        | Event/activity Zod schemas, enums, bounds, redaction helpers                       | `zod` only                             |
| `src/contracts/status.ts`        | Existing status contract; extended only in a backward-compatible way               | `zod` only                             |
| `src/tunnel/proxy.ts`            | stdio relay, budget enforcement, event emission, backpressure                      | contracts, node built-ins              |
| `src/tunnel/guard.ts`            | Entry shim resolving the child entry and starting the proxy (kept for one release) | proxy                                  |
| `src/platform/journal-events.ts` | Read JSON journal records and extract event lines                                  | contracts, platform                    |
| `src/platform/journal.ts`        | Existing human-readable `rdc log` formatting; unchanged behavior                   | —                                      |
| `src/application/activity.ts`    | Snapshot: recent events, read state, staleness, verification state                 | contracts, platform, application       |
| `src/application/status.ts`      | Extracted status collection used by both CLI and workspace                         | contracts, platform, tunnel, storage   |
| `src/application/commands.ts`    | The single command registry; unchanged CLI contract                                | application, platform, tunnel, storage |
| `src/tui/`                       | OpenTUI screens and input; no direct platform access                               | application, contracts, `@opentui/*`   |
| `src/cli/entry.ts`               | Commander wiring; unchanged                                                        | application                            |
| `src/bin/rdc.ts`                 | Entry selection: `__serve`, CLI args, non-TTY text, TTY workspace                  | cli, tui, application                  |

`.rev-dep.config.json` gains two rules:

- `contracts-are-leaves` keeps contracts free of application/platform/tui imports.
- `tui-does-not-reach-platforms` already prevents the workspace from shelling out to
  `journalctl` or reading files directly; activity data must come through
  `src/application/activity.ts`.

`src/application/commands.ts` must not import `src/tui/**`; the workspace is an entry mode,
not a dependency of the command layer. The current architecture already enforces this.

## 4. Event pipeline

1. The proxy assigns `session` (UUID) and `seq` (monotonic) at start.
2. For each JSON-RPC message it records started/rejected/cancelled/completed events with
   `requestId`, `tool`, `method`, `outcome`, `durationMs`, `progressEvents`, `errorCode`,
   and argument shape counts.
3. It writes one bounded JSON line per event to its own stderr. The Tunnel forwards child
   stderr to the journal; systemd adds `__REALTIME_TIMESTAMP`, `PRIORITY`, `_PID`, etc.
4. The workspace reads the journal with `journalctl --user -u rdc.service -o json`, keeps
   the last N events in memory (bounded ring; N = 500 in v0.0.4), and correlates by
   `session` + `requestId`.
5. A missing or unparsable event line is counted and shown as `stream.unparsable`; it never
   becomes a synthetic activity row.

The event contract is versioned (`v: 1`). Consumers ignore events with an unknown major
version and show a one-line "event contract newer than this build" notice rather than
guessing. Full field semantics, lifecycle rules, privacy limits and rejected alternatives
live in [observability.md](observability.md) and [ADR 0002](adr/0002-event-observability.md).

### Journal retention and backpressure

The proxy keeps a bounded queue per session. When the queue is full it drops the oldest
pending event, increments `dropped`, and emits a single `proxy.overloaded` event with the
count. The workspace shows "N events dropped" in Diagnostics and never pretends the list is
complete. systemd's own retention remains the only retention policy; RDC does not copy
events elsewhere.

## 5. Workspace data flow and states

The workspace is a reader. It never writes to the journal and never invents a row.

| Source       | Producer                      | Fields used                                  | Failure state                       |
| ------------ | ----------------------------- | -------------------------------------------- | ----------------------------------- |
| Service      | `systemctl --user show`       | active state, unit version marker, autostart | `? unknown` + failing command       |
| Tunnel       | health URL / `status` probe   | poll status and age                          | `? unknown` + last successful poll  |
| MCP          | proxy events                  | `proxy.started`, tools/list evidence         | `? unknown` when no initialize seen |
| Activity     | journal event lines           | event contract                               | read-error with command and stderr  |
| Verification | challenge file + proxy events | `verification.armed`, `verification.matched` | `unverified`, expiry reason         |

Refresh behavior:

- Status is polled every 2 s while the workspace is focused; a slow or failed probe keeps
  the previous value but marks it stale with the age.
- Activity follows the journal (`--follow`) and backfills the last 500 events on open.
- The view repaints only the affected panel; no ambient animation (design system §9).
- A service restart changes `session`; the list keeps prior sessions from the journal but
  marks the live tail as a new session, so the operator never mixes them silently.

The four states stay distinct: service readiness, Tunnel connectivity, MCP initialization
and verified external Plugin operation. Only the last one proves a real external call.

## 6. CLI/UI boundary

- Both entry modes call the same registry in `src/application/commands.ts`.
- The workspace runs commands in-process with `onOutput` and an `AbortSignal`, exactly as the
  current Ink workspace does. No shell interpolation and no second parser.
- The Actions palette shows each action's exact CLI equivalent; the mapping is generated
  from the registry, not duplicated copy.
- Destructive actions (`stop`, `upgrade`, `uninstall`, `auth logout`) use the same
  confirmation words and are never the default focus.
- Non-TTY invocations never start the renderer: `rdc` with no arguments prints the two-line
  pointer and exits, preserving scripts and CI. `rdc --help` and every shell command remain
  renderer-free.
- The CLI contract for `status --json` stays additive. New fields are optional or have
  stable defaults so existing consumers do not break.

## 7. Verification state machine

```
unverified ──arm──▶ armed (token hash, expiry) ──matching read_file──▶ verified
     ▲                    │
     └──── expiry / cancel / service restart / profile change ────────┘
```

- `rdc verify --arm` creates `~/.rdc/verify/challenge.json` atomically with mode `0600`
  containing a random token, its truncated SHA-256, creation time, TTL and the target path.
  It prints the path and the TTL; it never prints the token.
- The proxy reads the challenge before evaluating a `read_file` call (small file, no watch
  needed) and compares the token embedded in the path. On a match it emits
  `verification.matched` with the truncated hash only, then clears the challenge.
- Any restart of the proxy invalidates the challenge because the session changes and the
  file is removed on start-up; expiry and cancellation clear it too.
- `verified` is shown only from a matched event in the current session. A local health check
  can never set it.
- The workspace's Verify screen and Diagnostics panel share this state; both name the
  evidence and the expiry.

## 8. Failure and terminal lifecycle

- The renderer is created only in a TTY. `uncaughtException`, `unhandledRejection`, `SIGINT`,
  `SIGTERM` and `SIGHUP` destroy the renderer before exiting, restoring alternate screen,
  cursor, mouse reporting and bracketed paste (measured for the first three; SIGHUP follows
  the same handler path and is covered by a PTY test).
- `SIGKILL` cannot be handled. Help and the terminal-restore documentation tell the operator
  to run `reset`.
- If the journal cannot be read, the Activity view shows the failing command and stderr and
  marks dependent data stale; it does not fall back to a zero-row table.
- If the terminal is narrower than 60 columns, the workspace prints a one-line minimum-size
  message instead of corrupting the frame. 60×30 is the tested floor.

## 9. Packaging, installation, upgrade and rollback

- **Dependencies.** Add `@opentui/core` and `@opentui/react`; remove `ink` when the new
  workspace becomes the default. `react` stays (OpenTUI's React binding). No Python, Rust or
  Go runtime is added.
- **Build.** `bun build` keeps the same two entry points and still externalizes runtime
  dependencies. OpenTUI packages join the external list; no bundling of the native library.
- **npm-format tarball.** `files` stays `dist`, `bin`, notices, licence, README and
  `package.json`. Bun installs `@opentui/*` and its native package from the registry.
- **mise archive.** `scripts/package-mise.sh` already installs the production closure; the
  archive grows by the OpenTUI tree and its shared object. Size is recorded, not hidden.
- **Notices.** `THIRD_PARTY_NOTICES.md` must enumerate OpenTUI, its native components and
  the statically linked FFmpeg/libwebp/Yoga/Ghostty-derived code with their licences. The
  LGPL static-link question in ADR 0001 remains an Owner/counsel decision.
- **Package checks.** `scripts/verify-package.ts` must assert that the native library is
  present in the mise archive, that the CLI still runs from the extracted archive, and that
  the notices file lists every component found by the audit. `scripts/audit.ts` audits the
  resolved closure as today.
- **Upgrade/rollback.** Unchanged: `rdc upgrade` stages in a private home, validates the
  actual unit and readiness, then cuts over; `rdc rollback` restores the previous verified
  service. No data migration is required because the journal is the only store.
- **Release trigger.** Unchanged: a merged PR touching `src/` marks a release; assets are
  built from the verified `main` tip. The first release containing OpenTUI needs the LGPL
  decision and the notices before publication.

## 10. Test and acceptance gates

| Gate                   | What it proves                                                              | Runs where           |
| ---------------------- | --------------------------------------------------------------------------- | -------------------- |
| Unit/type/lint         | contracts, redaction, budget, proxy framing, activity snapshot              | `mise run ci`        |
| Protocol harness       | byte-exact stdout, concurrency, cancellation, budget, no secrets/output     | `bun test` + PTY     |
| Workspace render       | every screen/state at 120/76/60 columns, NO_COLOR, CJK                      | PTY snapshots        |
| Terminal lifecycle     | normal exit, SIGINT, SIGTERM, SIGHUP, uncaught exception restore modes      | PTY harness          |
| Packaging              | tarball/mise archive contain and run the native UI; notices complete        | `verify-package.ts`  |
| Physical systemd       | a real transient/user unit starts the proxy and the journal receives events | Debian host          |
| Real Plugin acceptance | an external Plugin read matches `verification.matched` and is correlated    | Owner, separate gate |

Automated fixtures do not count as physical-device acceptance, and a local probe does not
count as a Plugin call. The roadmap marks both explicitly.

## 11. Risks, unknowns and Owner decisions

| Item                                    | State / mitigation                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| LGPL-2.1 static link in `libopentui.so` | **Owner/counsel decision.** If rejected, Ratatui is the recorded fallback.           |
| Node 22 excluded                        | `engines.node >= 26` already; release notes must say it.                             |
| Native library packaging                | New checks in `verify-package.ts`; archive size grows from ~1.5 MB to ~75 MB.        |
| React binding maturity                  | Verified by hand on Node 26.15 and Bun 1.4.5; no broad upstream CI evidence.         |
| Event flood / journald drop             | Bounded queue + `dropped` counter + `proxy.overloaded`; not forced against live host |
| Trace-context correlation               | Tunnel `--mcp.forward-trace-context` untested; optional follow-up, not required      |
| Real external Plugin call               | Not exercised in design phase; separate Owner gate                                   |
| Remote/browser surface                  | Out of scope; no local HTTP/IPC surface added                                        |
| Four-card hierarchy / chart choice      | #49 open visual questions for the Owner                                              |

## 12. Migration and removal plan

1. Land contracts and the proxy behind tests; the service runs the proxy only after its
   harness and a transient-unit test pass. The in-process guard path remains until then.
2. Land the workspace screens behind a development-only entry (not the default `rdc`
   behavior) and capture PTY evidence at 120/76/60 columns.
3. Switch `rdc` with no arguments to the OpenTUI workspace. Keep the old Ink workspace
   reachable for one release through an environment-variable escape hatch only if needed;
   no user-facing flag is documented.
4. Delete `src/tui/workspace.tsx`, remove `ink` from `package.json`, `bun.lock` and the
   build externals, and replace `tests/workspace_pty.py` with the OpenTUI PTY suite.
5. Remove the old guard shim once the proxy has passed a full release cycle; keep
   `dist/bin/mcp-guard.js` as the stable unit entry point throughout.
6. Update `docs/design.md`, the generated README and `THIRD_PARTY_NOTICES.md` in the same
   PR as the switch. A source checkout is never installed as the service.

Obsolete-code removal is part of the switch issue, not a later cleanup: leaving Ink in the
production closure would keep a second renderer, its dependency tree and its test surface
alive after the replacement is accepted.
