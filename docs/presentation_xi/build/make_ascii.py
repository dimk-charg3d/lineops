# ASCII-графика для колоды LineOps XI: логотип в высоком разрешении, самолёт, глобус, карта перрона, графики.
# Только символы ASCII: в шрифте колоды (Martian Mono) нет блочных знаков, и они подменяются чужим шрифтом.
import html, math, os, re
import numpy as np
from PIL import Image, ImageDraw
from plane import POLY

HERE = os.path.dirname(os.path.abspath(__file__))
RAMP = " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$"
CELL = 0.6  # ширина знака / высота строки в шрифте колоды

def esc(c): return html.escape(c)

def to_html(rows, colors=None):
    """rows — список строк; colors — список списков классов (по знаку) либо None"""
    out = []
    for r, line in enumerate(rows):
        if colors is None:
            out.append(esc(line)); continue
        cur, buf, s = None, '', ''
        for c, k in zip(line, colors[r]):
            if c == ' ': k = cur
            if k != cur:
                if buf: s += f'<i class="{cur}">{esc(buf)}</i>' if cur else esc(buf)
                cur, buf = k, ''
            buf += c
        if buf: s += f'<i class="{cur}">{esc(buf)}</i>' if cur else esc(buf)
        out.append(s)
    return '\n'.join(out)

def ramp_char(v, gamma=0.85):
    v = min(1, max(0, v)) ** gamma
    return RAMP[min(len(RAMP) - 1, int(v * len(RAMP)))]

LOGO_RAMP = " .:+#@"

def ascii_logo(cols=440):
    """Настоящий логотип LineOps (lockup) в ASCII: знак и «Ops» акцентные, «Line» белое"""
    src = Image.open(os.path.join(HERE, 'assets/lockup.png')).convert('RGBA')
    im = Image.new('RGB', src.size, (0, 0, 0)); im.paste(src, mask=src.split()[3])
    W, H = im.size
    rows = round(cols * H / W * CELL)
    # запас по разрешению, затем усреднение в ячейки
    big = im.resize((cols * 6, rows * 6), Image.LANCZOS)
    a = np.asarray(big, float)
    ink = np.clip(a.max(axis=2) / 255, 0, 1)
    cell = ink.reshape(rows, 6, cols, 6).mean(axis=(1, 3))
    col = a.reshape(rows, 6, cols, 6, 3)
    blue = (col[..., 2] - col[..., 0]).mean(axis=(1, 3))   # синие пиксели: B заметно выше R
    lines, cls = [], []
    for r in range(rows):
        lines.append(''.join((LOGO_RAMP[min(5, int(cell[r, q] ** .8 * 6))] if cell[r, q] > .08 else ' ') for q in range(cols)))
        cls.append(['ca' if blue[r, q] > 60 else 'cw' for q in range(cols)])
    return to_html(lines, cls), cols, rows

def plane_mask(W, H, size, angle, cx, cy, ss=4):
    """size — высота самолёта в строках; ячейка шире на CELL, поэтому x делим на CELL"""
    im = Image.new('L', (W * ss, H * ss), 0); d = ImageDraw.Draw(im)
    a = math.radians(angle); ca, sa = math.cos(a), math.sin(a)
    pts = []
    for x, y in POLY:
        u, v = (x - 50) / 100 * size, (y - 50) / 100 * size
        pts.append(((cx * W + (u * ca - v * sa) / CELL) * ss, (cy * H + u * sa + v * ca) * ss))
    d.polygon(pts, fill=255)
    return np.asarray(im, float).reshape(H, ss, W, ss).mean(axis=(1, 3)) / 255

def ascii_plane(cols=110, rows=56, angle=25, size=None, cx=.5, cy=.5):
    """Самолёт из знаков: подсветка слева-сверху, ровный контур"""
    m = plane_mask(cols, rows, size or rows * .92, angle, cx, cy)
    yy, xx = np.mgrid[0:rows, 0:cols]
    light = np.clip(1.12 - np.hypot((xx / cols - cx) * .8 + .1, yy / rows - cy + .15) * .9, .55, 1)
    v = m * light
    return '\n'.join(''.join(ramp_char(v[r, q], .8) if v[r, q] > .06 else ' ' for q in range(cols)) for r in range(rows))

def ascii_approach(cols=330, rows=36):
    """Полоса обложки: две ВПП пунктиром и самолёт на заходе"""
    g = [[' '] * cols for _ in range(rows)]
    for k, (y0, y1) in enumerate(((rows - 7, rows - 17), (rows - 1, rows - 11))):
        for q in range(0, cols):
            y = round(y0 + (y1 - y0) * q / cols)
            for dy in (-1, 1):
                if 0 <= y + dy < rows: g[y + dy][q] = '-' if q % 2 == 0 else '.'
            if q % 14 < 7 and 0 <= y < rows: g[y][q] = '='
    pm = ascii_plane(cols, rows, 96, size=rows * .9, cx=.8, cy=.36).split('\n')
    out = []
    for r in range(rows):
        out.append(''.join(pm[r][q] if pm[r][q] != ' ' else g[r][q] for q in range(cols)))
    return '\n'.join(out)

def ascii_globe(cols=120, rows=62, seed=7):
    """Глобус с материками из шума, сеткой и терминатором"""
    rng = np.random.default_rng(seed)
    ph = rng.uniform(0, 6.28, (8, 3))
    out = []
    R = rows / 2 - 1
    for r in range(rows):
        s = ''
        for q in range(cols):
            x = (q - cols / 2) / (R / CELL * 1.0); y = (r - rows / 2 + .5) / R
            d2 = x * x + y * y
            if d2 > 1: s += ' '; continue
            z = math.sqrt(1 - d2)
            lat = math.asin(y); lon = math.atan2(x, z) + .5
            land = sum(math.sin(3 * (i + 1) * lon + ph[i, 0]) * math.cos(2 * (i + 1) * lat + ph[i, 1]) / (i + 1) for i in range(5))
            light = max(0, (-x * .5 - y * .4 + z * .78)) ** .8
            grid = (abs((lat * 180 / math.pi + 90) % 15 - 7.5) > 7.1) or (abs((lon * 180 / math.pi) % 15 - 7.5) > 7.1)
            if land > .35: ch = ramp_char(.35 + .55 * light, .9)
            elif grid: ch = '.' if light > .2 else ' '
            else: ch = ramp_char(.05 + .12 * light, 1.0) if light > .25 else ' '
            if d2 > .965: ch = '@' if light > .15 else '#'
            s += ch
        out.append(s)
    return '\n'.join(out)

# ---------- карта перрона из графа прототипа ----------
SRC = open(os.path.join(HERE, '../../../src/constants/index.ts'), encoding='utf8').read()
NODES = {m[0]: (int(m[1]), int(m[2]), m[3]) for m in re.findall(r"\{ id: '(\w+)', (?:label|name): '[^']*', (?:code: '[^']*', )?x: (\d+), y: (\d+), type: '(\w+)'", SRC)}
LABEL = dict(re.findall(r"\{ id: '(STAND_\w+)', label: '([^']*)'", SRC))
CODE = {'PTO_1': 'ПТО-1', 'PTO_2': 'ПТО-2', 'PARKING_1': 'АП-1', 'PARKING_2': 'АП-2', 'AK_4': 'АК-4', 'AK_1': 'АК-1'}
EDGES = [(a, b, t, int(d)) for a, b, t, d in re.findall(r"from: '(\w+)', to: '(\w+)', type: '(\w+)', distance: (\d+)", SRC)]

def line_pts(x0, y0, x1, y1):
    n = max(abs(x1 - x0), abs(y1 - y0), 1)
    return [(round(x0 + (x1 - x0) * i / n), round(y0 + (y1 - y0) * i / n)) for i in range(n + 1)]

def ascii_map(cols=150, rows=64, route=None, tunnel_mark='#'):
    """Карта SVO знаками: дороги ., тоннель #, стоянки [B10], базы (ПТО-1); route — список узлов (подсвечивается @)"""
    x0, x1, y0, y1 = 6, 98, 0, 94
    gx = lambda x: round(4 + (x - x0) / (x1 - x0) * (cols - 10))
    gy = lambda y: round(1 + (y - y0) / (y1 - y0) * (rows - 4))
    g = [[' '] * cols for _ in range(rows)]
    cl = [[None] * cols for _ in range(rows)]
    def put(x, y, ch, k=None):
        if 0 <= y < rows and 0 <= x < cols: g[y][x] = ch; cl[y][x] = k
    def dirch(x0, y0, x1, y1):
        dx, dy = (x1 - x0) * CELL, (y1 - y0)   # физические размеры: ячейка уже, чем высока
        if dx == 0 and dy == 0: return '+'
        ang = abs(math.degrees(math.atan2(dy, dx)))
        if ang < 22 or ang > 158: return '-'
        if 68 < ang < 112: return '|'
        return '\\' if (dx > 0) == (dy > 0) else '/'
    for a, b, t, d in EDGES:
        (ax, ay, _), (bx, by, _) = NODES[a], NODES[b]
        p0, p1 = (gx(ax), gy(ay)), (gx(bx), gy(by))
        ch = tunnel_mark if t == 'TUNNEL' else dirch(*p0, *p1)
        for (px, py) in line_pts(*p0, *p1):
            put(px, py, ch, 'cw')
        put(*p0, '+', 'cw'); put(*p1, '+', 'cw')
    for path, ch, k in (route or []):
        for a, b in zip(path, path[1:]):
            (ax, ay, _), (bx, by, _) = NODES[a], NODES[b]
            for (px, py) in line_pts(gx(ax), gy(ay), gx(bx), gy(by)): put(px, py, ch, k)
    for k, (x, y, t) in NODES.items():
        if t == 'STAND': lab = f'[{LABEL[k]}]'
        elif k in CODE: lab = f'({CODE[k]})'
        else: continue
        cx = gx(x) - len(lab) // 2
        for i, ch in enumerate(lab): put(cx + i, gy(y), ch, 'ca' if t != 'STAND' else 'cw')
    return to_html([''.join(r) for r in g], [[c or 'cm' for c in r] for r in cl]), cols, rows

def ascii_bars(rows_, width=46, vmax=None):
    """Горизонтальные столбики из # и =: rows_ — [(подпись, значение, акцент)]"""
    vmax = vmax or max(v for _, v, _ in rows_)
    out = []
    for lab, v, acc in rows_:
        n = round(width * v / vmax)
        bar = ('#' * n) if acc else ('=' * n)
        out.append(f'{lab:<12}|{bar:<{width}}| {str(v).replace(".", ",")}')
    return out

if __name__ == '__main__':
    h, c, r = ascii_logo(); print('logo', c, r, len(h))
    print(ascii_approach()[:100]); m, c, r = ascii_map(); print('map', len(m))
