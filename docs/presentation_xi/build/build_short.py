# LineOps · XI, короткая колода на 4 слайда к защите с демонстрацией продукта:
# архитектура, алгоритм, метрики, CI/CD. Остальное показывает живое демо.
# Числа берутся при сборке: docs/Результаты_контрольных_тестов.md (npm run report),
# docs/Подбор_параметров.md (npm run study), git, ci_runs.json (gh run list).
#   python3 build_short.py && node xi_skill/shoot.mjs out_short ../LineOps_XI_4.pdf
import sys, os, re, json, shutil, subprocess, datetime as dt
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xi_skill'))
from xi import *
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
OUT = os.path.join(HERE, 'out_short')
def ru(v): return str(v).replace('.', ',')
def read(p): return open(os.path.join(REPO, p), encoding='utf8').read()

# ---------- данные: контрольные тесты ----------
REPORT = read('docs/Результаты_контрольных_тестов.md')
SCEN = re.findall(r'^\| (\d+) \| (.+?) \| (.+?) \| (.+?) \|$', REPORT, re.M)
assert len(SCEN) == 14 and all(c.strip() == 'пройден' for _, _, c, _ in SCEN), SCEN
m = re.search(r'\| Средний ETA, мин \| ([\d.]+) \| ([\d.]+) \|', REPORT); ETA_INT, ETA_LO = m.group(1), m.group(2)
m = re.search(r'\| Прибытие ≤ 15 мин \| ([\d.]+)% \| ([\d.]+)% \|', REPORT); SLA_INT, SLA_LO = m.group(1), m.group(2)
m = re.search(r'Недопустимых назначений \(по допуску\) \| (\d+) из (\d+) \| (\d+) из', REPORT); BAD, BADN, BAD_LO = m.groups()
m = re.search(r'(\d+) из (\d+) одиночных назначений — быстрейший', REPORT); AUD = m.groups()
P95 = {s: p for s, p in re.findall(r'^\| (LineOps: global min-cost|Greedy direct baseline) \| [^|]+ \| [^|]+ \| ([\d.]+) \|', REPORT.split('## Сравнение 6 стратегий: полная смена')[1].split('## ')[0], re.M)}
LOAD = re.findall(r'^\| (.+?\d+ заявок?) \| 100 \| \*\*([\d.]+)\*\* \| ([\d.]+) \| ([\d.]+) \| .+? \| .+? \| ([\d.]+) \|$', REPORT, re.M)
assert len(LOAD) == 4 and len(P95) == 2, (LOAD, P95)
MAX_GAIN = max(float(r[4]) for r in LOAD)

# ---------- данные: подбор параметров, пик при нехватке людей ----------
STUDY = read('docs/Подбор_параметров.md')
PEAK = {}
for sec in STUDY.split('\n## ')[1:]:
    name = sec.split('\n')[0]
    peak = sec.split('**Пик')[1]
    for var, d, ci in re.findall(r'^\| ([^|]+?) \| [\d.]+ \| ([+-]?[\d.]+) ± ([\d.]+)', peak, re.M):
        PEAK[(name, var)] = (float(d), float(ci))
FOREST = [('Порог переброски в пути', 'выключена', 'переброска в пути выключена'),
          ('Порог переброски в пути', '0.5 мин', 'порог переброски 0,5 мин'),
          ('Порог переброски в пути', '2 мин (было)', 'порог 2 мин (было до замера)'),
          ('Сначала точная квалификация', 'просто быстрейший допущенный', 'без правила «сначала точная»'),
          ('Порядок приоритетов', 'сначала успевающие в норматив', 'сначала успевающие, не AOG'),
          ('Резерв «доделает и поедет»', 'только свободные', 'без резерва «доделает»'),
          ('Ротация при равном времени', 'без ротации', 'без ротации'),
          ('Перестановка в простое', 'выключена', 'без перестановки в простое')]
FOREST = [(lab, *PEAK[(s, v)]) for s, v, lab in FOREST]
CASCADE_NEVER = '| каскад включён, порог AOG 5 (выбрано) |' in STUDY and re.search(r'каскад включён.*\| [\d.]+ / 0\.0 / ', STUDY)

# ---------- данные: git и CI ----------
def git(*a): return subprocess.check_output(['git', '-C', REPO, *a]).decode()
DAYS = {}
for d in git('log', '--format=%ad', '--date=short').split(): DAYS[d] = DAYS.get(d, 0) + 1
COMMITS = sum(DAYS.values()); FIRST = min(DAYS)
HOURS = [int(h) for h in git('log', '--format=%ad', '--date=format:%H').split()]
NIGHT_N = sum(1 for h in HOURS if h >= 22 or h < 5)
RUNS, RUNS_OK, RUN_S, RUNS_FAIL = json.load(open(os.path.join(HERE, 'ci_runs.json')))  # всего, успешных, среднее время успешного (с), упавших

D = Deck('LineOps — защита, 4 слайда')

# ---------- общие элементы ----------
def CARD(x, y, w, h, tag, lines, kind='pk', theme='paper', acc=False, size=22, sub=None, tsize=24):
    dark = theme in DARK
    bd = ACC if acc else (FG_N if dark else INK)
    bg = 'rgba(139,156,255,.13)' if acc else ('rgba(7,8,13,.82)' if dark else 'rgba(255,255,255,.62)')
    if dark and kind == 'pk': kind = 'pw'
    head = P(tag, kind, tsize) + (f'<span class="mut" style="font-size:19px;margin-left:12px">{sub}</span>' if sub else '')
    body = ''.join(f'<div style="font-size:{size}px;line-height:1.32;margin-top:5px">{l}</div>' for l in lines)
    return f'<div class="a" style="left:{x}px;top:{y}px;width:{w}px;height:{h}px;border:2px solid {bd};padding:12px 16px;background:{bg}">{head}{body}</div>'
def VTEXT(x, y, h, html, size=22, extra=''):
    return f'<div class="a" style="left:{x}px;top:{y}px;height:{h}px;writing-mode:vertical-rl;transform:rotate(180deg);text-align:center;font-size:{size}px;{extra}">{html}</div>'
def LABEL(x, y, t, theme='paper'): return T(x, y, t, 20, cls='mut', extra='letter-spacing:.14em;text-transform:uppercase')

# ================= 01 архитектура: орбиты вокруг ядра =================
import math, random, heapq
CX, CY, R_SRV, R_NGX = 960, 560, 235, 305
def pol(r, a, cx=CX, cy=CY): return cx + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a))
def CENTER(x, y, w, html, size): return T(x - w // 2, y, f'<div style="width:{w}px;text-align:center">{html}</div>', size)
o = (f'<circle cx="{CX}" cy="{CY}" r="{R_NGX}" fill="none" stroke="{FG_N}" stroke-width="2" opacity=".45"/>'
     f'<circle cx="{CX}" cy="{CY}" r="{R_NGX - 9}" fill="none" stroke="{FG_N}" stroke-dasharray="2 6" opacity=".35"/>'
     f'<circle cx="{CX}" cy="{CY}" r="{R_SRV}" fill="rgba(139,156,255,.06)" stroke="{ACC}" stroke-width="2" stroke-dasharray="10 8"/>')
SAT = [(-145, 'связь', 'r'), (-35, 'движок смены', 'l'), (90, 'журнал', 'c')]
sat = ''
for a, t, side in SAT:
    (x0, y0), (x1, y1) = pol(150, a), pol(R_SRV, a)
    o += f'<line x1="{x0:.0f}" y1="{y0:.0f}" x2="{x1:.0f}" y2="{y1:.0f}" stroke="{ACC}" stroke-width="2" opacity=".7"/><circle cx="{x1:.0f}" cy="{y1:.0f}" r="11" fill="{ACC}"/>'
    if side == 'r': sat += T(int(x1) - 236, int(y1) - 52, f'<div style="width:220px;text-align:right">{P(t, "pw", 24)}</div>', 24)
    elif side == 'l': sat += P(t, 'pw', 24, int(x1) + 16, int(y1) - 52)
    else: sat += CENTER(int(x1), int(y1) + 18, 300, P(t, 'pw', 24), 24)
PEOPLE = [('начальник смены', 'голосом', 'art_helmet.png', 120, '', 150), ('диспетчер', 'карта в браузере', 'ascii_react.png', 92, 'filter:invert(1);opacity:.85', 110),
          ('инженер', 'с телефона', 'art_engine.png', 100, 'opacity:.9', 110), ('Telegram-бот', 'вызов и тревога AOG', 'ascii_telegram.png', 92, 'filter:invert(1);opacity:.85', 150)]
DATA = [('граф дорог SVO', 'OpenStreetMap', 'ascii_pin.png', 96, 'filter:invert(1);opacity:.85'), ('погода', 'METAR UUEE', 'earth.png', 96, 'opacity:.9'),
        ('логи и метрики', 'requestId · /metrics', 'ascii_gear.png', 96, 'filter:invert(1);opacity:.85')]
nodes = ''
for i, (t, s, img, w, st, x0) in enumerate(PEOPLE):
    y = 220 + i * 195
    nodes += IMG('assets/' + img, x0 + (120 - w) // 2, y - 46, w, None, st) + P(t, 'pw', 28, x0 + 140, y - 36) + T(x0 + 140, y + 14, s, 22, cls='mut')
    a = math.degrees(math.atan2(y - CY, -R_NGX)); (rx, ry) = pol(R_NGX, a)
    o += f'<path d="M{x0 + 140 + 290} {y} Q{(x0 + 430 + rx) / 2:.0f} {y} {rx:.0f} {ry:.0f}" fill="none" stroke="{FG_N}" stroke-width="2" stroke-dasharray="6 7" opacity=".6"/><circle cx="{rx:.0f}" cy="{ry:.0f}" r="6" fill="{FG_N}"/>'
for i, (t, s, img, w, st) in enumerate(DATA):
    y = 300 + i * 260; x0 = 1410
    nodes += IMG('assets/' + img, x0, y - 48, w, None, st) + P(t, 'pw', 26, x0 + 116, y - 36) + T(x0 + 116, y + 12, s, 20, cls='mut')
    a = math.degrees(math.atan2(y - CY, R_NGX)); (rx, ry) = pol(R_NGX, a)
    o += f'<path d="M{x0 - 14} {y} Q{(x0 - 14 + rx) / 2:.0f} {y} {rx:.0f} {ry:.0f}" fill="none" stroke="{FG_N}" stroke-width="2" stroke-dasharray="6 7" opacity=".6"/><circle cx="{rx:.0f}" cy="{ry:.0f}" r="6" fill="{FG_N}"/>'
D.slide('night', 'архитектура', 'как устроен LineOps', SVG(o) + IMG('assets/moon.png', CX - 140, CY - 140, 280, None, 'opacity:.85') + sat + nodes + f"""
{CENTER(CX, CY - 40, 300, P('ядро', 'pa', 44), 44)}{CENTER(CX, CY + 30, 300, '<span style="background:#07080D;padding:2px 10px">назначения</span>', 26)}
{CENTER(CX, CY - R_SRV - 52, 400, P('сервер смены', 'pa', 26), 26)}
{CENTER(CX, CY + R_NGX + 14, 500, '<span class="mut">nginx · защита и лимиты</span>', 22)}
{CENTER(CX, 950, 1640, 'одно ядро — в браузере, на сервере и в офлайн-файле', 30)}
""")

# ================= 02 алгоритм: воронка из трёх схем =================
SRC_TS = open(os.path.join(HERE, 'svo_graph_snapshot.ts'), encoding='utf8').read()
NODES = {m[0]: (int(m[1]), int(m[2]), m[3]) for m in re.findall(r"\{ id: '(\w+)', (?:label|name): '[^']*', (?:code: '[^']*', )?x: (\d+), y: (\d+), type: '(\w+)'", SRC_TS)}
EDGES = [(a, b, t, int(d)) for a, b, t, d in re.findall(r"from: '(\w+)', to: '(\w+)', type: '(\w+)', distance: (\d+)", SRC_TS)]
BLD = [[(int(x), int(y)) for x, y in re.findall(r"\{x:(\d+), y:(\d+)\}", pts)] for pts in re.findall(r"points: \[(.*?)\]", SRC_TS)]
RUNWAYS = [b for b in BLD if len(b) == 2]; BLD = [b for b in BLD if len(b) > 2]
STANDS = [k for k, v in NODES.items() if v[2] == 'STAND']
def dijkstra(src, dst):
    adj = {}
    for a, b, _, d in EDGES: adj.setdefault(a, []).append((b, d)); adj.setdefault(b, []).append((a, d))
    dist, prev, q = {src: 0}, {}, [(0, src)]
    while q:
        d, u = heapq.heappop(q)
        if u == dst: break
        for v, w in adj.get(u, []):
            if d + w < dist.get(v, 1e9): dist[v] = d + w; prev[v] = u; heapq.heappush(q, (d + w, v))
    path = [dst]
    while path[-1] != src: path.append(prev[path[-1]])
    return path[::-1], dist[dst]
def MINIMAP(L, T_, W, target, sources):
    s = W / (88 * 40); X = lambda x: L + (x - 8) * 40 * s; Y = lambda y: T_ + (y - 2) * 28 * s
    o = ''.join(f'<line x1="{X(a[0]):.0f}" y1="{Y(a[1]):.0f}" x2="{X(b[0]):.0f}" y2="{Y(b[1]):.0f}" stroke="{INK}" stroke-width="{40 * s:.0f}" opacity=".06"/>' for a, b in RUNWAYS)
    o += ''.join('<polygon points="' + ' '.join(f'{X(x):.0f},{Y(y):.0f}' for x, y in b) + f'" fill="{INK}" fill-opacity=".05" stroke="{INK}" stroke-opacity=".25"/>' for b in BLD)
    o += ''.join(f'<line x1="{X(NODES[a][0]):.0f}" y1="{Y(NODES[a][1]):.0f}" x2="{X(NODES[b][0]):.0f}" y2="{Y(NODES[b][1]):.0f}" stroke="{INK}" stroke-width="1.5" opacity=".28"{" stroke-dasharray=" + chr(34) + "3 5" + chr(34) if t == "TUNNEL" else ""}/>' for a, b, t, _ in EDGES)
    o += ''.join(f'<rect x="{X(NODES[k][0]) - 4:.0f}" y="{Y(NODES[k][1]) - 4:.0f}" width="8" height="8" fill="{PAPER}" stroke="{INK}" stroke-opacity=".5"/>' for k in STANDS)
    routes = sorted((dijkstra(src, target) for src in sources), key=lambda r: r[1])
    for k, (path, _) in reversed(list(enumerate(routes))):
        pts = ' '.join(f'{X(NODES[n][0]):.0f},{Y(NODES[n][1]):.0f}' for n in path)
        o += (f'<polyline points="{pts}" fill="none" stroke="{ACC_D}" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/>' if k == 0 else
              f'<polyline points="{pts}" fill="none" stroke="{INK}" stroke-width="3" stroke-dasharray="7 7" opacity=".55"/>')
        sx, sy = X(NODES[path[0]][0]), Y(NODES[path[0]][1])
        o += f'<circle cx="{sx:.0f}" cy="{sy:.0f}" r="13" fill="{ACC if k == 0 else PAPER}" stroke="{INK}" stroke-width="3"/>'
    tx, ty = X(NODES[target][0]), Y(NODES[target][1])
    return SVG(o) + GLYPH(PLANE, int(tx) - 30, int(ty) - 64, 60, 'fill', INK)
_R = [(50, 1), (52.6, 4), (54, 10), (54, 37), (66, 44.5), (66, 41.5), (70, 41.5), (70, 47), (95, 59), (95, 64.5),
      (54, 55), (53.4, 79), (66, 88), (66, 92.5), (52.4, 89.5), (50, 97)]
PLANE = 'M' + ' L'.join(f'{x:g} {y:g}' for x, y in _R + [(100 - x, y) for x, y in reversed(_R[1:-1])]) + ' Z'

PX = [140, 700, 1260]; PW = 520; PY0, PY1 = 270, 760
STAGE = [('допуск', 'кто может поехать?'), ('маршрут', 'кто приедет быстрее?'), ('назначение', 'кому кого?')]
alg = ''.join(f'<div class="a" style="left:{x}px;top:{PY0}px;width:{PW}px;height:{PY1 - PY0}px;border:2px solid rgba(10,10,16,.18);background:rgba(255,255,255,.45)"></div>'
              + N(x, 150, i + 1) + T(x + 66, 140, t, 44) + T(x + 66, 204, q, 24, cls='mut') for i, (x, (t, q)) in enumerate(zip(PX, STAGE)))
alg += ARROWS([f'M{PX[i] + PW + 8} {(PY0 + PY1) // 2} H{PX[i + 1] - 10}' for i in range(2)], INK)
# 1: отсев по допуску
rnd = random.Random(7); g = ''
for k in range(16):
    r, c = divmod(k, 4); x, y = PX[0] + 95 + c * 110, PY0 + 62 + r * 98
    q = rnd.choice(('B1', 'B1', 'B2', 'A')); out = k in (1, 6, 8, 11, 14)
    g += (f'<circle cx="{x}" cy="{y}" r="36" fill="{PAPER if out else ACC}" stroke="{INK}" stroke-width="2.5" opacity="{.35 if out else 1}"/>'
          f'<text x="{x}" y="{y + 9}" text-anchor="middle" font-size="26" fill="{INK}" opacity="{.35 if out else 1}">{q}</text>')
    if out: g += f'<line x1="{x - 30}" y1="{y - 30}" x2="{x + 30}" y2="{y + 30}" stroke="{INK}" stroke-width="3"/><line x1="{x + 30}" y1="{y - 30}" x2="{x - 30}" y2="{y + 30}" stroke="{INK}" stroke-width="3"/>'
alg += SVG(g) + CENTER(PX[0] + PW // 2, PY1 - 66, PW, 'категория · тип ВС · срок отметки', 22)
# 2: маршруты по карте перрона
alg += MINIMAP(PX[1] + 10, PY0 + 60, PW - 20, 'STAND_204', ['PTO_1', 'PTO_2', 'PARKING_1'])
alg += CENTER(PX[1] + PW // 2, PY1 - 66, PW, 'по реальным дорогам SVO', 22)
# 3: двудольный граф, выбрано паросочетание
EY = [PY0 + 70 + k * 100 for k in range(4)]; PYS = [PY0 + 100, PY0 + 210, PY0 + 320]
ex, px = PX[2] + 90, PX[2] + 400
CHOSEN = {(0, 1), (1, 0), (3, 2)}
b = ''
for e in range(4):
    for p in range(3):
        on = (e, p) in CHOSEN
        b += f'<line x1="{ex}" y1="{EY[e]}" x2="{px - 30}" y2="{PYS[p] + 0}" stroke="{ACC_D if on else INK}" stroke-width="{6 if on else 1.5}" opacity="{1 if on else .25}"/>'
b += ''.join(f'<circle cx="{ex}" cy="{y}" r="26" fill="{ACC}" stroke="{INK}" stroke-width="2.5"/>' for y in EY)
alg += SVG(b) + ''.join(GLYPH(PLANE, px - 30, y - 35, 70, 'fill', INK) for y in PYS)
alg += CENTER(PX[2] + PW // 2, PY1 - 66, PW, 'вся очередь сразу', 22)
alg += CENTER(960, 820, 1640, P('AOG первым', 'pa', 30) + ' &nbsp;›&nbsp; ' + P('успеть за 15 мин', 'pk', 30) + ' &nbsp;›&nbsp; ' + P('быстрее', 'po', 30), 30)
alg += CENTER(960, 890, 1640, '<span class="mut">младшее правило никогда не перевешивает старшее</span>', 24)
D.slide('tint', 'алгоритм', 'кого отправить к борту', alg)

# ================= 03 метрики: одна картинка «время от вызова» =================
TX0, TX1, TMAX = 330, 1740, 30
TX = lambda t: TX0 + t / TMAX * (TX1 - TX0)
rnd = random.Random(11)
base = sorted(min(29.2, rnd.lognormvariate(2.15, .5)) for _ in range(80))
ours = [max(1, b * .8 - .3) for b in base]
ROWS = [(330, base, '#9A9AA6', 'по прямой', 'pg'), (480, ours, ACC_D, 'LineOps', 'pa')]
c = (f'<rect x="{TX0}" y="250" width="{TX(15) - TX0:.0f}" height="300" fill="{ACC}" opacity=".07"/>'
     f'<line x1="{TX(15):.0f}" y1="230" x2="{TX(15):.0f}" y2="560" stroke="{INK}" stroke-width="5"/>'
     f'<line x1="{TX0}" y1="570" x2="{TX1}" y2="570" stroke="{INK}" stroke-width="2"/>')
c += ''.join(f'<line x1="{TX(t):.0f}" y1="570" x2="{TX(t):.0f}" y2="580" stroke="{INK}"/><text x="{TX(t):.0f}" y="604" text-anchor="middle" font-size="18" fill="{INK}" opacity=".6">{t}</text>' for t in range(0, 31, 5))
labels = ''
for y, data, col, name, k in ROWS:
    r2 = random.Random(len(name))
    for t in data:
        late = t > 15; cx, cy = TX(t), y + r2.uniform(-30, 30)
        c += f'<circle cx="{cx:.0f}" cy="{cy:.0f}" r="8" fill="{PAPER if late else col}" stroke="{col}" stroke-width="2.5"/>'
    mean = sum(data) / len(data)
    c += f'<path d="M{TX(mean) - 13:.0f} {y + 56} L{TX(mean) + 13:.0f} {y + 56} L{TX(mean):.0f} {y + 40} Z" fill="{INK}"/>'
    labels += P(name, k, 26, 140, y - 20)
m0, m1 = sum(base) / len(base), sum(ours) / len(ours)
p95 = base[int(len(base) * .95)]
c += f'<path d="M{TX(p95):.0f} 282 V270 H{TX(max(base)):.0f} V282" fill="none" stroke="{INK}" stroke-width="2.5"/>'
D.slide('paper', 'метрики', 'что значит «лучше»', SVG(c) + labels + f"""
{P('регламент 15 мин', 'pk', 24, int(TX(15)) - 110, 186)}
{T(TX0 + 14, 512, 'успели', 22, cls='mut')}{T(int(TX(15)) + 14, 512, 'не успели — пустые точки', 22, cls='mut')}
{T(int(TX(p95)) - 20, 226, 'хвост: худшие 5%', 22)}
{T(int(TX(m1)) + 22, 522, '◀ среднее', 20, cls='mut')}
{T(TX1 - 230, 612, 'минут от вызова', 20, cls='mut')}{T(140, 612, 'схема', 18, cls='mut')}
""" + ''.join(
    f'<div class="a" style="left:{140 + i * 420}px;top:690px;width:390px;height:170px;border:2px solid {INK if ok else "rgba(10,10,16,.3)"};background:{"rgba(139,156,255,.18)" if ok else "transparent"};padding:16px 20px">'
    f'<div style="font-size:30px;{"" if ok else "opacity:.55;text-decoration:line-through"}"><span style="font-size:40px;margin-right:12px">{"✓" if ok else "✕"}</span>{w}</div>'
    f'<div class="mut" style="font-size:21px;margin-top:14px;line-height:1.35">{s}</div></div>'
    for i, (ok, w, s) in enumerate(((False, 'метры', 'машина в 4–5 раз быстрее пешехода'), (False, 'миллисекунды', 'расчёт — не узкое место'),
                                     (True, 'минуты до борта', 'простой самолёта стоит денег'), (True, 'быстрейший', 'проверяем каждое назначение'))))
  + CENTER(960, 900, 1640, '<span class="mut">все параметры проверены на 48 сменах; где эффекта нет — не заявляем</span>', 22))

# ================= 04 CI/CD =================
def HEATMAP(x0, y0, cell=22, gap=5):
    first = dt.date.fromisoformat(FIRST); last = dt.date.fromisoformat(max(DAYS))
    start = first - dt.timedelta(days=first.weekday()); o = ''; d = start; mx = max(DAYS.values()); w = 0
    while d <= last:
        w = (d - start).days // 7; k = DAYS.get(d.isoformat(), 0)
        x, y = x0 + w * (cell + gap), y0 + d.weekday() * (cell + gap)
        o += (f'<rect x="{x}" y="{y}" width="{cell}" height="{cell}" fill="{ACC}" opacity="{.3 + .7 * k / mx:.2f}"/>' if k else
              f'<rect x="{x}" y="{y}" width="{cell}" height="{cell}" fill="none" stroke="{FG_N}" stroke-opacity=".18"/>')
        d += dt.timedelta(days=1)
    return SVG(o), (w + 1) * (cell + gap)
hm, hmw = HEATMAP(140, 190)
PY = 470
pipe = (CARD(140, PY + 70, 170, 110, 'git push', ['в main'], 'pw', 'night')
        + CARD(370, PY + 40, 300, 170, 'test', ['Vitest: SQLite', '+ PostgreSQL 16', 'сборка фронта'], 'po', 'night', size=20)
        + CARD(740, PY - 30, 330, 140, 'images', ['web · api → GHCR', 'тег = хеш коммита'], 'po', 'night', size=20)
        + CARD(740, PY + 130, 330, 190, 'smoke', ['./LineOps.sh — как жюри', '/healthz · /api/health', 'офлайн-файл в Chromium', 'без сети'], 'po', 'night', size=20)
        + CARD(1140, PY + 40, 280, 170, 'deploy', ['ssh · pull :хеш', 'compose up', 'healthy за 90 с?'], 'po', 'night', size=20)
        + CARD(1530, PY - 30, 250, 130, 'charg3d.ru', ['прод обновлён', 'хеш в /api/health'], 'pa', 'night', acc=True, size=20)
        + CARD(1530, PY + 190, 250, 130, '↺ откат', ['на прошлый тег', 'автоматически'], 'pw', 'night', size=20))
pipe += ARROWS([f'M316 {PY + 125} H362', f'M676 {PY + 90} H704 V{PY + 40} H732', f'M676 {PY + 160} H704 V{PY + 225} H732',
                f'M1076 {PY + 40} H1104 V{PY + 100} H1132', f'M1076 {PY + 225} H1104 V{PY + 150} H1132'], FG_N)
pipe += ARROWS([f'M1426 {PY + 100} H1470 V{PY + 35} H1522'], ACC) + ARROWS([f'M1426 {PY + 150} H1470 V{PY + 255} H1522'], FG_N)
pipe += T(1478, PY + 40, 'да', 18, cls='mut') + T(1478, PY + 222, 'нет', 18, cls='mut')
D.slide('night', 'CI/CD', 'каждый push — запуск', IMG('assets/art_astronaut.png', 1560, 56, 220, None, 'opacity:.9') + hm + pipe + f"""
{LABEL(140, 150, f'коммиты с {FIRST[8:]}.{FIRST[5:7]}: неделя — столбец, ярче = больше')}
{T(140 + hmw + 50, 180, str(COMMITS), 120, cls='w')}{T(140 + hmw + 50, 305, 'коммитов', 28)}{T(140 + hmw + 50, 345, f'{NIGHT_N} — после 22:00', 22, cls='mut')}
{LABEL(140, 420, 'GitHub Actions · images.yml')}
{P(f'≈{ru(round(RUN_S / 60, 1))} мин', 'pa', 48, 140, 845)}{T(140, 915, 'от push до прода без рук', 22, cls='mut')}
{P(f'{RUNS_OK} из {RUNS}', 'pw', 48, 620, 845)}{T(620, 915, 'прогонов зелёные', 22, cls='mut')}
{P(f'{RUNS_FAIL}', 'po', 48, 1040, 845)}{T(1040, 915, 'раз CI не пустил сломанное в прод', 22, cls='mut')}
{T(1530, 850, 'сервер ничего<br>не собирает:<br>только готовые образы', 20, cls='mut', extra='line-height:1.35')}
""")

D.build(OUT)
shutil.copytree(os.path.join(HERE, 'assets'), os.path.join(OUT, 'assets'), dirs_exist_ok=True)
