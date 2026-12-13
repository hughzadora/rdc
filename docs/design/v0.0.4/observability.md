# #51 — MCP activity observability: spike findings and event contract

Status: spike complete (design phase). No production code changed.
Evidence: `docs/design/v0.0.4/evidence/observability-harness.log`,
`spikes/mcp-observe/proxy.mjs`, `spikes/mcp-observe/harness.mjs`.

## 1. Root cause (reproduced, not inferred)

The v0.0.3 gap is structural, not a formatting bug.

| Fact                                                                                         | Evidence                                                                                                |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Desktop Commander writes its logs as MCP `notifications/message` on **stdout**               | Direct stdio run: 22 stdout lines, 16 of them `notifications/message`, `stderr` 0 bytes                 |
| The Tunnel client forwards **child stderr** into the journal, not child stdout               | `tunnel-client` binary symbols `appendStderrLine`/`childStderr`; live stderr marker reached the journal |
| The guard runs upstream **in-process** and only patches Zod                                  | `src/tunnel/guard.ts`; `docs/design.md`                                                                 |
| Therefore no component ever observes a tool call, and nothing about it can reach the journal | Live journal shows only `dispatcher forwarded command to MCP server`                                    |

The journal line `dispatcher forwarded command to MCP server` with `rpc_request_id` is a Tunnel-internal
counter. It does not carry the tool name, the outcome, or a duration, and it cannot be joined to a JSON-RPC id.

## 2. Chosen capture boundary: a transparent stdio proxy

The guard becomes a proxy that is the **parent** of Desktop Commander:

```
Tunnel client ──stdio──▶ rdc mcp-guard (proxy) ──stdio──▶ Desktop Commander
        │                        │
        │ stderr (inherited)     ├─ child stdout: forwarded byte-exact to the Tunnel
        ▼                        └─ structured events → own stderr → journal
   systemd journal
```

Why this boundary:

- The request and the response both cross it, so start/success/failure/cancel are observable with a real duration.
- It is the only place that can see both sides without asking upstream for a feature it does not have.
- The child's stdout is **copied**, never parsed-and-reserialized, so the MCP stream stays protocol-clean.
- It replaces the current fail-open monkey-patch with a fail-closed argument budget enforced before upstream Zod.

Rejected alternatives:

- **Parse the Tunnel's own logs.** They carry no tool name or outcome (verified).
- **Read Desktop Commander's native history.** Only the Plugin client can call `get_recent_tool_calls`; it is not
  a local event source, and duplicating it would create a second history store.
- **New local database.** The journal already receives stderr, is local, bounded and retained by systemd.
- **Instrument upstream.** It is a third-party dependency; RDC does not own it.

## 3. Event contract (v1)

One JSON object per line on stderr. Bounded strings (240 chars), terminal-control sanitisation, no payloads.

| Field                     | Type            | Notes                                                               |
| ------------------------- | --------------- | ------------------------------------------------------------------- |
| `v`                       | integer         | schema version, `1`                                                 |
| `ts`                      | ISO-8601 string | event time                                                          |
| `session`                 | UUID            | one per proxy start; changes on service restart                     |
| `seq`                     | integer         | monotonic within a session; detects dropped events                  |
| `event`                   | enum            | see below                                                           |
| `requestId`               | string/number   | JSON-RPC id, when the event concerns one request                    |
| `tool`                    | string \| null  | `tools/call` name only                                              |
| `method`                  | string \| null  | JSON-RPC method                                                     |
| `outcome`                 | enum            | `succeeded` \| `failed` \| `tool_error` \| `cancelled` \| `unknown` |
| `durationMs`              | integer         | request start → terminal event                                      |
| `progressEvents`          | integer         | count of `notifications/progress` seen                              |
| `errorCode`               | integer \| null | JSON-RPC error code                                                 |
| `argKeys` / `argElements` | integer         | shape of the argument object only, never values                     |
| `challengeHash`           | string          | truncated SHA-256 of the verification token, never the token        |
| `dropped`                 | integer         | events dropped by backpressure since the last flush                 |

Event names: `proxy.started`, `verification.armed`, `verification.matched`, `request.started`,
`tool.started`, `tool.rejected`, `request.cancelled`, `request.completed`, `proxy.overloaded`,
`stream.unparsable`, `child.stderr`, `child.exit`, `proxy.signal`.

Lifecycle semantics proven by the harness:

1. `tool.started` is **not** success; only `request.completed` carries an outcome.
2. `outcome: succeeded` requires a `result` without `isError`; `tool_error` requires `result.isError`.
3. A cancelled request gets `outcome: cancelled` **at cancellation time**, because the upstream server may never
   answer it (verified with `start_process` + `sleep 20`: no response was ever sent).
4. Concurrency is matched by JSON-RPC id, never by arrival order (verified with three overlapping calls).
5. A long call keeps its own duration (2036 ms measured for `sleep 2`).
6. Oversized arguments are rejected locally with JSON-RPC `-32602` and never forwarded upstream.

## 4. Verified properties (14/14 harness checks)

- child stdout parseable and byte-exact: 119 lines, 0 unparsable
- every non-cancelled id has a response; cancelled id has a terminal event
- secret string written through `write_file` never appears in the event stream
- raw tool output never appears in the event stream
- challenge token matched without being recorded
- no malformed events

## 5. Privacy and threat model

| Risk                           | Control                                                                                                                      |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Tool arguments leak secrets    | Only shape counts recorded; never values                                                                                     |
| File contents / command output | Never parsed into events; stdout copied, not logged                                                                          |
| Terminal escape injection      | Control chars replaced; length bounded to 240                                                                                |
| Event flood / journald drop    | Per-session bounded queue with `dropped` counter; journald default 10 000 msgs / 30 s per service, burst scaled by free disk |
| Duplicate history store        | Journal is the only durable store; no database                                                                               |
| False "healthy" claims         | Health/readiness never produces a tool event; only an observed call does                                                     |

Limits that remain:

- The proxy observes what crosses stdio. A tool that spawns detached processes keeps running after its call
  returns; the event records the call, not the process lifetime.
- `rpc_request_id` in Tunnel logs is not the JSON-RPC id; correlation uses the proxy's own id and session.
- The upstream may log tool arguments itself as `notifications/message` on stdout. The proxy counts those
  notifications but does not persist their payloads.

## 6. Plugin verification workflow

A local check cannot prove an external Plugin call. The two-sided workflow:

1. `rdc verify --arm` generates a short-lived token, starts/attaches the proxy with `RDC_VERIFY_CHALLENGE`, and
   prints a harmless fixture path such as `/tmp/rdc-verify-<token>/probe.txt`.
2. The Owner asks the external Plugin to read that exact path (a harmless, intentional operation).
3. The proxy sees a `read_file` whose `path` argument contains the token, emits `verification.matched` with only
   the truncated hash, and the CLI confirms the matching `request.completed`.
4. The claim expires after a TTL and is invalidated by service restart, profile change, or version change.

Distinct states the UI must keep separate: local service readiness, Tunnel connectivity, MCP
initialization/discovery, and **verified external Plugin operation**. Only the last one is evidence of a real call.

## 7. Deployment implications

- The unit must invoke the proxy with an absolute runtime path. A transient unit test failed until `node` was
  made absolute, because the systemd environment has no mise PATH; the current unit already records absolute
  paths, so this is a constraint to preserve, not a new one.
- The event stream is the proxy's stderr; the Tunnel forwards it. Confirmed by running the proxy under a real
  systemd transient unit and reading `proxy.started` back from the journal.
- The guard's fail-open warning path is removed: the proxy always enforces the budget itself.

## 8. Unverified / open

- A real external Plugin call correlated to a local event was **not** exercised in this phase (needs Owner).
- Behaviour under the Tunnel's `--mcp.forward-trace-context` was not tested; it could add a control-plane
  request id to `params._meta` and improve correlation. Marked as a follow-up spike.
- journald suppression was confirmed from documentation and defaults, not by forcing an over-limit burst on the
  live host.
