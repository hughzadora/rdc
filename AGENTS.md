# Remote Commander

`INDEX.md` is the repository's navigation map for product, operations, and
contributor documentation.

RDC is a Linux x86-64 CLI for running Desktop Commander through the official
OpenAI Secure MCP Tunnel client. `docs/design.md` defines the command, service,
privacy, and release contract. `README.md` and `README.zh-CN.md` are hand-maintained.

## Toolchain

Use Bun and uv with `bun.lock` and `uv.lock`. just orchestrates the gate.
Gitleaks has no npm or PyPI release, so `scripts/tools/install-gitleaks.sh`
fetches one pinned release and verifies its published checksum.
Turbo caches tsrs, Oxlint and dependency-cruiser checks. Use Oxfmt, Knip,
Semgrep via `scripts/quality.ts`, Lefthook, Commitlint, rumdl, typos, Tombi,
ShellCheck and Gitleaks.
Run Python through uv and lint it with Ruff. Use tsdown for the Bun package
and Bun compile for the standalone binary. Do not use npm or pnpm, publish to
the npm Registry, or install RDC from a source checkout.

```sh
uv run --locked just setup
uv run --locked just hooks-install
uv run --locked just ci
```

The canonical gate is `just ci` in the uv environment. Every Rill rebuild
must also pass `bun run check:standard`. This validates
`docs/rebuild-evidence.json` with the versioned `@rill/standard` release and
rejects any non-PASS outcome or stale source inventory. Pre-push runs
`just draft` with every local check. Only external delivery and independent
review may remain unverified for transport. Hosted CI runs strict `just ci`
on the exact PR head. The protected check and release require acceptance.
Keep native CI evidence outside the committed report. `just action-pins`
checks every workflow action against `toolchain/actions.json`. `just sync`
updates
`docs/openapi.json` from `APP_SCHEMA` through zod-openapi. Commit the generated
file when its inputs change.

## Branches

Use a task branch and open a pull request to `main`. Never push directly to
`main`; GitHub's active repository ruleset governs merge eligibility. The Owner
retains final product acceptance.

## Versions

Each release unit follows SemVer from `0.0.100`: new packages start there and
development increments the patch digit (0.0.100, 0.0.101, ...), never minor or
major during development. `rdc-tools` in `pyproject.toml` is the local tool
environment, not a release unit, and does not follow this scheme.

## Constraints

- Managed services require a working systemd user manager; do not claim other
  init systems are supported.
- Preserve user configuration, credentials, Tunnel profiles, and upstream
  history. Setup and uninstall may remove only RDC-owned state.
- Do not modify remote OpenAI or ChatGPT resources, print credentials, or change
  a user's Git configuration.
- Physical-device acceptance and real Plugin calls are separate gates from local
  checks. Report the checks actually run and any skipped item.
