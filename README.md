<a id="readme-top"></a>

<div align="center">
  <h1>RDC — Remote Commander</h1>
  <p><strong>Self-hosted Desktop Commander over OpenAI Secure MCP Tunnel</strong></p>
  <p>
    <a href="https://github.com/hughzadora/rdc/releases"><img src="https://img.shields.io/badge/version-0.0.111-blue" alt="Version 0.0.111 from the declared version source" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License MIT" /></a>
    <a href="https://github.com/hughzadora/rdc/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/hughzadora/rdc/release.yml?label=release+workflow" alt="Release workflow status for hughzadora/rdc" /></a>
    <a href="#getting-started"><img src="https://img.shields.io/badge/OS-Linux-blue" alt="Operating systems: Linux" /></a>
  </p>
  <p><a href="https://github.com/hughzadora/rdc/issues">Report a bug or request a feature</a></p>
</div>

[Repository index](INDEX.md) · **English** | [简体中文](README.zh-CN.md)

> RDC installs and supervises one systemd user service that runs the official Desktop Commander MCP server through the official OpenAI Secure MCP Tunnel client. It keeps the runtime key private, bounds oversized tool arguments, and gives operators a conventional CLI for status, diagnostics and local activity.

## Table of Contents

- [Getting started](#getting-started)
- [First successful setup](#first-successful-setup)
- [Daily commands](#daily-commands)
- [Configuration and ownership](#configuration-and-ownership)
- [Diagnosis and recovery](#diagnosis-and-recovery)
- [Upgrade and uninstall](#upgrade-and-uninstall)
- [Security and privacy](#security-and-privacy)
- [Compatibility and limits](#compatibility-and-limits)
- [About](#about)
- [Acknowledgments](#acknowledgments)
- [License](#license)

<a id="getting-started"></a>

## Getting started

**Supported host:** Linux x86-64 with a working systemd user manager. RDC does not support other init systems.

### Install

Install mise first by following the [official installation guide](https://mise.jdx.dev/getting-started.html#installing-mise), then install the current release with mise in one command:

```sh
mise use -g github:hughzadora/rdc@0.0.111
```

mise verifies the downloaded asset against GitHub's published digest or the release checksum file, installs the pinned version, and makes `rdc` available through its shims. This is the supported user install path; there is no manual archive extraction or PATH setup. RDC requires Linux x86-64 and a working systemd user manager.

To deploy the service and configure its Tunnel connection, run `rdc setup`. In an interactive terminal it guides you through the required choices and hides the runtime key. For a preconfigured non-interactive host, set `RDC_API_KEY` and use `rdc setup --yes`. Then check the local result with `rdc status`.

## First successful setup

`rdc setup` detects the current installation, resolves or downloads the official `tunnel-client`, selects the Tunnel profile, validates it with `tunnel-client doctor`, shows the plan, and registers the systemd user service with transactional compensation on failure.

```sh
export RDC_API_KEY="your-tunnel-runtime-key"
rdc setup --yes          # non-interactive; enables autostart
rdc status               # human-readable readiness and versions
rdc status --json        # machine-readable status contract
```

`rdc status` exits `0` with `Service: running` and `Local ready: yes` when the local service is healthy. `rdc setup --yes` enables autostart unless `--no-autostart` is given. Use `--profile <name>` and `--tunnel-id <id>` only when creating a new Tunnel profile. In a terminal without `RDC_API_KEY`, `rdc setup` prompts for the key with input hidden; positional secrets are rejected.

**Important:** Local readiness is not proof that an external Plugin has called a tool. The `/readyz`, `/health/control-plane` and `/health/mcp` endpoints report local state only, and `rdc status` labels observed tool calls separately from external Plugin delivery.

## Daily commands

| Command                                | Purpose                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| `rdc status [--json]`                  | Service state, versions, autostart, Tunnel/MCP health and last observed activity |
| `rdc doctor`                           | Grouped checks with short facts and targeted remedies                            |
| `rdc logs [-n N] [--follow] [--json]`  | Bounded private activity; `-f` streams local activity and service events         |
| `rdc start` / `stop` / `restart`       | Control the registered service                                                   |
| `rdc enable` / `disable`               | Manage service autostart                                                         |
| `rdc auth status` / `login` / `logout` | Inspect or update the stored runtime key                                         |
| `rdc upgrade` / `rollback`             | Cut over to the installed CLI version or restore the previous verified service   |
| `rdc uninstall --yes`                  | Remove the RDC service and RDC-owned state                                       |
| `rdc --help` / `--version`             | Conventional help and version without changing local state                       |

Global options: `-v, --verbose` writes diagnostic events to stderr; `--no-color` and `NO_COLOR` disable ANSI color. Piped output and `--json` stay ANSI-free. `status --json` writes one JSON object; `logs --json` writes one UTC activity event per NDJSON line.

Command migration from earlier releases: `rdc log` → `rdc logs` (add `--follow` to stream); `rdc autostart enable` / `disable` → `rdc enable` / `rdc disable`; `rdc autostart status` → `rdc status`; the retired `demo` and workspace commands are gone. Run `rdc --help` for the authoritative tree.

## Configuration and ownership

RDC resolves configuration, state, data and runtime locations according to the [XDG Base Directory Specification](https://specifications.freedesktop.org/basedir-spec/latest/). Relative XDG variables are ignored in favor of the defaults. Normal operation never depends on `~/.mcp-cli` or `~/.rdc`.

| Setting                     | Location / value                                | Purpose                                                                                                 |
| --------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `RDC_API_KEY`               | Environment; hidden prompt on interactive setup | Tunnel runtime key; stored under the private state root at `0600` in a `0700` directory                 |
| `XDG_CONFIG_HOME`           | Default `~/.config`                             | systemd user unit `systemd/user/remote-commander.service`                                               |
| `XDG_STATE_HOME`            | Default `~/.local/state`                        | `${XDG_STATE_HOME}/rdc`: `auth.json`, `installation.json`, `upgrade-backup`, private `activity/*.jsonl` |
| `XDG_DATA_HOME`             | Default `~/.local/share`                        | Managed `tunnel-client` versions and standalone release binaries                                        |
| `XDG_RUNTIME_DIR`           | Valid private runtime dir, else state root      | Ephemeral loopback `health-url` pointer scoped to the state identity                                    |
| `RDC_TUNNEL_CLIENT`         | Absolute path                                   | Overrides `tunnel-client` resolution order                                                              |
| `TUNNEL_CLIENT_PROFILE_DIR` | Directory                                       | Custom profile directory when creating a profile                                                        |

`getting-started`: `rdc setup` validates the selected profile and writes only RDC-owned files. `RDC_HOME` is an internal staged-override for `rdc upgrade` and must be an absolute path; it is not needed for normal setup.

Legacy state from earlier RDC releases is not copied by read-only commands. `status`, `doctor`, `logs` and `auth status` report that migration is needed without writing anything. `rdc setup` and `rdc upgrade` perform an idempotent, no-overwrite migration of RDC-owned `auth.json`, `installation.json` and `health-url` files only; legacy files and upstream history remain intact.

## Diagnosis and recovery

```sh
rdc status
rdc doctor
rdc logs --lines 250
rdc --verbose <command>
```

| Symptom                                                                  | Cause                                         | Next step                                                              |
| ------------------------------------------------------------------------ | --------------------------------------------- | ---------------------------------------------------------------------- |
| `rdc: command not found`                                                 | Binary not on `PATH`                          | Check `mise which rdc` and `mise env`; ensure mise shims are on `PATH` |
| `Non-interactive confirmation required… Pass --yes.`                     | No TTY for a confirmation                     | Add `--yes` to `setup`, `auth login`, `logout` or `uninstall`          |
| `Set RDC_API_KEY in the environment before non-interactive setup/login.` | Key not provided                              | Export `RDC_API_KEY` before the command                                |
| `Official tunnel-client is unavailable.`                                 | Download/verify failed or no client on `PATH` | Inspect `rdc doctor`; check network access                             |
| Legacy state notice                                                      | Old RDC state present                         | Run `rdc setup` or `rdc upgrade` to migrate explicitly                 |
| `RDC rejected a tool argument with more than 10000 elements.`            | Guard budget exceeded                         | Reduce the payload before repeating the call                           |

Redact keys, Tunnel IDs, profile contents and personal paths before sharing any output. See [support](.github/SUPPORT.md) and [security policy](.github/SECURITY.md).

## Upgrade and uninstall

1. Install the exact release with the mise command above. If you previously installed RDC manually, verify `command -v rdc` resolves through mise before continuing; an older `~/.local/bin/rdc` earlier on `PATH` can shadow the mise shim.
2. Run the newly selected CLI explicitly with `mise exec github:hughzadora/rdc@0.0.111 -- rdc upgrade`. It stages that CLI under a private override, snapshots the live unit/receipt/autostart state, cuts over, verifies a fresh `/readyz`, commits the receipt and keeps `upgrade-backup`. `rdc upgrade` has no `--yes` flag.
3. If verification fails, the upgrade restores the previous unit and state. `rdc rollback` restores the previous verified service from `upgrade-backup` later. Keep the previous mise version until upgrade succeeds and you no longer need that rollback path.
4. `rdc uninstall --yes` stops the service, disables autostart, and removes the unit and RDC-owned state. It preserves Tunnel profiles and upstream configuration. Then run `mise unuse -g github:hughzadora/rdc@0.0.111` to remove the global mise selection and installed CLI.

See [design contract](docs/design.md) for the full service, transport, privacy and release contract.

## Security and privacy

- **No listening network surface:** health endpoints bind to loopback on a dynamic port; there is no fixed port.
- **Key handling:** the runtime key is stored in plaintext at `0600` under a `0700` state directory and passed only as `CONTROL_PLANE_API_KEY` to the official Tunnel client. It is never written into the systemd unit or Tunnel profile.
- **Tool-argument guard:** rejects calls exceeding 10,000 array elements or object keys before Desktop Commander's Zod validation; the stdio reader caps messages at 10 MiB. Upstream Desktop Commander remains affected on its own route; see [security audit policy](security/audit-policy.json).
- **Activity privacy:** bounded private JSONL records contain safe metadata only (tool name, masked target, local outcome and duration); parameters, responses and secrets are excluded.
- **Supply chain:** release archives publish `.sha256` checksums, and the Standard asset and native tool installers are pinned with published digests.

## Compatibility and limits

- Linux x86-64 with a working systemd user manager only.
- Managed service uses the official OpenAI `tunnel-client` and `@wonderwhy-er/desktop-commander` 0.3.7.
- No live rollout, real device acceptance or external Plugin delivery is implied by local checks; local readiness and external Plugin evidence are separate gates.
- Dated historical acceptance records live in [docs](docs/rebuild-acceptance-2026-12-21.md), [v0.0.100](docs/v0.0.100-acceptance.md) and [v0.0.3](docs/v0.0.3-acceptance.md), not in the primary operator journey.

## About

RDC is a self-hosted operator CLI for running Desktop Commander through OpenAI's Secure MCP Tunnel on a personal Linux host. It began as a way to replace hand-managed stdio processes, ad-hoc Tunnel profile edits and raw `journalctl` logs with one auditable systemd user service and a small set of conventional commands. The project is maintained by hughzadora with a conservative scope: preserve verified upstream auth, transport and recovery behavior, keep secrets out of command lines and service units, and make local state ownership explicit.

## Acknowledgments

RDC builds directly on:

- [Official OpenAI Secure MCP Tunnel](https://openai.com/) and its `tunnel-client` executable, which provides the control-plane connection.
- [Desktop Commander](https://github.com/wonderwhy-er/desktop-commander) (MIT), the upstream MCP server that RDC supervises.
- [Commander](https://github.com/tj/commander.js), [Clack](https://github.com/natemoo-re/clack) and [picocolors](https://github.com/alexeyraspopov/picocolors) for the terminal CLI.
- [PVE-mods](https://github.com/Meliox/PVE-mods/blob/fb00d9e3e4638926644cd7c13b9478e2d2d44e73/src/scripts/pve-mods-configure) (MIT) for the linear, terminal-first configuration interaction model; no code, banner, APT mechanism or root administration was copied.
- [Rill Standard](https://github.com/hughzadora/rill/releases/tag/v0.1.42) for the engineering and evidence contract.

Dependency versions and license obligations are recorded in [package.json](package.json), [bun.lock](bun.lock), [pyproject.toml](pyproject.toml), [uv.lock](uv.lock), [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

MIT — Copyright (c) 2026 Remote Commander contributors. See [LICENSE](LICENSE).
