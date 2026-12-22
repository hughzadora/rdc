# Repository index

- [README](README.md): product overview and operator quick start.
- [中文 README](README.zh-CN.md): Chinese operator guide.
- [Design contract](docs/design.md): CLI, service, privacy, state, and release contracts.
- [Contributing](.github/CONTRIBUTING.md): local quality gates and pull request workflow.
- [Security policy](.github/SECURITY.md): vulnerability reporting.
- [Support](.github/SUPPORT.md): user support channels.

## Development entry points

- `uv run --locked just setup`: install locked project tools and dependencies.
- `uv run --locked just ci`: run the complete local quality, test, and package gate.
- `uv run --locked just action-pins`: verify workflow Action pins and metadata registry.

## Implementation and acceptance

| Path                                           | Responsibility                | When to use                 |
| ---------------------------------------------- | ----------------------------- | --------------------------- |
| [Application](src/application/)                | Service lifecycle             | Diagnose setup and recovery |
| [Tunnel](src/tunnel/)                          | Transport and argument limits | Inspect MCP behavior        |
| [Manifest](package.json)                       | Version and commands          | Build a candidate           |
| [CI](.github/workflows/ci.yml)                 | Hosted checks                 | Verify a pull request       |
| [Rebuild evidence](docs/rebuild-evidence.json) | Standard contract             | Check outstanding gates     |

- [0.0.108 cold starts and activity stream](docs/rdc-108.md)
