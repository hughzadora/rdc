# Third-party notices

The standalone Linux executable embeds Bun and code from RDC's production
dependencies. The Bun package resolves dependencies at installation. Their
respective licenses apply in both distributions.

| Package                           | Version | License | Source                                                |
| --------------------------------- | ------- | ------- | ----------------------------------------------------- |
| `@clack/prompts`                  | 1.8.1   | MIT     | <https://github.com/bombshell-dev/clack>              |
| `@wonderwhy-er/desktop-commander` | 0.3.7   | MIT     | <https://github.com/wonderwhy-er/DesktopCommanderMCP> |
| `commander`                       | 15.1.0  | MIT     | <https://github.com/tj/commander.js>                  |
| `picocolors`                      | 1.1.1   | ISC     | <https://github.com/alexeyraspopov/picocolors>        |
| `zod`                             | 4.6.7   | MIT     | <https://github.com/colinhacks/zod>                   |

The standalone archive includes the build lockfile with transitive dependency
versions. See the [Bun license and notices](https://github.com/oven-sh/bun/blob/main/LICENSE.md)
for runtime components.
