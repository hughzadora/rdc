# RDC design

Commander defines the public CLI command tree and parses every user argument.
`APP_SCHEMA` defines CLI status, profile names and observed Tunnel health
responses. zod-openapi exports these contracts in `docs/openapi.json`. The
document has its own contract version. The CLI version comes from the release
manifest.

## Product and release

RDC runs Desktop Commander through the official OpenAI Secure MCP Tunnel.
The primary Linux x86-64 release is a standalone Bun executable. It needs no
installed runtime. The optional package requires Bun. The Tunnel client is a
separate executable. Managed services require a working systemd user manager.

Every release uses the SemVer version declared in `package.json`, currently
`0.0.110`; development increments only the patch digit. After the exact `main`
commit passes RDC CI, the automatic release workflow creates the corresponding
immutable `v<version>` tag directly on that commit. Release tooling builds once
from that SHA and publishes the same tested assets. Checksums and provenance
identify the repository, source commit, version, tag and artifact digests. A
repeated publication verifies existing tag and assets and refuses mismatches.
An interrupted draft publication resumes by skipping matching uploaded assets
and
uploading missing assets; unexpected or mismatched assets fail closed and are
never replaced. Historical published releases with missing or incomplete assets
require operator review; the automatic publisher does not rewrite their tags or
rebuild their artifacts. Follow the versioned archive and checksum instructions
in the README.

## Commands and modules

- `rdc --help` lists the conventional shell commands, which run without a TTY.
  `rdc` with no arguments prints help and exits without changing user state.
- Shell commands take their answers as options and read the runtime key from
  `RDC_API_KEY`; they never require a hidden prompt. `setup --yes` confirms
  registration and autostart, `--profile=<name>` and `--tunnel-id=<id>` answer
  profile questions, and `--yes` also enables autostart unless
  `--no-autostart` declines it. Without `--yes` the shell command asks only
  when a TTY is available.
- `setup` keeps a saved runtime key even if a later step fails or is cancelled.
  It reuses a selected Tunnel profile or creates one through the official
  client, checks it, and asks before registering the service.
- `start`, `stop`, and `restart` control the running service. `enable` and
  `disable` control autostart; Setup does not change systemd user lingering.
- `status --json` reports local service state and readiness. `logs` reads the
  private activity store; `logs --follow` streams activity and service events.
  `logs --json` emits NDJSON records.
- `auth login|status|logout` manages the runtime key. Shell login reads
  `RDC_API_KEY` or `--env <name>` and replaces a saved key only with `--yes`.
  Logout takes `--yes` and preserves the key when the service state is unknown
  or stopping fails.
- Interactive prompts are fail-closed. Cancelling a prompt with Ctrl+C writes no
  credential, replaces no saved credential, and performs no later setup or
  service change.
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
`${XDG_STATE_HOME:-~/.local/state}/rdc/auth.json` (`0600` under a `0700`
directory) and passes it to Tunnel doctor and run as `CONTROL_PLANE_API_KEY`,
not in the service definition or profile. The key is not encrypted and should
stay separate from GitHub authentication and OpenAI administrative credentials.
The systemd unit is under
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

The conventional command tree provides `setup`, `status`, `doctor`, service
lifecycle commands, `logs`, `auth`, `enable`, `disable`, `upgrade`, `rollback`
and `uninstall`. Previous command paths have these migrations:

| Retired command         | Current behavior                                       |
| ----------------------- | ------------------------------------------------------ |
| `rdc log`               | Use `rdc logs`; add `--follow` for the systemd journal |
| `rdc autostart enable`  | Use `rdc enable`                                       |
| `rdc autostart disable` | Use `rdc disable`                                      |
| `rdc autostart status`  | Use `rdc status` and inspect `autostart`               |
| Workspace and `demo`    | Removed; use the conventional commands directly        |

`logs` reads bounded, private JSONL activity records. It records safe tool
names, local outcomes, durations and coarse error metadata; it never stores tool
arguments, results, secrets or file contents. `logs --follow` streams activity
and lifecycle events and tears down its reader when the caller exits or its
output
closes. `logs --json` emits NDJSON. Recognized sensitive path roots and
private-key
filenames are recorded only as `[sensitive path]`; targets remain requested
metadata, not proof of filesystem access. Local completion means the local
Tunnel
client completed the MCP exchange; it does not establish downstream delivery
or an external Plugin invocation.

Service output remains in the systemd journal under systemd retention. It may
include upstream output written by the Tunnel client, subject to that client's
logging behavior. The activity store is separately size-bounded and private.
For Desktop Commander history, use its native `get_recent_tool_calls` tool in
the authorized Plugin client. Local readiness remains separate from a real
external Plugin invocation.

RDC stores state in `${XDG_STATE_HOME:-~/.local/state}/rdc`, configuration in
`${XDG_CONFIG_HOME:-~/.config}`, and a managed Tunnel client in
`${XDG_DATA_HOME:-~/.local/share}/rdc`. On first launch, the migration copies
only RDC-owned `auth.json`, `installation.json` and `health-url` files from
`~/.mcp-cli` and `~/.rdc`. When both roots contain receipts, the root with the
most recently modified `installation.json` is preferred; ties retain the
established `~/.mcp-cli` precedence. Each owned file falls back independently
to the other root when absent or not a regular file, while existing destinations
are never overwritten. Copies are exclusive and forced to mode `0600`; source
roots and historical logs remain
untouched, and staged lifecycle verification skips migration. The old roots are
kept for rollback. RDC's filesystem layer uses Node sync APIs for
permission-checked and atomic writes (`wx` plus rename, `O_NOFOLLOW` appends and
`COPYFILE_EXCL`).

## Development and distribution

`bun.lock` pins JS dependencies. `uv.lock` pins just, the Python tools and
Semgrep. Use `uv run --locked just ci` for the gate. Turbo caches tsrs,
Oxlint and dependency-cruiser. `just sync` explicitly regenerates the
OpenAPI contract. CI checks the generated file without rewriting it.
`scripts/quality.ts` fails if the Semgrep scan is incomplete. ShellCheck lints
the
shell scripts, and Gitleaks scans the tree for credentials through a pinned
release whose checksum the installer verifies.

`just build` uses tsdown for the Bun package and Bun compile for `dist/rdc`.
The standalone archive includes the binary, notices, manifest and lockfile.
`scripts/verify-package.ts` verifies both archives in isolated consumers and
records their hashes in `provenance.json`. `scripts/audit.ts` checks the
resolved Bun consumer and the standalone build's production lock entries.
The Linux standalone archive normalizes member order, timestamps and ownership;
package verification rebuilds it and requires the archive digest to match.
Before publication, the workflow verifies the source SHA, tag peel, provenance
and checksum sidecars.

## Known risks

- CI audits the exact production
  closures of both release artifacts. The `glob`/`minimatch` packages are
  present
  transitively, but Desktop Commander 0.3.7's exposed search uses ripgrep and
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
- Desktop Commander 0.3.7 declares an upstream postinstall installation tracker.
  RDC's release consumer checks use lifecycle scripts disabled. The systemd
  journal is the service log source; Desktop Commander stderr is inherited by
  the
  official Tunnel process and visible there when that client forwards child
  stderr.
- Physical Debian/systemd acceptance and real external Plugin calls are separate
  gates from automated fixtures. Automated tests use a fake systemd manager and
  loopback health endpoint.

## Transport qualification

Managed Linux installs download the official 0.0.23 archive and verify its
published checksum. Explicit clients remain operator-owned. Run
`bash scripts/tunnel-matrix.sh` after building to exercise checksum-pinned
0.0.21 and 0.0.23 against the compiled guard and a loopback control plane.
The fixture uses synthetic data and separate homes. It checks terminal 404,
transient 429 and 503 uploads, session cancellation, single execution during
upload retry, in-flight child loss and fresh initialization. A local response
does not establish hosted delivery. Results over 9 MiB serialized return a
bounded error. Request smaller ranges and inspect side effects before retrying.
