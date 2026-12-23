<a id="readme-top"></a>

<div align="center">
  <h1>RDC — Remote Commander</h1>
  <p><strong>基于 OpenAI Secure MCP Tunnel 自托管 Desktop Commander</strong></p>
  <p>
    <a href="https://github.com/hughzadora/rdc/releases"><img src="https://img.shields.io/badge/version-0.0.109-blue" alt="版本 0.0.109 来自声明的版本源" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="许可证 MIT" /></a>
    <a href="https://github.com/hughzadora/rdc/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/hughzadora/rdc/release.yml?label=release+workflow" alt="hughzadora/rdc 的发布工作流状态" /></a>
    <a href="#getting-started"><img src="https://img.shields.io/badge/OS-Linux-blue" alt="操作系统: Linux" /></a>
  </p>
  <p><a href="https://github.com/hughzadora/rdc/issues">报告错误或提出功能建议</a></p>
</div>

[仓库索引](INDEX.md) · [English](README.md) | **简体中文**

> RDC 安装并监管一个 systemd 用户服务，通过官方 OpenAI Secure MCP Tunnel 客户端运行官方 Desktop Commander MCP 服务器。它保护运行时密钥、限制超大的工具参数，并为运维者提供常规的 CLI 以查看状态、诊断和本地活动。

## 目录

- [快速开始](#getting-started)
- [首次成功配置](#first-successful-setup)
- [日常命令](#daily-commands)
- [配置与所有权](#configuration-and-ownership)
- [诊断与恢复](#diagnosis-and-recovery)
- [升级与卸载](#upgrade-and-uninstall)
- [安全与隐私](#security-and-privacy)
- [兼容性与限制](#compatibility-and-limits)
- [关于](#about)
- [致谢](#acknowledgments)
- [许可证](#license)

<a id="getting-started"></a>

## 快速开始

**支持的主机：** Linux x86-64，且具备可用的 systemd 用户管理器。RDC 不支持其他 init 系统。

**前置条件：**

```sh
uname -m                             # x86_64
systemctl --user is-system-running   # running / degraded / maintenance
command -v curl sha256sum tar
```

### 安装

从 [GitHub Releases](https://github.com/hughzadora/rdc/releases) 下载发行版，校验其 `.sha256` 文件，然后安装独立二进制：

```sh
version=0.0.109
archive="rdc-$version-linux-x64.tar.gz"
url="https://github.com/hughzadora/rdc/releases/download/v$version"
dest="${XDG_DATA_HOME:-$HOME/.local/share}/rdc/$version"
(
  set -eu
  case "$version" in
    ""|*[!0-9.]*) printf "请将 version 设置为已发布的 RDC 版本号。\n" >&2; exit 1 ;;
  esac
  link="$HOME/.local/bin/rdc"
  if [ -e "$link" ] && [ ! -L "$link" ]; then
    printf "拒绝替换 %s 处的普通文件\n" "$link" >&2; exit 1
  fi
  if [ -L "$link" ]; then
    current=$(readlink "$link")
    case "$current" in
      "$HOME"/.local/share/rdc/*/rdc | "${XDG_DATA_HOME:-$HOME/.local/share}"/rdc/*/rdc) ;;
      *) printf "保留现有入口，不做修改：%s\n" "$link" >&2; exit 1 ;;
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

将 `~/.local/bin` 加入 `PATH`，然后运行 `rdc --version`。数据根目录下按版本分目录保存二进制，便于回滚。请勿从源码检出安装 RDC。

Bun 包分发方式：下载发行版 tarball 并核对来源后运行 `bun add --global ./rdc-0.0.109.tgz`。RDC 不发布到 npm Registry。

<a id="first-successful-setup"></a>

## 首次成功配置

`rdc setup` 会检测当前安装、解析或下载官方 `tunnel-client`、选择 Tunnel profile、通过 `tunnel-client doctor` 校验、显示计划，并以事务补偿方式注册 systemd 用户服务。

```sh
export RDC_API_KEY="your-tunnel-runtime-key"
rdc setup --yes          # 非交互模式；启用开机自启
rdc status               # 人类可读的就绪状态与版本
rdc status --json        # 机器可读状态契约
```

当本地服务健康时，`rdc status` 输出 `Service: running` 与 `Local ready: yes` 并以 `0` 退出。`rdc setup --yes` 默认启用自启，除非指定 `--no-autostart`。仅在需要新建 Tunnel profile 时使用 `--profile <name>` 与 `--tunnel-id <id>`。交互式终端若未设置 `RDC_API_KEY`，`rdc setup` 会隐藏输入并提示密钥；不接受位置参数形式的密钥。

**重要：** 本地就绪不等于外部 Plugin 已调用工具。`/readyz`、`/health/control-plane` 与 `/health/mcp` 仅报告本地状态，`rdc status` 将观测到的工具调用与外部 Plugin 证据分开标注。

<a id="daily-commands"></a>

## 日常命令

| 命令                                   | 用途                                                |
| -------------------------------------- | --------------------------------------------------- |
| `rdc status [--json]`                  | 服务状态、版本、自启、Tunnel/MCP 健康与最近观测活动 |
| `rdc doctor`                           | 分组检查、简短事实与针对性修复建议                  |
| `rdc logs [-n N] [--follow] [--json]`  | 有界的私有活动；`-f` 持续流式输出活动与服务事件     |
| `rdc start` / `stop` / `restart`       | 控制已注册服务                                      |
| `rdc enable` / `disable`               | 管理服务自启                                        |
| `rdc auth status` / `login` / `logout` | 查看或更新存储的运行时密钥                          |
| `rdc upgrade` / `rollback`             | 切换到已安装的 CLI 版本或恢复上一个已验证服务       |
| `rdc uninstall --yes`                  | 移除 RDC 服务与 RDC 自有状态                        |
| `rdc --help` / `--version`             | 常规帮助与版本输出，不修改本地状态                  |

全局选项：`-v, --verbose` 将诊断事件写入 stderr；`--no-color` 与 `NO_COLOR` 禁用 ANSI 颜色。管道输出与 `--json` 不含 ANSI 转义。`status --json` 输出单个 JSON 对象；`logs --json` 每行输出一个 UTC 活动事件的 NDJSON 记录。

旧版本命令迁移：`rdc log` → `rdc logs`（追加 `--follow` 可持续跟踪）；`rdc autostart enable` / `disable` → `rdc enable` / `rdc disable`；`rdc autostart status` → `rdc status`；已移除 `demo` 与 workspace 命令。以 `rdc --help` 输出的命令树为准。

<a id="configuration-and-ownership"></a>

## 配置与所有权

RDC 遵循 [XDG Base Directory Specification](https://specifications.freedesktop.org/basedir-spec/latest/) 解析配置、状态、数据与运行时位置。相对路径的 XDG 变量按规范忽略并回退默认值。正常运行不依赖 `~/.mcp-cli` 或 `~/.rdc`。

| 设置                        | 位置 / 值                            | 用途                                                                                                 |
| --------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `RDC_API_KEY`               | 环境变量；交互式配置时隐藏输入       | Tunnel 运行时密钥；以 `0600` 保存在 `0700` 私有状态目录下                                            |
| `XDG_CONFIG_HOME`           | 默认 `~/.config`                     | systemd 用户单元 `systemd/user/remote-commander.service`                                             |
| `XDG_STATE_HOME`            | 默认 `~/.local/state`                | `${XDG_STATE_HOME}/rdc`：`auth.json`、`installation.json`、`upgrade-backup`、私有 `activity/*.jsonl` |
| `XDG_DATA_HOME`             | 默认 `~/.local/share`                | 托管的 `tunnel-client` 版本与独立发行版二进制                                                        |
| `XDG_RUNTIME_DIR`           | 有效私有运行时目录，否则回退状态目录 | 按状态身份隔离的临时回环 `health-url` 指针                                                           |
| `RDC_TUNNEL_CLIENT`         | 绝对路径                             | 覆盖 `tunnel-client` 解析顺序                                                                        |
| `TUNNEL_CLIENT_PROFILE_DIR` | 目录                                 | 创建 profile 时使用的自定义目录                                                                      |

`rdc setup` 会校验所选 profile，只写入 RDC 自有文件。`RDC_HOME` 是 `rdc upgrade` 内部使用的暂存覆盖，必须为绝对路径；正常配置无需设置。

旧版状态不会被只读命令复制。`status`、`doctor`、`logs` 与 `auth status` 仅提示需要迁移，不写入任何文件。`rdc setup` 与 `rdc upgrade` 以幂等、不覆盖的方式迁移 RDC 自有的 `auth.json`、`installation.json` 与 `health-url`；旧文件与上游历史保持原样。

<a id="diagnosis-and-recovery"></a>

## 诊断与恢复

```sh
rdc status
rdc doctor
rdc logs --lines 250
rdc --verbose <command>
```

| 现象                                                                     | 原因                              | 处理方式                                                       |
| ------------------------------------------------------------------------ | --------------------------------- | -------------------------------------------------------------- |
| `rdc: command not found`                                                 | 二进制不在 `PATH` 中              | 检查 `~/.local/bin` 与已安装版本目录                           |
| `Non-interactive confirmation required… Pass --yes.`                     | 无 TTY 时缺少确认                 | 为 `setup`、`auth login`、`logout` 或 `uninstall` 添加 `--yes` |
| `Set RDC_API_KEY in the environment before non-interactive setup/login.` | 未提供密钥                        | 执行前导出 `RDC_API_KEY`                                       |
| `Official tunnel-client is unavailable.`                                 | 下载/校验失败或 `PATH` 中无客户端 | 查看 `rdc doctor`，检查网络访问                                |
| 旧状态提示                                                               | 存在旧版 RDC 状态                 | 运行 `rdc setup` 或 `rdc upgrade` 显式迁移                     |
| `RDC rejected a tool argument with more than 10000 elements.`            | 超出保护预算                      | 减小负载后重试                                                 |

分享任何输出前请脱敏密钥、Tunnel ID、profile 内容和个人路径。参见[支持说明](.github/SUPPORT.md)与[安全策略](.github/SECURITY.md)。

<a id="upgrade-and-uninstall"></a>

## 升级与卸载

1. 使用独立安装脚本或 Bun 包安装确切的新版本。
2. 运行 `rdc upgrade`。它先在私有覆盖下暂存新 CLI，快照当前单元/receipt/自启状态，切换后验证新的 `/readyz`，提交 receipt 并保留 `upgrade-backup`。`rdc upgrade` 没有 `--yes` 标志。
3. 若验证失败，升级流程会恢复旧单元与状态。之后可用 `rdc rollback` 从 `upgrade-backup` 恢复上一个已验证服务。
4. `rdc uninstall --yes` 停止服务、禁用自启并移除 RDC 服务与 RDC 自有状态；保留 Tunnel profile 与上游配置。独立安装的符号链接和未使用的版本目录需手动移除；Bun 包使用 `bun remove --global rdc`。

完整服务、传输、隐私与发布契约见[设计文档](docs/design.md)。

<a id="security-and-privacy"></a>

## 安全与隐私

- **无监听网络面：** 健康端点仅绑定回环地址的动态端口，无固定端口。
- **密钥处理：** 运行时密钥以明文保存在 `0700` 目录下的 `0600` 文件，仅作为 `CONTROL_PLANE_API_KEY` 传给官方 Tunnel 客户端，不写入 systemd 单元测试或 Tunnel profile。
- **工具参数保护：** 在 Desktop Commander 的 Zod 校验前拒绝超过 10,000 个数组元素或对象键的调用；stdio 消息上限为 10 MiB。上游 Desktop Commander 自身路由仍受影响，见[安全审计策略](security/audit-policy.json)。
- **活动隐私：** 有界的私有 JSONL 记录仅包含安全元数据（工具名、脱敏目标、本地结果与时长），不含参数、响应或密钥。
- **供应链：** 发行归档提供 `.sha256` 校验文件，Standard 资产与原生工具安装器均固定已发布摘要。

<a id="compatibility-and-limits"></a>

## 兼容性与限制

- 仅支持 Linux x86-64 与可用的 systemd 用户管理器。
- 托管服务使用官方 OpenAI `tunnel-client` 与 `@wonderwhy-er/desktop-commander` 0.3.7。
- 本地检查不意味着实时上线、真实设备验收或外部 Plugin 交付；本地就绪与外部 Plugin 证据属于独立门槛。
- 带日期的历史验收记录位于 [docs](docs/rebuild-acceptance-2026-12-21.md)、[v0.0.100](docs/v0.0.100-acceptance.md) 与 [v0.0.3](docs/v0.0.3-acceptance.md)，不属于主操作路径。

<a id="about"></a>

## 关于

RDC 是一个自托管运维 CLI，用于在个人 Linux 主机上通过 OpenAI Secure MCP Tunnel 运行 Desktop Commander。它最初用于替代手工管理的 stdio 进程、临时修改的 Tunnel profile 与原始 `journalctl` 日志，改为一个可审计的 systemd 用户服务和少量常规命令。项目由 hughzadora 维护，坚持保守边界：保留已验证的上游认证、传输与恢复行为，不让密钥进入命令行或服务单元，并明确本地状态所有权。

<a id="acknowledgments"></a>

## 致谢

RDC 直接建立在以下项目之上：

- [官方 OpenAI Secure MCP Tunnel](https://openai.com/) 及其 `tunnel-client` 可执行文件，提供控制平面连接。
- [Desktop Commander](https://github.com/wonderwhy-er/desktop-commander)（MIT），RDC 监管的上游 MCP 服务器。
- [Commander](https://github.com/tj/commander.js)、[Clack](https://github.com/natemoo-re/clack) 与 [picocolors](https://github.com/alexeyraspopov/picocolors)，用于终端 CLI。
- [PVE-mods](https://github.com/Meliox/PVE-mods/blob/fb00d9e3e4638926644cd7c13b9478e2d2d44e73/src/scripts/pve-mods-configure)（MIT），借鉴其线性、终端优先的配置交互模型；未复制代码、横幅、APT 机制或 root 管理。
- [Rill Standard](https://github.com/hughzadora/rill/releases/tag/v0.1.42)，提供工程与证据契约。

依赖版本与许可义务记录在 [package.json](package.json)、[bun.lock](bun.lock)、[pyproject.toml](pyproject.toml)、[uv.lock](uv.lock)、[LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

<a id="license"></a>

## 许可证

MIT — Copyright (c) 2026 Remote Commander contributors。参见 [LICENSE](LICENSE)。
