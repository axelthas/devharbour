#!/usr/bin/env python3
"""Generate the DevHarbour brand vectors from the CLI banner.

The CLI banner in `devharbour_banner.py` is the single source of the brand: the
pixel puffin and the ANSI Shadow DEVHARBOUR lettering. This script draws the same
art as SVG, so the browser icon, the app logo and the terminal banner match.

Outputs:
  src/lib/assets/favicon.svg   Puffin in a circular Nord badge: favicon and in-app icon.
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
# Nord polar night, the full logo background.
TILE = '#2e3440'
BADGE = '#3b4252'
SNOW = '#eceff4'
FROST = '#88c0d0'
# The H of HARBOUR begins in column 25 in the terminal wordmark.
HARBOUR_COLUMN = 25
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


def badge(left, top):
    """Frame the banner puffin with a frost ring and leave clear space around it."""
    return [
        '\t<g transform="translate(%d %d)">' % (left, top),
        '\t\t<circle cx="16" cy="16" r="15" fill="%s" stroke="%s" stroke-width="1.5" />' % (BADGE, FROST),
        '\t\t<g transform="translate(1.92 1.92) scale(.88)">',
        *['\t\t' + path for path in puffin_paths(1, 4)],
        '\t\t</g>',
        '\t</g>',
    ]


def wordmark_paths(left, top):
    """Draw the terminal letter shapes in white for DEV and blue for HARBOUR."""
    parts = []
    for first, last, color in ((0, HARBOUR_COLUMN, SNOW), (HARBOUR_COLUMN, None, FROST)):
        blocks, strokes = [], []
        for row, line in enumerate(banner.WORDMARK):
            y = top + 2 * row
            for column, glyph in enumerate(line[first:last], start=first):
                x = left + column
                if glyph == '█':
                    blocks.append('M%d %dh1v2h-1z' % (x, y))
                for polyline in BOX.get(glyph, []):
                    points = ['%s %s' % (num(x + px), num(y + py)) for px, py in polyline]
                    strokes.append('M' + 'L'.join(points))
        parts.append('\t<path fill="%s" d="%s" />' % (color, ''.join(blocks)))
        parts.append(
            '\t<path fill="none" stroke="%s" stroke-width="%s" d="%s" />' % (color, num(STROKE), ''.join(strokes))
        )
    return parts


def svg(width, height, units_wide, units_high, title, body):
    """Wrap drawing elements in a standalone SVG document."""
    head = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" '
        'role="img" aria-labelledby="title">' % (width, height, units_wide, units_high)
    )
    return '\n'.join([head, '\t<title id="title">%s</title>' % title, *body, '</svg>', ''])


def favicon():
    """Draw the puffin badge on a transparent square."""
    return svg(244, 244, 32, 32, 'DevHarbour puffin', badge(0, 0))


def logo():
    """Draw the wide logo with the puffin badge beside the terminal lettering."""
    pad = 4
    letters_left = pad + 32 + 4
    width = letters_left + len(banner.WORDMARK[0]) + pad
    height = 32 + 2 * pad
    tile = '\t<rect width="%d" height="%d" rx="3" fill="%s" />' % (width, height, TILE)
    body = [tile, *badge(pad, pad), *wordmark_paths(letters_left, (height - 12) // 2)]
    return svg(width * 8, height * 8, width, height, 'DevHarbour', body)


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
