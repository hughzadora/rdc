# Visual directions

Three genuinely different directions were prototyped over the same fixture, all at 120x38,
in the recommended platform (OpenTUI). Frames are real renderer output:

| Direction            | Frame                             |
| -------------------- | --------------------------------- |
| A — Instrument panel | `evidence/design/direction-a.png` |
| B — Workbench        | `evidence/design/direction-b.png` |
| C — Signal timeline  | `evidence/design/direction-c.png` |

## A — Instrument panel

Cards across the top for the four states, a live activity table on the left, and small
graphs on the right. Dense, btop-adjacent, colour used as a second channel on top of words.

- **Strength:** the four independent states read as four independent states; charts give
  the screen a live quality; the layout survives 60 columns by stacking.
- **Risk:** cards can become decoration if every value is not backed by a source.
- **Verdict:** the recommended direction, refined.

## B — Workbench

A table-first log explorer: no cards, one rule under the header, a persistent detail pane.
Everything is a row; colour is minimal and used for outcome only.

- **Strength:** the best density and the calmest reading surface; the detail pane never
  leaves the screen; scales to long sessions.
- **Risk:** the four health states become a single status line, which loses the "four
  independent pieces of evidence" message; charts have no home.
- **Verdict:** retained as the Activity screen's structure.

## C — Signal timeline

A chronological river with attention markers, and a "needs attention" rail on the right.

- **Strength:** excellent for "what changed recently" and for triage of failures.
- **Risk:** it is an event feed, not a control center; health and actions have no natural
  home; the timeline rail looks broken when it clips.
- **Verdict:** rejected as the primary frame; its "needs attention" idea is kept as a
  filter in Activity.

## Recommendation

**Direction A, with B's activity table and detail pane.**

The Owner's priority is a graphical, contemporary control center that still tells the truth
about four independent states. A is the only direction that gives health and activity
separate, equally legible homes and leaves room for graphs. B's table is better than A's
preview list for the Activity screen, so the recommended screen set uses it there.

Rationale against the acceptance criteria in #49:

- It is recognisably modern and GUI-oriented without pretending to be a desktop app.
- Hierarchy is explicit: four states → live activity → graphs.
- Each screen defines its own primary action, navigation and failure states
  (see [screens.md](screens.md)).
- Nothing depends on the incumbent Ink layout.
- It degrades to 60 columns by stacking, and to `NO_COLOR` by dropping hue and keeping
  glyphs and words.

## What the Owner should judge

1. Is the four-card row the right top-level hierarchy, or should health be a single
   compact strip so activity gets more room?
2. Are the two graphs (calls/min and outcome mix) enough, or is a per-tool breakdown wanted?
3. Does the event detail pane belong beside the table at ≥ 100 columns, or always below?
