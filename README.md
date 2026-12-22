<a id="readme-top"></a>

<div align="center">
  <h1>RDC — Remote Commander</h1>
  <p><strong>Self-hosted Desktop Commander over OpenAI Secure MCP Tunnel</strong></p>
  <p><a href="https://github.com/hughzadora/rdc/releases"><img src="https://img.shields.io/badge/version-0.0.107-blue" alt="Version 0.0.107 from the declared version source" /></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License MIT" /></a> <a href="https://github.com/hughzadora/rdc/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/hughzadora/rdc/release.yml?label=release+workflow" alt="Release workflow status for hughzadora/rdc" /></a> <a href="#getting-started"><img src="https://img.shields.io/badge/OS-Linux-blue" alt="Operating systems: Linux" /></a></p>
  <p><a href="https://github.com/hughzadora/rdc/issues">Report a bug or request a feature</a></p>
</div>

[Repository index](INDEX.md)

**English** | [简体中文](README.zh-CN.md)

> Run the official Desktop Commander MCP server through the official OpenAI Secure MCP Tunnel. Manage the Tunnel profile, the runtime key, and a systemd user service with local status, logs, and conventional shell commands.

---

## Table of Contents

- [1. What Is This](#1-what-is-this)
- [2. Core Concepts](#2-core-concepts)
- [3. Architecture Overview](#3-architecture-overview)
- [4. Quick Start](#4-quick-start)
- [5. Install and Configure](#5-install-and-configure)
- [6. How It Works](#6-how-it-works)
- [7. Daily Usage Cheat Sheet](#7-daily-usage-cheat-sheet)
- [8. Troubleshooting](#8-troubleshooting)
- [9. FAQ](#9-faq)
- [10. Operations, Upgrade and Rollback](#10-operations-upgrade-and-rollback)
- [11. Rebuild from Scratch (Appendix)](#11-rebuild-from-scratch-appendix)
- [Measured Results (2026-12-14)](#measured-results-2026-12-14)
- [Security Notes](#security-notes)
- [License and Attribution](#license-and-attribution)

---

## 1. What Is This

In one sentence: **a Linux x86-64 CLI that runs the official Desktop Commander MCP server through the official OpenAI Secure MCP Tunnel client, managing the Tunnel profile, the runtime key, and a systemd user service, while bounding oversized tool calls and rendering human-readable logs.**

| How you did it before                                                                           | How you do it now                                                                                          |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Run Desktop Commander over stdio yourself; manage the Tunnel profile, key, and service manually | `rdc setup` registers one systemd user service, stores the key at 0600, and validates the Tunnel profile   |
| No guard on tool-call size; an oversized array can accumulate Zod issues                        | MCP guard rejects calls over 10,000 array elements/object keys before upstream Zod validation              |
| Service state and readiness are opaque; no distinction between CLI and service version          | `rdc status` separates CLI version from service version, and local readiness from external Plugin evidence |
| Logs are raw journalctl; credentials and noise are not filtered                                 | `rdc logs` reads bounded local activity records; `--follow` streams activity and service events            |

**Highlights**

- **Standalone binary**: Bun-compiled Linux x86-64 executable; needs no installed runtime (Bun 1.4.5 target)
- **MCP guard**: bounds every tool call to 10,000 elements before Desktop Commander's Zod 3 validation
- **Version separation**: `rdc status` shows CLI version vs service version; local readiness vs external Plugin call
- **Human-readable logs**: redaction, folding, and private JSONL activity records
  Interactive logs use cyan for starts and tools, green for success, red for failures and yellow for uncertain outcomes. Labels remain readable with `--no-color`, `NO_COLOR`, pipes and JSON.
- **Maturity**: pre-release candidate (`.github/repo-metadata.json`)

---

## 2. Core Concepts

| Concept                                     | One-line explanation                                                                                                        | Analogy                                                                  |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **OpenAI Secure MCP Tunnel**                | Official control-plane connection from your machine to the OpenAI control plane; carries MCP traffic over a managed channel | A private, authenticated pipe between your host and the control plane    |
| **tunnel-client**                           | Official OpenAI executable that maintains the Tunnel connection; RDC downloads, verifies, and runs it                       | The dialer that keeps the pipe open                                      |
| **Tunnel profile**                          | A local YAML file that selects a Tunnel ID and the MCP server command; RDC can own or reuse it                              | A named connection preset                                                |
| **Runtime key**                             | `RDC_API_KEY`; stored plaintext at `${XDG_STATE_HOME:-~/.local/state}/rdc/auth.json` (0600 under 0700)                      | The credential the Tunnel client uses to authenticate                    |
| **systemd user service**                    | `remote-commander.service`; runs under your user manager, carries absolute paths and version markers                        | The long-lived process that keeps the Tunnel + Desktop Commander alive   |
| **Local readiness vs external Plugin call** | `/readyz`, `/health/control-plane`, `/health/mcp` report local state only; they do not confirm a Plugin invoked a tool      | Your service can be "ready" while no external Plugin has called anything |

**Why the guard budget is 10,000**
Desktop Commander 0.3.7 uses Zod 3.25.76 with unbounded caller arrays (`read_multiple_files` accepts `z.array(z.string())`). An oversized array of invalid elements accumulates one issue per element and can exhaust memory. The MCP stdio reader caps one message at 10 MiB, which still admits that input. The guard rejects the call first, so the RDC service path no longer reaches the accumulation. Upstream remains affected (`docs/design.md:221-231`; `security/audit-policy.json`).

```mermaid
flowchart LR
    Client[external MCP call] --> Tunnel[OpenAI Secure MCP Tunnel]
    Tunnel --> TC[official tunnel-client]
    TC --> Guard[RDC MCP guard]
    Guard --> DC["Desktop Commander<br/>(stdio)"]
    CLI[rdc CLI] -->|systemctl --user| SVC[remote-commander.service]
```

---

## 3. Architecture Overview

```mermaid
flowchart TB
    SM[systemd user manager] --> Unit[remote-commander.service<br/>Env RDC_SERVICE_VERSION<br/>Env RDC_TUNNEL_CLIENT<br/>absolute ExecStart]
    Unit --> Serve[__serve]
    Serve --> TC[tunnel-client]
    TC --> CP[Tunnel control plane]
    CLI[rdc CLI] --> State["${XDG_STATE_HOME:-~/.local/state}/rdc<br/>auth.json 0600<br/>installation.json<br/>activity/*.jsonl"]
    Runtime -->|health-url file| Health[loopback endpoints<br/>/readyz<br/>/health/control-plane<br/>/health/mcp]
    Health -.-> Unit
    SM -.-> Journal[journalctl --user]
    Journal --> Log[rdc logs]
```

**Reading the diagram**

- The service unit carries absolute recorded paths and `RDC_SERVICE_VERSION` / `RDC_TUNNEL_CLIENT` env markers; it never depends on an interactive shell's PATH.
- Health endpoints are loopback-only on a dynamic port (written to `health-url` at startup). There is no fixed port.
- State root is `${XDG_STATE_HOME:-~/.local/state}/rdc`. First launch copies only RDC-owned `auth.json`, `installation.json`, and `health-url` files from legacy `~/.mcp-cli` and `~/.rdc` using exclusive copies. Existing destinations are preserved, and legacy roots and historical logs remain untouched.
- Unit location: `${XDG_CONFIG_HOME:-~/.config}/systemd/user/remote-commander.service`.

**Component inventory**

| Component                                                            | Role                                                                |
| -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `rdc` CLI (`src/cli/entry.ts`)                                       | Conventional shell commands                                         |
| `systemd` user service                                               | Runs `__serve`, restarts on failure, tracks version                 |
| `tunnel-client` (resolution: configured → recorded → managed → PATH) | Official OpenAI client; downloaded + SHA256 verified when missing   |
| `__mcp` in binary / `dist/bin/mcp-guard.js` (Bun package)            | Bounds tool arguments to 10,000 elements before upstream Zod        |
| Desktop Commander 0.3.7 (`@wonderwhy-er/desktop-commander`)          | Upstream MCP server (stdio)                                         |
| State files                                                          | `auth.json` (0600), `installation.json`, bounded `activity/*.jsonl` |

---

## 4. Quick Start

### Prerequisites self-check (copy-paste)

```sh
# CPU architecture
uname -m
# expected: x86_64

# systemd user manager
systemctl --user is-system-running
# expected: running / degraded / maintenance (not "failed" or empty)

# Required tools
command -v curl sha256sum tar

# Runtime key (non-interactive path)
export RDC_API_KEY="your-tunnel-runtime-key"
```

### Step flow

```mermaid
flowchart TD
    Pre["Prechecks:\nx86_64, systemd --user,\ncurl/sha256sum/tar, RDC_API_KEY"] --> Inst["Install\n(section 5)"]
    Inst --> Setup["rdc setup --yes\n[--profile=NAME]\n[--tunnel-id=ID]"]
    Setup --> Status[rdc status]
    Status --> Ready{Local ready: yes?}
    Ready -- yes --> Done[Done]
    Ready -- no --> TS[Section 8\nTroubleshooting]
```

### Commands

```sh
# 1. Install (choose one method from section 5)
# 2. Export the Tunnel runtime key
export RDC_API_KEY="your-tunnel-runtime-key"

# 3. Configure and register the service
# --yes accepts confirmations and enables autostart
# --profile/--tunnel-id only when creating a new profile
rdc setup --yes

# 4. Verify
rdc status
# expected: Service running, Local ready yes, exit code 0
```

### Success criteria

- `rdc status` exits 0 with `Service: running` and `Local ready: yes`
- `rdc status --json` returns machine-readable output matching `src/contracts/status.ts:3-41`

### Common pitfalls

| Pitfall                                                            | Why it happens                              | Fix                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------- | ---------------------------------------------------------------------- |
| `Non-interactive confirmation required… Pass --yes.`               | Shell command requires `--yes` when no TTY  | Add `--yes` to `setup`, `auth login`, `logout`, `uninstall`            |
| `Set RDC_API_KEY in the environment before non-interactive setup.` | Key not exported                            | `export RDC_API_KEY="..."` before `rdc setup --yes`                    |
| `Official tunnel-client is unavailable.`                           | Download/verify failed or no client on PATH | Check network; `rdc doctor` reports `config_source`, `profile_load`, … |
| `rdc` not found                                                    | Binary not on PATH                          | Ensure `~/.local/bin` is on PATH; check `command -v rdc`               |
| Local ready no but service running                                 | `/readyz` not responding yet                | `rdc doctor` + `rdc logs --lines 250`                                  |

---

## 5. Install and Configure

### Install the standalone binary (GitHub Releases)

> **Example (not measured)** — only v0.0.100 was on-host install-verified (`docs/v0.0.100-acceptance.md:50-55`). Replace `0.0.107` with a released version that ships the standalone executable.

```sh
version=0.0.107
archive="rdc-$version-linux-x64.tar.gz"
url="https://github.com/hughzadora/rdc/releases/download/v$version"
dest="$HOME/.local/share/rdc/$version"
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
    if [ -e "$current" ]; then
      case "$current" in
        "$HOME"/.local/share/rdc/*/rdc) ;;
        *) printf "Existing entry left unchanged at %s\n" "$link" >&2; exit 1 ;;
      esac
    fi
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

- Per-version directories under `~/.local/share/rdc/` enable rollback.
- Put `~/.local/bin` on your PATH.
- Managed services require a working systemd user manager.
- Do not install RDC from a source checkout.

### Install the Bun package

> **Example (not measured)** — release asset `rdc-<version>.tgz` (`.github/workflows/release.yml:91`); requires Bun >=1.4.0 (`package.json:81-84`); not published to the npm Registry (`AGENTS.md:16-17`).

```sh
bun add --global ./rdc-0.0.107.tgz
```

### Verify the install

```sh
rdc --version
# expected: 0.0.107 (or the version you installed)
```

### Configure (env vars, files, permissions)

| Parameter                                                 | Value                             | Why                                                                                       |
| --------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------- |
| `RDC_API_KEY`                                             | Runtime key for Tunnel            | Shell commands read it; never in unit/profile (`src/application/commands.ts:272,649-650`) |
| `--profile`                                               | Select profile non-interactively  | Used when multiple profiles exist (`src/application/commands.ts:678-679,951`)             |
| `RDC_TUNNEL_CLIENT`                                       | Override tunnel-client resolution | Bypasses configured/recorded/managed/PATH order (`src/tunnel/resolve.ts:81`)              |
| `TUNNEL_CLIENT_PROFILE_DIR`                               | Custom profile directory          | Used by `setup` when creating a profile (`src/application/commands.ts:696`)               |
| `XDG_CONFIG_HOME`                                         | Unit directory base               | `${XDG_CONFIG_HOME:-~/.config}/systemd/user/` (`src/application/commands.ts:120-121`)     |
| `${XDG_STATE_HOME:-~/.local/state}/rdc/auth.json`         | Stored key (0600 under 0700 dir)  | Plaintext key; permissions enforced on write (`src/storage/auth.ts:57-62`)                |
| `${XDG_STATE_HOME:-~/.local/state}/rdc/installation.json` | Service receipt                   | Version, executable, profile, autostart, Tunnel client                                    |
| `$XDG_RUNTIME_DIR/rdc/health-<state-id>.url`              | Dynamic loopback URL              | Written by service; read by `status`/`upgrade`/`doctor`                                   |
| `${XDG_STATE_HOME:-~/.local/state}/rdc/activity/`         | Bounded private activity JSONL    | Safe metadata only; no parameters or results                                              |

**Setup flags table**

| Flag                             | Purpose                                  | Why                                                                      |
| -------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------ |
| `--yes`                          | Accept confirmations; enable autostart   | Non-interactive default; `--no-autostart` to decline                     |
| `--profile <name>`               | Select or create this Tunnel profile     | Single existing profile reused automatically; multiple require selection |
| `--tunnel-id <id>`               | OpenAI Tunnel ID when creating a profile | Format `^tunnel_[A-Za-z0-9_-]+$` (`src/application/commands.ts:694`)     |
| `--autostart` / `--no-autostart` | Override autostart prompt                | `setup --yes` enables autostart unless `--no-autostart` given            |

---

## 6. How It Works

### Setup lifecycle

```mermaid
flowchart TD
    Resolve["resolve tunnel-client:\nconfigured RDC_TUNNEL_CLIENT → recorded → managed → PATH;\nelse download + SHA256SUMS verify"] --> Profiles[profiles list]
    Profiles --> Single{single profile?}
    Single -- yes --> Reuse[reuse it]
    Single -- no --> Multi{multiple?}
    Multi -- yes --> Select[--profile]
    Multi -- no --> Init[init needs --tunnel-id]
    Reuse --> Doctor[doctor]
    Select --> Doctor
    Init --> Doctor
    Doctor --> Confirm["confirm (--yes)"]
    Confirm --> Write[write unit → daemon-reload → start/restart → set autostart]
    Write --> Wait["waitReady(10s)"]
    Wait --> Receipt[write receipt]
    Confirm -.->|any failure| Compensate[bounded compensation:\nrestore instance/autostart/unit/manager/health-url/running-state/receipt]
    Write -.->|any failure| Compensate
    Wait -.->|any failure| Compensate
```

Key points (`src/application/commands.ts:645-946`):

- `ensureTunnelClient()` resolves in order: configured env → recorded → managed (downloaded, SHA256-verified, bsdtar/unzip) → PATH.
- Profile doctor runs `tunnel-client doctor --profile <name> --mcp.command <guard>`.
- Confirmation skipped with `--yes`; key saved even if a later step fails.
- On failure, bounded compensations run in order: stop instance, restore autostart, restore unit, reload manager, restore health-url, restore running state, restore receipt.

### Upgrade and rollback lifecycle

```mermaid
flowchart TD
    Snapshot[snapshot unit/receipt/autostart/running] --> Stage[stage new CLI via RDC_HOME + RDC_SETUP_STAGED=1\nlive state untouched]
    Stage --> Cutover[cutover: write new unit → reload → restart → verify]
    Cutover --> Verify[verify process path + unit version + fresh /readyz]
    Verify --> Commit[commit receipt; keep upgrade-backup]
    Cutover -.->|failure| Restore[restore old unit/receipt/autostart/state + verify]
    Restore --> Rollback[rdc rollback restores backup later]
```

Key points (`docs/design.md:89-100`; `src/application/upgrade.ts:20-113`):

- Staging uses private `RDC_HOME` and `RDC_SETUP_STAGED=1`; live unit/credential/profile/receipt/autostart/health-url never touched.
- Before cutover, snapshot and validate the actual unit, process, version, readiness, manager autostart state.
- After cutover, verify running process path, unit version, and a fresh local `/readyz`.
- `rdc rollback` restores the previous verified unit/receipt/autostart/state from `upgrade-backup`.
- Historical v0.0.1 receipts migrated from `ExecStart`; unparsable/unowned unit fails closed.
- **Note**: `rdc upgrade` has NO `--yes` flag (only `-h/--help`); plain `rdc upgrade` is non-interactive (`docs/v0.0.100-acceptance.md:82-83`).

### Status evidence chain

```mermaid
flowchart LR
    Svc[service running] --> Readyz[GET /readyz<br/>ready: true]
    Readyz --> CP[GET /health/control-plane<br/>tunnelPoll, tunnelPollStatus]
    CP --> MCP[GET /health/mcp<br/>mcpDiscovery, discoveredTools]
    MCP --> Observed[observedToolCalls from the activity store]
    Observed -.->|NOT reported by RDC| Ext[external Plugin call]
```

Measured numbers (from `docs/v0.0.100-acceptance.md` v0.0.100 on-host verification):

- Guard budget: 10,000 elements; exact rejection: `RDC rejected a tool argument with more than 10000 elements.`
- MCP stdio smoke: `initialize` → serverInfo `desktop-commander 0.3.5`; `tools/list` → 25 tools; 10,001-path `read_multiple_files` rejected by guard.
- MCP stdio message cap: 10 MiB (`docs/design.md:226`).
- Probing: `/readyz` (500 ms timeout) → `/health/control-plane` & `/health/mcp` (1000 ms timeout) (`src/application/commands.ts:286-333`).

---

## 7. Daily Usage Cheat Sheet

The CLI now uses conventional commands. Migrate previous invocations as follows:

| Previous invocation                | Current command                                                  |
| ---------------------------------- | ---------------------------------------------------------------- |
| `rdc log`                          | `rdc logs`; add `--follow` to stream activity and service events |
| `rdc autostart enable` / `disable` | `rdc enable` / `rdc disable`                                     |
| `rdc autostart status`             | `rdc status`                                                     |
| Workspace and `demo`               | Removed; use the command tree shown by `rdc --help`              |

### Command table

| Command                           | Options                                                                                                                                   | Purpose                                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `rdc status`                      | `--json`                                                                                                                                  | Service state, readiness, versions, profile, autostart, Tunnel polling, MCP channel, observed tool calls |
| `rdc doctor`                      | —                                                                                                                                         | Check tunnel-client, profile, key, MCP command, health listener, UI                                      |
| `rdc setup`                       | `--yes`, `--profile <name>`, `--tunnel-id <id>`, `--autostart/--no-autostart`                                                             | Configure and register the service                                                                       |
| `rdc upgrade`                     | —                                                                                                                                         | Upgrade service to this CLI version (no `--yes`)                                                         |
| `rdc rollback`                    | —                                                                                                                                         | Restore previous verified service                                                                        |
| `rdc start`                       | —                                                                                                                                         | Start registered service                                                                                 |
| `rdc stop`                        | —                                                                                                                                         | Stop registered service                                                                                  |
| `rdc restart`                     | —                                                                                                                                         | Restart registered service                                                                               |
| `rdc logs`                        | `-n, --lines <count>` (default 50, max 10000), `--follow`, `--since`, `--level`, `--source`, `--tool`, `--call-id`, `--json`, `--details` | Read private local activity events; `--follow` streams activity and service events                       |
| `rdc enable` / `rdc disable`      | —                                                                                                                                         | Enable or disable service autostart                                                                      |
| `rdc uninstall`                   | `--yes`                                                                                                                                   | Remove RDC service and RDC-owned data                                                                    |
| `rdc auth status`                 | —                                                                                                                                         | Show key configuration state                                                                             |
| `rdc auth login`                  | hidden prompt or `RDC_API_KEY`, `--yes`                                                                                                   | Save Tunnel runtime key; positional secrets are rejected                                                 |
| `rdc auth logout`                 | `--yes`                                                                                                                                   | Stop service and remove runtime key                                                                      |
| `rdc` (no args)                   | —                                                                                                                                         | Print help without changing local state                                                                  |
| Global: `-v, --verbose`           | —                                                                                                                                         | Show diagnostic events on stderr                                                                         |
| Global: `--no-color` / `NO_COLOR` | —                                                                                                                                         | Disable terminal color                                                                                   |
| Global: `--version`, `--help`     | —                                                                                                                                         | Version and help                                                                                         |

### Choosing a command (decision tree)

```mermaid
flowchart TD
    Goal{What do you need?}
    Goal -- first run --> Setup[rdc setup --yes]
    Goal -- daily state --> Status[rdc status / rdc status --json]
    Goal -- logs --> Log["rdc logs [--lines n] [--follow] [--json]"]
    Goal -- service control --> Svc[rdc start / stop / restart]
    Goal -- autostart --> Auto[rdc enable / disable]
    Goal -- key management --> Auth[rdc auth login / status / logout]
    Goal -- new version --> Upgrade[rdc upgrade then rdc rollback if needed]
    Goal -- remove --> Uninstall[rdc uninstall --yes]
```

### Output modes

- TTY output may use color; `--no-color` and `NO_COLOR` disable it.
- Piped and `--json` output stays free of ANSI decoration.
- `status --json` writes a JSON object. `logs --json` writes one activity event per NDJSON line.
- In a terminal, `rdc logs` streams local time, tool, masked target, elapsed time and local outcome. Use `-n 20` for a snapshot, `-f` to follow a pipe and `--details` for full IDs. NDJSON retains UTC.
- [Cold starts and live logs](docs/rdc-108.md) explains polling and reconnection. The health URL falls back to the state directory without a private runtime directory.
- Any sample output shown in this document is labeled **Example (not measured)**.

---

## 8. Troubleshooting

Managed Linux installation pins Tunnel 0.0.23. Results above 9 MiB return an error. Request smaller ranges and check side effects before repeating a command.

### Decision tree

```mermaid
flowchart TD
    Start[Problem]
    Start --> NotFound{rdc not found?}
    NotFound -- yes --> Fix1[command -v rdc; check PATH; check ~/.local/share/rdc/<version>]
    NotFound -- no --> SetupFail{setup fails?}
    SetupFail -- yes --> Fix2[tunnel-client present? systemctl --user works? rdc doctor]
    SetupFail -- no --> NotReady{not ready?}
    NotReady -- yes --> Fix3[rdc doctor; rdc logs --lines 250]
    NotReady -- no --> PluginMiss{Plugin call missing?}
    PluginMiss -- yes --> Fix4[confirm in authorized Plugin client; rdc status only reports local state]
    PluginMiss -- no --> NonInteract{non-interactive error?}
    NonInteract -- yes --> Fix5[add --yes; set RDC_API_KEY]
```

### Symptom / Cause / Fix table

| Symptom                                                                  | Cause                                             | Fix                                                                                                                                                         |
| ------------------------------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rdc: command not found`                                                 | Binary not on PATH                                | `command -v rdc`; ensure `~/.local/bin` on PATH; check version dir                                                                                          |
| `Non-interactive confirmation required… Pass --yes.`                     | Shell command requires `--yes` without TTY        | Add `--yes` to `setup`, `auth login`, `logout`, `uninstall`                                                                                                 |
| `Set RDC_API_KEY in the environment before non-interactive setup/login.` | Key not exported                                  | `export RDC_API_KEY="..."` before command                                                                                                                   |
| `Official tunnel-client is unavailable.`                                 | Download/verify failed or no client on PATH       | `rdc doctor` reports `config_source`, `profile_load`, `tunnel_id`, `control_plane_api_key`, `mcp_target`, `mcp_command_executable`, `health_listener`, `ui` |
| `RDC is not set up. Run \`rdc setup\`.`                                  | No installation receipt                           | Run `rdc setup`                                                                                                                                             |
| `Tunnel profile is not ready.`                                           | Profile doctor failed                             | `rdc doctor`; check profile exists and `tunnel-client doctor` passes                                                                                        |
| `Could not determine the current … state; no service data was removed.`  | Uninstall/logout guard: unknown manager/autostart | Check `systemctl --user` reachable; run again after service state known                                                                                     |
| `RDC rejected a tool argument with more than 10000 elements.`            | Guard budget exceeded                             | Tool caller passed >10,000 array elements/object keys; reduce payload                                                                                       |
| `Log line count must be an integer from 0 to 10000.`                     | Invalid `--lines` value                           | Pass integer 0–10000 to `rdc logs -n`                                                                                                                       |

### Diagnostic commands

```sh
rdc status
rdc status --json
rdc doctor
rdc logs --lines 250
rdc --verbose <command>
```

Redact keys, profile contents, and personal paths in reports (`.github/SUPPORT.md:12-14`).

---

## 9. FAQ

**Is local ready the same as an external Plugin call?**
No. Local readiness (`/readyz`, `/health/control-plane`, `/health/mcp`) reports only the local service state. It does not confirm that an external Plugin has invoked a tool. External Plugin acceptance and physical-device acceptance are separate gates (`docs/design.md:178`; `docs/v0.0.100-acceptance.md:102-106`).

**Where is the key stored? Is it encrypted?**
`${XDG_STATE_HOME:-~/.local/state}/rdc/auth.json` (0600 under a 0700 directory). The key is stored in plaintext and passed only as `CONTROL_PLANE_API_KEY` to `tunnel-client doctor` and `run`. It is never written to the systemd unit or the Tunnel profile. Keep it separate from GitHub authentication and OpenAI administrative credentials (`docs/design.md:121-125`).

**Does uninstall remove my Tunnel profiles or upstream config?**
No. `rdc uninstall --yes` stops the service, disables autostart, and removes the unit and `${XDG_STATE_HOME:-~/.local/state}/rdc`. Reused or unowned Tunnel profiles, upstream configuration, and upstream history are preserved. Standalone leftovers (`~/.local/bin/rdc` symlink, unused `~/.local/share/rdc/<version>` directories) are removed manually. Bun package via `bun remove --global rdc` (`src/application/commands.ts:1030-1034,1114-1116`; `docs/design.md:61-66`).

**Why does `rdc status` list no tools on a stdio channel?**
The startup `tools/list` probe is skipped on a stdio channel. `observedToolCalls` from the private activity store is the local evidence — it can show successful calls even while `discoveredTools` stays empty (`src/application/commands.ts`; `src/storage/activity.ts`).

**Where is the real tool-call history?**
RDC stores tool names, masked requested paths, local outcomes and durations in private activity files. Treat filenames as potentially sensitive. Shell commands and file bodies are excluded. Use `rdc logs -f` to follow live calls.

**CLI version vs service version differ — is that expected?**
Yes. After installing a new binary, the CLI version is the new one; the service version remains the old one until `rdc upgrade` cuts over. `rdc status` shows both (`docs/design.md:102-108`).

**What init systems are supported?**
Only a working systemd user manager (`AGENTS.md:47-48`).

---

## 10. Operations, Upgrade and Rollback

### Service control and autostart

- `rdc start` / `stop` / `restart` require prior setup, saved key, and Tunnel doctor pass for non-stop actions (`src/application/commands.ts:967-1003`).
- `rdc enable` / `rdc disable` manage autostart; `rdc status` reports it; these do not change systemd user lingering (`src/application/commands.ts:1005-1024`; `docs/design.md:47-49`).
- Unit states: `running`, `stopped`, `failed`, `absent`, `unknown`. Only `unknown` forbids cleanup (cannot be proven safe) (`src/platform/service.ts:7-13,83-97`).

### Upgrade

1. Install the exact new release first with the standalone installer.
2. Run `rdc upgrade` — stages the new CLI, snapshots live state, cuts over, verifies fresh `/readyz`, commits receipt, keeps `upgrade-backup`.
3. Keep the previous binary installed until the upgrade is verified (`docs/design.md:107-108`).
4. Install the exact target release with the same package manager or rerun the standalone installer, then use `rdc upgrade`.

### Rollback

- `rdc rollback` restores the previous verified unit, receipt, autostart, and running/stopped state from `upgrade-backup` (`docs/design.md:89-100`; `src/application/upgrade.ts:338-435`).
- The backup point remains available for future rollbacks until overwritten by a newer successful upgrade.

### Uninstall

- `rdc uninstall --yes` stops the service, disables autostart, removes the unit and `${XDG_STATE_HOME:-~/.local/state}/rdc`. Preserves Tunnel profiles and upstream state.
- Standalone: remove `~/.local/bin/rdc` symlink and unused `~/.local/share/rdc/<version>` directories.
- Bun package: `bun remove --global rdc` (`src/application/commands.ts:1026-1118`; `docs/design.md:61-66`).

---

## 11. Rebuild from Scratch (Appendix)

### Prerequisites

- Linux x86-64
- systemd user manager
- Bun 1.4.5 (`package.json:84`; `.github/workflows/ci.yml:22`)
- uv 0.13.14 (`.github/workflows/ci.yml:23-26`)
- Python >=3.13,<3.14 (`pyproject.toml:4`)
- Never npm or pnpm (`AGENTS.md:16-17`)

### Dependency install

```sh
uv run --locked just setup
# = bun install --frozen-lockfile --ignore-scripts
#   + uv sync --locked
#   + pinned Gitleaks install (scripts/tools/install-gitleaks.sh)

uv run --locked just hooks-install
```

### Build

```sh
uv run --locked just build
# = bun run build (tsdown for Bun package)
#   + bun run compile (Bun compile with --target=bun to dist/rdc)
```

### Gate (no README generation)

```sh
# Contract sync (NOT README):
bun run sync:api    # regenerates docs/openapi.json from APP_SCHEMA
bun run check:api   # verifies it in CI

# Full gate:
uv run --locked just ci
# = check + test + consumer (justfile:78)
# check includes: format, tsrs/Oxlint/depcruise via Turbo, Knip,
#   Semgrep via scripts/quality.ts, Ruff, rumdl, typos, Tombi,
#   ShellCheck, Gitleaks, PTY tests (justfile:32-45)
```

### Run from source

```sh
just run status
# or
bun src/bin/rdc.ts status
```

### Acceptance

```sh
uv run --locked just test
# = build + bun test + PTY suite (justfile:63-65)
```

Branch policy: land in `test` via PR; Owner promotes to `main` (`AGENTS.md:30-36`).

---

## Measured Results (2026-12-14)

All facts from `docs/v0.0.100-acceptance.md` only:

- **Release tag/commit anchors** (lines 3-17): `v0.0.100` tag `59cc8dd`, commit `350e7da` (`chore(release): prepare v0.0.100`), parent `e1686ca` (PR #70 merge). `RDC CI` passed on `e1686ca`; automatic release succeeded.
- **Published assets + SHA-256** (lines 21-26):
  - `rdc-0.0.100.tgz` (40516 bytes) `fb07537b77c284775788f1f18e045799bc87d1b1ee584a52dfd6015549a4e208`
  - `rdc-0.0.100-linux-x64.tar.gz` (54485066 bytes) `e10274001d86bb21d827d2150a52fa0404aa381a3d209c9ff56cd6f4e6865b02`
- **Local CI** (lines 33-40): passed; 66 Bun tests (58 existing + 8 version-policy); format, lint, types, builds, consumer checks, Knip, Semgrep, rumdl, typos, Tombi, ShellCheck, actionlint, Gitleaks.
- **Live install/upgrade/rollback/re-upgrade** (lines 42-83): on-host with real systemd user manager, existing config/credentials/profile `wb-dev-100`. Observed outputs recorded verbatim (e.g., `Upgraded RDC service to 0.0.100. Rollback data retained in /home/hugh/.rdc/upgrade-backup.`; `Rolled back RDC service and preserved its stopped state.`).
- **MCP stdio smoke** (lines 85-95): `serverInfo {name: desktop-commander, version: 0.3.5}`; 25 tools; 10,001-path `read_multiple_files` rejected with `RDC rejected a tool argument with more than 10000 elements.`
- **Evidence boundaries** (lines 97-106): control-plane tool discovery not observed (`mcpDiscovery: "not_observed"`); external Plugin and physical-device acceptance NOT run for v0.0.100.

> Historical record for v0.0.100 (released from main tip `e1686ca`). Later tags v0.0.101–v0.0.106 exist but were not re-accepted here.

---

## Security Notes

- **No listening network surface**: Health/readiness endpoints are loopback-only by enforcement (`http` + `127.0.0.1`/`::1`; `src/application/commands.ts:290,313-314`). No fixed port is claimed.
- **Key handling**: Plaintext at `${XDG_STATE_HOME:-~/.local/state}/rdc/auth.json` (0600/0700). Passed only as `CONTROL_PLANE_API_KEY` env to `doctor`/`run`; never in the unit or profile (`docs/design.md:121-126`; `src/platform/service.ts:55`).
- **Activity privacy**: bounded private JSONL records contain safe event metadata only; tool arguments, responses and secrets are omitted (`src/storage/activity.ts`, `src/tunnel/guard.ts`). Journal output remains local under systemd retention and follows the upstream client's logging behavior.
- **Tool-argument guard**: Mitigates the exposed Zod 3 unbounded-array path on the RDC service route. Upstream Desktop Commander 0.3.7/0.3.6 remains affected — state both halves (`security/audit-policy.json:187`; `docs/design.md:221-231`). Advisory register expires 2027-03-31 (`security/audit-policy.json:4`).
- **Gitleaks**: Scans the tree in the gate (`justfile:43-44`).
- **Vulnerabilities**: Reported privately per `.github/SECURITY.md`. Never post keys, Tunnel IDs, profile contents, or unredacted paths (`.github/SUPPORT.md:12-14`).

---

## License and Attribution

**MIT**, Copyright (c) 2026 Remote Commander contributors (`LICENSE:1-3`; `package.json:9`).

**Third-party notices** ship in releases: `THIRD_PARTY_NOTICES.md` (`package.json:21`; `docs/design.md:203`).

**Upstream components**:

- `@wonderwhy-er/desktop-commander` 0.3.7 (`package.json:60`)
- Official OpenAI `tunnel-client` (`src/tunnel/installer.ts:16`)
- OpenAPI contract `docs/openapi.json` from `APP_SCHEMA` (`scripts/api.ts`)

**Repo links**: homepage/bugs (`package.json:5-8`), issues, releases.
