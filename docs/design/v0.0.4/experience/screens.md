# Screens

Each screen below states its primary action, navigation, focus behaviour and failure
states. Frames are in `evidence/design/`.

## Overview — `overview-120x38.png`, `overview-76x28.png`, `overview-60x30.png`, `overview-zh-120x38.png`, `overview-nocolor-120x38.png`

- **Answers:** are the four states what I think they are, and what happened recently?
- **Hierarchy:** four independent state cards → live activity preview → two graphs.
- **Primary action:** `v` arm Plugin verification when `unverified`; otherwise `enter` on a
  row to open it.
- **Navigation:** `g o` here; `g a` Activity; `g d` Diagnostics; `ctrl+p` Actions.
- **Focus:** the activity preview is focusable; `↑↓` moves the selection and `enter` opens
  the event. Cards are not focusable.
- **Failure states:** a card whose source did not answer shows `? unknown` with the failing
  command; the activity panel shows the read-error state (below) instead of an empty table.
- **Provenance:** `source: journal · fixture` in the header; every card hint names its own
  source (systemd, Tunnel poll, MCP discovery, proxy event stream).
- **Narrow:** at 60–69 columns the header compacts (the palette key stays in Help), cards use
  short labels (`MCP`, `5d 04h`) and the activity list shows four rows; charts stack below.

## Activity — `activity-120x38.png`, `activity-76x28.png`, `activity-60x30.png`

- **Answers:** what calls happened, in order, and what did each one do?
- **Hierarchy:** filter line → table → detail pane at ≥100 columns; below 100 the table takes
  the width and `enter` opens the full Event detail screen.
- **Primary action:** `enter` opens the selected event; `/` filters.
- **Navigation:** `↑↓`/`jk`, `pgup/pgdn`, `home/end`; `esc` returns to Overview. In the
  side pane `o` opens the journal (`j` is already movement), `c` copies the id.
- **Focus:** the table is focused on entry; the selected row keeps its `focus` tool name.
- **Failure states:** read-error replaces the table; empty explains why and offers `[v]` and
  `[j]`; stale data is labelled with the last successful read.
- **Provenance:** filter line states the source and the session; the detail pane names the
  event contract version.
- **Narrow:** at 60–69 columns the filter drops `session`, the `id` column disappears, and
  tool names truncate to 12 cells with `…`; outcome and duration stay.

## Event detail — `event-120x38.png`, `event-60x30.png`

- **Answers:** what happened inside this one call, in what order, with what timing?
- **Hierarchy:** identity and outcome → lifecycle → shape and provenance → failure →
  actions.
- **Primary action:** `j` opens the journal at this timestamp.
- **Navigation:** `esc` back to Activity with the selection preserved; `c` copies the id.
- **Focus:** no list focus; the screen is a document with two actions.
- **Failure states:** if the journal cannot be opened, the `j` action reports the failing
  command inline rather than leaving the screen.
- **Provenance:** `source: proxy stderr → systemd journal · event contract v1`; argument
  _shape_ only, never values.
- **Narrow:** at 60–69 columns the identity row drops `session`, provenance shortens to
  `proxy → journal · contract v1`, and the shape lines keep keys and counts only.

## Diagnostics — `diagnostics-120x38.png`, `diagnostics-60x30.png`

- **Answers:** which subsystem is actually healthy, and has an external call ever been
  verified?
- **Hierarchy:** independent health rows → Plugin verification → recent journal.
- **Primary action:** `a` arm verification; `j` open the journal.
- **Navigation:** `↑↓` between rows; `esc` back.
- **Focus:** the verification panel is focusable so `a` has an obvious target.
- **Failure states:** each row carries its own state; a row whose source failed says so and
  does not fall back to another source. The verification panel never shows "verified" from a
  local probe.
- **Provenance:** every row's hint names the check that produced it (`systemd user unit
  active`, `poll ok, 2s ago`, `initialize + tools/list`, `no external call observed`).
- **Narrow:** at 60–69 columns the journal header shortens to `journalctl · last 3` and the
  third row drops its `id`; every health row and the verification panel stay visible.

## Actions — `palette-120x38.png`

- **Answers:** what can I do, and what command does it run?
- **Hierarchy:** query line → matched actions with their CLI equivalents.
- **Primary action:** `enter` runs the selected action (with confirmation for destructive
  ones).
- **Navigation:** `↑↓`, `esc` closes.
- **Focus:** the query line on open.
- **Failure states:** an action whose precondition fails (service not set up, key missing)
  is shown disabled with the reason, not hidden.
- **Provenance:** each row shows the exact `rdc …` command, so the UI and the automation
  surface cannot drift.

## Help — `help-100x26.png`

- **Answers:** which keys exist, how does the mouse behave, what happens with `NO_COLOR`?
- **Primary action:** none; `esc` closes.
- **Focus:** none.
- **Failure states:** none.
- **Provenance:** states that mouse actions all have keyboard equivalents.

## Verify Plugin call — `verify-100x26.png`

- **Answers:** how do I prove an external Plugin call, and how long is the claim valid?
- **Hierarchy:** why a local check is insufficient → three numbered steps → status →
  actions.
- **Primary action:** `c` copies the fixture path.
- **Navigation:** `esc` cancels the claim and returns to Diagnostics.
- **Failure states:** expiry returns to `unverified` and says the claim expired; a service
  restart invalidates it; no state is inferred from a local health check.
- **Provenance:** status line names what is being waited for (`waiting for an external
  call`), not merely "armed".

## States

| State          | Frame                          | Copy rule                                                                                               |
| -------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Empty          | `states-empty-100x26.png`      | explains why it is empty (service up, Tunnel connected, nothing called) and offers the two next actions |
| Loading        | `states-loading-100x26.png`    | names the command being run and shows how much has been read                                            |
| Read error     | `states-read-error-100x26.png` | names the failing command, prints its stderr, marks dependent data as possibly stale                    |
| Unknown source | `states-unknown-100x26.png`    | `? unknown` plus why; never a green badge or an empty value                                             |
