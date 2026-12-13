# RDC v0.0.4 — product and UX brief

Issue: [#49](https://github.com/hughzadora/rdc/issues/49). Companion documents:
[visual directions](visual-directions.md), [design system](design-system.md),
[screens](screens.md). Platform evidence and the recommendation are in
[../platform-comparison.md](../platform-comparison.md) and
[../adr/0001-ui-platform.md](../adr/0001-ui-platform.md).

## 1. What this product is

RDC runs one Desktop Commander MCP server through the official OpenAI Secure MCP Tunnel,
manages its profile and systemd user service, and gives the operator one place to see what
the Tunnel and the MCP endpoint are doing. The human interface is a **terminal control
center**; the shell CLI stays the automation surface and must keep working without a TTY.

The v0.0.3 acceptance exposed the central problem: external Plugin calls succeeded, but the
service journal did not show the corresponding operations. v0.0.4 is therefore not a
cosmetic redesign. The product must make **what actually happened** visible, with its source
named, and must keep "healthy" and "verified" apart.

## 2. Goals

1. Answer "is RDC serving external Plugin calls right now, and did my last call work?" in
   one glance, without reading logs.
2. Show real MCP activity — tool name, outcome, duration, correlation id — with the event
   source labelled, and never invent a call that was not observed.
3. Let the operator inspect one event while the live stream keeps running.
4. Make recovery safe: status, restart, version, journal, and Plugin verification each
   state their own evidence and their own failure.
5. Feel like a contemporary control panel: clear hierarchy, graphical data, mouse where
   it is reliable, discoverable actions, and a usable layout at 60 columns.

## 3. Non-goals

- Editing Desktop Commander configuration, Tunnel profiles, or credentials in the UI.
- A second history store. The journal is the only durable local event source; the UI is a
  reader over it and over the proxy's event stream.
- Claiming external Plugin operation from a local health check.
- Replacing shell commands. Every UI action has a CLI equivalent; the UI never becomes the
  only way to do an operational task.
- Remote or multi-host management. One host, one operator, over SSH.

## 4. The operator's jobs

| Job                    | Success looks like                                                    | Today                  |
| ---------------------- | --------------------------------------------------------------------- | ---------------------- |
| Confirm health         | four independent states, each with its source and age                 | one line of text       |
| Watch activity         | live list of observed tool calls with outcome and duration            | nothing in the journal |
| Inspect an event       | lifecycle, timing, error code, argument _shape_, provenance           | not possible           |
| Diagnose a failure     | the failing command and its stderr, with what is stale                | partial                |
| Recover                | restart, verify, upgrade, open the journal — without memorising flags | CLI only               |
| Prove Plugin operation | arm a challenge, see the matching external call, or say "unverified"  | impossible             |

## 5. Journeys

### J1 — "Did my Plugin call work?"

1. The operator opens the workspace. Overview shows `plugin unverified` with `press v to arm`
   because no external call has been observed in this proxy session.
2. The operator presses `v`. RDC shows a fixture path containing a short-lived token and the
   instruction to ask the Plugin to read it.
3. The operator asks the external Plugin to read that path.
4. The Activity row appears within a second: `read_file ✓ succeeded`, and the verification
   panel changes to `verified`, naming the request id and time.
5. If nothing arrives before expiry, the panel returns to `unverified` and says so. It never
   turns green because a local probe passed.

### J2 — "Something failed; what happened?"

1. Overview's activity list marks the failed row with `✗ failed` and a duration.
2. `enter` opens Event detail: lifecycle (`request.started`, `tool.started`,
   `request.completed`), duration measured across both sides of the proxy, error code, and
   argument _shape_ only.
3. `j` opens the journal at that timestamp; the operator sees the raw service lines.
4. `esc` returns to Activity with the selection preserved, live updates continuing.

### J3 — "Is the service actually up, or is the view stale?"

1. Diagnostics lists each check with its own answer and age.
2. If the journal cannot be read, the view says which command failed and prints its stderr,
   and marks activity as possibly stale with the last successful read.
3. If `systemctl` does not answer, status reads `? unknown`, not `running`.

### J4 — "I need a command, not a screen."

The operator runs `rdc status --json` in a script. The UI added no requirement to the CLI:
every action is still a command, and the CLI still works with no TTY.

## 6. Information architecture

```
Workspace
├── Overview           health cards · live activity preview · calls/min · outcome mix
├── Activity           filterable event table + event detail pane
│   └── Event detail   lifecycle · shape/provenance · failure · actions
├── Diagnostics        independent health rows · Plugin verification · recent journal
├── Actions (ctrl+p)   searchable commands with their CLI equivalents
└── Help (?)           keyboard map, mouse rules, colour rules
```

Cross-cutting rules:

- **Source label everywhere.** Every screen carries `source: <where this came from>`.
- **One selection model.** `↑↓`/`jk` move, `enter` opens, `esc` back. Mouse click selects;
  the wheel scrolls; resize reflows.
- **No silent substitution.** Empty, loading, read-error and unknown are separate states with
  their own copy, never a zero row or a green badge.

## 7. Responsive rules

| Width         | Behaviour                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| ≥ 100 columns | Overview charts sit beside the activity list; Activity keeps a persistent detail pane                                                          |
| 92–99 columns | Overview charts stack under the activity list; Activity shows the full-width table, `enter` opens Event detail                                 |
| 70–91 columns | full header and card labels; Activity keeps the `id` column                                                                                    |
| 60–69 columns | compact header (the palette key stays in Help); short card labels; Activity drops `id` and the session filter; tool names truncate to 12 cells |
| < 60 columns  | not designed; 60×30 is the tested floor                                                                                                        |

The 60-column floor is a product requirement, not a nice-to-have: the incumbent Ink layout
visibly corrupted at 60 columns (see the platform evidence). Frames at 60×30 exist for
Overview, Activity, Event detail and Diagnostics in `evidence/design/`.

## 8. Data provenance rules

1. Activity exists only from observed proxy events. No synthetic rows, no "sample" data in a
   shipped build.
2. Health, Tunnel connectivity, MCP initialization and verified Plugin operation are four
   distinct states. Only the last one means an external call happened.
3. A stale read is labelled stale, with its timestamp and the failing command.
4. Unknown is rendered as `? unknown`, never as an empty value.
5. Fixture data used in prototypes is labelled `source: journal · fixture` inside the frame,
   so a screenshot cannot be mistaken for live evidence.

## 9. Accessibility and colour

- State is never carried by hue alone: every outcome also has a glyph (`✓ ✗ ! ⊘ ?`) and a
  word.
- `NO_COLOR` drops all colour attributes and keeps the glyphs and words; the layout is
  unchanged.
- Keyboard is complete: every mouse action has a key, and every screen has a visible key hint
  line.
- CJK and fullwidth text is laid out by terminal cell width; the Chinese variant of Overview
  is captured in `evidence/design/overview-zh-120x38.png`.

## 10. Open product questions

| Question                                                          | Default in this design                                           |
| ----------------------------------------------------------------- | ---------------------------------------------------------------- |
| Should Activity retain a scrollback buffer across proxy restarts? | Yes, from the journal; the live tail is separate and marked live |
| Should the operator be able to edit filters as saved views?       | No for v0.0.4; a single filter line                              |
| Should the UI expose `rdc upgrade`?                               | Yes, through the palette, with the same confirmation as the CLI  |
| Is a light theme required?                                        | No. `NO_COLOR` and terminal defaults are the supported fallback  |
