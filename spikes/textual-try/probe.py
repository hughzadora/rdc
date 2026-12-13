"""Minimal interactive Textual app used only to measure real startup cost and
memory under a PTY (the prototype itself runs headless for screenshots)."""

from textual.app import App
from textual.widgets import Static


class Probe(App):
    def compose(self):
        yield Static("ready")


if __name__ == "__main__":
    Probe().run()
