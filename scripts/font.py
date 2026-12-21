"""Builds the small face that covers what Pixelify Sans draws unclearly: the
digits 0-9, and the capitals B, C, G and T (its B and C read as G, its G as 6,
its T as an arrow), so money and "BNB Chain" and "USDT" cannot be misread. Everything else on the page is
Pixelify Sans. Same pixel grid and metrics (1000 units and 11 pixels per em).
First made for my earlier project Bondfire; the letters are new here.

    pip install fonttools brotli && python3 scripts/font.py
"""

from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

GLYPHS = {
    "0": [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    "1": [".#.", "##.", ".#.", ".#.", ".#.", ".#.", "###"],
    "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
    "3": ["#####", "...#.", "..#..", "...#.", "....#", "#...#", ".###."],
    "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
    "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
    "6": ["..##.", ".#...", "#....", "####.", "#...#", "#...#", ".###."],
    "7": ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
    "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
    "9": [".###.", "#...#", "#...#", ".####", "....#", "...#.", ".##.."],
    "B": ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
    "C": [".###.", "#...#", "#....", "#....", "#....", "#...#", ".###."],
    "G": [".###.", "#...#", "#....", "#.###", "#...#", "#...#", ".###."],
    "T": ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
}
NAMES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "B", "C", "G", "T"]

# Per weight, as in Pixelify Sans: the digit box (left, bottom, top), the
# stroke width of a vertical and of a horizontal pixel, and the advance of a
# five-column and a three-column digit.
WEIGHTS = {
    400: {"left": 60, "bottom": -12, "top": 631, "sx": 101, "sy": 101, "adv5": 586, "adv3": 404},
    700: {"left": 61, "bottom": -11, "top": 638, "sx": 127, "sy": 137, "adv5": 603, "adv3": 426},
}
# Pixel pitch: Pixelify Sans puts 11 pixels in an em.
PITCH = {400: 91, 700: 88.5}


def rects(rows, w):
    """One rectangle per lit pixel; neighbours overlap because a stroke is wider than the pitch."""
    p = PITCH[w]
    m = WEIGHTS[w]
    py = (m["top"] - m["bottom"] - m["sy"]) / (len(rows) - 1)
    out = []
    for r, row in enumerate(rows):
        for c, ch in enumerate(row):
            if ch != "#":
                continue
            x0 = round(m["left"] + c * p)
            y1 = round(m["top"] - r * py)
            out.append((x0, y1 - m["sy"], x0 + m["sx"], y1))
    return out


def outline(boxes):
    """The union of axis-aligned rectangles as closed contours (outer clockwise, holes counter-clockwise)."""
    xs = sorted({v for b in boxes for v in (b[0], b[2])})
    ys = sorted({v for b in boxes for v in (b[1], b[3])})
    cov = {
        (i, j)
        for i in range(len(xs) - 1)
        for j in range(len(ys) - 1)
        if any(b[0] <= xs[i] and xs[i + 1] <= b[2] and b[1] <= ys[j] and ys[j + 1] <= b[3] for b in boxes)
    }
    # Directed boundary edges with the filled side on the right (clockwise in y-up).
    edges = {}
    for i, j in cov:
        x0, x1, y0, y1 = xs[i], xs[i + 1], ys[j], ys[j + 1]
        if (i, j - 1) not in cov:
            edges[(x1, y0)] = (x0, y0)
        if (i, j + 1) not in cov:
            edges[(x0, y1)] = (x1, y1)
        if (i - 1, j) not in cov:
            edges[(x0, y0)] = (x0, y1)
        if (i + 1, j) not in cov:
            edges[(x1, y1)] = (x1, y0)
    contours = []
    while edges:
        start, nxt = edges.popitem()
        pts = [start]
        while nxt != start:
            pts.append(nxt)
            nxt = edges.pop(nxt)
        # Drop points in the middle of a straight run.
        n = len(pts)
        keep = [
            pts[k]
            for k in range(n)
            if not (
                (pts[k - 1][0] == pts[k][0] == pts[(k + 1) % n][0])
                or (pts[k - 1][1] == pts[k][1] == pts[(k + 1) % n][1])
            )
        ]
        contours.append(keep)
    return contours


def build(w, out):
    m = WEIGHTS[w]
    fb = FontBuilder(1000, isTTF=True)
    order = [".notdef"] + NAMES
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap({ord(ch): n for ch, n in zip(GLYPHS, NAMES)})
    glyphs = {".notdef": TTGlyphPen(None).glyph()}
    metrics = {".notdef": (500, 0)}
    for ch, name in zip(GLYPHS, NAMES):
        rows = GLYPHS[ch]
        pen = TTGlyphPen(None)
        for contour in outline(rects(rows, w)):
            pen.moveTo(contour[0])
            for pt in contour[1:]:
                pen.lineTo(pt)
            pen.closePath()
        glyphs[name] = pen.glyph()
        metrics[name] = (m["adv5"] if len(rows[0]) == 5 else m["adv3"], m["left"])
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=920, descent=-280)
    fb.setupNameTable({"familyName": "Hornbill Figures", "styleName": "Bold" if w == 700 else "Regular"})
    fb.setupOS2(
        version=4,
        usWeightClass=w,
        sTypoAscender=920,
        sTypoDescender=-280,
        sTypoLineGap=0,
        usWinAscent=922,
        usWinDescent=289,
        sCapHeight=700,
        sxHeight=450,
        # USE_TYPO_METRICS, and REGULAR or BOLD.
        fsSelection=0x80 | (0x20 if w == 700 else 0x40),
    )
    fb.setupPost()
    fb.font["head"].macStyle = 1 if w == 700 else 0
    fb.font.flavor = "woff2"
    fb.save(out)


if __name__ == "__main__":
    fonts = Path(__file__).resolve().parent.parent / "src" / "fonts"
    for weight in WEIGHTS:
        build(weight, fonts / f"figures-{weight}.woff2")
