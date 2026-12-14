#!/usr/bin/env python3
"""Generate the DevHarbour brand vectors from the CLI banner.

The CLI banner in `devharbour_banner.py` is the single source of the brand: the
pixel puffin and the ANSI Shadow DEVHARBOUR lettering. This script draws the same
art as SVG, so the browser icon, the app logo and the terminal banner match.

Outputs:
  src/lib/assets/favicon.svg   Puffin on a Nord tile: favicon and in-app icon.
  static/devharbour-logo.svg   Puffin beside the lettering: README and full logo.

Geometry follows a terminal: a character cell is 1 unit wide and 2 units high,
so one half-block puffin pixel is a 1 x 1 square.

Usage (from the repository root):
  python3 scripts/generate-brand-svgs.py          Write both files.
  python3 scripts/generate-brand-svgs.py --check  Fail if a file is out of date.

After a change, run `node scripts/generate-app-icons.mjs` to render the PNG icon,
and commit the vectors and the PNG together.
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import devharbour_banner as banner  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
FAVICON = ROOT / 'src/lib/assets/favicon.svg'
LOGO = ROOT / 'static/devharbour-logo.svg'
# Nord polar night, the tile colour of both vectors and the PNG icon.
TILE = '#2e3440'
# Half distance between the two strokes of a double box-drawing line, and their width.
GAP = 0.17
STROKE = 0.1
# Line segments of each box-drawing character in one cell: polylines of (x, y).
# The cell centre is (0.5, 1). '═' and '║' are two straight strokes; corners
# have an outer and an inner stroke, as terminal fonts draw them.
C, M = 0.5, 1.0
BOX = {
    '═': [[(0, M - GAP), (1, M - GAP)], [(0, M + GAP), (1, M + GAP)]],
    '║': [[(C - GAP, 0), (C - GAP, 2)], [(C + GAP, 0), (C + GAP, 2)]],
    '╗': [[(0, M - GAP), (C + GAP, M - GAP), (C + GAP, 2)], [(0, M + GAP), (C - GAP, M + GAP), (C - GAP, 2)]],
    '╔': [[(1, M - GAP), (C - GAP, M - GAP), (C - GAP, 2)], [(1, M + GAP), (C + GAP, M + GAP), (C + GAP, 2)]],
    '╝': [[(0, M + GAP), (C + GAP, M + GAP), (C + GAP, 0)], [(0, M - GAP), (C - GAP, M - GAP), (C - GAP, 0)]],
    '╚': [[(1, M + GAP), (C - GAP, M + GAP), (C - GAP, 0)], [(1, M - GAP), (C + GAP, M - GAP), (C + GAP, 0)]],
}


def hex_color(rgb):
    """Return an SVG hex colour for an (r, g, b) tuple."""
    return '#%02x%02x%02x' % rgb


def num(value):
    """Format a coordinate without trailing zeros, for small and stable output."""
    return ('%.3f' % value).rstrip('0').rstrip('.')


def puffin_paths(left, top):
    """Return one <path> per puffin colour, with each horizontal pixel run as a rectangle."""
    runs = {}
    for y, row in enumerate(banner.PUFFIN):
        x = 0
        while x < len(row):
            key = row[x]
            end = x
            while end < len(row) and row[end] == key:
                end += 1
            if key != '.':
                runs.setdefault(key, []).append('M%d %dh%dv1h-%dz' % (left + x, top + y, end - x, end - x))
            x = end
    # Keep the palette order of the banner, so the output is deterministic.
    return [
        '\t<path fill="%s" d="%s" />' % (hex_color(banner.COLORS[key]), ''.join(runs[key]))
        for key in banner.COLORS
        if key in runs
    ]


def wordmark_paths(left, top):
    """Return the lettering: solid blocks as filled cells and box lines as strokes, per row colour."""
    parts = []
    for row, (line, rgb) in enumerate(zip(banner.WORDMARK, banner.WORDMARK_COLORS)):
        y0 = top + 2 * row
        blocks, strokes = [], []
        x = 0
        while x < len(line):
            if line[x] == '█':
                end = x
                while end < len(line) and line[end] == '█':
                    end += 1
                blocks.append('M%d %dh%dv2h-%dz' % (left + x, y0, end - x, end - x))
                x = end
                continue
            for polyline in BOX.get(line[x], []):
                points = ['%s %s' % (num(left + x + px), num(y0 + py)) for px, py in polyline]
                strokes.append('M' + 'L'.join(points))
            x += 1
        color = hex_color(rgb)
        if blocks:
            parts.append('\t<path fill="%s" d="%s" />' % (color, ''.join(blocks)))
        if strokes:
            parts.append(
                '\t<path fill="none" stroke="%s" stroke-width="%s" d="%s" />' % (color, num(STROKE), ''.join(strokes))
            )
    return parts


def svg(width, height, scale, title, body):
    """Wrap drawing elements in a standalone SVG document with a rounded Nord tile."""
    head = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" '
        'role="img" aria-labelledby="title">' % (width * scale, height * scale, width, height)
    )
    lines = [head, '\t<title id="title">%s</title>' % title]
    lines.append('\t<rect width="%d" height="%d" rx="3" fill="%s" />' % (width, height, TILE))
    return '\n'.join(lines + body + ['</svg>', ''])


def favicon():
    """Draw the puffin centred on a 32 x 32 tile; the art is 26 x 25 pixels."""
    # The art uses columns 2 to 27 and rows 0 to 24 of the banner grid.
    return svg(32, 32, 1, 'DevHarbour puffin', puffin_paths(1, 4)).replace(
        'width="32" height="32" viewBox', 'width="244" height="244" viewBox', 1
    )


def logo():
    """Draw the puffin with the lettering beside it, placed as in the wide CLI banner."""
    pad = 4
    # The banner puts three blank cells after the puffin and three lines above the lettering.
    letters_left = len(banner.PUFFIN[0]) + 3
    width = pad + letters_left + len(banner.WORDMARK[0]) - 2 + pad
    height = pad + 25 + pad
    body = puffin_paths(pad - 2, pad) + wordmark_paths(pad - 2 + letters_left, pad + 6)
    return svg(width, height, 8, 'DevHarbour', body)


def main():
    """Write the brand vectors, or with --check report every out-of-date file."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--check', action='store_true', help='fail if a vector differs from the banner')
    args = parser.parse_args()
    stale = []
    for path, text in ((FAVICON, favicon()), (LOGO, logo())):
        if args.check:
            if not path.exists() or path.read_text(encoding='utf-8') != text:
                stale.append(str(path.relative_to(ROOT)))
        else:
            path.write_text(text, encoding='utf-8')
            print(path.relative_to(ROOT))
    if stale:
        print('Out of date, run scripts/generate-brand-svgs.py: ' + ', '.join(stale), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
