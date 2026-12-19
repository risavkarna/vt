"""Cover and body charts for the risav.dev/vt post: python3 charts.py img. Pure SVG, rendered with rsvg-convert."""
import math
import subprocess
import sys
from pathlib import Path

OUT = Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)

THEMES = {
    'dark': dict(surface='#191919', panel='#202020', text='#efefef', text2='#9c9c9c', grid='#2e2e2e',
                 axis='#555555', target='#338ced', canon='#e76624', bridge='#00a888'),
    'light': dict(surface='#ffffff', panel='#ffffff', text='#191919', text2='#666666', grid='#ececec',
                  axis='#bdbdbd', target='#257de0', canon='#f47230', bridge='#00b894'),
}
FONT = "Noto Sans, sans-serif"
VOTERS = [3, 6, 12]

# Data: canonical vt CLI from the inspirions team's 16 December before and after reports (one Mac,
# loopback relay, one daemon per party, n = 1 per cell); risav.dev vt CLI default from the same runs.
SUMMED = dict(before=[240, 412, 865], after=[126, 223, 444], target=[17.4, 24.8, 50.1])
POOL = dict(before=[26, 53, 109.9], after=[5.9, 6.7, 10.8], target=[2.3, 2.6, 3.9])
CEREMONY = dict(before=[30.4, 31.8, 35.2], after=[22.4, 22.9, 26.7], target=[0.9, 1.1, 1.4])
MEDIAN = dict(before=[2.02, 2.14, 2.24], after=[0.31, 0.30, 0.36], target=[0.015, 0.017, 0.015])
SEND = dict(before=[4.27, 6.01, 7.10], after=[4.90, 5.27, 5.92], target=[2.09, 2.12, 2.65])
# risav.dev vt CLI in-process scaling, this laptop, 17 December: before and after the join fix.
SCALE_N = [3, 16, 32, 64, 128, 256]
# Both risav.dev vt CLI stacks, same script and laptop, 17 December, after the fix.
STACK = dict(default=[0.35, 0.68, 1.20, 2.35, 5.02, 12.40], bridge_before=[0.81, 1.75, 3.75, 9.56, 29.44, 104.50],
             bridge=[0.46, 0.80, 1.46, 2.95, 7.07, 21.21])
SCALE = dict(before=[0.85, 2.89, 7.25, 22.75, 90.21, 420.20], after=[0.35, 0.68, 1.21, 2.34, 4.98, 12.28])


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def fmt(v):
    if v >= 100:
        return f'{v:,.0f}'
    if v >= 10:
        return f'{v:.1f}'.rstrip('0').rstrip('.')
    if v >= 1:
        return f'{v:.2f}'.rstrip('0').rstrip('.')
    return f'{v:.3f}'.rstrip('0').rstrip('.') if v < 0.1 else f'{v:.2f}'.rstrip('0').rstrip('.')


def nice_max(v):
    e = 10 ** math.floor(math.log10(v))
    for m in (1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10):
        if m * e >= v:
            return m * e
    return 10 * e


def lin_ticks(top):
    step = top / 4
    return [step * i for i in range(5)]


def nice_scale(v, most=5):
    """A top and round ticks (steps of 1, 2 or 5 times a power of ten) covering v."""
    e = 10 ** math.floor(math.log10(v / most))
    for m in (1, 2, 5, 10, 20):
        step = m * e
        if math.ceil(v / step) <= most:
            n = math.ceil(v / step)
            return n * step, [round(step * i, 10) for i in range(n + 1)]
    return v, [0, v]


def text(x, y, s, t, size=13, color=None, anchor='start', weight=400):
    return (f'<text x="{x:.1f}" y="{y:.1f}" font-family="{FONT}" font-size="{size}" font-weight="{weight}" '
            f'fill="{color or t["text"]}" text-anchor="{anchor}">{esc(s)}</text>')


def line_panel(t, x0, y0, w, h, title, unit, xs, series, log=False, xlabel='voters', label_size=12,
               title_size=15):
    """series: list of (values, color, dashed, hollow). Returns svg string."""
    out = []
    out.append(text(x0, y0 + 16, title, t, size=title_size, weight=600))
    out.append(text(x0, y0 + 36, unit, t, size=label_size, color=t['text2']))
    left, right, top, bottom = x0 + 44, x0 + w - 52, y0 + 56, y0 + h - 30
    allv = [v for s in series for v in s[0]]
    if log:
        lo = 10 ** math.floor(math.log10(min(allv)))
        hi = 10 ** math.ceil(math.log10(max(allv)))
        ymap = lambda v: bottom - (math.log10(v) - math.log10(lo)) / (math.log10(hi) - math.log10(lo)) * (bottom - top)
        ticks = [10 ** k for k in range(int(math.log10(lo)), int(math.log10(hi)) + 1)]
    else:
        hi = nice_max(max(allv))
        ymap = lambda v: bottom - v / hi * (bottom - top)
        ticks = lin_ticks(hi)
    if log and len(xs) > 3:
        xmap = lambda x: left + (math.log2(x) - math.log2(xs[0])) / (math.log2(xs[-1]) - math.log2(xs[0])) * (right - left)
    else:
        xmap = lambda x: left + xs.index(x) / (len(xs) - 1) * (right - left)
    for tv in ticks:
        y = ymap(tv)
        out.append(f'<line x1="{left}" x2="{right}" y1="{y:.1f}" y2="{y:.1f}" stroke="{t["grid"]}" stroke-width="1"/>')
        out.append(text(left - 8, y + 4, fmt(tv) if tv else '0', t, size=label_size - 1, color=t['text2'], anchor='end'))
    for x in xs:
        out.append(text(xmap(x), bottom + 18, str(x), t, size=label_size - 1, color=t['text2'], anchor='middle'))
    ends = []
    for vals, color, dashed, hollow in series:
        pts = ' '.join(f'{xmap(x):.1f},{ymap(v):.1f}' for x, v in zip(xs, vals))
        dash = ' stroke-dasharray="6 5"' if dashed else ''
        out.append(f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="2.5" '
                   f'stroke-linejoin="round" stroke-linecap="round"{dash}/>')
        for x, v in zip(xs, vals):
            fill = t['panel'] if hollow else color
            out.append(f'<circle cx="{xmap(x):.1f}" cy="{ymap(v):.1f}" r="4.5" fill="{fill}" stroke="{color}" '
                       f'stroke-width="2"/>')
        ends.append([ymap(vals[-1]), fmt(vals[-1])])
    # End labels, nudged apart so they never collide.
    ends.sort()
    for i in range(1, len(ends)):
        if ends[i][0] - ends[i - 1][0] < label_size + 3:
            ends[i][0] = ends[i - 1][0] + label_size + 3
    for y, s in ends:
        out.append(text(right + 10, y + 4, s, t, size=label_size, anchor='start'))
    return '\n'.join(out)


def bar_panel(t, x0, y0, w, h, title, unit, rows, ref=None, label_size=12, title_size=15, name_w=170):
    """rows: list of (name, value, color). Horizontal bars, value labels at the ends."""
    out = [text(x0, y0 + 16, title, t, size=title_size, weight=600),
           text(x0, y0 + 36, unit, t, size=label_size, color=t['text2'])]
    left, right, top = x0 + name_w, x0 + w - 60, y0 + 58
    hi = nice_max(max(v for _, v, _ in rows))
    bh, gap = min(26, (h - 70) / len(rows) - 10), 10
    xmap = lambda v: left + v / hi * (right - left)
    for i, (name, v, color) in enumerate(rows):
        y = top + i * (bh + gap)
        out.append(text(left - 10, y + bh / 2 + 4, name, t, size=label_size, anchor='end'))
        wpx = max(xmap(v) - left, 4)
        out.append(f'<path d="M{left},{y:.1f} h{wpx - 4:.1f} a4,4 0 0 1 4,4 v{bh - 8:.1f} a4,4 0 0 1 -4,4 '
                   f'h{-(wpx - 4):.1f} z" fill="{color}"/>')
        out.append(text(left + wpx + 8, y + bh / 2 + 4, fmt(v), t, size=label_size))
    if ref is not None:
        x = xmap(ref)
        y1, y2 = top - 6, top + len(rows) * (bh + gap) - gap + 6
        out.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{y1}" y2="{y2:.1f}" stroke="{t["text2"]}" '
                   f'stroke-width="1.5" stroke-dasharray="3 4"/>')
    out.append(f'<line x1="{left}" x2="{left}" y1="{top - 6}" y2="{top + len(rows) * (bh + gap) - gap + 6:.1f}" '
               f'stroke="{t["axis"]}" stroke-width="1"/>')
    return '\n'.join(out)


def vbar_panel(t, x0, y0, w, h, title, unit, groups, bars, ref_index=None, label_groups=None, label_size=12,
               title_size=15, ref_value=None):
    """Grouped vertical bars on a linear scale from zero.

    groups: group labels; bars: list of (values per group, color, hollow). A short dashed line at the
    bar `ref_index` height spans each group. label_groups: indexes of groups whose bars get values.
    """
    out = [text(x0, y0 + 16, title, t, size=title_size, weight=600),
           text(x0, y0 + 36, unit, t, size=label_size, color=t['text2'])]
    left, right, top, bottom = x0 + 44, x0 + w - 8, y0 + 64, y0 + h - 28
    hi, ticks = nice_scale(max(v for vals, _, _ in bars for v in vals))
    ymap = lambda v: bottom - v / hi * (bottom - top)
    for tv in ticks:
        y = ymap(tv)
        out.append(f'<line x1="{left}" x2="{right}" y1="{y:.1f}" y2="{y:.1f}" stroke="{t["grid"]}" stroke-width="1"/>')
        out.append(text(left - 8, y + 4, f'{tv:,.10g}' if tv else '0', t, size=label_size - 1, color=t['text2'],
                        anchor='end'))
    n = len(groups)
    slot = (right - left) / n
    gap = 3
    bw = min(34, (slot * 0.72 - gap * (len(bars) - 1)) / len(bars))
    gw = bw * len(bars) + gap * (len(bars) - 1)
    labels = set(range(n)) if label_groups is None else set(label_groups)
    for g, name in enumerate(groups):
        gx = left + slot * g + (slot - gw) / 2
        out.append(text(left + slot * g + slot / 2, bottom + 18, name, t, size=label_size - 1, color=t['text2'],
                        anchor='middle'))
        for i, (vals, color, hollow) in enumerate(bars):
            v = vals[g]
            x = gx + i * (bw + gap)
            hpx = max(bottom - ymap(v), 3)
            y = bottom - hpx
            r = min(4, hpx / 2, bw / 2)
            d = (f'M{x:.1f},{bottom:.1f} V{y + r:.1f} a{r:.1f},{r:.1f} 0 0 1 {r:.1f},{-r:.1f} '
                 f'H{x + bw - r:.1f} a{r:.1f},{r:.1f} 0 0 1 {r:.1f},{r:.1f} V{bottom:.1f} Z')
            col = color[g] if isinstance(color, list) else color
            if hollow:
                out.append(f'<path d="{d}" fill="{t["panel"]}" stroke="{col}" stroke-width="2"/>')
            else:
                out.append(f'<path d="{d}" fill="{col}"/>')
            if g in labels:
                out.append(text(x + bw / 2, y - 6, fmt(v), t, size=label_size - 1, anchor='middle'))
        if ref_index is not None:
            yr = ymap(bars[ref_index][0][g])
            out.append(f'<line x1="{gx - 6:.1f}" x2="{gx + gw + 6:.1f}" y1="{yr:.1f}" y2="{yr:.1f}" '
                       f'stroke="{t["target"]}" stroke-width="1.5" stroke-dasharray="4 3"/>')
    if ref_value is not None:
        yr = ymap(ref_value)
        out.append(f'<line x1="{left}" x2="{right}" y1="{yr:.1f}" y2="{yr:.1f}" stroke="{t["target"]}" '
                   f'stroke-width="1.5" stroke-dasharray="4 3"/>')
    out.append(f'<line x1="{left}" x2="{right}" y1="{bottom}" y2="{bottom}" stroke="{t["axis"]}" stroke-width="1"/>')
    return '\n'.join(out)


def canon_series(t, d):
    return [(d['before'], t['canon'], True, True), (d['after'], t['canon'], False, False),
            (d['target'], t['target'], False, False)]


def legend(t, x, y, items, size=13):
    out, cx = [], x
    for label, color, dashed, hollow in items:
        dash = ' stroke-dasharray="6 5"' if dashed else ''
        out.append(f'<line x1="{cx}" x2="{cx + 28}" y1="{y}" y2="{y}" stroke="{color}" stroke-width="2.5"{dash}/>')
        out.append(f'<circle cx="{cx + 14}" cy="{y}" r="4.5" fill="{t["surface"] if hollow else color}" '
                   f'stroke="{color}" stroke-width="2"/>')
        out.append(text(cx + 36, y + 4.5, label, t, size=size))
        cx += 36 + len(label) * size * 0.53 + 28
    return '\n'.join(out)


def svg(w, h, t, body):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">'
            f'<rect width="{w}" height="{h}" fill="{t["surface"]}"/>{body}</svg>')


def render(name, w, h, t, body, scale=1):
    p = OUT / f'{name}.svg'
    p.write_text(svg(w, h, t, body), encoding='utf-8')
    subprocess.run(['rsvg-convert', '-z', str(scale), '-o', str(OUT / f'{name}.png'), str(p)], check=True)
    p.unlink()


def cover():
    t = THEMES['dark']
    W, H = 1600, 840
    b = []
    b.append(text(64, 70, 'The line to reach', t, size=40, weight=700))
    b.append(text(64, 104, 'The canonical vt CLI before and after its changes, and the Sereus bridge stack, '
                  'against risav.dev vt CLI (default). Lower is faster.', t, size=19, color=t['text2']))
    leg = [('canonical vt CLI, before', t['canon'], True, True), ('canonical vt CLI, after', t['canon'], False, False),
           ('risav.dev vt CLI, default', t['target'], False, False),
           ('Sereus bridge, before / after', t['bridge'], False, False)]
    b.append(legend(t, 64, 142, leg, size=16))
    pw, ph, gx, gy, x0, y0 = 470, 290, 47, 26, 64, 184
    panels = [
        ('Summed call time', 'seconds per election, at 3, 6 and 12 voters', SUMMED, False),
        ('Pool phase', 'seconds, first cast to last send, by voters', POOL, False),
        ('Mean voter ceremony', 'seconds, join to decision read, by voters', CEREMONY, False),
        ('Median call', 'seconds, log scale, by voters', MEDIAN, True),
        ('Pool send inside the daemon', 'seconds, median, by voters', SEND, False),
    ]
    for i, (title, unit, d, log) in enumerate(panels):
        r, c = divmod(i, 3)
        x, y = x0 + c * (pw + gx), y0 + r * (ph + gy)
        b.append(f'<rect x="{x - 16}" y="{y - 12}" width="{pw + 16}" height="{ph + 10}" rx="10" fill="{t["panel"]}"/>')
        b.append(line_panel(t, x, y, pw - 10, ph - 10, title, unit, VOTERS, canon_series(t, d), log=log,
                            label_size=14, title_size=19))
    x, y = x0 + 2 * (pw + gx), y0 + (ph + gy)
    b.append(f'<rect x="{x - 16}" y="{y - 12}" width="{pw + 16}" height="{ph + 10}" rx="10" fill="{t["panel"]}"/>')
    b.append(line_panel(t, x, y, pw - 10, ph - 10, 'Stacks: whole election in process',
                        'seconds by voters (3 to 256), log scales', SCALE_N,
                        [(STACK['bridge_before'], t['bridge'], True, True), (STACK['bridge'], t['bridge'], False, False),
                         (STACK['default'], t['target'], False, False)],
                        log=True, label_size=14, title_size=19))
    b.append(text(W - 64, H - 16, 'Voter panels: one Mac, loopback relay, one daemon per party, one run per cell, '
                  '16 December 2026; risav.dev vt CLI admitted 5 of 6 and 9 of 12 voters there. '
                  'Stacks: one laptop, 17 December.', t, size=13, color=t['text2'], anchor='end'))
    render('vt-cover', W, H, t, '\n'.join(b))


def body():
    t = THEMES['light']
    leg = [('canonical vt CLI, before', t['canon'], True, True), ('canonical vt CLI, after', t['canon'], False, False),
           ('risav.dev vt CLI, default', t['target'], False, False)]
    pairs = [
        ('vt-work-time', [('Summed call time', 'seconds per election, at 3, 6 and 12 voters', SUMMED, False),
                          ('Pool phase', 'seconds, first cast to last send, by voters', POOL, False)]),
        ('vt-ceremony-send', [('Mean voter ceremony', 'seconds, join to decision read, by voters', CEREMONY, False),
                              ('Pool send inside the daemon', 'seconds, median, by voters', SEND, False)]),
    ]
    for name, ps in pairs:
        W, H = 1200, 470
        b = [legend(t, 40, 34, leg, size=14)]
        for i, (title, unit, d, log) in enumerate(ps):
            b.append(line_panel(t, 40 + i * 580, 66, 540, 380, title, unit, VOTERS, canon_series(t, d), log=log,
                                label_size=13, title_size=17))
        b.append(text(W - 40, H - 10, 'One Mac, loopback relay, one daemon per party, n = 1 per cell, 16 December 2026. risav.dev vt CLI admitted 5 of 6 and 9 of 12 voters.',
                      t, size=12, color=t['text2'], anchor='end'))
        render(name, W, H, t, '\n'.join(b), scale=1.5)

    W, H = 1200, 470
    b = [legend(t, 40, 34, [('before the fix', t['target'], True, True), ('after the fix', t['target'], False, False)], size=14)]
    b.append(line_panel(t, 40, 66, 1100, 380, 'risav.dev vt CLI, whole election in one process',
                        'seconds against voters (3 to 256), both on log scales', SCALE_N,
                        [(SCALE['before'], t['target'], True, True), (SCALE['after'], t['target'], False, False)],
                        log=True, label_size=13, title_size=17))
    b.append(text(W - 40, H - 10, 'One laptop, Node 24, in-memory storage, in-process hub, 17 December 2026.',
                  t, size=12, color=t['text2'], anchor='end'))
    render('vt-scaling', W, H, t, '\n'.join(b), scale=1.5)

    W, H = 1200, 470
    b = [legend(t, 40, 34, [('default stack', t['target'], False, False),
                            ('Sereus bridge, before its append fix', t['bridge'], True, True),
                            ('Sereus bridge, after', t['bridge'], False, False)], size=14)]
    b.append(line_panel(t, 40, 66, 1100, 380, 'risav.dev vt CLI stacks, whole election in one process',
                        'seconds against voters (3 to 256), both on log scales', SCALE_N,
                        [(STACK['bridge_before'], t['bridge'], True, True), (STACK['bridge'], t['bridge'], False, False),
                         (STACK['default'], t['target'], False, False)],
                        log=True, label_size=13, title_size=17))
    b.append(text(W - 40, H - 10, 'One laptop, Node 24, in-process hub, one run per size, 17 December 2026.',
                  t, size=12, color=t['text2'], anchor='end'))
    render('vt-stacks', W, H, t, '\n'.join(b), scale=1.5)


# Wait per voter over the network, 1 to 1,000,000 voters (18 December). One officer, voters join one at a
# time, each a daemon with its own SQLite store over the TCP relay; ms a voter averaged over each window.
JOIN_BEFORE = ([1, 2, 4, 8, 16, 32, 64, 128, 256, 470],
               [0.456, 0.451, 0.452, 0.457, 0.469, 0.494, 0.567, 0.753, 1.381, 4.0])
JOIN_AFTER = ([1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 1536, 2048, 2560, 3072, 3584, 4096],
              [0.465, 0.426, 0.422, 0.432, 0.425, 0.424, 0.428, 0.617, 0.426, 0.463, 0.466, 0.444, 0.443,
               0.446, 0.454, 0.469, 0.472])
# Four officers, voters back online four at a time per officer: median from coming online to sent.
VOTE_AFTER = ([128, 1024], [2.0, 2.1])
# Extrapolations: the original join fitted as 0.45 s + c N^2 through its 470-voter point; the join after the
# fixes as a least-squares line over every window; the vote held flat, since what a returning voter receives
# does not grow with the electorate.
JOIN_BEFORE_FIT = lambda n: 0.45 + 1.607e-5 * n * n
JOIN_AFTER_FIT = lambda n: 0.4511 + 2.829e-6 * n
VOTE_AFTER_FIT = lambda n: 2.05
UNITS = [(1, '1 s'), (60, '1 min'), (3600, '1 hour'), (86400, '1 day'), (31557600, '1 year')]


def human(v):
    for limit, div, unit in ((60, 1, 's'), (3600, 60, 'min'), (86400, 3600, 'hours'), (31557600, 86400, 'days')):
        if v < limit:
            q = v / div
            return f'{q:.1f} {unit}' if q < 10 else f'{q:,.0f} {unit}'
    return f'{v / 31557600:.1f} years'


def wait_panel(t, x0, y0, w, h, title, unit, lines, note=None):
    """lines: (measured xs, measured ys, fit, color, name). Log x from 1 to 10^6, log y from 0.1 s to 10^8 s."""
    out = [text(x0, y0 + 16, title, t, size=17, weight=600), text(x0, y0 + 38, unit, t, size=13, color=t['text2'])]
    left, right, top, bottom = x0 + 64, x0 + w - 110, y0 + 60, y0 + h - 34
    xmap = lambda n: left + math.log10(n) / 6 * (right - left)
    ymap = lambda v: bottom - (math.log10(v) + 1) / 9 * (bottom - top)
    for v, label in UNITS:
        y = ymap(v)
        out.append(f'<line x1="{left}" x2="{right}" y1="{y:.1f}" y2="{y:.1f}" stroke="{t["grid"]}" stroke-width="1"/>')
        out.append(text(left - 8, y + 4, label, t, size=12, color=t['text2'], anchor='end'))
    for k in range(7):
        out.append(text(xmap(10 ** k), bottom + 20, f'{10 ** k:,}', t, size=12, color=t['text2'], anchor='middle'))
    ends = []
    for xs, ys, fit, color, name in lines:
        if fit is not None:
            grid = [xs[-1] * (1e6 / xs[-1]) ** (i / 60) for i in range(61)]
            pts = ' '.join(f'{xmap(n):.1f},{ymap(fit(n)):.1f}' for n in grid)
            out.append(f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="2.5" '
                       f'stroke-dasharray="6 5" stroke-linecap="round"/>')
            ends.append([ymap(fit(1e6)), f'{name}: {human(fit(1e6))}', color])
        pts = ' '.join(f'{xmap(n):.1f},{ymap(v):.1f}' for n, v in zip(xs, ys))
        out.append(f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="2.5" '
                   f'stroke-linejoin="round" stroke-linecap="round"/>')
        for n, v in zip(xs, ys):
            out.append(f'<circle cx="{xmap(n):.1f}" cy="{ymap(v):.1f}" r="4.5" fill="{color}" '
                       f'stroke="{t["surface"]}" stroke-width="2"/>')
    ends.sort()
    for i in range(1, len(ends)):
        if ends[i][0] - ends[i - 1][0] < 17:
            ends[i][0] = ends[i - 1][0] + 17
    for y, s, color in ends:
        out.append(text(right + 8, y + 4, s.split(': ')[1], t, size=13, weight=600))
    if note:
        out.append(text((left + right) / 2, (top + bottom) / 2 - 40, note, t, size=13, color=t['text2'],
                        anchor='middle'))
    return '\n'.join(out)


def waits():
    t = THEMES['light']
    W, H = 1240, 520
    before, after = t['canon'], t['target']
    b = [legend(t, 40, 24, [('Before the fixes', before, False, False), ('After', after, False, False),
                            ('Extrapolated', t['text2'], True, True)], size=13)]
    b.append(wait_panel(t, 40, 52, 600, 430, 'Joining', 'wait for one join, by voters already in',
                        [(*JOIN_BEFORE, JOIN_BEFORE_FIT, before, 'before'),
                         (*JOIN_AFTER, JOIN_AFTER_FIT, after, 'after')]))
    b.append(wait_panel(t, 640, 52, 600, 430, 'Voting', 'median wait to send a vote, by voters registered',
                        [(*VOTE_AFTER, VOTE_AFTER_FIT, after, 'after')],
                        note='Before the fixes, the wait to vote was not measured.'))
    b.append(text(W - 40, H - 8, 'One laptop, voter daemons over a TCP relay, 17 and 18 December 2026. '
                  'Both axes on log scales.', t, size=12, color=t['text2'], anchor='end'))
    render('vt-waits', W, H, t, '\n'.join(b), scale=1.5)


# The canonical vt CLI (inspirions perf/vt-lessons, its own `vt run election`, its own loopback relay, this
# laptop, 19 December): join from the join call to associated and eligible, vote from cast to the send's
# answer, medians over the election's voters. Extended as a straight line through the two sizes measured.
CANON_JOIN = ([3, 6], [26.6, 66.0])
CANON_VOTE = ([3, 6], [20.6, 23.8])
CANON_JOIN_FIT = lambda n: 26.6 + 13.13 * (n - 3)
CANON_VOTE_FIT = lambda n: 20.6 + 1.067 * (n - 3)


def canon():
    t = THEMES['light']
    W, H = 1240, 520
    before, after = t['canon'], t['target']
    b = [legend(t, 40, 24, [('Canonical vt CLI', before, False, False), ('risav.dev vt CLI', after, False, False),
                            ('Extrapolated', t['text2'], True, True)], size=13)]
    b.append(wait_panel(t, 40, 52, 600, 430, 'Joining', 'median wait for one join, by voters',
                        [(*CANON_JOIN, CANON_JOIN_FIT, before, 'canonical'),
                         (*JOIN_AFTER, JOIN_AFTER_FIT, after, 'risav.dev')]))
    b.append(wait_panel(t, 640, 52, 600, 430, 'Voting', 'median wait to send a vote, by voters',
                        [(*CANON_VOTE, CANON_VOTE_FIT, before, 'canonical'),
                         (*VOTE_AFTER, VOTE_AFTER_FIT, after, 'risav.dev')]))
    b.append(text(W - 40, H - 8, 'One laptop, local relays, 18 and 19 December 2026. Both axes on log scales.',
                  t, size=12, color=t['text2'], anchor='end'))
    render('vt-waits-canon', W, H, t, '\n'.join(b), scale=1.5)


# The vote wait at 4,096 and 8,192 voters (19 December, a quiet laptop): the median over each run's votes, read
# from its windows' medians. The 8,192 run was stopped after 5,121 votes, so its figure covers those votes.
VOTE_AFTER_8K = ([128, 1024, 4096, 8192], [2.0, 2.1, 2.3, 4.6])
VOTE_AFTER_8K_FIT = lambda n: 1.690 + 3.154e-4 * n


def waits8k():
    t = THEMES['light']
    W, H = 1240, 520
    before, after = t['canon'], t['target']
    b = [legend(t, 40, 24, [('Canonical vt CLI', before, False, False), ('risav.dev vt CLI', after, False, False),
                            ('Extrapolated', t['text2'], True, True)], size=13)]
    b.append(wait_panel(t, 40, 52, 600, 430, 'Joining', 'median wait for one join, by voters',
                        [(*CANON_JOIN, CANON_JOIN_FIT, before, 'canonical'),
                         (*JOIN_AFTER, JOIN_AFTER_FIT, after, 'risav.dev')]))
    b.append(wait_panel(t, 640, 52, 600, 430, 'Voting', 'median wait to send a vote, by voters',
                        [(*CANON_VOTE, CANON_VOTE_FIT, before, 'canonical'),
                         (*VOTE_AFTER_8K, VOTE_AFTER_8K_FIT, after, 'risav.dev')]))
    b.append(text(W - 40, H - 8, 'One laptop, local relays, 18 and 19 December 2026. Straight lines through the sizes '
                  'measured. Both axes on log scales.', t, size=12, color=t['text2'], anchor='end'))
    render('vt-waits-8192', W, H, t, '\n'.join(b), scale=1.5)


cover()
body()
waits()
canon()
waits8k()
print('\n'.join(sorted(p.name for p in OUT.iterdir())))
