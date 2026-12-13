# RDC design

RDC is one TypeScript CLI. Commander parses shell commands; Ink renders the
interactive workspace. Both call the same registry in `src/application/`.
Zod validates executable status contracts. RDC runs on the first supported Node.js or Bun runtime available in the terminal; mise manages the RDC GitHub Release and can also manage those runtimes. The npm-format Release tarball remains available for Bun installation. The official Tunnel client is a separate executable and Desktop Commander remains an upstream dependency.

## Product and release

RDC runs Desktop Commander through the official OpenAI Secure MCP Tunnel.
The release target is Linux x86-64 without a distribution check. RDC requires
Node.js matching the `engines.node` constraint in `package.json` or Bun; managed
service operations require a working systemd user manager. Support for other init
systems is not implied.

GitHub Releases distributes the npm-format package for Bun and a Linux x86-64
archive for mise. The archive includes production dependencies and the `rdc`
launcher, which selects Node.js or Bun from the terminal's PATH.

The first public source release starts at version 0.0.1. Merging a pull request that changes a file under `src/` into `main` marks the repository as awaiting a release; the queue then builds the verified tip of `main` (the commit covered by the latest successful `RDC CI` push run) rather than the triggering PR's own tree, allocates the next patch version, creates a matching tag, builds and tests the assets, verifies uploaded checksums, and publishes a GitHub Release. Building the verified `main` tip keeps later non-`src` fixes such as tests and release scripts in the shipped tree. Changes outside `src/` do not themselves trigger a release. Install a specific version with `mise use -g github:hughzadora/rdc@VERSION`; a manual workflow run builds and verifies assets for the selected ref.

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
  It reuses a selected Tunnel profile or creates one through the official client,
  checks it, and asks before registering the service.
- `start`, `stop`, and `restart` control the running service. `autostart`
  separately controls future starts; Setup does not change systemd user lingering.
- `status --json` reports local service state and readiness. `log` follows
  the RDC systemd user service journal and formats timestamps in local time.
- `auth login|status|logout` manages the runtime key. Shell login reads
  `RDC_API_KEY` or `--env <name>` and replaces a saved key only with `--yes`; the
  workspace keeps the hidden prompt. Logout takes `--yes` and preserves the key
  when the service state is unknown or stopping fails.
- The hidden prompt is fail-closed. Cancelling it with Ctrl+C or from the
  workspace writes no credential, replaces no saved credential, and performs no
  later setup or service change. The prompt restores the terminal mode and the
  input flow it found, so the workspace input keeps working afterwards.
- `uninstall --yes` stops the service, disables autostart, and removes its
  service definition and RDC data; without `--yes` it asks on a TTY. Reused or unowned profiles, upstream
  configuration, and upstream history are preserved. Remove the CLI itself with
  `mise uninstall github:hughzadora/rdc` when
  installed through mise, or `bun remove --global rdc` when installed through Bun.

`src/platform/service.ts` owns systemd unit generation, user-manager queries,
and lifecycle actions. Its status probe distinguishes running, stopped, failed,
absent, and unknown. A unit the user manager has never loaded is absent, and
only an unreachable manager is unknown; unknown is the one state that forbids
cleanup, because it cannot be proven safe. A known failed service is stopped
and cleaned up like any other stopped service. The unit invokes the runtime and
RDC entry point resolved when
Setup runs. Keep that installation available until the service is reconfigured
with `rdc setup`. On failure, Setup attempts bounded compensations in order, stops
an attempted instance, restores the old service definition and runtime state,
and reports incomplete recovery when a compensator fails. A restarted old
service's newly published health address takes precedence over the snapshot.

Uninstall and logout use the same bounded compensation. They record the prior
unit definition, autostart state, and runtime state before changing anything,
restore what a later failure left changed, and report exactly what was
restored. Recoverable data is kept whenever the compensation is incomplete, and
a restoration is never claimed without evidence.

`rdc upgrade` stages the selected package's CLI through the same setup lifecycle in a private home and configuration directory. Staging never changes the live unit, credential, profile, receipt, autostart state, or health address. Before cutover, RDC snapshots and validates the actual unit, process, version, readiness and manager autostart state. After cutover it verifies the running process path, unit version and a fresh local readiness endpoint before committing the new receipt. On failure it restores the old unit, receipt, autostart and running/stopped state, then verifies the old process and readiness before reporting recovery. Recovery data remains available through `rdc rollback` after a successful upgrade. Historical v0.0.1 receipts that lack newer runtime fields are migrated from their installed systemd `ExecStart`; an unparsable or unowned unit fails closed.

`rdc status` distinguishes the selected CLI version from the version the
registered service runs. The selected version comes from the CLI binary; the
service version is read from the loaded unit's environment marker and is
`null` (unknown) when the unit predates the marker or the manager cannot be
queried. Starting or stopping a service never rewrites the recorded service
version. Keep the previous package-manager version installed until rollback is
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

RDC launches Desktop Commander through `dist/bin/mcp-guard.js` instead of the
upstream entry directly. The guard runs the upstream server in the same process
and bounds the total array elements and object keys a single tool call may carry
before Desktop Commander's Zod 3 validation. Zod 3 keeps validating every array
element after a length check, so an oversized array of invalid elements can
otherwise accumulate one issue per element; the guard rejects the call first and
leaves the upstream package unchanged. If the upstream Zod build cannot be
identified, the guard reports that it is starting the server unguarded instead
of silently claiming the bound.

RDC renders service and Tunnel logs from the systemd journal with the original
message, severity, timestamp, and available upstream operation details. It
preserves non-sensitive request context and output exposed by the upstream
client while redacting credential-shaped fields. The journal remains local and
uses systemd's retention policy; detailed operation arguments and results are
shown only when the upstream actually writes them. For Desktop Commander tool
history, use its native `get_recent_tool_calls` tool in the authorized Plugin
client; RDC does not create a second history store. Local readiness remains
separate from a real external Plugin invocation.

## Development and distribution

mise pins Bun, Node, Oxfmt, Oxlint, tsrs, rev-dep, Knip, Lefthook, Commitlint,
and Semgrep. The GitHub Release URL dependency in `package.json`, recorded in
`bun.lock`, pins the Rill compiler. `mise run ci` is the canonical gate. `tsrs`
type-checks source, tests, and scripts. rev-dep enforces module boundaries and
circular imports from `.rev-dep.config.json`. `rill-compiler` generates
`README.md` from `rill-compiler.json`; the generated file is never edited
directly. `rill-quality rules` runs the bundled anti-bypass Semgrep rules and
fails when the scanner is missing or the scan is incomplete.

The npm package contains `bin`, `dist`, `LICENSE`, `THIRD_PARTY_NOTICES.md`, the
`README.md`, and `package.json`. Development tools, tests, and documentation do
not ship. `scripts/verify-package.ts` packs the Bun archive once and assembles the mise
archive once into a clean output directory. It records both artifact SHA-256
values in `provenance.json`; later checks verify the existing bytes and refuse
replacement. `scripts/audit.ts` installs the exact Bun tarball in an isolated
consumer, and audits that resolved consumer tree plus the exact production
`node_modules` and lockfile shipped in the mise archive without reinstalling
that archive's dependencies. The workflow uploads these same files and checks
the provenance and checksum sidecars before publication.

## Known risks

- The development lockfile discloses 26 advisories. CI audits the exact production
  closures of both release artifacts. The `glob`/`minimatch` packages are present
  transitively, but Desktop Commander 0.3.5's exposed search uses ripgrep and does
  not import those modules; the `uuid` advisory affects v3/v5/v6 buffer APIs while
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
  journal is the service log source; Desktop Commander stderr is inherited by the
  official Tunnel process and visible there when that client forwards child stderr.
- Physical Debian/systemd acceptance and real external Plugin calls are separate
  gates from automated fixtures. Automated tests use a fake systemd manager and
  loopback health endpoint.
