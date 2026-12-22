<a id="readme-top"></a>

<div align="center">
  <h1>RDC — Remote Commander</h1>
  <p><strong>通过 OpenAI Secure MCP Tunnel 自托管 Desktop Commander</strong></p>
  <p><a href="https://github.com/hughzadora/rdc/releases"><img src="https://img.shields.io/badge/version-0.0.107-blue" alt="版本 0.0.107 来自声明的版本源" /></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="许可证 MIT" /></a> <a href="https://github.com/hughzadora/rdc/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/hughzadora/rdc/release.yml?label=release+workflow" alt="hughzadora/rdc 的发布工作流状态" /></a> <a href="#getting-started"><img src="https://img.shields.io/badge/OS-Linux-blue" alt="操作系统: Linux" /></a></p>
  <p><a href="https://github.com/hughzadora/rdc/issues">报告 Bug 或请求功能</a></p>
</div>

[Repository index](INDEX.md)

[English](README.md) | **简体中文**

> 通过官方 OpenAI Secure MCP Tunnel 客户端运行官方 Desktop Commander MCP 服务器。管理 Tunnel 配置文件、运行时密钥和 systemd 用户服务，同时提供本地状态、日志和常规 shell 命令。

---

## 目录

- [1. 这是什么](#1-这是什么)
- [2. 核心概念](#2-核心概念)
- [3. 架构概览](#3-架构概览)
- [4. 快速开始](#4-快速开始)
- [5. 安装与配置](#5-安装与配置)
- [6. 工作原理](#6-工作原理)
- [7. 日常使用速查表](#7-日常使用速查表)
- [8. 故障排除](#8-故障排除)
- [9. 常见问题](#9-常见问题)
- [10. 运维、升级与回滚](#10-运维升级与回滚)
- [11. 从零重建（附录）](#11-从零重建附录)
- [实测结果 (2026-12-14)](#实测结果-2026-12-14)
- [安全说明](#安全说明)
- [许可证与致谢](#许可证与致谢)

---

## 1. 这是什么

一句话：**Linux x86-64 CLI，通过官方 OpenAI Secure MCP Tunnel 客户端运行官方 Desktop Commander MCP 服务器，管理 Tunnel 配置文件、运行时密钥和 systemd 用户服务，同时限制过大的工具调用并渲染人类可读的日志。**

| 过去做法                                                                | 现在做法                                                                        |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 自己通过 stdio 运行 Desktop Commander；手动管理 Tunnel 配置、密钥和服务 | `rdc setup` 注册一个 systemd 用户服务，以 0600 权限存储密钥，并验证 Tunnel 配置 |
| 无工具调用大小防护；超大数组会累积 Zod 问题                             | MCP guard 在上游 Zod 验证前拒绝超过 10,000 个数组元素/对象键的调用              |
| 服务状态与就绪不透明；无法区分 CLI 版本与服务版本                       | `rdc status` 区分 CLI 版本与服务版本，本地就绪与外部 Plugin 证据                |
| 日志为原始 journalctl；未过滤凭据和噪音                                 | `rdc logs` 读取有界本地活动记录；`--follow` 持续显示工具活动和服务事件          |

**亮点**

- **独立二进制**：Bun 编译的 Linux x86-64 可执行文件；无需安装运行时（Bun 1.4.5 target）
- **MCP guard**：在 Desktop Commander 的 Zod 3 验证前，将每个工具调用限制在 10,000 个元素以内
- **版本分离**：`rdc status` 显示 CLI 版本 vs 服务版本；本地就绪 vs 外部 Plugin 调用
- **活动记录**：有界私有 JSONL，仅含安全元数据；不保存工具参数或结果
- **成熟度**：预发布候选版（`.github/repo-metadata.json`）

---

## 2. 核心概念

| 概念                             | 一句话解释                                                                                             | 类比                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| **OpenAI Secure MCP Tunnel**     | 从你的机器到 OpenAI 控制平面的官方控制连接；在托管通道上承载 MCP 流量                                  | 你的主机与控制平面之间的私有、认证管道               |
| **tunnel-client**                | 官方 OpenAI 可执行文件，维护 Tunnel 连接；RDC 下载、验证并运行它                                       | 保持管道打开的拨号器                                 |
| **Tunnel 配置文件**              | 选择 Tunnel ID 和 MCP 服务器命令的本地 YAML 文件；RDC 可拥有或复用                                     | 命名的连接预设                                       |
| **运行时密钥**                   | `RDC_API_KEY`；以纯文本存储在 `${XDG_STATE_HOME:-~/.local/state}/rdc/auth.json`（0600 在 0700 目录下） | Tunnel 客户端用于认证的凭据                          |
| **systemd 用户服务**             | `remote-commander.service`；在你的用户管理器下运行，携带绝对路径和版本标记                             | 维持 Tunnel + Desktop Commander 存活的长期进程       |
| **本地就绪 vs 外部 Plugin 调用** | `/readyz`、`/health/control-plane`、`/health/mcp` 仅报告本地状态；不确认 Plugin 调用了工具             | 你的服务可能 "ready"，但外部 Plugin 尚未调用任何工具 |

**为什么 guard 预算是 10,000**
Desktop Commander 0.3.5 使用 Zod 3.25.76，调用方数组无界（`read_multiple_files` 接受 `z.array(z.string())`）。超大无效元素数组会逐元素累积问题并耗尽内存。MCP stdio 读取器单条消息上限 10 MiB，仍能接纳该输入。guard 优先拒绝调用，使 RDC 服务路径不再触达累积。上游仍受影响（`docs/design.md:221-231`；`security/audit-policy.json`）。

```mermaid
flowchart LR
    Client[外部 MCP 调用] --> Tunnel[OpenAI Secure MCP Tunnel]
    Tunnel --> TC[官方 tunnel-client]
    TC --> Guard[RDC MCP guard]
    Guard --> DC[Desktop Commander<br/>(stdio)]
    CLI[rdc CLI] -->|systemctl --user| SVC[remote-commander.service]
```

---

## 3. 架构概览

```mermaid
flowchart TB
    SM[systemd 用户管理器] --> Unit[remote-commander.service<br/>Env RDC_SERVICE_VERSION<br/>Env RDC_TUNNEL_CLIENT<br/>绝对 ExecStart]
    Unit --> Serve[__serve]
    Serve --> TC[tunnel-client]
    TC --> CP[Tunnel 控制平面]
    CLI[rdc CLI] --> State[${XDG_STATE_HOME:-~/.local/state}/rdc<br/>auth.json 0600<br/>installation.json<br/>activity/*.jsonl]
    Runtime -->|health-url 文件| Health[回环端点<br/>/readyz<br/>/health/control-plane<br/>/health/mcp]
    Health -.-> Unit
    SM -.-> Journal[journalctl --user]
    Journal --> Log[rdc logs]
```

**图示解读**

- 服务单元携带绝对记录路径和 `RDC_SERVICE_VERSION` / `RDC_TUNNEL_CLIENT` 环境标记；绝不依赖交互式 shell 的 PATH。
- 健康端点仅在回环地址的动态端口上（启动时写入 `health-url`）。没有固定端口。
- 状态根目录为 `${XDG_STATE_HOME:-~/.local/state}/rdc`。首次启动仅从旧 `~/.mcp-cli` 和 `~/.rdc` 独占复制 RDC 自有的 `auth.json`、`installation.json`、`health-url`；不覆盖目标文件、不移动旧根、不复制历史日志。
- 单元位置：`${XDG_CONFIG_HOME:-~/.config}/systemd/user/remote-commander.service`。

**组件清单**

| 组件                                                        | 角色                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `rdc` CLI (`src/cli/entry.ts`)                              | 常规 Shell 命令                                                                |
| `systemd` 用户服务                                          | 运行 `__serve`，失败重启，跟踪版本                                             |
| `tunnel-client`（解析顺序：配置 → 记录 → 托管 → PATH）      | 官方 OpenAI 客户端；缺失时下载 + SHA256 验证                                   |
| `__mcp` 在二进制内 / `dist/bin/mcp-guard.js`（Bun 包）      | 在上游 Zod 前将工具参数限制在 10,000 元素以内                                  |
| Desktop Commander 0.3.5 (`@wonderwhy-er/desktop-commander`) | 上游 MCP 服务器 (stdio)                                                        |
| 状态文件                                                    | `auth.json` (0600)、`installation.json`、`health-url`、有界 `activity/*.jsonl` |

---

## 4. 快速开始

### 前置自检（可直接复制粘贴）

```sh
# CPU 架构
uname -m
# 期望: x86_64

# systemd 用户管理器
systemctl --user is-system-running
# 期望: running / degraded / maintenance（不能是 "failed" 或空）

# 必需工具
command -v curl sha256sum tar

# 运行时密钥（非交互路径）
export RDC_API_KEY="your-tunnel-runtime-key"
```

### 步骤流程

```mermaid
flowchart TD
    Pre[前置检查:\nx86_64, systemd --user,\ncurl/sha256sum/tar, RDC_API_KEY] --> Inst[安装\n(第 5 节)]
    Inst --> Setup[rdc setup --yes\n[--profile=NAME]\n[--tunnel-id=ID]]
    Setup --> Status[rdc status]
    Status --> Ready{本地就绪: yes?}
    Ready -- yes --> Done[完成]
    Ready -- no --> TS[第 8 节\n故障排除]
```

### 命令

```sh
# 1. 安装（从第 5 节选择一种方法）
# 2. 导出 Tunnel 运行时密钥
export RDC_API_KEY="your-tunnel-runtime-key"

# 3. 配置并注册服务
# --yes 接受确认并启用自动启动
# --profile/--tunnel-id 仅在创建新配置时需要
rdc setup --yes

# 4. 验证
rdc status
# 期望: Service running, Local ready yes, 退出码 0
```

### 成功判据

- `rdc status` 退出码 0，显示 `Service: running` 与 `Local ready: yes`
- `rdc status --json` 返回机器可读输出，符合 `src/contracts/status.ts:3-41`

### 常见坑点

| 坑点                                                               | 原因                            | 修复                                                           |
| ------------------------------------------------------------------ | ------------------------------- | -------------------------------------------------------------- |
| `Non-interactive confirmation required… Pass --yes.`               | Shell 命令无 TTY 时要求 `--yes` | 给 `setup`、`auth login`、`logout`、`uninstall` 加 `--yes`     |
| `Set RDC_API_KEY in the environment before non-interactive setup.` | 未导出密钥                      | `export RDC_API_KEY="..."` 后再运行 `rdc setup --yes`          |
| `Official tunnel-client is unavailable.`                           | 下载/验证失败或 PATH 无客户端   | 检查网络；`rdc doctor` 报告 `config_source`、`profile_load` 等 |
| `rdc` not found                                                    | 二进制不在 PATH                 | 确保 `~/.local/bin` 在 PATH；检查 `command -v rdc`             |
| Local ready no 但 service running                                  | `/readyz` 尚未响应              | `rdc doctor` + `rdc logs --lines 250`                          |

---

## 5. 安装与配置

### 安装独立二进制（GitHub Releases）

> **示例（未实测）** — 仅 v0.0.100 经本机安装验证（`docs/v0.0.100-acceptance.md:50-55`）。将 `0.0.107` 替换为发布的、附带独立可执行文件的版本。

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

- `~/.local/share/rdc/` 下的按版本目录支持回滚。
- 将 `~/.local/bin` 加入 PATH。
- 托管服务需要可用的 systemd 用户管理器。
- 不要从源码检出安装 RDC。

### 安装 Bun 包

> **示例（未实测）** — 发布产物 `rdc-<version>.tgz`（`.github/workflows/release.yml:91`）；需要 Bun >=1.4.0（`package.json:81-84`）；不发布到 npm Registry（`AGENTS.md:16-17`）。

```sh
bun add --global ./rdc-0.0.107.tgz
```

### 验证安装

```sh
rdc --version
# 期望: 0.0.107（或你安装的版本）
```

### 配置（环境变量、文件、权限）

| 参数                                                      | 值                              | 说明                                                                                   |
| --------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------- |
| `RDC_API_KEY`                                             | Tunnel 运行时密钥               | Shell 命令读取；绝不写入单元/配置（`src/application/commands.ts:272,649-650`）         |
| `--profile`                                               | 非交互选择配置文件              | 多配置时使用（`src/application/commands.ts:678-679,951`）                              |
| `RDC_TUNNEL_CLIENT`                                       | 覆盖 tunnel-client 解析         | 跳过配置/记录/托管/PATH 顺序（`src/tunnel/resolve.ts:81`）                             |
| `TUNNEL_CLIENT_PROFILE_DIR`                               | 自定义配置目录                  | `setup` 创建配置时使用（`src/application/commands.ts:696`）                            |
| `XDG_CONFIG_HOME`                                         | 单元目录基础                    | `${XDG_CONFIG_HOME:-~/.config}/systemd/user/`（`src/application/commands.ts:120-121`） |
| `${XDG_STATE_HOME:-~/.local/state}/rdc/auth.json`         | 存储密钥（0600 在 0700 目录下） | 纯文本密钥；写入时强制权限（`src/storage/auth.ts:57-62`）                              |
| `${XDG_STATE_HOME:-~/.local/state}/rdc/installation.json` | 服务凭证                        | 版本、可执行文件、配置、自动启动、Tunnel 客户端                                        |
| `$XDG_RUNTIME_DIR/rdc/health-url`                         | 动态回环 URL                    | 服务启动时写入；`status`/`upgrade`/`doctor` 读取                                       |
| `${XDG_STATE_HOME:-~/.local/state}/rdc/activity/`         | 有界私有 JSONL 活动记录         | 仅安全元数据；不含参数或结果                                                           |

**setup 标志表**

| 标志                             | 用途                          | 说明                                                                |
| -------------------------------- | ----------------------------- | ------------------------------------------------------------------- |
| `--yes`                          | 接受确认；启用自动启动        | 非交互默认；`--no-autostart` 可拒绝                                 |
| `--profile <name>`               | 选择或创建此 Tunnel 配置      | 单一现有配置自动复用；多配置需选择                                  |
| `--tunnel-id <id>`               | 创建配置时的 OpenAI Tunnel ID | 格式 `^tunnel_[A-Za-z0-9_-]+$`（`src/application/commands.ts:694`） |
| `--autostart` / `--no-autostart` | 覆盖自动启动提示              | `setup --yes` 启用自动启动，除非给 `--no-autostart`                 |

---

## 6. 工作原理

### Setup 生命周期

```mermaid
flowchart TD
    Resolve[解析 tunnel-client:\n配置的 RDC_TUNNEL_CLIENT → 记录的 → 托管的 → PATH;\n否则下载 + SHA256SUMS 验证] --> Profiles[列出配置]
    Profiles --> Single{单一配置?}
    Single -- yes --> Reuse[复用它]
    Single -- no --> Multi{多个?}
    Multi -- yes --> Select[--profile]
    Multi -- no --> Init[初始化需 --tunnel-id]
    Reuse --> Doctor[doctor]
    Select --> Doctor
    Init --> Doctor
    Doctor --> Confirm[确认 (--yes)]
    Confirm --> Write[写入单元 → daemon-reload → 启动/重启 → 设置自动启动]
    Write --> Wait[waitReady(10s)]
    Wait --> Receipt[写入凭证]
    Confirm -.->|任一失败| Compensate[有界补偿:\n恢复实例/自动启动/单元/管理器/health-url/运行状态/凭证]
    Write -.->|任一失败| Compensate
    Wait -.->|任一失败| Compensate
```

要点（`src/application/commands.ts:645-946`）：

- `ensureTunnelClient()` 按顺序解析：配置的环境变量 → 记录的 → 托管的（下载、SHA256 验证、bsdtar/unzip） → PATH。
- 配置 doctor 运行 `tunnel-client doctor --profile <name> --mcp.command <guard>`。
- `--yes` 跳过确认；即使后续步骤失败也会保存密钥。
- 失败时按顺序运行有界补偿：停止实例、恢复自动启动、恢复单元、重载管理器、恢复 health-url、恢复运行状态、恢复凭证。

### 升级与回滚生命周期

```mermaid
flowchart TD
    Snapshot[快照单元/凭证/自动启动/运行状态] --> Stage[通过 RDC_HOME + RDC_SETUP_STAGED=1 暂存新 CLI\n实时状态不变]
    Stage --> Cutover[切换：写入新单元 → 重载 → 重启 → 验证]
    Cutover --> Verify[验证进程路径 + 单元版本 + 全新 /readyz]
    Verify --> Commit[提交凭证；保留 upgrade-backup]
    Cutover -.->|失败| Restore[恢复旧单元/凭证/自动启动/状态 + 验证]
    Restore --> Rollback[rdc rollback 稍后恢复备份]
```

要点（`docs/design.md:89-100`；`src/application/upgrade.ts:20-113`）：

- 暂存使用私有 `RDC_HOME` 和 `RDC_SETUP_STAGED=1`；实时单元/凭据/配置/凭证/自动启动/health-url 绝不触碰。
- 切换前快照并验证实际单元、进程、版本、就绪、管理器自动启动状态。
- 切换后验证运行中进程路径、单元版本和全新的本地 `/readyz`。
- `rdc rollback` 从 `upgrade-backup` 恢复上一个验证过的单元/凭证/自动启动/状态。
- v0.0.1 历史凭证从 `ExecStart` 迁移；无法解析/非自有单元封闭式失败。
- **注意**：`rdc upgrade` 没有 `--yes` 标志（仅 `-h/--help`）；纯 `rdc upgrade` 即非交互（`docs/v0.0.100-acceptance.md:82-83`）。

### 状态证据链

```mermaid
flowchart LR
    Svc[服务运行中] --> Readyz[GET /readyz<br/>ready: true]
    Readyz --> CP[GET /health/control-plane<br/>tunnelPoll, tunnelPollStatus]
    CP --> MCP[GET /health/mcp<br/>mcpDiscovery, discoveredTools]
    MCP --> Observed[observedToolCalls 来自活动记录存储]
    Observed -.->|RDC 不报告| Ext[外部 Plugin 调用]
```

实测数字（来自 `docs/v0.0.100-acceptance.md` v0.0.100 本机验证）：

- Guard 预算：10,000 元素；精确拒绝信息：`RDC rejected a tool argument with more than 10000 elements.`
- MCP stdio 冒烟：`initialize` → serverInfo `desktop-commander 0.3.5`；`tools/list` → 25 工具；10,001 路径 `read_multiple_files` 被 guard 拒绝。
- MCP stdio 消息上限：10 MiB（`docs/design.md:226`）。
- 探测：`/readyz`（500 ms 超时） → `/health/control-plane` & `/health/mcp`（1000 ms 超时）（`src/application/commands.ts:286-333`）。

---

## 7. 日常使用速查表

CLI 已改为常规命令形式，旧调用迁移如下：

| 旧调用                             | 当前命令                                               |
| ---------------------------------- | ------------------------------------------------------ |
| `rdc log`                          | `rdc logs`；添加 `--follow` 持续显示工具活动和服务事件 |
| `rdc autostart enable` / `disable` | `rdc enable` / `rdc disable`                           |
| `rdc autostart status`             | `rdc status`                                           |
| 工作区和 `demo`                    | 已移除；用 `rdc --help` 查看命令树                     |

### 命令表

| 命令                            | 选项                                                                                                                                     | 用途                                                                          |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `rdc status`                    | `--json`                                                                                                                                 | 服务状态、就绪、版本、配置、自动启动、Tunnel 轮询、MCP 通道、观测到的工具调用 |
| `rdc doctor`                    | —                                                                                                                                        | 检查 tunnel-client、配置、密钥、MCP 命令、健康监听器、UI                      |
| `rdc setup`                     | `--yes`, `--profile <name>`, `--tunnel-id <id>`, `--autostart/--no-autostart`                                                            | 配置并注册服务                                                                |
| `rdc upgrade`                   | —                                                                                                                                        | 将服务升级到此 CLI 版本（无 `--yes`）                                         |
| `rdc rollback`                  | —                                                                                                                                        | 恢复上一个验证过的服务                                                        |
| `rdc start`                     | —                                                                                                                                        | 启动已注册服务                                                                |
| `rdc stop`                      | —                                                                                                                                        | 停止已注册服务                                                                |
| `rdc restart`                   | —                                                                                                                                        | 重启已注册服务                                                                |
| `rdc logs`                      | `-n, --lines <count>`（默认 50，最大 10000）、`--follow`、`--since`、`--level`、`--source`、`--tool`、`--call-id`、`--json`、`--details` | 读取本地私有活动事件；`--follow` 持续显示工具活动和服务事件                   |
| `rdc enable` / `rdc disable`    | —                                                                                                                                        | 启用或禁用服务自动启动                                                        |
| `rdc uninstall`                 | `--yes`                                                                                                                                  | 移除 RDC 服务和 RDC 自有数据                                                  |
| `rdc auth status`               | —                                                                                                                                        | 显示密钥配置状态                                                              |
| `rdc auth login`                | 隐藏输入或 `RDC_API_KEY`、`--yes`                                                                                                        | 保存 Tunnel 运行时密钥；拒绝位置参数密钥                                      |
| `rdc auth logout`               | `--yes`                                                                                                                                  | 停止服务并移除运行时密钥                                                      |
| `rdc`（无参数）                 | —                                                                                                                                        | 打印帮助，不修改本地状态                                                      |
| 全局: `-v, --verbose`           | —                                                                                                                                        | 在 stderr 显示诊断事件                                                        |
| 全局: `--no-color` / `NO_COLOR` | —                                                                                                                                        | 禁用终端颜色                                                                  |
| 全局: `--version`, `--help`     | —                                                                                                                                        | 版本与帮助                                                                    |

### 命令选择（决策树）

```mermaid
flowchart TD
    Goal{你需要什么?}
    Goal -- 首次运行 --> Setup[rdc setup --yes]
    Goal -- 日常状态 --> Status[rdc status / rdc status --json]
    Goal -- 日志 --> Log[rdc logs [--lines n] [--follow] [--json]]
    Goal -- 服务控制 --> Svc[rdc start / stop / restart]
    Goal -- 自动启动 --> Auto[rdc enable / disable]
    Goal -- 密钥管理 --> Auth[rdc auth login / status / logout]
    Goal -- 新版本 --> Upgrade[rdc upgrade 再 rdc rollback 若需]
    Goal -- 卸载 --> Uninstall[rdc uninstall --yes]
```

### 输出模式

- TTY 输出可使用颜色；`--no-color` 和 `NO_COLOR` 会禁用颜色。
- 管道和 `--json` 输出不含 ANSI 装饰。
- `status --json` 输出 JSON 对象；`logs --json` 每行输出一个 NDJSON 活动事件。
- 终端中 `rdc logs` 默认滚动显示本机时间、工具、脱敏目标、耗时和本地结果。用 `-n 20` 查看快照，管道用 `-f` 持续跟踪，`--details` 展开完整编号。NDJSON 保留 UTC。
- [冷启动与实时日志](docs/rdc-108.md) 说明轮询与重连。没有私有运行目录时，健康地址回退到状态目录。
- 本文档中展示的任何示例输出均标注 **示例（未实测）**。

---

## 8. 故障排除

Linux 托管安装固定使用 Tunnel 0.0.23。结果超过 9 MiB 会返回错误。请缩小读取范围，重试前先确认操作是否已经生效。

### 决策树

```mermaid
flowchart TD
    Start[问题]
    Start --> NotFound{rdc 未找到?}
    NotFound -- yes --> Fix1[command -v rdc; 检查 PATH; 检查 ~/.local/share/rdc/<version>]
    NotFound -- no --> SetupFail{setup 失败?}
    SetupFail -- yes --> Fix2[tunnel-client 存在? systemctl --user 可用? rdc doctor]
    SetupFail -- no --> NotReady{未就绪?}
    NotReady -- yes --> Fix3[rdc doctor; rdc logs --lines 250]
    NotReady -- no --> PluginMiss{缺少 Plugin 调用?}
    PluginMiss -- yes --> Fix4[在授权的 Plugin 客户端确认; rdc status 仅报告本地状态]
    PluginMiss -- no --> NonInteract{非交互报错?}
    NonInteract -- yes --> Fix5[加 --yes; 设置 RDC_API_KEY]
```

### 症状/原因/修复表

| 症状                                                                     | 原因                               | 修复                                                                                                                                                     |
| ------------------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rdc: command not found`                                                 | 二进制不在 PATH                    | `command -v rdc`; 确保 `~/.local/bin` 在 PATH; 检查版本目录                                                                                              |
| `Non-interactive confirmation required… Pass --yes.`                     | Shell 命令无 TTY 时要求 `--yes`    | 给 `setup`、`auth login`、`logout`、`uninstall` 加 `--yes`                                                                                               |
| `Set RDC_API_KEY in the environment before non-interactive setup/login.` | 未导出密钥                         | 命令前 `export RDC_API_KEY="..."`                                                                                                                        |
| `Official tunnel-client is unavailable.`                                 | 下载/验证失败或 PATH 无客户端      | `rdc doctor` 报告 `config_source`、`profile_load`、`tunnel_id`、`control_plane_api_key`、`mcp_target`、`mcp_command_executable`、`health_listener`、`ui` |
| `RDC is not set up. Run \`rdc setup\`.`                                  | 无安装凭证                         | 运行 `rdc setup`                                                                                                                                         |
| `Tunnel profile is not ready.`                                           | 配置 doctor 失败                   | `rdc doctor`; 检查配置存在且 `tunnel-client doctor` 通过                                                                                                 |
| `Could not determine the current … state; no service data was removed.`  | 卸载/登出防护：未知管理器/自动启动 | 检查 `systemctl --user` 可达; 服务状态已知后再运行                                                                                                       |
| `RDC rejected a tool argument with more than 10000 elements.`            | 超过 guard 预算                    | 调用方传递 >10,000 数组元素/对象键; 减小载荷                                                                                                             |
| `Log line count must be an integer from 0 to 10000.`                     | 无效 `--lines` 值                  | 给 `rdc logs -n` 传 0–10000 整数                                                                                                                         |

### 诊断命令

```sh
rdc status
rdc status --json
rdc doctor
rdc logs --lines 250
rdc --verbose <command>
```

报告时脱敏密钥、配置内容、个人路径（`.github/SUPPORT.md:12-14`）。

---

## 9. 常见问题

**本地就绪等同于外部 Plugin 调用吗？**
不是。本地就绪（`/readyz`、`/health/control-plane`、`/health/mcp`）仅报告本地服务状态。不确认外部 Plugin 已调用工具。外部 Plugin 验收和物理设备验收是独立门槛（`docs/design.md:178`；`docs/v0.0.100-acceptance.md:102-106`）。

**密钥存在哪里？加密了吗？**
`${XDG_STATE_HOME:-~/.local/state}/rdc/auth.json`（0600 在 0700 目录下）。纯文本存储，仅作为 `CONTROL_PLANE_API_KEY` 环境变量传给 `tunnel-client doctor` 和 `run`；绝不写入 systemd 单元或 Tunnel 配置。与 GitHub 认证和 OpenAI 管理凭据分离（`docs/design.md:121-125`）。

**卸载会移除我的 Tunnel 配置或上游配置吗？**
不会。`rdc uninstall --yes` 停止服务、禁用自动启动、移除单元和 `${XDG_STATE_HOME:-~/.local/state}/rdc`。复用或非自有的 Tunnel 配置、上游配置和上游历史均保留。独立残留（`~/.local/bin/rdc` 符号链接、未使用的 `~/.local/share/rdc/<version>` 目录）需手动清理。Bun 包用 `bun remove --global rdc`（`src/application/commands.ts:1030-1034,1114-1116`；`docs/design.md:61-66`）。

**为什么 `rdc status` 在 stdio 通道上不列出工具？**
启动时的 `tools/list` 探测在 stdio 通道上被跳过。私有活动存储中的 `observedToolCalls` 是本地证据——即使 `discoveredTools` 为空，也可能显示成功调用（`src/application/commands.ts`；`src/storage/activity.ts`）。

**真实的工具调用历史在哪？**
在授权的 Plugin 客户端中使用 Desktop Commander 原生的 `get_recent_tool_calls` 工具。RDC 仅在 `${XDG_STATE_HOME:-~/.local/state}/rdc/activity` 下的私有活动记录中保留安全元数据。工具参数、响应、文件路径按设计省略（`docs/design.md:171-178`）。

**CLI 版本与服务版本不同——正常吗？**
正常。安装新二进制后，CLI 版本是新的；服务版本保持旧的，直到 `rdc upgrade` 切换。`rdc status` 显示两者（`docs/design.md:102-108`）。

**支持哪些 init 系统？**
仅可用的 systemd 用户管理器（`AGENTS.md:47-48`）。

---

## 10. 运维、升级与回滚

### 服务控制与自动启动

- `rdc start` / `stop` / `restart` 需要先前完成 setup、已保存密钥，非 stop 操作还需 Tunnel doctor 通过（`src/application/commands.ts:967-1003`）。
- `rdc enable` / `rdc disable` 管理自动启动；`rdc status` 报告状态；这些命令不改变 systemd 用户 lingering（`src/application/commands.ts:1005-1024`；`docs/design.md:47-49`）。
- 单元状态：`running`、`stopped`、`failed`、`absent`、`unknown`。仅 `unknown` 禁止清理（无法证明安全）（`src/platform/service.ts:7-13,83-97`）。

### 升级

1. 先使用独立安装脚本安装精确的新版本。
2. 运行 `rdc upgrade` — 暂存新 CLI、快照实时状态、切换、验证全新 `/readyz`、提交凭证、保留 `upgrade-backup`。
3. 升级验证通过前保留旧二进制（`docs/design.md:107-108`）。
4. 使用原包管理器安装精确目标版本，或重跑独立安装脚本，然后运行 `rdc upgrade`。

### 回滚

- `rdc rollback` 从 `upgrade-backup` 恢复上一个验证过的单元、凭证、自动启动、运行/停止状态（`docs/design.md:89-100`；`src/application/upgrade.ts:338-435`）。
- 备份点可供未来回滚使用，直到被更新的成功升级覆盖。

### 卸载

- `rdc uninstall --yes` 停止服务、禁用自动启动、移除单元和 `${XDG_STATE_HOME:-~/.local/state}/rdc`。保留 Tunnel 配置和上游状态。
- 独立：移除 `~/.local/bin/rdc` 符号链接和未使用的 `~/.local/share/rdc/<version>` 目录。
- Bun 包：`bun remove --global rdc`（`src/application/commands.ts:1026-1118`；`docs/design.md:61-66`）。

---

## 11. 从零重建（附录）

### 前置条件

- Linux x86-64
- systemd 用户管理器
- Bun 1.4.5（`package.json:84`；`.github/workflows/ci.yml:22`）
- uv 0.13.14（`.github/workflows/ci.yml:23-26`）
- Python >=3.13,<3.14（`pyproject.toml:4`）
- 绝不使用 npm 或 pnpm（`AGENTS.md:16-17`）

### 依赖安装

```sh
uv run --locked just setup
# = bun install --frozen-lockfile --ignore-scripts
#   + uv sync --locked
#   + 固定版本 Gitleaks 安装 (scripts/tools/install-gitleaks.sh)

uv run --locked just hooks-install
```

### 构建

```sh
uv run --locked just build
# = bun run build (tsdown 产出 Bun 包)
#   + bun run compile (Bun compile 配合 --target=bun 产出 dist/rdc)
```

### 质量关卡（不生成 README）

```sh
# 契约同步（非 README）：
bun run sync:api    # 从 APP_SCHEMA 重新生成 docs/openapi.json
bun run check:api   # CI 中验证

# 完整关卡：
uv run --locked just ci
# = check + test + consumer (justfile:78)
# check 包含：format, tsrs/Oxlint/depcruise 通过 Turbo, Knip,
#   Semgrep 通过 scripts/quality.ts, Ruff, rumdl, typos, Tombi,
#   ShellCheck, Gitleaks, PTY 测试 (justfile:32-45)
```

### 从源码运行

```sh
just run status
# 或
bun src/bin/rdc.ts status
```

### 验收

```sh
uv run --locked just test
# = build + bun test + PTY 套件 (justfile:63-65)
```

分支策略：通过 PR 合入 `test`；Owner 推广到 `main`（`AGENTS.md:30-36`）。

---

## 实测结果 (2026-12-14)

仅来自 `docs/v0.0.100-acceptance.md`：

- **发布标签/提交锚点**（第 3-17 行）：`v0.0.100` 标签 `59cc8dd`，提交 `350e7da`（`chore(release): prepare v0.0.100`），父提交 `e1686ca`（PR #70 合并）。`RDC CI` 在 `e1686ca` 通过；自动发布成功。
- **发布产物 + SHA-256**（第 21-26 行）：
  - `rdc-0.0.100.tgz` (40516 字节) `fb07537b77c284775788f1f18e045799bc87d1b1ee584a52dfd6015549a4e208`
  - `rdc-0.0.100-linux-x64.tar.gz` (54485066 字节) `e10274001d86bb21d827d2150a52fa0404aa381a3d209c9ff56cd6f4e6865b02`
- **本地 CI**（第 33-40 行）：通过；66 个 Bun 测试（58 现有 + 8 版本策略）；format、lint、types、build、consumer、Knip、Semgrep、rumdl、typos、Tombi、ShellCheck、actionlint、Gitleaks。
- **实时安装/升级/回滚/再升级**（第 42-83 行）：真实 systemd 用户管理器、现有配置/凭据/配置 `wb-dev-100`。逐字记录观测输出（如 `Upgraded RDC service to 0.0.100. Rollback data retained in /home/hugh/.rdc/upgrade-backup.`；`Rolled back RDC service and preserved its stopped state.`）。
- **MCP stdio 冒烟**（第 85-95 行）：`serverInfo {name: desktop-commander, version: 0.3.5}`；25 工具；10,001 路径 `read_multiple_files` 被 guard 拒绝，提示 `RDC rejected a tool argument with more than 10000 elements.`。
- **证据边界**（第 97-106 行）：控制平面工具发现未观测到（`mcpDiscovery: "not_observed"`）；外部 Plugin 和物理设备验收 v0.0.100 **未运行**。

> v0.0.100 历史记录（从 main 顶端 `e1686ca` 发布）。后续标签 v0.0.101–v0.0.106 存在但未在此重新验收。

---

## 安全说明

- **无监听网络面**：健康/就绪端点仅回环（强制 `http` + `127.0.0.1`/`::1`；`src/application/commands.ts:290,313-314`）。不占用固定端口。
- **密钥处理**：`${XDG_STATE_HOME:-~/.local/state}/rdc/auth.json` 纯文本（0600/0700）。仅作为 `CONTROL_PLANE_API_KEY` 环境变量传给 `doctor`/`run`；绝不写入单元或配置（`docs/design.md:121-126`；`src/platform/service.ts:55`）。
- **日志脱敏**：活动记录使用私有权限、有界 JSONL 文件；参数与结果不会保存。Guard stderr 行：`rdc-mcp: tool=<name> ok|failed elapsed=<n>ms`，名称经语法检查（`src/tunnel/guard.ts:17-19,86`；`docs/design.md:175-177`）。Journal 留在本地 systemd 保留策略下；无远程日志保留（`docs/design.md:168-169`）。
- **工具参数 guard**：缓解 RDC 服务路径上暴露的 Zod 3 无界数组路径。上游 Desktop Commander 0.3.5/0.3.6 仍受影响——需同时说明两端（`security/audit-policy.json:187`；`docs/design.md:221-231`）。建议登记于 2027-03-31 过期（`security/audit-policy.json:4`）。
- **Gitleaks**：关卡中扫描全树（`justfile:43-44`）。
- **漏洞上报**：按 `.github/SECURITY.md` 私下上报。绝不公开密钥、Tunnel ID、配置内容、未脱敏路径（`.github/SUPPORT.md:12-14`）。

---

## 许可证与致谢

**MIT**，版权所有 (c) 2026 Remote Commander 贡献者（`LICENSE:1-3`；`package.json:9`）。

**第三方声明**随发布附带：`THIRD_PARTY_NOTICES.md`（`package.json:21`；`docs/design.md:203`）。

**上游组件**：

- `@wonderwhy-er/desktop-commander` 0.3.5（`package.json:60`）
- 官方 OpenAI `tunnel-client`（`src/tunnel/installer.ts:16`）
- OpenAPI 契约 `docs/openapi.json` 来自 `APP_SCHEMA`（`scripts/api.ts`）

**仓库链接**：homepage/bugs（`package.json:5-8`）、issues、releases。
