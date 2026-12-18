# Contributing

Read [the design contract](../docs/design.md) before changing RDC behavior. The
target is Linux x86-64 with a systemd user manager for managed services.

## Branches

Work on a task branch and open a pull request to `main`. Do not push directly to
`main`; the active repository ruleset governs merge eligibility and final product
acceptance remains with the Owner.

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

The pre-push hook runs `uv run --locked just check-actions`, which validates
workflow syntax and verifies immutable Action pins against the registry. Hosted
GitHub Actions runs the complete PR gate. Local `gh act` simulation is opt-in
only and is not part of routine validation.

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
