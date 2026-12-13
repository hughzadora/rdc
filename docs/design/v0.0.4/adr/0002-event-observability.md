# ADR 0002 — Activity observability and the event stream

- **Status:** Proposed — part of the v0.0.4 design approval
- **Date:** 2026-12-13
- **Issue:** [#51](https://github.com/hughzadora/rdc/issues/51), consolidated in
  [#52](https://github.com/hughzadora/rdc/issues/52)
- **Evidence:** [findings](../observability.md),
  [harness log](../evidence/observability-harness.log),
  [`spikes/mcp-observe/proxy.mjs`](../../../../spikes/mcp-observe/proxy.mjs)

## Context

Desktop Commander emits its operation logs as MCP `notifications/message` on **stdout**.
The official Tunnel forwards only its direct child's **stderr** to the journal. The current
in-process guard patches Zod and forwards nothing, so a real external Plugin call leaves no
tool-level trace. v0.0.3 acceptance reproduced this gap.

The design needs (a) a tool-call record with outcome, duration and correlation, (b) proof of
an external Plugin call, and (c) no second history store, no payload capture and no upstream
change.

## Decision

1. Replace the in-process guard with a **transparent stdio proxy** that is the Tunnel's
   direct child and spawns Desktop Commander as its own child.
2. Forward child stdout to the Tunnel **byte-exact**; forward child stderr to the proxy's
   stderr; write one bounded JSON object per event to the proxy's stderr.
3. Keep the **systemd journal as the only durable store**. Do not add a database, file log
   or in-memory history that outlives the process.
4. Version the event contract (`v: 1`), correlate by `session` + `requestId`, and never
   record argument values, file contents or tool output.
5. Prove an external Plugin call with a short-lived challenge file that the proxy reads on
   `read_file`; record only a truncated token hash.

## Contract invariants

- `tool.started` is not success. Only `request.completed` carries `outcome`.
- `succeeded` requires a `result` without `isError`; `tool_error` requires `result.isError`.
- A cancelled request becomes `outcome: cancelled` at cancellation time; the upstream may
  never answer it.
- Concurrency is matched by JSON-RPC id, never by arrival order.
- Oversized tool arguments are rejected locally with `-32602` before reaching upstream Zod.
- Event strings are length-bounded (240) and control characters are replaced.
- A gap in `seq` is reported; it is never filled with a synthetic row.
- Consumers ignore an unknown major `v` and say so.

The full field table and lifecycle rules are in [observability.md](../observability.md) §3.

## Alternatives rejected

| Alternative                          | Why not                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------- |
| Parse Tunnel logs                    | No tool name, outcome or joinable JSON-RPC id (verified)                                    |
| Use Desktop Commander's history tool | Only the Plugin client can call it; it is not a local event source; would duplicate history |
| Add a local database                 | A second store, retention and migration surface for data the journal already holds          |
| Instrument upstream                  | Third-party dependency RDC does not own                                                     |
| Keep the in-process patch            | It cannot observe both request and response or emit a real duration                         |

## Consequences

### Positive

- One process boundary observes both sides of every call without changing the MCP stream.
- Outcome, duration, cancellation and concurrency become verifiable facts.
- The same stderr channel already reaches the journal; no new service or port.
- The workspace reads the journal it already displays, so provenance is uniform.

### Negative and limits

- The relay adds one child process and must preserve flow control; a stalled child must not
  make the proxy buffer without bound (bounded queue, drop counter).
- The event stream shares stderr with upstream stderr text; consumers must treat
  non-JSON lines as `child.stderr`, not as failures.
- A detached process started by a tool outlives its call; the event records the call, not
  the process lifetime.
- journald retention and rate limits still apply; RDC cannot promise unlimited history.
- A real external Plugin call and the Tunnel `--mcp.forward-trace-context` path remain
  unverified and are separate gates.

## Obligations

- The proxy must never log payloads; the harness writes a sentinel secret and asserts it
  never appears in the event stream.
- `rdc log` must continue to render human-readable journal lines; the new event reader is
  additive and does not change that output.
- The workspace must label read failures, staleness and dropped events explicitly.
- The unit entry (`dist/bin/mcp-guard.js`) stays stable so the systemd unit does not change
  shape during migration.
