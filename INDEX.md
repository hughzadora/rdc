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
