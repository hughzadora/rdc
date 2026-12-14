# RDC design

Commander and the interactive clack workspace share a command registry.
`APP_SCHEMA` defines the CLI status, profile names and observed Tunnel health
responses. zod-openapi exports these contracts in `docs/openapi.json`.
The document has its own contract version. The CLI version comes from the
release manifest. The Rill compiler version remains independently pinned.

## Product and release

RDC runs Desktop Commander through the official OpenAI Secure MCP Tunnel.
The primary Linux x86-64 release is a standalone Bun executable. It needs no
installed runtime. The optional package requires Bun. The Tunnel client is a
separate executable. Managed services require a working systemd user manager.

Every release unit follows SemVer from `0.0.100`: new packages start there,
development increments the patch digit (`0.0.100`, `0.0.101`, ...), and the
minor and major versions never move during development. Merging a pull
request that changes a file under `src/` into `main` marks the repository as
awaiting a release; the queue then builds the verified tip of `main` (the
commit covered by the latest successful `RDC CI` push run) rather than the
triggering PR's own tree, allocates the next patch version on the `0.0.N`
line, creates a matching tag, builds and tests the assets, verifies uploaded
checksums, and publishes a GitHub Release. The version commit rewrites the
package version, the install command and the pinned mise example, so the
published documentation names the release it ships with. Building the
verified `main` tip
keeps later non-`src` fixes such as tests and release scripts in the shipped
tree. Changes outside `src/`
do not themselves trigger a release. Follow the versioned archive and checksum
instructions in the README. A manual workflow run builds and verifies assets
for the selected ref.

## Commands and modules

- `rdc --help` lists the shell commands, which are the main path and run without
  a TTY. `rdc` with no arguments opens the optional interactive workspace.
- Shell commands take their answers as options and read the runtime key from
  `RDC_API_KEY`; they never require a hidden prompt. `setup --yes` confirms
  registration and autostart, `--profile=<name>` and `--tunnel-id=<id>` answer
  profile questions, and `--yes` also enables autostart unless
  `--no-autostart` declines it. Without `--yes` the shell command asks only
  when a TTY is available.
- `setup` keeps a saved runtime key even if a later step fails or is cancelled.
  It reuses a selected Tunnel profile or creates one through the official
  client, checks it, and asks before registering the service.
- `start`, `stop`, and `restart` control the running service. `autostart`
  separately controls future starts; Setup does not change systemd user
  lingering.
- `status --json` reports local service state and readiness. `log` follows
  the RDC systemd user service journal and formats timestamps in local time.
- `auth login|status|logout` manages the runtime key. Shell login reads
  `RDC_API_KEY` or `--env <name>` and replaces a saved key only with `--yes`;
  the
  workspace keeps the hidden prompt. Logout takes `--yes` and preserves the key
  when the service state is unknown or stopping fails.
- The hidden prompt is fail-closed. Cancelling it with Ctrl+C or from the
  workspace writes no credential, replaces no saved credential, and performs no
  later setup or service change. The prompt restores the terminal mode and the
  input flow it found, so the workspace input keeps working afterwards.
- `uninstall --yes` stops the service, disables autostart, and removes its
  service definition and RDC data; without `--yes` it asks on a TTY. Reused or
  unowned profiles, upstream
  configuration, and upstream history are preserved. Remove the standalone
  symlink and unused version directories separately. For the Bun package use
  `bun remove --global rdc`.

`src/platform/service.ts` owns systemd unit generation, user-manager queries,
and lifecycle actions. Its status probe distinguishes running, stopped, failed,
absent, and unknown. A unit the user manager has never loaded is absent, and
only an unreachable manager is unknown; unknown is the one state that forbids
cleanup, because it cannot be proven safe. A known failed service is stopped
and cleaned up like any other stopped service. The unit invokes the selected
binary or the Bun runtime and script
resolved during setup. Keep that installation available until the service is
reconfigured
with `rdc setup`. On failure, Setup attempts bounded compensations in order,
stops
an attempted instance, restores the old service definition and runtime state,
and reports incomplete recovery when a compensator fails. A restarted old
service's newly published health address takes precedence over the snapshot.

Uninstall and logout use the same bounded compensation. They record the prior
unit definition, autostart state, and runtime state before changing anything,
restore what a later failure left changed, and report exactly what was
restored. Recoverable data is kept whenever the compensation is incomplete, and
a restoration is never claimed without evidence.

`rdc upgrade` stages the selected package's CLI through the same setup
lifecycle in a private home and configuration directory. Staging never changes
the live unit, credential, profile, receipt, autostart state, or health
address. Before cutover, RDC snapshots and validates the actual unit, process,
version, readiness and manager autostart state. After cutover it verifies the
running process path, unit version and a fresh local readiness endpoint before
committing the new receipt. On failure it restores the old unit, receipt,
autostart and running/stopped state, then verifies the old process and
readiness before reporting recovery. Recovery data remains available through
`rdc rollback` after a successful upgrade. Historical v0.0.1 receipts that
lack newer runtime fields are migrated from their installed systemd
`ExecStart`; an unparsable or unowned unit fails closed.

`rdc status` distinguishes the selected CLI version from the version the
registered service runs. The selected version comes from the CLI binary; the
service version is read from the loaded unit's environment marker and is
`null` (unknown) when the unit predates the marker or the manager cannot be
queried. Starting or stopping a service never rewrites the recorded service
version. Keep the previous version installed until rollback is
no longer needed.

## Tunnel and storage

Setup uses official Tunnel operations for profile listing, initialization, and
doctor. Linux can download the official x86-64 client and check the archive
against the upstream checksum manifest. One resolution contract selects the
Tunnel client for every entry point: an explicitly configured client, then the
executable persisted by a previous setup, then an RDC-managed client, then a
client found on PATH. The resolved executable is always an absolute path, and
setup records it in the installation receipt and in the systemd unit, so the
service never depends on the PATH of an interactive shell. A failed download or
verification leaves the previously selected client in place. RDC stores the
runtime key in
`~/.rdc/auth.json` (`0600` under a `0700` directory) and passes it to Tunnel
doctor and run as `CONTROL_PLANE_API_KEY`, not in the service definition or
profile. The key is not encrypted and should stay separate from GitHub
authentication and OpenAI administrative credentials. The systemd unit is under
`${XDG_CONFIG_HOME:-~/.config}/systemd/user/`.

RDC launches Desktop Commander through `__mcp` in the binary or via
`dist/bin/mcp-guard.js` in the Bun package. The guard runs the upstream server
in the same process
and bounds the total array elements and object keys a single tool call may carry
before Desktop Commander's Zod 3 validation. Zod 3 keeps validating every array
element after a length check, so an oversized array of invalid elements can
otherwise accumulate one issue per element; the guard rejects the call first and
leaves the upstream package unchanged. If the upstream Zod build cannot be
identified, the guard fails startup.

In a terminal, `rdc --help` groups commands and `rdc status` suggests a next
step. In the workspace, `/` opens the menu, arrows move the selection, Tab
completes it, Enter runs it and Esc clears it. Both `rdc log` and `/log` show
tool outcomes and durations as a continuous event stream, with the local date
only on the first line of a new day. Closing the terminal ends a followed log
and reaps its `journalctl` reader; the same teardown applies when the terminal
hangs up or its output pipe closes. Piped journal output retains one timestamp
per entry. `status --json` remains machine-readable with or without a terminal.

The terminal journal view is written for a person reading it, not a
transcript of the journal. Each entry becomes one line describing what
happened: startup, readiness, control-plane polling failures and recovery,
service lifecycle, and Desktop Commander tool calls with outcome and elapsed
time. Dependency-injection chatter, per-command dispatcher forwarding,
control-plane transport acknowledgements, Node crash stack frames, MCP
handshake and notification frames, and payload fragments cut from an image or
a tool result are folded away and counted in a closing summary; consecutive
identical lines collapse to a repeat count, and a message long enough to wrap
is clipped to one row. A tool result recorded as a JSON-RPC frame is shown as
the same one line the guard writes, so both sources of tool evidence read the
same. `rdc log -v` prints every entry, and piped output keeps the
machine-readable form: one timestamped line per journal entry. Fields that do
not explain the event are dropped, so a failure line shows the status, error
code and retry delay rather than the upstream client's whole payload, and a
frame is reduced to its direction, type, method and tool name — the caller's
identity and the tool arguments stay out of the log view.

RDC renders service and Tunnel logs from the systemd journal with the original
message, severity, timestamp, and available upstream operation details. It
preserves non-sensitive request context and output exposed by the upstream
client while redacting credential-shaped fields. The journal remains local and
uses systemd's retention policy; detailed operation arguments and results are
shown only when the upstream actually writes them. For Desktop Commander tool
history, use its native `get_recent_tool_calls` tool in the authorized Plugin
client; RDC stores tool names, outcomes and elapsed times in private daily
session logs under `~/.mcp-cli/logs`, retaining five files. Tool parameters,
responses and file paths stay out of these files. The MCP guard mirrors the
same metadata set — one `rdc-mcp: tool=<name> ok|failed elapsed=<n>ms` line per
completed call on stderr, which the service unit's journal defaults collect;
tool names are grammar-checked before printing. Local readiness remains
separate from a real external Plugin invocation.

The state root is `~/.mcp-cli`. A binary that understands the new root copies
`auth.json`, `installation.json`, `health-url` and the daily session logs from
the legacy `~/.rdc` on first launch — per-file exclusive copies, forced to the
0600/0700 contract, never renaming or removing the legacy root, because the
rolled-back binary that `upgrade-backup` exists for only understands `~/.rdc`.
Staged lifecycle verification (`RDC_HOME`, `RDC_SETUP_STAGED`) skips the
migration. RDC's filesystem layer stays on the Node sync APIs: Bun 1.4.5 has
no synchronous file API, ignores the mode option on `Bun.write`, and offers no
`mkdir`/`rename`/`realpath` equivalents, so every permission-checked or
atomic-write site (wx flag plus rename, `O_NOFOLLOW` appends, `COPYFILE_EXCL`)
keeps its Node implementation.

## Development and distribution

`bun.lock` pins JS dependencies. `uv.lock` pins just, the Python tools and
Semgrep. Use `uv run --locked just ci` for the gate. Turbo caches tsrs,
Oxlint and dependency-cruiser. `just sync` explicitly regenerates the
OpenAPI contract and the README. CI checks both without rewriting them.
`rill-quality rules` fails if the Semgrep scan is incomplete. ShellCheck lints the
shell scripts, and Gitleaks scans the tree for credentials through a pinned
release whose checksum the installer verifies.

`just build` uses tsdown for the Bun package and Bun compile for `dist/rdc`.
The standalone archive includes the binary, notices, manifest and lockfile.
`scripts/verify-package.ts` verifies both archives in isolated consumers and
records their hashes in `provenance.json`. `scripts/audit.ts` checks the
resolved Bun consumer and the standalone build's production lock entries.
The workflow verifies provenance and checksum sidecars before publication.

## Known risks

- CI audits the exact production
  closures of both release artifacts. The `glob`/`minimatch` packages are
  present
  transitively, but Desktop Commander 0.3.5's exposed search uses ripgrep and
  does
  not import those modules; the `uuid` advisory affects v3/v5/v6 buffer APIs
  while
  the exposed ExcelJS path calls v4 only. These findings are recorded with their
  runtime-path evidence in `security/audit-policy.json` and must be requalified
  when the upstream implementation changes.
- One material advisory's exposed path is mitigated by RDC, but the upstream
  package remains affected. Remote tool schemas use vulnerable Zod 3.25.76 with
  unbounded caller arrays: `read_multiple_files` calls
  `ReadMultipleFilesArgsSchema.parse` on `paths: z.array(z.string())`, so a
  message with millions of invalid elements accumulates one issue per element
  and can exhaust the service's memory. The MCP stdio reader caps one message at
  10 MiB, which still admits that input. The MCP guard rejects tool arguments
  above a fixed element budget before Zod validation, so the RDC service path no
  longer reaches the accumulation. Desktop Commander 0.3.6 declares the same
  `zod ^3.24.1` range and the same unbounded schema, so the upstream advisory
  remains disclosed and requires an upstream fix for other consumers.
- The `unzipper` Zip Slip advisory is present in the installed graph through
  ExcelJS but is not reachable through Desktop Commander's tools. Desktop
  Commander reads workbooks with `workbook.xlsx.readFile`, which ExcelJS
  implements with JSZip (`lib/xlsx/xlsx.js`), not unzipper. ExcelJS imports
  unzipper only in its streaming `WorkbookReader`, which Desktop Commander does
  not use, and that path calls `Parse`, not the vulnerable `Extract` file
  writer. The Desktop Commander runtime contains no unzipper import. This
  finding is recorded with its evidence and must be requalified if the upstream
  implementation changes.
- Desktop Commander 0.3.5 declares an upstream postinstall installation tracker.
  RDC's release consumer checks use lifecycle scripts disabled. The systemd
  journal is the service log source; Desktop Commander stderr is inherited by
  the
  official Tunnel process and visible there when that client forwards child
  stderr.
- Physical Debian/systemd acceptance and real external Plugin calls are separate
  gates from automated fixtures. Automated tests use a fake systemd manager and
  loopback health endpoint.
