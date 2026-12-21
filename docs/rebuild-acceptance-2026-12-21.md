# RDC rebuild acceptance — 2026-12-21

## Candidate

- Repository: hughzadora/rdc
- Branch: rebuild/rill-0.1.34-consumer
- Candidate source before this record: c62c7517c3637e8403d8be49905ef3e6d0be90fc
- Product version: 0.0.107
- Rill Standard: @rill/standard from the immutable v0.1.38 Release asset
- Recovery tag: fallback/rdc-rebuild-2026-12-18 resolves to the replaced main commit

## Local gates

| Gate                                   | Result     | Evidence                                                                             |
| -------------------------------------- | ---------- | ------------------------------------------------------------------------------------ |
| Static type, lint and architecture     | PASS       | bun run check:static, 3 Turbo tasks                                                  |
| Unused/API contracts                   | PASS       | bun run check:unused, bun run check:api                                              |
| Bun tests                              | PASS       | 103 tests, 475 assertions                                                            |
| Build                                  | PASS       | just build, package and standalone binary                                            |
| PTY and recovery suite                 | PASS       | just pty, terminal, setup compensation, credential, follow teardown, version fixture |
| Isolated systemd device acceptance     | PASS       | scripts/real-systemd-acceptance.sh, cards 1–8                                        |
| Real host Plugin boundary probe        | PASS       | authorized read-only read_file call completed through the active host tunnel         |
| External Plugin call on this candidate | UNVERIFIED | no live service cutover or credential mutation was authorized                        |

## Isolated systemd cards

The disposable rdcacc user used an exact compiled candidate and a
synthetic Tunnel client.

- managed official tunnel-client download and checksum path
- setup with environment key and no autostart
- stop/start/restart/status and enable/disable
- enabled service started in a new user session
- bounded logs and explicit follow cancellation
- noninteractive credential success and fail-closed missing-key path
- failed-service repair
- CLI/service version divergence
- upgrade, rollback and re-upgrade
- markerless legacy receipt and unit migration
- failed staging preserved the running prior service
- uninstall removed only RDC-owned state and preserved the reused Tunnel profile

No real credential, profile, production service or customer data was changed.

## Minimum-intervention assessment

The local candidate completed implementation, recovery and verification
without Owner action after the initial authorization. The only unresolved
acceptance item is external Plugin delivery on the rebuilt candidate. It
requires a live service cutover and remains explicitly outside the isolated
test.

## Standard adoption

The earlier table is historical. The active matrix in
[rebuild-evidence.json](rebuild-evidence.json) binds the candidate before
the evidence-only update. Any change outside that file requires fresh evidence.
The rollout boundary is the last pre-adoption commit 742072d. Historical
commits retain their original messages. New commits must pass the shipped
Conventional Commits policy with nonempty Why and How sections.

Use both README files for first use and the [repository index](../INDEX.md)
for source ownership. Oxfmt covers both portals. Rumdl checks local targets,
anchors and table spacing. The commit hook and PR job use the same config.

Metrics cover this adoption pass from the first recorded main workflow start.
Counts exclude earlier rebuild work. No features have Owner acceptance in
this pass. Completion, cost and maintenance impact remain unknown.
Quality totals count outcome rows. Unverified rows count as skipped.
Keep the candidate blocked until the transport matrix, hosted verification,
fresh independent review and authorized external journey have evidence.
