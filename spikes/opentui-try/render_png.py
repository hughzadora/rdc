#!/usr/bin/env python3
"""Rasterise an OpenTUI span capture into a PNG that looks like a terminal.

Input: JSON {width, height, lines:[{spans:[{text, fg:{buffer:[r,g,b,a]}, bg:..., attributes}]}]}
This is the exact frame the real renderer presented under a PTY, so the PNG is a
faithful screenshot rather than a mockup.

Characters are placed one at a time using their East Asian Width, so CJK,
fullwidth forms and combining marks land on the same columns the renderer used.
A CJK-capable fallback font draws the wide glyphs; without it they would render
as tofu boxes in the PNG even though the terminal frame is correct.
"""
import json
import sys
import unicodedata

from PIL import Image, ImageDraw, ImageFont

CELL_W, CELL_H = 9, 19
PAD = 18
LATIN = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
]
LATIN_BOLD = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf",
]
WIDE = [
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/usr/share/fonts/opentype/unifont/unifont.otf",
]


def rgba(value):
    buf = (value or {}).get("buffer") or {}
    return tuple(int(buf.get(str(i), 255)) for i in range(3))


def load(paths, size):
    for path in paths:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


def char_width(ch):
    if unicodedata.combining(ch):
        return 0
    if unicodedata.east_asian_width(ch) in ("W", "F"):
        return 2
    return 1


def main(src, dst):
    data = json.load(open(src))
    cols = data.get("width") or max(
        (sum(s.get("width", len(s.get("text", ""))) for s in ln["spans"]) for ln in data["lines"]),
        default=80,
    )
    rows = data.get("height") or len(data["lines"])
    img = Image.new("RGB", (cols * CELL_W + PAD * 2, rows * CELL_H + PAD * 2), (11, 15, 20))
    draw = ImageDraw.Draw(img)
    regular = load(LATIN, 15)
    bold = load(LATIN_BOLD, 15)
    wide = load(WIDE, 15)
    wide_bold = wide
    for row, line in enumerate(data["lines"][:rows]):
        col = 0
        for span in line["spans"]:
            text = span["text"]
            if text == "":
                continue
            bg = rgba(span.get("bg"))
            cell_w = max(1, span.get("width", 1))
            x0, y = PAD + col * CELL_W, PAD + row * CELL_H
            if bg != (0, 0, 0) and bg != (11, 15, 20):
                draw.rectangle([x0, y, x0 + cell_w * CELL_W - 1, y + CELL_H - 1], fill=bg)
            fg = rgba(span.get("fg"))
            is_bold = bool(span.get("attributes", 0) & 1)
            pen = x0
            for ch in text:
                w = char_width(ch)
                if w == 0:
                    continue
                wide_glyph = unicodedata.east_asian_width(ch) in ("W", "F")
                font = (wide_bold if is_bold else wide) if wide_glyph else (bold if is_bold else regular)
                draw.text((pen, y + 1), ch, font=font, fill=fg)
                pen += w * CELL_W
            col += cell_w
    img.save(dst)
    print(f"{dst} {img.size[0]}x{img.size[1]}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
