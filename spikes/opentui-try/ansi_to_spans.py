#!/usr/bin/env python3
"""Parse an ANSI terminal escape stream into the span JSON that render_png.py
reads, so the Ink baseline can be rasterised the same way as the OpenTUI one.

Supports the subset Ink emits: CUP (H/f), ED (J), EL (K), SGR (m) with the
16-colour codes and 38;2;r;g;b / 48;2;r;g;b truecolour, plus CR/LF.
"""
import json
import re
import sys
import unicodedata

ANSI16 = {
    30: (0, 0, 0), 31: (205, 49, 49), 32: (13, 188, 121), 33: (229, 229, 16),
    34: (36, 114, 200), 35: (188, 63, 188), 36: (17, 168, 205), 37: (229, 229, 229),
    90: (102, 102, 102), 91: (241, 76, 76), 92: (35, 209, 139), 93: (245, 245, 67),
    94: (59, 142, 234), 95: (214, 112, 214), 96: (41, 184, 219), 97: (255, 255, 255),
}


def width(ch):
    if unicodedata.combining(ch):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1


def parse(data, cols, rows):
    grid = [[(" ", None, None) for _ in range(cols)] for _ in range(rows)]
    r = c = 0
    fg = bg = None
    i = 0
    token = re.compile(r"\x1b\[([0-9;?]*)([a-zA-Z])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>]")
    while i < len(data):
        m = token.match(data, i)
        if m:
            i = m.end()
            if m.group(2):
                args = [int(x) for x in m.group(1).split(";") if x.isdigit()]
                cmd = m.group(2)
                if cmd in "Hf":
                    r = (args[0] - 1) if args else 0
                    c = (args[1] - 1) if len(args) > 1 else 0
                elif cmd == "J":
                    grid = [[(" ", None, None) for _ in range(cols)] for _ in range(rows)]
                    r = c = 0
                elif cmd == "K":
                    for x in range(c, cols):
                        grid[r][x] = (" ", None, None)
                elif cmd == "m":
                    if not args:
                        fg = bg = None
                    j = 0
                    while j < len(args):
                        a = args[j]
                        if a == 0:
                            fg = bg = None
                        elif a in ANSI16:
                            fg = ANSI16[a]
                        elif 40 <= a <= 47:
                            bg = ANSI16.get(a - 10)
                        elif a == 39:
                            fg = None
                        elif a == 49:
                            bg = None
                        elif a == 38 and j + 4 < len(args) and args[j + 1] == 2:
                            fg = tuple(args[j + 2:j + 5]); j += 4
                        elif a == 48 and j + 4 < len(args) and args[j + 1] == 2:
                            bg = tuple(args[j + 2:j + 5]); j += 4
                        j += 1
            continue
        ch = data[i]
        i += 1
        if ch == "\n":
            r += 1; c = 0
            if r >= rows: break
        elif ch == "\r":
            c = 0
        elif ch == "\x08":
            c = max(0, c - 1)
        elif ch == "\t":
            c = (c // 8 + 1) * 8
        elif ch >= " " and r < rows:
            w = width(ch)
            if w and c < cols:
                grid[r][c] = (ch, fg, bg)
                for k in range(1, w):
                    if c + k < cols:
                        grid[r][c + k] = ("", fg, bg)
            c += w
    lines = []
    for row in grid:
        spans = []
        for ch, f, b in row:
            if ch == "":
                if spans:
                    spans[-1]["width"] += 1
                continue
            if spans and spans[-1]["fg"] == f and spans[-1]["bg"] == b:
                spans[-1]["text"] += ch
                spans[-1]["width"] += 1
            else:
                spans.append({"text": ch, "width": 1, "fg": f, "bg": b, "attributes": 0})
        packed = []
        for s in spans:
            f = s["fg"] or (255, 255, 255)
            b = s["bg"] or (0, 0, 0)
            packed.append({
                "text": s["text"], "width": s["width"], "attributes": 0,
                "fg": {"buffer": {str(k): f[k] for k in range(3)}},
                "bg": {"buffer": {str(k): b[k] for k in range(3)}},
            })
        lines.append({"spans": packed})
    return {"width": cols, "height": rows, "lines": lines}


if __name__ == "__main__":
    src, dst, cols, rows = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    data = open(src, "rb").read().decode("utf-8", "replace")
    json.dump(parse(data, cols, rows), open(dst, "w"))
    print(dst)
