#!/usr/bin/env python3
"""
Извлечение модели Шереметьево из официальной схемы расстановки и организации движения
(AutoCAD → PDF, утверждена распоряжением АО «МАШ» от 14.01.2025 № 4-02).

    python3 scripts/svo/extract_official.py <схема.pdf> [каталог-превью]

Пишет scripts/svo/official.json — снимок в том же виде, что и ответ Overpass (scripts/svo/uuee.osm.json),
его дальше собирает scripts/svo/build.ts. Вместо широты и долготы — метры в осях схемы:
lon — вдоль ВПП на восток по схеме, lat — поперёк, вниз (на юг).

Нужны pymupdf и shapely. Сам PDF в репозиторий не кладётся.

Что откуда (слои чертежа):
  «Маркировка МС ВС», подписи стоянок (мелкий оранжевый текст у стоп-метки), «Рулежки» — стоянки;
  «Перронная дорога» — служебные дороги: пунктирная ось проезжей части;
  «Асфальт» — покрытия; «Здания Крыши…» — контуры зданий; «Знаки на покрытии ИВПП» — торцы ВПП.
Масштаб: сетка чертежа 200 × 150 м = 64,45 × 48,34 единицы PDF, то есть 3,103 м на единицу по обеим осям.
"""
import json
import math
import re
import sys
from collections import defaultdict

import pymupdf
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import linemerge, polygonize, unary_union

K = 200 / 64.45
PDF = sys.argv[1]
PREVIEW = sys.argv[2] if len(sys.argv) > 2 else None
OUT = 'scripts/svo/official.json'


def M(p):
    """Единицы PDF (страница повёрнута на 270°) → метры схемы"""
    return (p.y * K, -p.x * K)


doc = pymupdf.open(PDF)
page = doc[1]
page.set_cropbox(page.mediabox)
drawings = page.get_drawings()


def layer(*names):
    return [d for d in drawings if d.get('layer') in names]


def strokes(d):
    """Участки пути: прямые и хорды кривых"""
    out = []
    for it in d['items']:
        if it[0] == 'l':
            out.append((M(it[1]), M(it[2])))
        elif it[0] == 'c':
            # длинная дуга (скругление рулёжки) идёт ломаной: её хорда срезала бы поворот
            p = [M(it[i]) for i in (1, 2, 3, 4)]
            n = max(1, min(12, int(math.dist(p[0], p[3]) / 6)))
            prev = p[0]
            for i in range(1, n + 1):
                t = i / n
                u = 1 - t
                q = tuple(u * u * u * p[0][k] + 3 * u * u * t * p[1][k] + 3 * u * t * t * p[2][k] + t * t * t * p[3][k] for k in (0, 1))
                out.append((prev, q))
                prev = q
    return out


def rings_of(d):
    """Контуры заливки: путь состоит из нескольких подконтуров, новый начинается там, где разрыв"""
    rings, pts = [], []

    def go(start, end):
        nonlocal pts
        if pts and math.dist(pts[-1], start) > 1e-3:
            rings.append(pts)
            pts = []
        if not pts:
            pts.append(start)
        pts.append(end)

    for it in d['items']:
        if it[0] == 'l':
            go(M(it[1]), M(it[2]))
        elif it[0] == 'c':
            go(M(it[1]), M(it[4]))
        elif it[0] == 're':
            r = it[1]
            rings.append([M(r.tl), M(r.tr), M(r.br), M(r.bl)])
        elif it[0] == 'qu':
            q = it[1]
            rings.append([M(q.ul), M(q.ur), M(q.lr), M(q.ll)])
    if pts:
        rings.append(pts)
    return rings


def fill_union(*names, color=None):
    polys = []
    src = layer(*names) if names else [d for d in drawings if d.get('fill') and '%02x%02x%02x' % tuple(int(v * 255) for v in d['fill']) == color]
    for d in src:
        if d['type'] == 's':
            continue
        for pts in rings_of(d):
            if len(pts) >= 3:
                pg = Polygon(pts)
                if not pg.is_valid:
                    pg = pg.buffer(0)
                if not pg.is_empty:
                    polys.append(pg)
    # штриховка заливки: зазоры в доли метра закрываются раздуванием и обратным сжатием
    return unary_union([p.buffer(0.6, join_style=2) for p in polys]).buffer(-0.6, join_style=2)


def polys_of(g):
    if g.is_empty:
        return []
    return list(g.geoms) if isinstance(g, MultiPolygon) else [g] if isinstance(g, Polygon) else [x for x in getattr(g, 'geoms', []) if isinstance(x, Polygon)]


# ── текст ───────────────────────────────────────────────────────────────────
texts = []
for b in page.get_text('rawdict')['blocks']:
    for l in b.get('lines', []):
        for s in l['spans']:
            t = ''.join(c['c'] for c in s['chars']).strip()
            if t:
                x0, y0, x1, y1 = s['bbox']
                p = M(pymupdf.Point((x0 + x1) / 2, (y0 + y1) / 2))
                texts.append({'t': t, 'x': p[0], 'y': p[1], 'size': s['size'], 'color': '%06x' % s['color']})

LAT = str.maketrans('АВСЕ', 'ABCE')


def norm_ref(t):
    return t.translate(LAT).upper()


# ── кадр: всё, что дальше 2,5 км от центра перронов, в модель не идёт ───────
stand_labels = [t for t in texts if t['color'] == 'ff7f00' and t['size'] < 2 and re.fullmatch(r'\d{1,3}[A-ZА-Я]?', t['t'])]
CX = (min(t['x'] for t in stand_labels) + max(t['x'] for t in stand_labels)) / 2
CY = (min(t['y'] for t in stand_labels) + max(t['y'] for t in stand_labels)) / 2
FRAME = box(CX - 2600, CY - 1800, CX + 2600, CY + 1800)


def in_frame(p):
    return FRAME.contains(Point(p))


# ── стоянки ─────────────────────────────────────────────────────────────────
marks = []  # стоп-метки: мелкие детали слоя «Рулежки»
lines = []  # линии заруливания: прямые слоёв «Рулежки» и «Перронная дорога»
for d in layer('Рулежки'):
    r = d['rect']
    if max(r.width, r.height) * K < 8:
        marks.append(M(pymupdf.Point((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2)))
yellow = []  # жёлтая линия заруливания: дуга подходит к метке короткими участками
for d in layer('Рулежки', 'Перронная дорога'):
    if d['type'] != 's':
        continue
    is_yellow = d['layer'] == 'Рулежки'
    for a, b in strokes(d):
        if not (in_frame(a) or in_frame(b)):
            continue
        if is_yellow and math.dist(a, b) >= 2:
            yellow.append((a, b))
        if math.dist(a, b) >= 5:
            lines.append((a, b))


def seg_dist(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    l2 = dx * dx + dy * dy
    t = max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) if l2 else 0
    q = (a[0] + t * dx, a[1] + t * dy)
    return math.dist(p, q), q


def collinear_walk(start, heading_from, segs_near):
    """Продолжает линию от start через стыкующиеся почти прямые участки"""
    pts = [start]
    cur, frm = start, heading_from
    for _ in range(12):
        ang = math.atan2(cur[1] - frm[1], cur[0] - frm[0])
        best = None
        for a, b in segs_near:
            for s, e in ((a, b), (b, a)):
                if math.dist(s, cur) < 4:
                    da = abs((math.atan2(e[1] - s[1], e[0] - s[0]) - ang + math.pi) % (2 * math.pi) - math.pi)
                    if da < math.radians(35) and (best is None or math.dist(s, e) > math.dist(*best)):
                        best = (s, e)
        if best is None:
            break
        pts.append(best[1])
        frm, cur = best
    return pts


stands = {}
missed = []
no_line = []
for lb in stand_labels:
    ref = norm_ref(lb['t'])
    c = (lb['x'], lb['y'])
    near = [m for m in marks if math.dist(m, c) < 24]
    if not near:
        missed.append(ref)
        continue
    # стоп-метка: самая близкая к подписи и всё, что лежит вплотную к ней
    m0 = min(near, key=lambda m: math.dist(m, c))
    grp = [m for m in near if math.dist(m, m0) < 7]
    stop = (sum(m[0] for m in grp) / len(grp), sum(m[1] for m in grp) / len(grp))
    # Линия заруливания кончается у метки. Длинная линия, проходящая мимо метки насквозь, — это рулёжка, её берём
    # только когда своей линии нет. Совсем нет линий — курс как у ближайшей соседней стоянки (досчитывается ниже).
    def near_stop(src, min_exact):
        exact, ending, through = [], [], []
        for a, b in src:
            d0, q = seg_dist(stop, a, b)
            if d0 < 2.5 and math.dist(a, b) >= min_exact:
                exact.append((a, b, q))
            if min(math.dist(a, stop), math.dist(b, stop)) < 14:
                ending.append((a, b, q))
            elif d0 < 5:
                through.append((a, b, q))
        return exact, ending, through

    # Метка симметрична относительно своей линии. Сначала жёлтая разметка, затем белая линия дорожного слоя:
    # там короткое (< 16 м) — планка самой метки, поперёк линии
    y_exact, y_end, _ = near_stop(yellow, 2)
    r_exact, r_end, r_through = near_stop(lines, 16)
    lead_pts = q = None
    for pool, exact in ((y_exact, True), (r_exact, True), (y_end, False), (r_end, False), (r_through, False)):
        if not pool:
            continue
        # без точной линии ближний конец важнее длины: своя линия упирается в метку, а край рулёжки лишь рядом
        a, b, q0 = max(pool, key=lambda s: math.dist(s[0], s[1])) if exact else min(pool, key=lambda s: min(math.dist(s[0], stop), math.dist(s[1], stop)) - 0.03 * math.dist(s[0], s[1]))
        # хвост — дальний от метки конец; нос стоит на метке
        tail = a if math.dist(a, stop) > math.dist(b, stop) else b
        pts = [stop, tail]
        for p in collinear_walk(tail, stop, yellow + lines)[1:]:
            if sum(math.dist(pts[i - 1], pts[i]) for i in range(1, len(pts))) > 220:
                break
            pts.append(p)
        # детали самой метки дают крошечную петлю: линия должна уходить от метки хотя бы на длину борта
        if max(math.dist(p, stop) for p in pts) >= 25:
            lead_pts, q = pts[::-1], q0
            break
    if lead_pts is None:
        no_line.append(ref)
        if ref not in stands or lb['size'] > stands[ref]['size']:
            stands[ref] = {'ref': ref, 'label': lb['t'], 'stop': stop, 'lead': None, 'size': lb['size']}
        continue
    if ref not in stands or lb['size'] > stands[ref]['size']:
        stands[ref] = {'ref': ref, 'label': lb['t'], 'stop': q, 'lead': lead_pts, 'size': lb['size']}
for s_ in stands.values():
    if s_['lead'] is None:
        o = min((x for x in stands.values() if x['lead']), key=lambda x: math.dist(x['stop'], s_['stop']))
        dx, dy = o['lead'][0][0] - o['lead'][-1][0], o['lead'][0][1] - o['lead'][-1][1]
        l0 = math.hypot(dx, dy) or 1
        s_['lead'] = [(s_['stop'][0] + dx / l0 * 70, s_['stop'][1] + dy / l0 * 70), s_['stop']]
print('стоянок на чертеже', len(stands), 'без метки:', sorted(set(missed)), 'курс от соседа:', sorted(set(no_line)))

# Варианты одного места. «145» и «146» — узкие борта, «145А» — широкий на их месте (MARS): занять можно что-то одно.
# На карту идут все простые номера схемы; буквенный — если не ложится на уже взятое (места только с буквой: 105А, 10W, 44С).
base_num = lambda r: int(re.match(r'\d+', r)[0])
chosen = {r for r in stands if re.fullmatch(r'\d+', r)}
for r in sorted((r for r in stands if r not in chosen), key=lambda r: (base_num(r), r)):
    if all(math.dist(stands[q]['stop'], stands[r]['stop']) >= 38 for q in chosen):
        chosen.add(r)
print('на карту', len(chosen), 'из', len(stands))

# ── дороги: пунктирная ось ──────────────────────────────────────────────────
rd = []
for d in layer('Перронная дорога'):
    if d['type'] == 's':
        rd += [s for s in strokes(d) if (in_frame(s[0]) or in_frame(s[1])) and math.dist(*s) > 0.05]
key = lambda p: (round(p[0] * 4), round(p[1] * 4))
touch = defaultdict(list)
for i, (a, b) in enumerate(rd):
    touch[key(a)].append(i)
    touch[key(b)].append(i)
# Связные штрихи: кромка на повороте — много коротких кусков встык, штрих оси — один-два куска
parent = list(range(len(rd)))


def find(i):
    while parent[i] != i:
        parent[i] = parent[parent[i]]
        i = parent[i]
    return i


for ids in touch.values():
    for j in ids[1:]:
        parent[find(j)] = find(ids[0])
groups = defaultdict(list)
for i in range(len(rd)):
    groups[find(i)].append(i)
dashes = []
for ids in groups.values():
    total = sum(math.dist(*rd[i]) for i in ids)
    if 1 < total < 9 and len(ids) <= 4:
        ends = defaultdict(int)
        for i in ids:
            ends[key(rd[i][0])] += 1
            ends[key(rd[i][1])] += 1
        if sum(1 for v in ends.values() if v == 1) != 2:
            continue  # развилка внутри штриха — значок «Т», а не ось
        free = [p for i in ids for p in rd[i] if ends[key(p)] == 1]
        a, b = free[0], free[1]
        dashes.append((a, b))
print('штрихов оси', len(dashes))

# Сшивка: штрих соединяется со всеми штрихами по ходу движения — так и повороты, и прямые попадают в одну сеть.
# Свободный конец (поворот подошёл к прямой под углом) садится на ближайший штрих без учёта направления.
GRID = 20
cells = defaultdict(list)
for i, (a, b) in enumerate(dashes):
    for k, p in enumerate((a, b)):
        cells[(int(p[0] // GRID), int(p[1] // GRID))].append((i, k, p))


def nearby(p):
    cx, cy = int(p[0] // GRID), int(p[1] // GRID)
    for ix in range(cx - 1, cx + 2):
        for iy in range(cy - 1, cy + 2):
            yield from cells[(ix, iy)]


vid = {}
vpos = []
def v(p):
    k = (round(p[0], 1), round(p[1], 1))
    if k not in vid:
        vid[k] = len(vpos)
        vpos.append(p)
    return vid[k]


adj = defaultdict(set)
def link(p, q):
    a, b = v(p), v(q)
    if a != b:
        adj[a].add(b)
        adj[b].add(a)


for a, b in dashes:
    link(a, b)
free = []
for i, (a, b) in enumerate(dashes):
    for k, (p, q) in enumerate(((a, b), (b, a))):
        ang = math.atan2(p[1] - q[1], p[0] - q[0])
        best = None
        for j, kk, r in nearby(p):
            if j == i:
                continue
            g = math.dist(p, r)
            if g > 11 or g < 0.2:
                continue
            da = abs((math.atan2(r[1] - p[1], r[0] - p[0]) - ang + math.pi) % (2 * math.pi) - math.pi)
            other = dashes[j][1 - kk]
            db = abs((math.atan2(other[1] - r[1], other[0] - r[0]) - ang + math.pi) % (2 * math.pi) - math.pi)
            if da < math.radians(32) and db < math.radians(45) and (best is None or g < best[0]):
                best = (g, r)
        if best:
            link(p, best[1])
        else:
            free.append((i, p))
for i, p in free:
    best = None
    for j, kk, r in nearby(p):
        if j != i and (best is None or math.dist(p, r) < best[0]) and 0.2 < math.dist(p, r) < 16:
            best = (math.dist(p, r), r)
    if best:
        link(p, best[1])
# мелкие обрывки (значки, штриховка) — вон
seen = set()
drop = set()
for s0 in list(adj):
    if s0 in seen:
        continue
    comp, st = [], [s0]
    seen.add(s0)
    while st:
        u = st.pop()
        comp.append(u)
        for n in adj[u]:
            if n not in seen:
                seen.add(n)
                st.append(n)
    length = sum(math.dist(vpos[u], vpos[n]) for u in comp for n in adj[u]) / 2
    if length < 60:
        drop.update(comp)
for u in drop:
    del adj[u]
# цепочки между развилками
chains = []
done = set()
ek = lambda a, b: (a, b) if a < b else (b, a)
for s0 in adj:
    if len(adj[s0]) == 2:
        continue
    for n0 in adj[s0]:
        if ek(s0, n0) in done:
            continue
        done.add(ek(s0, n0))
        c, prev, cur = [s0, n0], s0, n0
        while len(adj[cur]) == 2:
            nx = next(x for x in adj[cur] if x != prev)
            done.add(ek(cur, nx))
            c.append(nx)
            prev, cur = cur, nx
        chains.append(c)
chains = [list(LineString([vpos[i] for i in c]).simplify(1.2).coords) for c in chains]
print('участков оси', len(chains), 'км', round(sum(sum(math.dist(c[i - 1], c[i]) for i in range(1, len(c))) for c in chains) / 1000, 1))


def simplify_line(pts, tol=1.2):
    return list(LineString(pts).simplify(tol).coords)


# ── покрытия ────────────────────────────────────────────────────────────────
asphalt = fill_union('Асфальт').intersection(FRAME)


def bridged(pg):
    """Многоугольник с дырами → одно кольцо: дыры (газоны) соединены с контуром нулевой щелью"""
    ring = list(pg.exterior.coords)[:-1]
    holes = sorted((list(h.coords)[:-1] for h in pg.interiors if Polygon(h).area > 1500), key=lambda h: min(p[0] for p in h))
    for h in holes:
        # щель от самой левой точки дыры к ближайшей вершине кольца
        hi = min(range(len(h)), key=lambda i: h[i][0])
        hp = h[hi]
        ri = min(range(len(ring)), key=lambda i: math.dist(ring[i], hp))
        ring = ring[:ri + 1] + h[hi:] + h[:hi] + [hp, ring[ri]] + ring[ri + 1:]
    return ring


aprons = []
for pg in polys_of(asphalt):
    if pg.area < 3000:
        continue
    aprons.append(bridged(pg.simplify(1.5)))
print('покрытий', len(aprons), 'точек', sum(len(a) for a in aprons))

# ── здания ──────────────────────────────────────────────────────────────────
roofs = fill_union(color='ffbe7e').intersection(FRAME)
bld = [p.simplify(0.8) for p in polys_of(roofs) if p.area > 60]
print('зданий', len(bld))


def text_at(pattern, min_size=3):
    return [t for t in texts if re.search(pattern, t['t']) and t['size'] >= min_size and in_frame((t['x'], t['y']))]


def building_at(t, reach=60):
    p = Point(t['x'], t['y'])
    return min(bld, key=lambda b: b.distance(p)) if bld and min(b.distance(p) for b in bld) < reach else None


terminal_labels = {'B': r'Терминал\s*B', 'C': r'Терминал\s*С1', 'D': r'Терминал\s*D', 'E': r'Терминал\s*Е', 'F': r'Терминал\s*F', 'A': r'Терминал\s*А'}
term_pos = {}
for letter, pat in terminal_labels.items():
    hits = text_at(pat)
    if hits:
        term_pos[letter] = (hits[0]['x'], hits[0]['y'])
print('терминалы', term_pos)
term_rings = defaultdict(list)
taken = set()
for b_i, b in enumerate(bld):
    hits = [l for l, p in term_pos.items() if b.distance(Point(p)) < 40]
    if not hits:
        continue
    taken.add(b_i)
    if len(hits) == 1:
        term_rings[hits[0]].append(b)
        continue
    # слитная кровля двух терминалов (B и C, E и F): режется посередине между подписями
    hits.sort(key=lambda l: term_pos[l][0])
    edges = [(term_pos[a][0] + term_pos[c][0]) / 2 for a, c in zip(hits, hits[1:])]
    minx, miny, maxx, maxy = b.bounds
    xs = [minx - 1] + edges + [maxx + 1]
    for l, x0, x1 in zip(hits, xs, xs[1:]):
        term_rings[l] += polys_of(b.intersection(box(x0, miny - 1, x1, maxy + 1)))
hangar_labels = text_at(r'^(Ангар|АНГАР)')
hangars = []
for t in hangar_labels:
    best = None
    for b_i, b in enumerate(bld):
        if b_i in taken:
            continue
        d0 = b.distance(Point(t['x'], t['y']))
        if d0 < 25 and (best is None or d0 < best[0]):
            best = (d0, b_i)
    if best:
        taken.add(best[1])
        hangars.append({'name': t['t'].strip(), 'ring': bld[best[1]], 'at': (t['x'], t['y'])})
print('ангары', [(h['name'], round(h['at'][0]), round(h['at'][1])) for h in hangars])
others = [b for i, b in enumerate(bld) if i not in taken]

# ── ВПП ─────────────────────────────────────────────────────────────────────
rw_pts = [p for d in layer('Знаки на покрытии ИВПП') for s_ in strokes(d) for p in s_ if in_frame(p)]
hist = defaultdict(int)
for p in rw_pts:
    hist[round(p[1] / 20)] += 1
# две полосы — два самых густых пояса разметки поперёк схемы; севернее идёт 06C/24C
peaks = []
for k, _ in sorted(hist.items(), key=lambda kv: -kv[1]):
    if all(abs(k - q) * 20 > 150 for q in peaks):
        peaks.append(k)
    if len(peaks) == 2:
        break
RWY = []
for name, k in zip(('06C/24C', '06R/24L'), sorted(peaks)):
    band = [p for p in rw_pts if abs(p[1] - k * 20) < 40]
    ymid = sorted(p[1] for p in band)[len(band) // 2]
    RWY.append({'ref': name, 'a': (min(p[0] for p in band), ymid), 'b': (max(p[0] for p in band), ymid), 'width': 60})
print('ВПП', RWY)

# ── рулёжки: длинные жёлтые оси ─────────────────────────────────────────────
yl = [s for d in layer('Рулежки') if d['type'] == 's' for s in strokes(d) if in_frame(s[0]) or in_frame(s[1])]
touch = defaultdict(list)
for i, (a, b) in enumerate(yl):
    touch[key(a)].append((i, 1))
    touch[key(b)].append((i, 0))
used = set()
taxi = []
for i, (a, b) in enumerate(yl):
    if i in used:
        continue
    used.add(i)
    pts = [a, b]
    for tail_end in (True, False):
        while True:
            p = pts[-1] if tail_end else pts[0]
            nxt = [(j, e) for j, e in touch[key(p)] if j not in used]
            if not nxt:
                break
            j, e = nxt[0]
            used.add(j)
            q = yl[j][e]
            if tail_end:
                pts.append(q)
            else:
                pts.insert(0, q)
    if sum(math.dist(pts[k - 1], pts[k]) for k in range(1, len(pts))) > 40:
        taxi.append(simplify_line(pts, 1.5))
# Сеть: примыкания доводятся до соседней оси, линии режутся в пересечениях и сливаются между развилками
for ti, t in enumerate(taxi):
    for end in (0, -1):
        p = t[end]
        best = None
        for tj, o in enumerate(taxi):
            if tj == ti:
                continue
            for k in range(1, len(o)):
                d0, q = seg_dist(p, o[k - 1], o[k])
                if 0.01 < d0 < 8 and (best is None or d0 < best[0]):
                    best = (d0, q)
        if best:
            if end == 0:
                t.insert(0, best[1])
            else:
                t.append(best[1])
net = linemerge(unary_union([LineString(t) for t in taxi]))
taxi = [list(g.coords) for g in (net.geoms if hasattr(net, 'geoms') else [net]) if g.length > 15]
# Куски сети сшиваются: разметка прерывается на стоп-линиях и пересечениях полос, а самолёту нужен сквозной путь
def taxi_components():
    idx = defaultdict(list)
    for i, t in enumerate(taxi):
        idx[key(t[0])].append(i)
        idx[key(t[-1])].append(i)
    comp = list(range(len(taxi)))
    def root(i):
        while comp[i] != i:
            comp[i] = comp[comp[i]]
            i = comp[i]
        return i
    for ids in idx.values():
        for j in ids[1:]:
            comp[root(j)] = root(ids[0])
    out = defaultdict(list)
    for i in range(len(taxi)):
        out[root(i)].append(i)
    return sorted(out.values(), key=lambda c: -sum(LineString(taxi[i]).length for i in c))


drawn_taxi = unary_union([LineString(t) for t in taxi])  # только то, что есть на чертеже
for _ in range(12):
    parts = taxi_components()
    if len(parts) == 1:
        break
    main = unary_union([LineString(taxi[i]) for i in parts[0]])
    links = []
    for c in parts[1:]:
        best = None
        # длинный кусок — настоящая рулёжка, за ним можно потянуться дальше, чем за обрывком
        reach = 220 if sum(LineString(taxi[i]).length for i in c) >= 150 else 45
        for i in c:
            for p in (taxi[i][0], taxi[i][-1]):
                d0 = main.distance(Point(p))
                if d0 < reach and (best is None or d0 < best[0]):
                    best = (d0, p)
        if best:
            q = main.interpolate(main.project(Point(best[1])))
            links.append([best[1], (q.x, q.y)])
    if not links:
        break
    net = linemerge(unary_union([LineString(t) for t in taxi] + [LineString(l) for l in links]))
    taxi = [list(g.coords) for g in (net.geoms if hasattr(net, 'geoms') else [net])]
parts = taxi_components()
print('сеть рулёжек: кусков', len(parts), 'главный, км', round(sum(LineString(taxi[i]).length for i in parts[0]) / 1000, 1), 'прочие, км', round(sum(LineString(taxi[i]).length for c in parts[1:] for i in c) / 1000, 1))
# оторванное от сети — это разметка стоянок и служебные линии: на рулёжку они не годятся
taxi = [taxi[i] for i in parts[0]]
# Названия рулёжек — подписи со схемы (РД-В, L4, T1): каждая достаётся ближайшей оси
taxi_ref = {}
for t in texts:
    if t['color'] in ('ff0000', 'ffff00') and t['size'] >= 5 and re.fullmatch(r'(РД-\S+|[A-Z]\d{0,2})', t['t']) and in_frame((t['x'], t['y'])):
        p = Point(t['x'], t['y'])
        i = min(range(len(taxi)), key=lambda i: LineString(taxi[i]).distance(p))
        if LineString(taxi[i]).distance(p) < 90:
            taxi_ref.setdefault(i, t['t'].replace('РД-', ''))
print('рулёжек', len(taxi), 'с названием', len(taxi_ref))

# ── тоннель ─────────────────────────────────────────────────────────────────
# На схеме проезд под ВПП не подписан: трасса берётся из снимка OSM и переносится на схему подобием,
# посчитанным по стоянкам с одинаковыми номерами. Заодно это сверка схемы с OSM.
osm = json.load(open('scripts/svo/uuee.osm.json', encoding='utf8'))['elements']
LAT0, LON0 = 55.969, 37.415
osm_m = lambda g: complex((g['lon'] - LON0) * math.cos(math.radians(LAT0)) * 111320, (LAT0 - g['lat']) * 110540)
pairs = []
for e in osm:
    if e.get('type') == 'way' and e.get('tags', {}).get('aeroway') == 'parking_position' and e.get('geometry'):
        ref = str(e['tags'].get('ref', ''))
        if ref in stands:
            g = e['geometry']
            st = complex(*stands[ref]['stop'])
            ends = (osm_m(g[0]), osm_m(g[-1]))
            pairs.append((ends, st))


def fit(pp):
    mz = sum(z for z, _ in pp) / len(pp)
    mw = sum(w for _, w in pp) / len(pp)
    num = sum((w - mw) * (z - mz).conjugate() for z, w in pp)
    den = sum(abs(z - mz) ** 2 for z, _ in pp)
    k = num / den
    return k, mw - k * mz


pp = [(e[0], w) for e, w in pairs]
for _ in range(6):
    k, c0 = fit(pp)
    # конец линии OSM, ближайший к метке схемы, и отброс выбросов
    pp = [(min(e, key=lambda z: abs(k * z + c0 - w)), w) for e, w in pairs]
    errs = sorted(abs(k * z + c0 - w) for z, w in pp)
    lim = errs[int(len(errs) * 0.8)]
    pp = [(z, w) for z, w in pp if abs(k * z + c0 - w) <= lim]
print('сверка с OSM: стоянок', len(pairs), 'масштаб', round(abs(k), 4), 'поворот°', round(math.degrees(math.atan2(k.imag, k.real)), 2), 'ошибка 80% м', round(lim, 1))
tw = [e for e in osm if e.get('type') == 'way' and e.get('tags', {}).get('highway') == 'service' and e['tags'].get('tunnel') == 'yes' and len(e.get('geometry', [])) > 1]
tw = max(tw, key=lambda e: abs(osm_m(e['geometry'][0]) - osm_m(e['geometry'][-1])))
tunnel = [k * osm_m(g) + c0 for g in tw['geometry']]
tunnel = [(z.real, z.imag) for z in tunnel]
print('тоннель', [round(v) for v in tunnel[0] + tunnel[-1]], 'длина', round(sum(math.dist(tunnel[i - 1], tunnel[i]) for i in range(1, len(tunnel)))))

# ── площадки автотранспорта: тип 6 в таблице схемы, у оператора «г» — все операторы ─────────────────────────
marks_txt = [t for t in texts if t['color'] == '009595']
letters = [t for t in marks_txt if re.fullmatch(r'[а-я]', t['t'])]
sites = []
for t in marks_txt:
    if t['t'] == '6' and letters:
        l0 = min(letters, key=lambda q: math.dist((q['x'], q['y']), (t['x'], t['y'])))
        if l0['t'] == 'г' and math.dist((l0['x'], l0['y']), (t['x'], t['y'])) < 16 and in_frame((t['x'], t['y'])):
            sites.append((t['x'], t['y']))
rw_mid = sum(r['a'][1] for r in RWY) / len(RWY)
stops = [stands[r]['stop'] for r in chosen]
parking = {}
for side, here in (('N', lambda p: p[1] < rw_mid), ('S', lambda p: p[1] > rw_mid)):
    # все настоящие площадки у стоянок своей стороны: какую взять, решает сборка, когда известны базы
    cand = [p for p in sites if here(p) and min(math.dist(p, q) for q in stops) < 200 and all(b.distance(Point(p)) > 12 for b in bld)]
    parking[side] = cand
print('площадки автотранспорта', len(sites), {k: len(p) for k, p in parking.items()})

# ── зоны стоянок: красные контуры слоя «Маркировка МС ВС» ───────────────────
zone_lines = [LineString(s_) for d in layer('Маркировка МС ВС') for s_ in strokes(d) if math.dist(*s_) > 0.05]
zones = [z.simplify(0.8) for z in polygonize(unary_union(zone_lines)) if 500 < z.area < 30000 and in_frame(z.centroid.coords[0])]
print('зон стоянок', len(zones))

# ── подписи со схемы: рулёжки и опорные объекты ─────────────────────────────
labels, seen_labels = [], set()
for t in texts:
    if not in_frame((t['x'], t['y'])) or t['size'] < 3:
        continue
    kind = None
    if t['color'] in ('ff0000', 'ffff00') and re.fullmatch(r'(РД-\S+|МРД-\S+|[A-Z]\d{0,2})', t['t']):
        kind = 'taxi'
    elif re.fullmatch(r'(КПП-\S+|САСС-\d+|Ангар(\s*№\s*\d+)?|АНГАР(-\d+)?|Станция МТП|Паркинг|Грузовой|NW Technic)', t['t']):
        kind = 'place'
    key = (t['t'], round(t['x'] / 150), round(t['y'] / 150))
    if kind and key not in seen_labels:
        seen_labels.add(key)
        labels.append({'text': t['t'], 'x': t['x'], 'y': t['y'], 'kind': kind})
labels += [{'text': f'Терминал {l}', 'x': p[0], 'y': p[1], 'kind': 'terminal'} for l, p in term_pos.items()]
print('подписей', len(labels))

# ── снимок в виде ответа Overpass ───────────────────────────────────────────
el = []
nid = [1000]


def geo(pts):
    return [{'lat': round(p[1], 2), 'lon': round(p[0], 2)} for p in pts]


def way(tags, pts):
    nid[0] += 1
    el.append({'type': 'way', 'id': nid[0], 'tags': tags, 'geometry': geo(pts)})


closed = lambda pg: list(pg.exterior.coords)
for r in RWY:
    way({'aeroway': 'runway', 'ref': r['ref'], 'width': str(r['width'])}, [r['a'], r['b']])
def stitched(t):
    # Соединение из сшивки: длинный участок, которого нет на чертеже. Для маршрутов нужен, на карте не рисуется
    return any(math.dist(a, b) > 8 and drawn_taxi.distance(Point((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) > 1.5 for a, b in zip(t, t[1:]))


for i, t in enumerate(taxi):
    way({'aeroway': 'taxiway', **({'ref': taxi_ref[i]} if i in taxi_ref else {}), **({'stitched': 'yes'} if stitched(t) else {})}, t)
for a in aprons:
    way({'aeroway': 'apron'}, a + [a[0]])
for l, rs in term_rings.items():
    for r in rs:
        if r.area > 100:
            way({'aeroway': 'terminal', 'name': f'Терминал {l}'}, closed(r))
for h in hangars:
    way({'aeroway': 'hangar', 'name': h['name']}, closed(h['ring']))
for b in others:
    way({'building': 'yes'}, closed(b))
for ref in sorted(chosen, key=lambda r: (base_num(r), r)):
    s = stands[ref]
    way({'aeroway': 'parking_position', 'ref': ref, 'label': s['label']}, s['lead'])
for c in chains:
    way({'highway': 'service'}, c)
way({'highway': 'service', 'tunnel': 'yes'}, tunnel)
for z in zones:
    way({'stand_zone': 'yes'}, closed(z))

with open(OUT, 'w', encoding='utf8') as f:
    json.dump({'source': 'Схема расстановки и организации движения ВС, АО «МАШ», № 4-02 от 14.01.2025', 'geo': {'k': [k.real, k.imag], 'c': [c0.real, c0.imag]}, 'parking': parking, 'labels': labels, 'elements': el}, f, ensure_ascii=False)
print('записан', OUT, 'элементов', len(el))

# ── превью ──────────────────────────────────────────────────────────────────
if PREVIEW:
    from PIL import Image, ImageDraw
    x0, y0 = CX - 2600, CY - 1800
    z = 0.5
    im = Image.new('RGB', (int(5200 * z), int(3600 * z)), (18, 22, 28))
    g = ImageDraw.Draw(im)
    P = lambda p: ((p[0] - x0) * z, (p[1] - y0) * z)
    for pg in polys_of(asphalt):
        g.polygon([P(p) for p in pg.exterior.coords], fill=(52, 58, 68))
        for h in pg.interiors:
            g.polygon([P(p) for p in h.coords], fill=(18, 22, 28))
    for b in others:
        g.polygon([P(p) for p in b.exterior.coords], fill=(40, 46, 56))
    for l, rs in term_rings.items():
        for r in rs:
            g.polygon([P(p) for p in r.exterior.coords], fill=(120, 130, 150))
    for h in hangars:
        g.polygon([P(p) for p in h['ring'].exterior.coords], fill=(170, 130, 90))
    for c in chains:
        g.line([P(p) for p in c], fill=(255, 255, 255), width=1)
    for ref in chosen:
        s = stands[ref]
        g.line([P(p) for p in s['lead']], fill=(230, 190, 60), width=1)
        px, py = P(s['stop'])
        g.ellipse((px - 2, py - 2, px + 2, py + 2), fill=(0, 200, 255))
        g.text((px + 3, py - 4), ref, fill=(0, 220, 255))
    for r in RWY:
        g.line([P(r['a']), P(r['b'])], fill=(200, 80, 80), width=8)
    im.save(f'{PREVIEW}/official.png')
    print('превью', im.size)
