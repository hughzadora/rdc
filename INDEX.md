# Repository index

RDC is a Linux x86-64 CLI for running Desktop Commander through the official
OpenAI Secure MCP Tunnel. Use this map to find the authoritative owner of each
surface, the native commands, and the recovery path.

## Product and operator entry points

| Path                                   | Responsibility                                                                                                         | When to use                                         |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| [README.md](README.md)                 | Canonical English product promise, install, first-success journey, configuration, diagnosis, About and Acknowledgments | Start here for installation and daily use           |
| [README.zh-CN.md](README.zh-CN.md)     | Semantic Chinese operator mirror                                                                                       | Chinese operator guide                              |
| [Design contract](docs/design.md)      | Service, transport, privacy, state ownership, version and release contract                                             | Verify behavior and boundaries before changing them |
| [Support](.github/SUPPORT.md)          | Support channels and redaction rules                                                                                   | Prepare a reproducible report                       |
| [Security policy](.github/SECURITY.md) | Private vulnerability reporting                                                                                        | Report a vulnerability without exposing credentials |

## Source ownership

| Path                                       | Responsibility                                                      | When to use                               |
| ------------------------------------------ | ------------------------------------------------------------------- | ----------------------------------------- |
| [src/bin/rdc.ts](src/bin/rdc.ts)           | Private service dispatch and public CLI entry                       | Trace process startup and command routing |
| [src/cli/entry.ts](src/cli/entry.ts)       | Single Commander command tree                                       | Add or change flags and subcommands       |
| [src/core/ui/](src/core/ui/)               | Sole presentation boundary, redaction, journal and tool summaries   | Change human-readable output              |
| [src/platform/xdg.ts](src/platform/xdg.ts) | Single resolver for config, state, data and runtime roots           | Change XDG ownership or path resolution   |
| [src/application/](src/application/)       | Use cases, setup, migration, upgrade, rollback, health and activity | Trace service lifecycle and recovery      |
| [src/contracts/](src/contracts/)           | Machine-readable status and activity schema                         | Check published JSON contracts            |
| [src/tunnel/](src/tunnel/)                 | Tunnel client install/resolve, MCP guard and tool-call recorder     | Inspect transport and argument bounds     |
| [src/storage/](src/storage/)               | Private auth and redacted activity storage                          | Inspect on-disk state format              |
| [AGENTS.md](AGENTS.md)                     | Contributor and agent instructions                                  | Follow repository engineering rules       |

## Engineering commands

Use Bun and uv with frozen lockfiles. `just` orchestrates the gate. Do not use
npm or pnpm, or publish to the npm Registry.

```sh
uv run --locked just setup           # install locked dependencies and pinned native tools
uv run --locked just hooks-install   # enable Lefthook local hooks
uv run --locked just ci              # full local quality, test, consumer and Standard gate
uv run --locked just pty             # real PTY and pipe matrix
uv run --locked just action-pins     # verify workflow Action pins against toolchain/actions.json
bun run check:standard               # v0.1.42 core-toolchain, structure and delivery gate
```

`README.md` and `README.zh-CN.md` are hand-maintained; `bun run sync:api`
regenerates [docs/openapi.json](docs/openapi.json) from `APP_SCHEMA` only.
Local `gh act` simulation is opt-in only; hosted CI on the exact candidate SHA
is authoritative.

## Verification, delivery and recovery

| Path                                                                     | Responsibility                                                 | When to use                               |
| ------------------------------------------------------------------------ | -------------------------------------------------------------- | ----------------------------------------- |
| [justfile](justfile)                                                     | Canonical local and hosted gate entry points                   | Run checks or build                       |
| [package.json](package.json) / [bun.lock](bun.lock)                      | Version source, Bun runtime and JS/TS pin authority            | Build a candidate                         |
| [pyproject.toml](pyproject.toml) / [uv.lock](uv.lock)                    | Locked Python tool environment                                 | Run Python checks and PTYs                |
| [toolchain/actions.json](toolchain/actions.json)                         | Immutable GitHub Actions pin registry                          | Audit workflow supply chain               |
| [.github/workflows/ci.yml](.github/workflows/ci.yml)                     | Hosted PR and main checks                                      | Verify exact head SHA                     |
| [.github/workflows/auto-release.yml](.github/workflows/auto-release.yml) | Exact-source release classification and tag reservation        | Diagnose no-release or release provenance |
| [.github/workflows/release.yml](.github/workflows/release.yml)           | Hosted release artifact build and provenance                   | Verify published checksums                |
| [docs/rebuild-evidence.json](docs/rebuild-evidence.json)                 | Rill Standard v0.1.42 outcome and contract record              | Inspect outstanding gates                 |
| [docs/rebuild-structure.json](docs/rebuild-structure.json)               | Exact baseline disposition and permitted retentions            | Inspect structural gate                   |
| [docs/rebuild-plan-120.md](docs/rebuild-plan-120.md)                     | Authorized #120 target structure, disposition and matrix       | Understand the rebuild contract           |
| [scripts/check-standard.ts](scripts/check-standard.ts)                   | Executable Standard, core-toolchain and rebuild-structure gate | Prove local acceptance inputs             |
| [scripts/real-systemd-acceptance.sh](scripts/real-systemd-acceptance.sh) | Disposable systemd cards 1–8                                   | Verify live lifecycle safely              |
| [scripts/tunnel-matrix.sh](scripts/tunnel-matrix.sh)                     | Tunnel fault and recovery matrix                               | Verify transport behavior                 |
| [LICENSE](LICENSE) / [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)    | Legal and redistribution notices                               | Preserve in releases                      |

## Contributing and history

Work on a task branch and open a pull request to `main`; never push development
directly to `main`. See [CONTRIBUTING.md](.github/CONTRIBUTING.md) for commit
policy, Why/How body sections and local checks. Issue tracking is at
[GitHub Issues](https://github.com/hughzadora/rdc/issues).

Dated historical records remain immutable history, not the primary user
journey: [0.0.108 cold starts](docs/rdc-108.md),
[2026-12-21 acceptance](docs/rebuild-acceptance-2026-12-21.md),
[v0.0.100 acceptance](docs/v0.0.100-acceptance.md) and
[v0.0.3 acceptance](docs/v0.0.3-acceptance.md).
