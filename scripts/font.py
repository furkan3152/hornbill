"""Builds the two typefaces of the tag: every letter of Alfa Slab One, drawn once
at one size without smoothing, becomes a letter made of squares. So the letters
stand on the same grid as the paper and the street behind it.

    pip install fonttools brotli numpy pillow
    python3 scripts/font.py AlfaSlabOne-Regular.ttf

The outline font is at https://fonts.google.com/specimen/Alfa+Slab+One (SIL OFL 1.1).
"""

import sys
from pathlib import Path

import numpy as np
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from PIL import Image, ImageDraw, ImageFont

UNIT = 64
NOTE = "Drawn pixel by pixel from a typeface by The Alfa Slab One Project Authors, Copyright 2016 (http://www.jmsole.cl | info@jmsole.cl)"
LETTERS = "".join(map(chr, range(32, 127))) + "’‘“”–—…·×©é€→"
FIGURES = "0123456789$,.%+-– Nofinel" + "bdhrsty"
OUT = Path(__file__).parent.parent / "src" / "fonts"


def glyph(rows: np.ndarray, x0: int, up: int):
    """The squares of one letter, joined to bars as long as they go, and bars to blocks where they lie on top of each other."""
    pen = TTGlyphPen(None)
    h, w = rows.shape
    done = np.zeros_like(rows)
    for y in range(h):
        x = 0
        while x < w:
            if not rows[y, x] or done[y, x]:
                x += 1
                continue
            end = x
            while end < w and rows[y, end] and not done[y, end]:
                end += 1
            low = y + 1
            while low < h and rows[low, x:end].all() and not done[low, x:end].any():
                low += 1
            done[y:low, x:end] = True
            left, right, top, bottom = ((v) * UNIT for v in (x0 + x, x0 + end, up - y, up - low))
            pen.moveTo((left, bottom))
            for corner in ((left, top), (right, top), (right, bottom)):
                pen.lineTo(corner)
            pen.closePath()
            x = end
    return pen.glyph()


def build(outline: str, size: int, name: str, letters: str, file: Path) -> None:
    font = ImageFont.truetype(outline, size)
    up, down = font.getmetrics()
    glyphs = {".notdef": glyph(np.zeros((1, 1), bool), 0, up)}
    widths = {".notdef": (size // 2 * UNIT, 0)}
    names = {}
    for c in letters:
        picture = Image.new("L", (size * 3, up + down + 8), 0)
        draw = ImageDraw.Draw(picture)
        draw.fontmode = "1"
        draw.text((size, 0), c, fill=255, font=font)
        rows = np.asarray(picture) > 127
        names[ord(c)] = n = f"u{ord(c):04X}"
        glyphs[n] = glyph(rows, -size, up)
        columns = np.where(rows.any(0))[0]
        # One point more between letters than in the outline font: single pixels would touch.
        widths[n] = ((int(round(font.getlength(c))) + (c != " ")) * UNIT, int((columns[0] - size) * UNIT) if len(columns) else 0)
    b = FontBuilder(size * UNIT, isTTF=True)
    b.setupGlyphOrder(list(glyphs))
    b.setupCharacterMap(names)
    b.setupGlyf(glyphs)
    b.setupHorizontalMetrics(widths)
    b.setupHorizontalHeader(ascent=up * UNIT, descent=-down * UNIT)
    b.setupNameTable({"familyName": name, "styleName": "Regular", "copyright": NOTE, "licenseDescription": "SIL Open Font License 1.1", "licenseInfoURL": "https://openfontlicense.org"})
    b.setupOS2(sTypoAscender=up * UNIT, sTypoDescender=-down * UNIT, usWinAscent=up * UNIT, usWinDescent=down * UNIT)
    b.setupPost()
    b.font.flavor = "woff2"
    b.save(file)
    print(file.name, file.stat().st_size, "bytes")


if __name__ == "__main__":
    build(sys.argv[1], 16, "Cloakroom Title", LETTERS, OUT / "title-16.woff2")
    build(sys.argv[1], 30, "Cloakroom Figures", FIGURES, OUT / "figures-30.woff2")
