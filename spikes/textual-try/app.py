"""RDC Textual route prototype (spike, throwaway).

Renders the same RDC overview + activity data as the OpenTUI and web
prototypes so the comparison is like-for-like. Screenshots are produced with
Textual's headless driver, no real terminal required.
"""

from __future__ import annotations

import asyncio

from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical
from textual.widgets import DataTable, Footer, Header, Static

# Identical fixture to the other prototypes. Source is labelled in the UI.
ACTIVITY = [
    ("22:31:02", "read_file", "succeeded", "41 ms"),
    ("22:31:04", "edit_block", "succeeded", "12 ms"),
    ("22:31:07", "start_process", "succeeded", "2.0 s"),
    ("22:31:11", "read_multiple_files", "rejected", "0 ms"),
    ("22:31:14", "write_file", "failed", "8 ms"),
]

SPARK = "▁▂▃▅▇█▇▅▃▂▁▂▄▆█▆▄▂▁"

CSS = """
Screen { background: #0b0f14; color: #e5e7eb; }
#title { dock: top; height: 3; padding: 0 1; background: #111827; color: #4ade80; text-style: bold; }
#cards { height: 7; padding: 0 1; }
.card { width: 1fr; margin: 0 1 0 0; border: round #334155; padding: 1; }
.card .label { color: #94a3b8; }
.card .value-ok { color: #4ade80; text-style: bold; }
.card .value-warn { color: #fbbf24; text-style: bold; }
#body { height: 1fr; padding: 0 1; }
#activity { width: 2fr; border: round #334155; }
#detail { width: 1fr; border: round #334155; padding: 1; }
DataTable { background: #0b0f14; }
"""


class RdcApp(App):
    CSS = CSS
    BINDINGS = [Binding("q", "quit", "Quit"), Binding("slash", "command", "Command")]

    def compose(self) -> ComposeResult:
        yield Header(show_clock=True)
        yield Static("RDC CONTROL CENTER   source: journal (spike fixture)", id="title")
        with Horizontal(id="cards"):
            yield self.card("SERVICE", "running", "ok")
            yield self.card("TUNNEL", "connected", "ok")
            yield self.card("MCP ENDPOINT", "ready", "ok")
            yield self.card("LAST VERIFIED PLUGIN CALL", "never", "warn")
        with Horizontal(id="body"):
            table = DataTable(id="activity")
            table.add_columns("time", "tool", "outcome", "duration")
            for row in ACTIVITY:
                table.add_row(*row)
            yield table
            yield Static(
                f"[bold]Throughput (calls/min)[/bold]\n{SPARK}\n\n"
                "[bold]Selected event[/bold]\nread_file\n"
                "outcome: succeeded\nduration: 41 ms\n"
                "source: proxy event, session 3f2a\n\n"
                "[dim]No arguments or file contents are shown.[/dim]",
                id="detail",
            )
        yield Footer()

    def card(self, label: str, value: str, kind: str) -> Vertical:
        return Vertical(
            Static(label, classes="label"),
            Static(value, classes=f"value-{kind}"),
            classes="card",
        )


async def main() -> None:
    app = RdcApp()
    async with app.run_test(size=(120, 34)) as pilot:
        await pilot.pause()
        app.save_screenshot("overview-120x34.svg")
        await pilot.resize_terminal(72, 24)
        await pilot.pause()
        app.save_screenshot("overview-72x24.svg")


if __name__ == "__main__":
    asyncio.run(main())
