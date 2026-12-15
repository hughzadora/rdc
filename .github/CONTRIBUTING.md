# Contributing

Read [the design contract](../docs/design.md) before changing RDC behavior. The
target is Linux x86-64 with a systemd user manager for managed services.

## Branches

`main` carries released work. `test` is a permanent integration branch for
development integration, functional testing, and Owner acceptance. Every change
lands in `test` first, through a pull request that runs the same quality gate
as `main`. Accepted work moves from `test` to `main` as a release decision;
`test` is never deleted.

## Versions

Each release unit follows SemVer from `0.0.100`: new packages start there and
development increments the patch digit (0.0.100, 0.0.101, ...), never minor or
major during development.

```sh
uv run --locked just setup
uv run --locked just hooks-install
uv run --locked just ci
```

Use Bun and uv with frozen lockfiles. Do not use npm or pnpm or publish to the
npm Registry. `just ci` checks formatting, lint, types, module boundaries,
unused code, Semgrep rules via `scripts/quality.ts`, generated files,
ShellCheck, Gitleaks, both builds, Bun tests, PTY regressions, package
consumers and dependency advisories. Run `just sync`
inside the uv environment to refresh generated contracts and documentation.

Before pushing, install `actionlint` and `act` on `PATH` or in `.tools/bin`.
The pre-push hook runs `uv run --locked just check-actions`. This lints the
workflows and runs the PR job, including `just ci`, on a clean copy of HEAD.
Use Docker by default. For trusted commits on a Linux host without Docker,
`RDC_ACT_HOST=1 uv run --locked just check-actions` runs actions directly on
the host. Set `RDC_ACT_HOST=1` for the hook too when using this mode.

`README.md` and `README.zh-CN.md` are hand-maintained. Do not edit them
through a generator.

Lefthook refuses a custom `core.hooksPath` by default. If this repository's
retired hook installer set the local value to `.githooks`, remove that exact
value before running `uv run --locked just hooks-install` again.

```sh
git config --local --get-all core.hooksPath
git config --local --fixed-value --unset-all core.hooksPath .githooks
```

Repository-local Git settings are shared across linked worktrees. Check whether
another worktree still uses the old hooks before removing the value.

In a PR, describe the change, its lifecycle or data impact, and the checks you
actually ran. Update the affected documentation. Never include credentials,
Tunnel profile contents, or unredacted personal paths. Do not make live OpenAI
or ChatGPT changes for repository validation.
