# Remote Commander

RDC is a Linux x86-64 CLI for running Desktop Commander through the official
OpenAI Secure MCP Tunnel client. `docs/design.md` defines the command, service,
privacy, and release contract. `README.md` is generated; do not edit it by hand.

## Toolchain

Use mise and Bun. Oxfmt and Oxlint handle formatting and linting, `tsrs` performs
strict TypeScript checking, Bun Test runs tests, rev-dep enforces module
boundaries and circular imports, and Knip finds unused code and dependencies.
Lefthook and Commitlint run Git checks. Semgrep backs `rill-quality rules`, and
`rill-compiler` generates the README. Do not use npm or pnpm, do not publish to
the npm Registry, and do not install RDC from a source checkout.

```sh
mise install
bun install --frozen-lockfile --ignore-scripts
mise run hooks-install
mise run ci
```

`mise.toml` requests the newest stable release of each tool and `mise.lock`
pins the exact versions `mise install` uses; run `mise lock --bump` and commit
the result to upgrade the stack. `patches/` carries a Bun patch that raises
`rill-compiler`'s qualified Semgrep version; remove it once upstream ships the
same change.

`mise run ci` is the canonical gate. After changing `rill-compiler.json`, run
`bun run readme:build` and commit the regenerated README.

## Branches

`main` carries released work. `test` is a permanent integration branch for
development integration, functional testing, and Owner acceptance. Land changes
in `test` through a pull request that runs the same gate as `main`. The Owner
promotes accepted work from `test` to `main`; do not merge into `main`
directly.

## Constraints

- Managed services require a working systemd user manager; do not claim other
  init systems are supported.
- Preserve user configuration, credentials, Tunnel profiles, and upstream
  history. Setup and uninstall may remove only RDC-owned state.
- Do not modify remote OpenAI or ChatGPT resources, print credentials, or change
  a user's Git configuration.
- Physical-device acceptance and real Plugin calls are separate gates from local
  checks. Report the checks actually run and any skipped item.
