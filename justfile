set shell := ["bash", "-euo", "pipefail", "-c"]
export TURBO_TELEMETRY_DISABLED := "1"

_default:
    @just --list

setup:
    bun install --frozen-lockfile --ignore-scripts
    uv sync --locked
    bash scripts/tools/install-gitleaks.sh

[positional-arguments]
run *args:
    bun src/bin/rdc.ts "$@"

update-rill:
    bun scripts/update-rill.ts

check-actions:
    bash scripts/tools/check-actions.sh

hooks-install:
    bun run hooks:install

hooks-uninstall:
    bun run hooks:uninstall

sync:
    bun run sync:api
    bun run readme:build

check:
    bun run format:check
    bun run check:static
    bun run check:unused
    bun run check:api
    bun run check:readme
    uv run --locked ruff check tests
    uv run --locked tombi lint --offline pyproject.toml uv.lock
    uv run --locked rumdl check AGENTS.md THIRD_PARTY_NOTICES.md docs .github
    uv run --locked typos
    uv run --locked shellcheck scripts/*.sh scripts/tools/*.sh bin/rdc
    bash scripts/tools/install-gitleaks.sh
    .tools/bin/gitleaks dir . --no-banner --redact
    uv run --locked bun run check:quality

build:
    bun run build
    bun run compile

pty:
    uv run --locked python tests/terminal_pty.py
    uv run --locked python tests/workspace_pty.py .
    uv run --locked python tests/setup_rollback_pty.py .
    uv run --locked python tests/tunnel_client_pty.py .
    uv run --locked python tests/uninstall_rollback_pty.py .
    uv run --locked python tests/credential_pty.py .
    uv run --locked python tests/demo_exit_pty.py
    uv run --locked python tests/workspace_exit_pty.py
    uv run --locked python tests/log_exit_pty.py
    bun run test:version

test: build
    bun test
    just pty

consumer: build
    #!/usr/bin/env bash
    set -euo pipefail
    if [[ -z ${RDC_RELEASE_DIR:-} ]]; then
      RDC_RELEASE_DIR=$(mktemp -d)
      export RDC_RELEASE_DIR
      trap 'rm -rf -- "$RDC_RELEASE_DIR"' EXIT
    fi
    bun run check:package
    bun scripts/audit.ts

ci: check test consumer
