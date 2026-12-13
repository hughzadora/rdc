# Design system

Shared rules for every RDC workspace screen. Tokens are implemented once
(`spikes/opentui-try/recommended.tsx`, `DARK` and `MONO`) and every captured frame in
`evidence/design/` uses them.

## 1. Typography

The terminal gives one typeface and one cell grid; hierarchy comes from weight, case,
spacing and glyphs, not size.

| Role               | Treatment                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------- |
| Product name       | bold, accent colour, one word (`RDC`)                                                       |
| Screen title       | regular, primary text colour, after a `·`                                                   |
| Section title      | bold, primary text colour (`Live activity`)                                                 |
| Column header      | lowercase, muted, fixed width                                                               |
| Body               | primary text colour, never wrapped mid-token                                                |
| Secondary / source | muted; `source: …` always lowercase                                                         |
| Meta               | dim; keys, ids, counts                                                                      |
| State              | a glyph **and** a word: `✓ succeeded`, `✗ failed`, `! rejected`, `⊘ cancelled`, `? unknown` |

Numbers are right-padded to a fixed cell budget (`padEnd`) so columns do not jump between
frames. Truncation is always an explicit `…` inside that budget, never a silent cut.

## 2. Spacing

One unit = one terminal cell.

| Token   | Value       | Use                                                                    |
| ------- | ----------- | ---------------------------------------------------------------------- |
| gutter  | 1 cell      | inside panels, before text                                             |
| group   | 2 cells     | between columns and between key/action pairs (1 cell below 70 columns) |
| section | 1 blank row | between panels                                                         |
| page    | 1 cell      | screen edge                                                            |

No box is drawn tighter than one cell from its border. Panels are `rounded` for primary
content and `single` for secondary lists; a border colour change is the focus signal.

## 3. Colour semantics

Colour is a **second** channel. Every colour has a word and a glyph partner.

| Token    | Dark value | Meaning                                        |
| -------- | ---------- | ---------------------------------------------- |
| `bg`     | `#0b0f14`  | canvas                                         |
| `panel`  | `#111827`  | header strip                                   |
| `raised` | `#0f1621`  | cards and dialogs                              |
| `border` | `#334155`  | resting panel edge                             |
| `text`   | `#e5e7eb`  | body                                           |
| `muted`  | `#94a3b8`  | labels, source                                 |
| `dim`    | `#64748b`  | meta, hints                                    |
| `accent` | `#38bdf8`  | selection, links, product name                 |
| `focus`  | `#60a5fa`  | focused panel edge, focused row                |
| `ok`     | `#4ade80`  | succeeded, running, connected, ready, verified |
| `bad`    | `#f87171`  | failed, tool_error                             |
| `warn`   | `#fbbf24`  | cancelled, unverified, stale                   |
| `info`   | `#a78bfa`  | version and other neutral facts                |

Reserved meanings (do not reuse):

- `ok` never means "a Plugin call happened" — only `verified` does.
- `warn` covers both "attention" and "unknown-but-not-broken"; the word disambiguates.
- `bad` is only a real error reported by the client or the tool.

### NO_COLOR

The `MONO` theme sets every foreground to one value and leaves state to glyphs and words.
The layout is unchanged. This is an RDC responsibility: both Ink and OpenTUI ignore
`NO_COLOR` (measured in the platform spike).

## 4. Panels

```
╭──────────────────────────────╮
│ Section title                │
│ body rows                    │
╰──────────────────────────────╯
```

- A panel has exactly one title.
- A panel that shows derived data names its source in the title line (`source: journal ·
  fixture`).
- A panel never nests another bordered panel; use a blank row instead.
- A failing panel changes its border to `bad` or `warn` and adds a one-line explanation.

## 5. Tables

- Column order is fixed: time, tool, outcome, duration, id.
- The outcome column is the only one that carries colour by default.
- The selected row uses `panel` background and `focus` for the tool name; the selection is
  preserved across navigation.
- Narrow widths drop columns in this order: `id`, `session`; `time`, `tool`, `outcome` and
  `duration` never drop. Below 70 columns `id` is gone, the tool budget is 12 cells, the
  filter line drops `session`, and column gaps shrink to one cell.
- Long tool names truncate with `…`; they are never wrapped into a second row.

## 6. Charts

- Sparkline: one row, 30 cells, `▁▂▃▅▇█`; label and p50/p95 directly below.
- Outcome mix: a single bar of `█`/`░` with the counts in words underneath.
- No axes, no legends, no animation. A chart that needs a legend is the wrong chart.
- Charts are decorative only when they restate a number; the number is always present.

## 7. Focus and navigation

- One focus ring at a time: the panel edge turns `focus`.
- `↑↓` / `jk` move within the focused list; `←→` / `hl` move between panels when a screen
  has two.
- `enter` opens, `esc` goes back one level, then quits.
- `g o`, `g a`, `g d` jump to Overview, Activity, Diagnostics.
- `ctrl+p` / `?` open Actions / Help; `/` filters the activity table. In Activity's side
  pane `o` opens the journal because `j` is movement; Event detail uses `j` with no list.
- Mouse click selects a row; wheel scrolls; all mouse actions have keyboard equivalents.

## 8. Dialogs

- Dialogs are centred, bordered with `focus` (neutral) or `warn` (a claim that expires).
- A dialog has: a title, one sentence of why, numbered steps, one status line, one key hint
  line.
- Destructive actions (stop, upgrade, uninstall) require the same confirmation words as the
  CLI and are never the default focus.
- Dialogs trap focus; `esc` always closes without side effects.

## 9. Motion

- No ambient animation. The only moving element is the live tail, which appends rows.
- New rows do not animate; they appear in time order.
- A state change repaints the affected panel only.
- Respect `NO_COLOR` and a still terminal: nothing depends on motion to be understood.

## 10. Copy rules

- Name the cause and the source: "Could not read the service journal", not "Error".
- Name the command that failed, and print its stderr.
- Say "unverified", never "offline" or "unknown" when the truth is "no external call has
  been observed".
- Say "possibly stale" with the last successful read time; never silently show old data as
  current.
- Keys are bracketed and lowercase: `[o] journal`, `[esc] back`.
