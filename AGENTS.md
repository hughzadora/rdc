# Remote Commander

RDC is a Linux x86-64 CLI for running Desktop Commander through the official
OpenAI Secure MCP Tunnel client. `docs/design.md` defines the command, service,
privacy, and release contract. `README.md` is generated; do not edit it by hand.

## Toolchain

Use Bun and uv with `bun.lock` and `uv.lock`. just orchestrates the gate.
Gitleaks has no npm or PyPI release, so `scripts/tools/install-gitleaks.sh`
fetches one pinned release and verifies its published checksum.
Turbo caches tsrs, Oxlint and dependency-cruiser checks. Use Oxfmt, Knip,
Semgrep via `rill-quality rules`, Lefthook, Commitlint, rumdl, typos, Tombi,
ShellCheck and Gitleaks.
Run Python through uv and lint it with Ruff. Use tsdown for the Bun package
and Bun compile for the standalone binary. Do not use npm or pnpm, publish to
the npm Registry, or install RDC from a source checkout.

```sh
uv run --locked just setup
uv run --locked just hooks-install
uv run --locked just ci
```

The canonical gate is `just ci` in the uv environment. `just sync` updates
`docs/openapi.json` from `APP_SCHEMA` through zod-openapi and rebuilds the
README. Commit both generated files when their inputs change. The Bun patch
in `patches/` pins the qualified Semgrep version for the Rill compiler.

## Branches

`main` carries released work. `test` is a permanent integration branch for
development integration, functional testing, and Owner acceptance. Land changes
in `test` through a pull request that runs the same gate as `main`. The Owner
promotes accepted work from `test` to `main`; do not merge into `main`
directly.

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
