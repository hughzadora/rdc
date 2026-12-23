# RDC #120 Structural Rebuild Plan

> **For agentic workers:** Execute the installed Rill main Skill in this isolated task worktree. This plan implements the authorized Issue #120 contract; steps use checkbox syntax.

**Goal:** Deliver one Rill v0.1.42 scoped rebuild of RDC's operator portals, CLI presentation and XDG ownership, and native toolchain while preserving verified service, Tunnel, MCP, auth, recovery and activity contracts.

**Architecture:** Keep `src/application/commands.ts` as the application/use-case boundary, `src/cli/entry.ts` and `src/core/ui/*` as the sole CLI registration and rendering boundaries, and centralize XDG roots in `src/platform/xdg.ts`. Keep service, Tunnel, MCP and storage domain behavior where Issue #120 authorizes retention; read-only commands only inspect state and migration remains explicit and transactional.

**Tech Stack:** Bun 1.5.0, TypeScript 7.1.2, Commander, Clack, picocolors, uv 0.14.0 with Python 3.15.3, just 1.60.0, Lefthook 2.3.3, Rill Standard 0.1.42, and the pinned native quality tools in `@rill/standard`.

**Spec:** [Issue #120](https://github.com/hughzadora/rdc/issues/120)

## Global Constraints

- Standard asset: Rill v0.1.42 `rill-standard-0.1.42.tgz`, SHA-256 `50d7761db1cc243f2a4d9f8341fdf437a4d1c4b9e286b7088ff4e970caa7a790`.
- Product target remains Linux x86-64 with a working systemd user manager.
- Keep upstream service, Tunnel, MCP, auth, recovery and activity-domain behavior unless a verified defect requires a scoped change.
- No live rollout, real credential/profile changes, protected settings, paid services, public ingress or destructive state cleanup.
- All CLI/systemd/Tunnel acceptance uses disposable synthetic HOME/XDG state and synthetic fixtures.
- Bun is the JavaScript runtime, package manager, script runner and lockfile owner. Preserve inherited core tool identities and pins; document only evidence-backed same-tool host compatibility exceptions.
- Keep exact-source tags, checksums, provenance and package verification. A docs-only commit must not create a release tag for an old package version.
- Keep `LICENSE` and required `THIRD_PARTY_NOTICES.md`; retain historical acceptance records as history, not the primary user journey.
- Do not close or reopen Rill Issue #32.

## Review Focus

- Missing, malformed, relative or unwritable XDG roots: read-only commands report actionable state without creating files; explicit setup/migration fails closed and preserves sources.
- Synthetic legacy receipts plus conflicting destination or symlink: status/doctor/logs/auth status remain byte-for-byte read-only; migration never overwrites or follows a symlink.
- Width 40, pipe, `NO_COLOR`, EOF and SIGINT: output remains understandable, structured output stays ANSI-free, and terminal state is restored.
- Existing release tag points to an older source while current main contains docs-only commits: automatic release skips with an explicit notice; any release-input change without a version bump fails closed.
- Bun-native dependency analysis and required workflow validators: real invalid-source and invalid-workflow probes fail, while the established valid graph and every pinned action pass.

---

## Target Structural Map

| Surface                    | Target owner and contract                                                                                                                                                                                                                     | Acceptance owner / native evidence                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Product portal             | `README.md` is canonical English product/installation/usage/About/Acknowledgments; `README.zh-CN.md` is its semantically equivalent operator mirror; `INDEX.md` maps owners, source, checks, delivery and recovery.                           | Foreground delivery; Oxfmt, rumdl local links, translation comparison, downloaded package journey.                             |
| CLI entry and presentation | `src/bin/rdc.ts` dispatches private service commands and delegates one public Commander tree; `src/cli/entry.ts` owns command registration; `src/core/ui/*` owns rendering/redaction. No automatic migration hook in read-only command setup. | Foreground delivery; Bun contracts and real PTY/pipe captures at 40/80/120 columns.                                            |
| Application/domain         | `src/application/commands.ts` orchestrates explicit use cases and transactional setup/recovery; verified service/Tunnel/MCP/auth/activity semantics remain authoritative.                                                                     | Foreground delivery; Bun tests, synthetic systemd cards and Tunnel matrix.                                                     |
| XDG/storage                | One root resolver owns config, state, data and runtime locations; storage adapters consume those roots; explicit migration is idempotent, no-overwrite and compensating.                                                                      | Foreground delivery; synthetic malformed/missing/conflict/symlink/permission/rollback fixtures.                                |
| Contracts                  | `src/contracts/*` remains the authority for machine-readable status and activity; `docs/openapi.json` is generated from `APP_SCHEMA` only when inputs change.                                                                                 | Foreground delivery; schema/API checks and decoded JSON/NDJSON.                                                                |
| Native engineering         | `package.json`/`bun.lock`, `pyproject.toml`/`uv.lock`, `justfile`, `lefthook.yml`, `toolchain/actions.json`, scripts and GitHub workflows declare and execute the inherited core tools plus justified project extensions.                     | Foreground delivery; native core-toolchain, action pin, EditorConfig, Actionlint, quality, hook and CI checks.                 |
| Release and recovery       | Existing exact-main release flow stays immutable and content-addressed; `package.json` owns version; a newly verified fallback tag anchors the replaced baseline.                                                                             | Foreground delivery; independent Git snapshots, `checkRebuildGate`, package/provenance tests and fresh-clone tag verification. |

## Baseline Disposition

Baseline: `3832e50b364d27d42d5ecf7886c037ad03c236c3`; independent `git ls-tree -r --full-tree` inventory: 114 tracked paths. `replace` means a deliberate structural rewrite at the listed legacy path (each replacement target is that exact path unless the row states otherwise); `retain` means permitted product/legal/historical behavior remains. There are no planned removals because Issue #120 expressly retains legal notices and dated historical evidence and requires preservation of verified domain behavior. The exact 114-path disposition and permitted-retention set are recorded in `docs/rebuild-structure.json` and enforced by `checkRebuildGate`.

| Disposition | Baseline paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Rationale / replacement target                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| replace     | `.dependency-cruiser.cjs`, `.editorconfig`, `.gitignore`, `.oxfmtrc.json`, `AGENTS.md`, `INDEX.md`, `README.md`, `README.zh-CN.md`, `bun.lock`, `commitlint.config.js`, `justfile`, `knip.json`, `lefthook.yml`, `package.json`, `pyproject.toml`, `tsconfig.json`, `tsdown.config.ts`, `uv.lock`                                                                                                                                                                                                                      | Replace at same path for the selected target structure, Rill 0.1.42 contract, real native gates and synchronized portals.                                                                                          |
| replace     | `.github/CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/bug_report.yml`, `.github/ISSUE_TEMPLATE/config.yml`, `.github/ISSUE_TEMPLATE/feature_request.yml`, `.github/PULL_REQUEST_TEMPLATE.md`, `.github/SECURITY.md`, `.github/SUPPORT.md`, `.github/dependabot.yml`, `.github/workflows/ci.yml`, `.github/workflows/auto-release.yml`, `.github/workflows/release.yml`                                                                                                                                                    | Replace at same path to align contributor instructions, real tool pins and release behavior; keep security/support intent and hosted protections.                                                                  |
| replace     | `docs/design.md`, `docs/rebuild-evidence.json`, `scripts/compile.ts`, `scripts/package-linux.sh`, `scripts/verify-package.ts`, `scripts/check-standard.ts`, `scripts/quality.ts`, `scripts/staged-checks.ts`, `scripts/tools/check-actions.sh`, `scripts/tools/install-gitleaks.sh`, `toolchain/actions.json`                                                                                                                                                                                                          | Replace at same path for current contract, executable Standard/rebuild checks and pinned packaging/tool enforcement. Regenerate OpenAPI from `APP_SCHEMA`; if unchanged, revise disposition to retain before gate. |
| replace     | `src/application/active-health.ts`, `src/application/activity-stream.ts`, `src/application/commands.ts`, `src/application/installation.ts`, `src/application/migration.ts`, `src/application/serve.ts`, `src/application/upgrade.ts`, `src/bin/rdc.ts`, `src/cli/entry.ts`, `src/core/ui/format.ts`, `src/core/ui/index.ts`, `src/core/ui/journal.ts`, `src/core/ui/redact.ts`, `src/core/ui/theme.ts`, `src/core/ui/tool-summary.ts`, `src/platform/service.ts`, `src/storage/activity.ts`, `src/tunnel/installer.ts` | Rewrite the CLI/presentation and root ownership boundaries at same paths; preserve domain semantics and transactional recovery. A read-only command cannot invoke migration.                                       |
| replace     | `tests/activity-stream.test.ts`, `tests/cli.test.ts`, `tests/log_exit_pty.py`, `tests/migration.test.ts`, `tests/release.test.ts`, `tests/setup_rollback_pty.py`, `tests/terminal_pty.py`, `tests/ui.test.ts`, `tests/uninstall_rollback_pty.py`                                                                                                                                                                                                                                                                       | Rewrite at same path for the new CLI, side-effect-free read commands, synthetic migration/rollback and terminal matrix.                                                                                            |
| retain      | `.github/repo-metadata.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Product maturity metadata remains a separate authoritative product field.                                                                                                                                          |
| retain      | `docs/openapi.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Generated projection remains unchanged unless its canonical `APP_SCHEMA` input changes; if regenerated, convert this row to replace before the final gate.                                                         |
| retain      | `LICENSE`, `THIRD_PARTY_NOTICES.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Required legal and redistribution artifacts; README links and consolidates human-facing credits.                                                                                                                   |
| retain      | `app-metadata.ts`, `bin/rdc`, `turbo.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Existing version projection/package launcher/project cache extension are valid, single-source and explicitly allowed.                                                                                              |
| retain      | `docs/rdc-108.md`, `docs/rebuild-acceptance-2026-12-21.md`, `docs/v0.0.100-acceptance.md`, `docs/v0.0.3-acceptance.md`                                                                                                                                                                                                                                                                                                                                                                                                 | Dated historical evidence remains immutable history; remove it from primary journey and review exposed host detail without rewriting prior facts.                                                                  |
| retain      | `scripts/api.ts`, `scripts/audit.ts`, `scripts/build-version-fixture.ts`, `scripts/check-actions.ts`, `scripts/real-systemd-acceptance.sh`, `scripts/tunnel-matrix.sh`, `security/audit-policy.json`, `security/semgrep-rules.yaml`                                                                                                                                                                                                                                                                                    | Keep proven generation, package audit, pin, disposable systemd/Tunnel and security policy/rule mechanisms; requalify and update their explicit tool inputs.                                                        |
| retain      | `src/application/compensation.ts`, `src/application/entrypoint.ts`, `src/application/poll.ts`, `src/bin/mcp-guard.ts`, `src/contracts/events.ts`, `src/contracts/status.ts`, `src/platform/journal.ts`, `src/platform/process.ts`, `src/storage/auth.ts`, `src/tunnel/command.ts`, `src/tunnel/guard.ts`, `src/tunnel/resolve.ts`, `src/tunnel/tool-call-recorder.ts`                                                                                                                                                  | Explicitly retain verified transactions, service entry, transport, machine contracts, safe auth, argument bounds and activity evidence. XDG root callers may be migrated without changing these contracts.         |
| retain      | `tests/activity.test.ts`, `tests/api.test.ts`, `tests/auth.test.ts`, `tests/cold-start.test.ts`, `tests/credential_pty.py`, `tests/mcp-guard.test.ts`, `tests/platform.test.ts`, `tests/tool-call-recorder.test.ts`, `tests/tunnel-resolve.test.ts`, `tests/tunnel.test.ts`, `tests/tunnel_client_pty.py`, `tests/tunnel_matrix.py`, `tests/upgrade.test.ts`, `tests/version-policy.test.ts`, `tests/version_pty.py`                                                                                                   | Preserve domain and recovery assertions as acceptance tests. Update only fixtures/callers needed by the approved new XDG ownership and version contract; if bytes change, classify as replace.                     |

## Standard Evidence Matrix

The final `docs/rebuild-evidence.json` records all rows below, each with implementation, exact command/result and evidence reference. The separate structural record and native snapshots feed `checkRebuildGate`; this table does not substitute for executable gates.

| Outcome                    | Native enforcement and evidence source                                                            | Required state                 |
| -------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------ |
| `product-correctness`      | CLI contracts, synthetic systemd/Tunnel paths, user journey                                       | PASS                           |
| `code-quality`             | Bun type/lint/format, real architecture and unused checks                                         | PASS                           |
| `testing`                  | `uv run --locked just ci`, Bun tests and PTYs                                                     | PASS                           |
| `security`                 | Semgrep, Gitleaks, dependency audit and negative probes                                           | PASS                           |
| `privacy`                  | synthetic secret sentinels, redaction and XDG permissions                                         | PASS                           |
| `reliability-recovery`     | systemd cards 1–8, migration/setup compensation and rollback fixtures                             | PASS                           |
| `accessibility-usability`  | TTY/pipe, 40/80/120, NO_COLOR, invalid input, EOF and SIGINT                                      | PASS                           |
| `compatibility-migration`  | explicit legacy migration, conflict/no-overwrite/symlink and recovery probes                      | PASS                           |
| `delivery-integrity`       | exact source SHA, checksums/provenance, package consumer and fallback clone                       | PASS                           |
| `external-plugin-delivery` | live Plugin operations excluded by #120                                                           | UNVERIFIED; blocks acceptance  |
| `transport-matrix`         | pinned official clients against synthetic fault/control plane                                     | PASS                           |
| `independent-review`       | exact final PR SHA review if required by issue/platform risk                                      | UNVERIFIED until actual review |
| `hosted-ci`                | native required CI on exact PR head                                                               | UNVERIFIED until actual run    |
| `documentation`            | bilingual semantic review, required headings, format and link gates                               | PASS                           |
| `commit-policy`            | Lefthook/Commitlint positive and negative Why/How probes plus hosted range                        | PASS                           |
| `metrics`                  | actual elapsed, accepted features, retry/rework/intervention and burden record; unknowns explicit | PASS                           |
| `core-toolchain`           | v0.1.42 `checkCoreToolchain` plus native version and invocation checks                            | PASS                           |
| `rebuild-structure`        | v0.1.42 `checkRebuildGate` using independent baseline/candidate Git snapshots and negative probes | PASS                           |

No transport, strict acceptance, merge or publication occurs while an applicable outcome is not PASS. Real devices and credentials remain untouched. The PR may carry only Rill-permitted draft UNVERIFIED outcomes after all local gates pass.

## Delivery Tasks

### Task 1: Pin and prove the native core toolchain

**Files:** `package.json`, `bun.lock`, `pyproject.toml`, `uv.lock`, `toolchain/actions.json`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `justfile`, native installer/check scripts.

- [ ] Pin the exact Rill 0.1.42 Standard asset and its verified digest; pin every applicable common/JS/TS/package/Python/shell/TOML/GitHub Actions core identity without substituting a tool. Keep Turbo only as the allowed extension.
- [ ] Make EditorConfig Checker and Actionlint executable, pinned, checksum-verified and mandatory in local and hosted quality paths.
- [ ] Use Bun for Knip if its pinned release supports the actual repository; retain dependency-cruiser on a narrowly documented Node host only if a reproduced Bun failure and equivalent 82-module/233-edge graph evidence require it.
- [ ] Run the native core checker and missing/wrong pin/profile negative probes.

### Task 2: Establish fallback and structural gate

**Files:** `docs/rebuild-plan-120.md`, `docs/rebuild-evidence.json`, `docs/rebuild-structure.json`, `scripts/check-standard.ts`, owning Issue #120.

- [ ] Record the complete exact 114-path baseline disposition and permitted-retention set in Issue #120 before fallback tagging.
- [ ] Create a new annotated fallback tag on the exact baseline; fetch from a fresh clone and verify `^{commit}`.
- [ ] Feed independent native Git baseline and candidate snapshots to `checkRebuildGate`; prove absent baseline row, obsolete path, retained-copy, unchanged replacement and copied-blob negative probes are rejected.
- [ ] Make the ordinary Standard command enforce schema, core toolchain, the complete outcomes and structure rather than report-only assertions.

### Task 3: Rebuild XDG ownership and read-only command lifecycle

**Files:** `src/application/installation.ts`, `src/application/migration.ts`, `src/application/active-health.ts`, `src/application/commands.ts`, `src/bin/rdc.ts`, `src/storage/activity.ts`, relevant tests.

- [ ] Centralize absolute config/state/data/runtime roots and preserve private permissions, state identity, symlink and conflict guards.
- [ ] Remove unconditional migration from `beforeCommand`; `status`, `doctor`, `logs` and `auth status` diagnose migration-needed without writes. Explicit setup/upgrade uses idempotent transactional migration.
- [ ] Add isolated fixtures for missing/malformed roots, legacy receipts, conflicting destination, symlink, permissions and interruption; compare fixture bytes and assert no new state files for every read-only path.

### Task 4: Rebuild terminal CLI presentation and journeys

**Files:** `src/cli/entry.ts`, `src/core/ui/*`, `src/application/commands.ts`, PTY/CLI tests.

- [ ] Use one Commander tree and one rendering boundary, natural English, semantic labels/colors, and text equivalents. No new TUI/framework or alias command system.
- [ ] Preserve no-args/help/version side-effect-free behavior, JSON schemas, subcommand flags/exit semantics, pipe cleanliness, EOF and terminal restoration.
- [ ] Capture real PTY/pipe behavior at 40/80/120 columns, default TTY, NO_COLOR, JSON, invalid input, cancellation, missing/degraded/uninstalled state and streamed logs.

### Task 5: Replace operator and contributor portals

**Files:** both READMEs, `INDEX.md`, design/contributor/security/support/templates and current version links.

- [ ] Make install/setup/status/logs first-success journeys match the release and actual CLI. Add substantive About and Acknowledgments headings; keep human-facing upstream attribution in README and preserve legal notices.
- [ ] Remove stale release numbers, machine-specific paths from primary portals, copied historical acceptance, obsolete command/config references and contradictory `test`-branch instructions.
- [ ] Check local links/anchors and Chinese semantic parity with native format/link gates.

### Task 6: Correct release classification without weakening provenance

**Files:** `.github/workflows/auto-release.yml`, release-native tests.

- [ ] For an existing tag on an older commit, compare that tag commit with the successful main CI target. If all changed paths are documentation-only, report an intentional no-release skip; if any release-input path changed without a version bump, fail closed.
- [ ] Keep exact CI run identity, ancestry, tag peel, tag immutability and release asset provenance checks intact. Fail closed when the compare API result is incomplete/truncated.
- [ ] Add native positive documentation-only and negative source-change/truncated-response checks; run `just action-pins`, Actionlint and workflow security review.

### Task 7: Verify and deliver one candidate

- [ ] Run locked setup, full `uv run --locked just ci`, Bun tests, PTYs, package consumers, security, synthetic systemd cards 1–8 and the Tunnel fault/recovery matrix using disposable HOME/XDG locations only.
- [ ] Search retired flags, paths, roots and references; inspect Git rename/copy and near-copy diffs; rerun structure gate on exact candidate SHA.
- [ ] Record actual evidence and measured/unknown metrics. Keep external Plugin delivery UNVERIFIED; do not use real profile/credential/device paths.
- [ ] Open one draft PR only after all local gates and required draft outcomes pass. Do not merge or publish until the Rill acceptance contract and exact-head evidence permit it.
