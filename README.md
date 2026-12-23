<a id="readme-top"></a>

<div align="center">
  <h1>RDC — Remote Commander</h1>
  <p><strong>Self-hosted Desktop Commander over OpenAI Secure MCP Tunnel</strong></p>
  <p>
    <a href="https://github.com/hughzadora/rdc/releases"><img src="https://img.shields.io/badge/version-0.0.109-blue" alt="Version 0.0.109 from the declared version source" /></a>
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

**Prerequisites:**

```sh
uname -m                       # x86_64
systemctl --user is-system-running   # running / degraded / maintenance
command -v curl sha256sum tar
```

### Install

Download a release from [GitHub Releases](https://github.com/hughzadora/rdc/releases), verify its `.sha256` file, and install the standalone binary:

```sh
version=0.0.109
archive="rdc-$version-linux-x64.tar.gz"
url="https://github.com/hughzadora/rdc/releases/download/v$version"
dest="${XDG_DATA_HOME:-$HOME/.local/share}/rdc/$version"
(
  set -eu
  case "$version" in
    ""|*[!0-9.]*) printf "Set version to a released RDC version number.\n" >&2; exit 1 ;;
  esac
  link="$HOME/.local/bin/rdc"
  if [ -e "$link" ] && [ ! -L "$link" ]; then
    printf "Refusing to replace the regular file at %s\n" "$link" >&2; exit 1
  fi
  if [ -L "$link" ]; then
    current=$(readlink "$link")
    case "$current" in
      "$HOME"/.local/share/rdc/*/rdc | "${XDG_DATA_HOME:-$HOME/.local/share}"/rdc/*/rdc) ;;
      *) printf "Existing entry left unchanged at %s\n" "$link" >&2; exit 1 ;;
    esac
  fi
  mkdir -p "$dest" "$HOME/.local/bin"
  cd "$dest"
  curl -fSLO "$url/$archive"
  curl -fSLO "$url/$archive.sha256"
  sha256sum --check "$archive.sha256"
  tar -xzf "$archive" --strip-components=1 "rdc-$version/rdc"
  ln -sfnT "$dest/rdc" "$link"
)
```

Put `~/.local/bin` on your `PATH`, then check `rdc --version`. Per-version directories under the data root keep previous binaries available for rollback. Do not install RDC from a source checkout.

For the Bun package distribution, run `bun add --global ./rdc-0.0.109.tgz` after downloading the release tarball and checking its provenance. RDC is not published to the npm Registry.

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

| Symptom                                                                  | Cause                                         | Next step                                                     |
| ------------------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------- |
| `rdc: command not found`                                                 | Binary not on `PATH`                          | Check `~/.local/bin` and the installed version directory      |
| `Non-interactive confirmation required… Pass --yes.`                     | No TTY for a confirmation                     | Add `--yes` to `setup`, `auth login`, `logout` or `uninstall` |
| `Set RDC_API_KEY in the environment before non-interactive setup/login.` | Key not provided                              | Export `RDC_API_KEY` before the command                       |
| `Official tunnel-client is unavailable.`                                 | Download/verify failed or no client on `PATH` | Inspect `rdc doctor`; check network access                    |
| Legacy state notice                                                      | Old RDC state present                         | Run `rdc setup` or `rdc upgrade` to migrate explicitly        |
| `RDC rejected a tool argument with more than 10000 elements.`            | Guard budget exceeded                         | Reduce the payload before repeating the call                  |

Redact keys, Tunnel IDs, profile contents and personal paths before sharing any output. See [support](.github/SUPPORT.md) and [security policy](.github/SECURITY.md).

## Upgrade and uninstall

1. Install the exact new release with the standalone installer or Bun package.
2. Run `rdc upgrade`. It stages the new CLI under a private override, snapshots the live unit/receipt/autostart state, cuts over, verifies a fresh `/readyz`, commits the receipt and keeps `upgrade-backup`. `rdc upgrade` has no `--yes` flag.
3. If verification fails, the upgrade restores the previous unit and state. `rdc rollback` restores the previous verified service from `upgrade-backup` later.
4. `rdc uninstall --yes` stops the service, disables autostart, and removes the unit and RDC-owned state. It preserves Tunnel profiles and upstream configuration. Remove standalone symlinks and unused version directories manually; for the Bun package use `bun remove --global rdc`.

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
