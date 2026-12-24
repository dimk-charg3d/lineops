# LineOps в стиле «XI»: 15 слайдов + приложение A1–A5.
# Числа берутся из проекта: docs/contest/Результаты_контрольных_тестов.md (npm run report), docs/economics/ECONOMICS_AND_BENCHMARKS.md,
# git, npm test. Карта перрона рисуется из графа в src/constants/index.ts.
#   python3 make_art.py && python3 build.py && node ~/.claude/skills/xi-deck/shoot.mjs out ~/Downloads/LineOps_XI_15.pdf
import sys, os, re, math, subprocess, json
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xi_skill'))
from xi import *
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
OUT = os.path.join(HERE, 'out')

# ---------- граф SVO (схема перрона на 2026-10-20: в приложении карта с тех пор заменена данными OSM) ----------
SRC_TS = open(os.path.join(HERE, 'svo_graph_snapshot.ts'), encoding='utf8').read()
NODES = {m[0]: (int(m[1]), int(m[2]), m[3]) for m in re.findall(r"\{ id: '(\w+)', (?:label|name): '[^']*', (?:code: '[^']*', )?x: (\d+), y: (\d+), type: '(\w+)'", SRC_TS)}
LABEL = dict(re.findall(r"\{ id: '(STAND_\w+)', label: '([^']*)'", SRC_TS))
CODE = {'PTO_1': 'ПТО-1', 'PTO_2': 'ПТО-2', 'PARKING_1': 'АП-1', 'PARKING_2': 'АП-2', 'AK_4': 'АК-4', 'AK_1': 'АК-1'}
EDGES = [(a, b, t, int(d)) for a, b, t, d in re.findall(r"from: '(\w+)', to: '(\w+)', type: '(\w+)', distance: (\d+)", SRC_TS)]
BLD = [[(int(x), int(y)) for x, y in re.findall(r"\{x:(\d+), y:(\d+)\}", pts)] for pts in re.findall(r"points: \[(.*?)\]", SRC_TS)]
RUNWAYS = [b for b in BLD if len(b) == 2]; BLD = [b for b in BLD if len(b) > 2]
STANDS = [k for k, v in NODES.items() if v[2] == 'STAND']
FAC = list(CODE)
assert len(STANDS) == 17 and len(EDGES) == 36 and all(f in NODES for f in FAC), (len(STANDS), len(EDGES))

def route_len(path):
    return sum(next(d for x, y, t, d in EDGES if {x, y} == {a, b}) for a, b in zip(path, path[1:]))

# ---------- самолёт-маскот ----------
_R = [(50, 1), (52.6, 4), (54, 10), (54, 37), (66, 44.5), (66, 41.5), (70, 41.5), (70, 47), (95, 59), (95, 64.5),
      (54, 55), (53.4, 79), (66, 88), (66, 92.5), (52.4, 89.5), (50, 97)]
PLANE = 'M' + ' L'.join(f'{x:g} {y:g}' for x, y in _R + [(100 - x, y) for x, y in reversed(_R[1:-1])]) + ' Z'
def PL(x, y, h, mode='fill', col=ACC, rot=0): return GLYPH(PLANE, x, y, h, mode, col, rot=rot)

# ---------- карта перрона ----------
MX0, MY0, MXW, MYH = 8, 2, 88, 90
def MAP(L, T_, W, dark=False, routes=(), marks=(), faded=False, show_labels=True, dist=False):
    s = W / (MXW * 40)
    X = lambda x: L + (x - MX0) * 40 * s
    Y = lambda y: T_ + (y - MY0) * 28 * s
    fg = FG_N if dark else INK; bgc = NIGHT if dark else PAPER
    o = ''
    for (x1, y1), (x2, y2) in RUNWAYS:
        o += f'<line x1="{X(x1):.0f}" y1="{Y(y1):.0f}" x2="{X(x2):.0f}" y2="{Y(y2):.0f}" stroke="{fg}" stroke-width="{60*s:.0f}" opacity=".08"/>'
        o += f'<line x1="{X(x1):.0f}" y1="{Y(y1):.0f}" x2="{X(x2):.0f}" y2="{Y(y2):.0f}" stroke="{fg}" stroke-width="1.5" stroke-dasharray="14 12" opacity=".35"/>'
    for b in BLD:
        o += '<polygon points="' + ' '.join(f'{X(x):.0f},{Y(y):.0f}' for x, y in b) + f'" fill="{fg}" fill-opacity=".05" stroke="{fg}" stroke-opacity=".35" stroke-width="1.2"/>'
    cx, cy, r = X(50), Y(67), 10 * 40 * s
    a0, a1 = .9 * math.pi, 2.1 * math.pi
    o += f'<path d="M{cx+r*math.cos(a0):.0f} {cy+r*math.sin(a0)*0.7:.0f} A{r:.0f} {r*0.7:.0f} 0 1 1 {cx+r*math.cos(a1):.0f} {cy+r*math.sin(a1)*0.7:.0f}" fill="{fg}" fill-opacity=".05" stroke="{fg}" stroke-opacity=".35" stroke-width="1.2"/>'
    op = .18 if faded else .45
    for a, b, t, d in EDGES:
        (x1, y1, _), (x2, y2, _) = NODES[a], NODES[b]
        if t == 'TUNNEL':
            o += f'<line x1="{X(x1):.0f}" y1="{Y(y1):.0f}" x2="{X(x2):.0f}" y2="{Y(y2):.0f}" stroke="{fg}" stroke-width="2.5" stroke-dasharray="3 6" opacity=".7"/>'
        else:
            o += f'<line x1="{X(x1):.0f}" y1="{Y(y1):.0f}" x2="{X(x2):.0f}" y2="{Y(y2):.0f}" stroke="{fg}" stroke-width="2" opacity="{op}"/>'
        if dist:
            o += f'<text x="{(X(x1)+X(x2))/2+6:.0f}" y="{(Y(y1)+Y(y2))/2-6:.0f}" font-size="13" fill="{fg}" opacity=".5">{d}</text>'
    for pth, col, dash, w in routes:
        pts = ' '.join(f'{X(NODES[n][0]):.0f},{Y(NODES[n][1]):.0f}' for n in pth)
        o += f'<polyline points="{pts}" fill="none" stroke="{col}" stroke-width="{w}" stroke-linejoin="round" stroke-linecap="round"{" stroke-dasharray=" + chr(34) + dash + chr(34) if dash else ""}/>'
    for k in STANDS:
        x, y, _ = NODES[k]
        o += f'<rect x="{X(x)-7:.0f}" y="{Y(y)-7:.0f}" width="14" height="14" fill="{bgc}" stroke="{fg}" stroke-width="2"/>'
        if show_labels:
            o += f'<text x="{X(x)+11:.0f}" y="{Y(y)-9:.0f}" font-size="17" fill="{fg}" opacity=".8">{LABEL[k]}</text>'
    for k in FAC:
        x, y, _ = NODES[k]
        o += f'<circle cx="{X(x):.0f}" cy="{Y(y):.0f}" r="6" fill="{fg}"/>'
        if show_labels:
            o += f'<text x="{X(x)+10:.0f}" y="{Y(y)+22:.0f}" font-size="16" fill="{fg}" opacity=".7">{CODE[k]}</text>'
    for node, txt, kind in marks:
        x, y, _ = NODES[node]
        o += f'<circle cx="{X(x):.0f}" cy="{Y(y):.0f}" r="15" fill="{ACC if kind == "a" else fg}" stroke="{bgc}" stroke-width="4"/>'
    html = SVG(o)
    for node, txt, kind in marks:
        x, y, _ = NODES[node]
        if txt:
            html += P(txt, 'pa' if kind == 'a' else ('pw' if dark else 'pk'), 24, int(X(x) + 18), int(Y(y) - 52))
    return html, X, Y

# ---------- ASCII-карта перрона (тот же граф, знаками) ----------
def AMAP(L, T_, W, cw=12, ch=20, route=(), dark=False, fs=18):
    pxu = W / MXW; pyu = pxu * 28 / 40
    cols, rows = int(W / cw), int(MYH * pyu / ch) + 1
    g = [[(' ', '') for _ in range(cols)] for _ in range(rows)]
    def cell(x, y): return int(round((x - MX0) * pxu / cw)), int(round((y - MY0) * pyu / ch))
    def put(c, r, chv, k):
        if 0 <= r < rows and 0 <= c < cols: g[r][c] = (chv, k)
    def seg(p, q, k, chv=None):
        (x1, y1), (x2, y2) = p, q
        dx, dy = (x2 - x1) * pxu, (y2 - y1) * pyu
        ang = abs(math.degrees(math.atan2(dy, dx))) % 180
        c0 = chv or ('-' if ang < 22 or ang > 158 else '|' if 68 < ang < 112 else ('\\' if (dx > 0) == (dy > 0) else '/'))
        n = int(max(abs(dx) / cw, abs(dy) / ch) * 2) + 1
        for i in range(n + 1):
            t = i / n; c, r = cell(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t); put(c, r, c0, k)
    for (x1, y1), (x2, y2) in RUNWAYS: seg((x1, y1), (x2, y2), 'w', '=')
    for b in BLD:
        for p, q in zip(b, b[1:] + b[:1]): seg(p, q, 'b', '.')
    for a, b, t, d in EDGES: seg(NODES[a][:2], NODES[b][:2], 'e', ':' if t == 'TUNNEL' else None)
    on = set(zip(route, route[1:]))
    for a, b in on: seg(NODES[a][:2], NODES[b][:2], 'r', '@')
    def label(node, txt, k):
        c, r = cell(*NODES[node][:2]); c -= len(txt) // 2
        for i, chv in enumerate(txt): put(c + i, r, chv, k)
    for k in STANDS: label(k, f'[{LABEL[k].replace("St-", "")}]', 's')
    for k in FAC: label(k, f'({CODE[k]})', 'f')
    fg = FG_N if dark else INK
    sty = {'w': f'fill="{fg}" opacity=".18"', 'b': f'fill="{fg}" opacity=".28"', 'e': f'fill="{fg}" opacity=".7"',
           'r': f'fill="{ACC_D if not dark else ACC}" font-weight="600"', 's': f'fill="{fg}"', 'f': f'fill="{ACC_D if not dark else ACC}"'}
    o = ''
    for r in range(rows):
        for k in sty:
            xs = [c for c in range(cols) if g[r][c][1] == k and g[r][c][0] != ' ']
            if not xs: continue
            txt = ''.join(g[r][c][0] for c in xs).replace('&', '&amp;').replace('<', '&lt;')
            o += f'<text x="{" ".join(str(L + c * cw) for c in xs)}" y="{T_ + r * ch + ch * .75:.0f}" font-size="{fs}" {sty[k]}>{txt}</text>'
    pos = lambda n: (L + cell(*NODES[n][:2])[0] * cw + cw / 2, T_ + cell(*NODES[n][:2])[1] * ch + ch / 2)
    return SVG(o), pos, (L, T_, cols * cw, rows * ch)

# ---------- данные отчёта ----------
REPORT = open(os.path.join(REPO, 'docs/contest/Результаты_контрольных_тестов.md'), encoding='utf8').read()
SCEN = [(int(a), b.strip(), c.strip(), d.strip()) for a, b, c, d in re.findall(r'^\| (\d+) \| (.+?) \| (.+?) \| (.+?) \|$', REPORT, re.M)]
assert len(SCEN) == 14 and all(c == 'пройден' for _, _, c, _ in SCEN), SCEN
MAXMS = max(float(d.split()[0]) for *_, d in SCEN)
m_eta = re.search(r'\| Средний ETA, мин \| ([\d.]+) \| ([\d.]+) \|', REPORT); ETA_INT, ETA_LO = m_eta.group(1), m_eta.group(2)
m_cmp = re.search(r'LineOps быстрее в (\d+) случаях, одинаково — в (\d+), медленнее — в (\d+)', REPORT); FASTER, SAME, SLOWER = m_cmp.groups()
m_bad = re.search(r'Недопустимых назначений \(по допуску\) \| (\d+) из (\d+) \| (\d+) из (\d+)', REPORT); BAD, BADN = m_bad.group(1), m_bad.group(2)
LOAD = re.findall(r'^\| (.+?\d+ заявок?) \| 100 \| \**([\d.]+)\**? \| ([\d.]+) \| ([\d.]+) \| ([\d.]+)% / ([\d.]+)% / ([\d.]+)% \|', REPORT, re.M)
assert len(LOAD) == 4, LOAD
def ru(v): return str(v).replace('.', ',')
TESTS_N = int(re.search(r'Tests\s+.*?\((\d+)\)', open(os.path.join(HERE, 'tests.txt')).read()).group(1))  # всего, включая пропущенный без PostgreSQL
TESTS_W = 'тест' if TESTS_N % 10 == 1 and TESTS_N % 100 != 11 else 'теста' if 2 <= TESTS_N % 10 <= 4 and not 12 <= TESTS_N % 100 <= 14 else 'тестов'
COMMITS = int(subprocess.check_output(['git', '-C', REPO, 'rev-list', '--count', 'HEAD']).decode())
# Строки TypeScript без тестов и сгенерированных данных (граф SVO, слайды): то, что писали руками
_ts = [f for f in subprocess.check_output(['git', '-C', REPO, 'ls-files', 'src/*.ts', 'src/*.tsx']).decode().split()
       if '__tests__' not in f and '.test.' not in f and not re.search(r'slides\.generated|uuee(_osm)?\.ts$', f)]
TS_LOC = sum(open(os.path.join(REPO, f), encoding='utf8').read().count('\n') for f in _ts)
FIRST = subprocess.check_output(['git', '-C', REPO, 'log', '--reverse', '--format=%ad', '--date=short']).decode().split()[0]
print('ETA', ETA_INT, ETA_LO, '| faster', FASTER, SAME, SLOWER, '| bad', BAD, BADN, '| max ms', MAXMS, '| tests', TESTS_N, '| commits', COMMITS, FIRST)

# ---------- экономика: та же формула и исходные данные, что в docs/economics/ECONOMICS_REAL.md ----------
GAIN_PATH = round(float(ETA_INT) - float(ETA_LO), 2)          # выигрыш в пути на одиночный вызов, мин (измерено)
# База выигрыша: 80% времени — очередь полной смены, 20% — дефицит (среднее трёх режимов); против выбора «по прямой»
_gain = [float(r[3]) - float(r[1]) for r in LOAD]
BASE_GAIN = round(0.8 * _gain[0] + 0.2 * sum(_gain[1:]) / 3, 2)
_lic = re.search(r'недопустимых «бумажных» выборов: (\d+) из (\d+)', REPORT)
LIC_GAIN = round(int(_lic.group(1)) / int(_lic.group(2)) * 5, 2)   # доля ошибок допуска в типовой смене × 5 мин повторного вызова (гипотеза)
RADIO_GAIN = 2.0                                                    # ручной поиск по рации (гипотеза)
TECH_DELAYS, MIN_RATE = 790, 3500                                   # техзадержек Аэрофлота в SVO за год; ₽ за минуту задержки
CAPEX, OPEX = 12_900_000, 2_600_000                                 # минимальный пилот, рынок 2026
def eco(gain):
    year = TECH_DELAYS * gain * MIN_RATE; net = year - OPEX
    months = CAPEX / (net / 12) if net > 0 else None
    pay = 'не окупается' if months is None else f'≈ {round(months)} мес.' if months <= 36 else f'≈ {round(months / 12)} лет' if round(months / 12) % 10 in (0, 5, 6, 7, 8, 9) or 11 <= round(months / 12) % 100 <= 14 else f'≈ {round(months / 12)} года' if round(months / 12) % 10 in (2, 3, 4) else f'≈ {round(months / 12)} год'
    return gain, year, pay
ECO = [('измерено', f'{ru(BASE_GAIN)} мин на техзадержку', eco(BASE_GAIN), 'pw'),
       ('+ рация', f'+{ru(RADIO_GAIN).rstrip("0").rstrip(",")} мин: нет ручного поиска', eco(BASE_GAIN + RADIO_GAIN), 'pa'),
       ('+ допуски', f'+{ru(LIC_GAIN)} мин: нет ошибки допуска', eco(BASE_GAIN + RADIO_GAIN + LIC_GAIN), 'po')]
for n, d, v, k in ECO: print('eco', n, v)

# ---------- QR в точках ----------
def QR(url, x, y, size, ink=INK, plate='#F7F7FA', acc='#2A32A0'):
    txt = subprocess.check_output(['qrencode', '-t', 'ASCII', '-m', '0', '-l', 'Q', '-o', '-', url]).decode().splitlines()
    rows = [[ln[i:i + 2] == '##' for i in range(0, len(ln), 2)] for ln in txt if ln.strip('# ') == '' and ln.strip()]
    n = len(rows); q = 4; cell = size / (n + 2 * q)
    o = f'<rect x="{x}" y="{y}" width="{size}" height="{size}" fill="{plate}"/>'
    fin = lambda r, c: any((r < 7 or r >= n - 7) and (c < 7 or c >= n - 7) and not (r >= 7 and c >= 7) and (r < 7 and c < 7 or r < 7 and c >= n - 7 or r >= n - 7 and c < 7) for _ in (0,))
    for r in range(n):
        for c in range(n):
            if rows[r][c] and not fin(r, c):
                o += f'<rect x="{x+(q+c)*cell+cell*.03:.1f}" y="{y+(q+r)*cell+cell*.03:.1f}" width="{cell*.94:.1f}" height="{cell*.94:.1f}" rx="{cell*.34:.1f}" fill="{ink}"/>'
    for r0, c0 in ((0, 0), (0, n - 7), (n - 7, 0)):
        ox, oy = x + (q + c0) * cell, y + (q + r0) * cell
        o += f'<rect x="{ox+cell*.5:.1f}" y="{oy+cell*.5:.1f}" width="{cell*6:.1f}" height="{cell*6:.1f}" rx="{cell*.7:.1f}" fill="none" stroke="{ink}" stroke-width="{cell:.1f}"/>'
        o += f'<rect x="{ox+cell*2:.1f}" y="{oy+cell*2:.1f}" width="{cell*3:.1f}" height="{cell*3:.1f}" rx="{cell*.5:.1f}" fill="{acc}"/>'
    return SVG(o)

# ---------- слайды ----------
D = Deck('LineOps — XI')
FG = FG_N

# 01 обложка: шумные логотипы и чертёжная схема «организаторы → решение»
def BRACKETS(x, y, w, h, l=26, col=FG_N, op=.55):
    p = f'M{x} {y+l} V{y} H{x+l} M{x+w-l} {y} H{x+w} V{y+l} M{x+w} {y+h-l} V{y+h} H{x+w-l} M{x+l} {y+h} H{x} V{y+h-l}'
    return SVG(f'<path d="{p}" fill="none" stroke="{col}" stroke-width="2" opacity="{op}"/>')
def NOISE(x0, y0, w, h, n=2600, seed=5):
    import random; rnd = random.Random(seed)
    return SVG(''.join(f'<rect x="{x0+rnd.random()*w:.0f}" y="{y0+rnd.random()*h:.0f}" width="2" height="2" fill="#ECECF2" opacity="{rnd.choice((.15,.25,.4))}"/>' for _ in range(n)))
D.slide('night', '', '', f"""
{NOISE(0, 0, 1920, 1080, 3800)}
{IMG('assets/logo_dp.png', 150, 95, 120)}
{IMG('assets/logo_aeroflot.png', 1060, 150, 720)}
{P('Всероссийский конкурс «Инженеры транспорта» · Финал', 'po', 22, 300, 115)}
{P('Технологическое направление: Авиаперевозки', 'pa', 22, 300, 160)}
{P('ПАО «Аэрофлот»', 'pw', 22, 1060, 105)}
{T(300, 215, 'Кейс: Умная диспетчеризация ОТО на перроне SVO', 22, cls='mut')}
{SVG('<line x1="300" y1="300" x2="1780" y2="300" stroke="#ECECF2" stroke-dasharray="4 8" opacity=".35"/>')}
{ARROWS(['M210 380 V470', 'M1420 330 V470'], FG_N)}{N(187, 400, '+')}{N(1397, 380, '+')}
{BRACKETS(140, 470, 1640, 330, 34)}
{IMG('assets/logo_lineops.png', 260, 500, 1400)}
{SVG('<line x1="260" y1="840" x2="1660" y2="840" stroke="#ECECF2" opacity=".35"/><line x1="260" y1="830" x2="260" y2="850" stroke="#ECECF2" opacity=".5"/><line x1="1660" y1="830" x2="1660" y2="850" stroke="#ECECF2" opacity=".5"/>')}
{T(260, 852, '0', 18, cls='mut')}{T(1600, 852, '15 мин', 18, cls='mut')}
{T(140, 920, A('кого отправить к борту'), 56)}{T(140, 990, 'умная диспетчеризация ОТО на перроне SVO', 24, cls='mut')}
{P('charg3d.ru/lineops', 'pa', 30, 1380, 925)}
<div class="a cap" style="left:1280px;top:985px;width:560px;font-size:18px;text-align:right">Лицей № 27, Брянск · Фастовец Д., Глушенков М., Козлова М.</div>
""")

# 02 проблема: цифры + инженер у шасси на перроне
D.slide('night', 'контекст проекта', 'хаб SVO', f"""
{IMG('assets/plane_ascii.png', 1060, 60, None, 960, 'opacity:.75')}
{P('Аэрофлот · хаб Шереметьево', 'pw', 40, 140, 210)}
{T(140, 320, A('172 720') + ' рейсов в 2025 году', 56)}
{T(140, 410, A('≈200') + ' вылетов из SVO в сутки', 56)}
{T(140, 540, 'дефект перед вылетом —', 56)}
{T(140, 620, 'бригада ОТО у борта', 56)}
{T(140, 700, 'за ' + A('15 минут'), 56)}
{SRC('Годовой отчёт ПАО «Аэрофлот» за 2025 год (а/к «Аэрофлот», без «Победы» и «России»); вылеты из SVO — пресс-служба Аэрофлота (194–215 в сутки); 15 минут — регламент из задания конкурса', 985)}
""")

# 03 вопросы диспетчера → «15 мин»; инженер в воздухозаборнике
D.slide('night', 'контекст проекта', 'регламент 15 мин', f"""
{IMG('assets/art_ssj.png', 1030, 560, 860, None, 'opacity:.95')}
<div class="a" style="left:560px;top:120px;width:800px;padding:14px 20px;background:#ECECF2;color:#0A0A10;border-radius:10px;text-align:center;font-size:36px;line-height:1.25">диспетчер ищет инженера<br>по рации</div>
{P('кто свободен?', 'pa', 38, 200, 360)}{P('где он сейчас?', 'pa', 38, 780, 320)}{P('есть ли допуск B1?', 'pa', 38, 1300, 380)}
{ARROWS(['M360 420 V520 H930 V610', 'M940 380 V610', 'M1500 440 V520 H950 V610'], FG)}
{C(640, '15 мин', 280, cls='w', extra='text-align:left;left:140px')}
{SRC('Фото: Sukhoi Superjet 100, SuperJet International, Wikimedia Commons, CC BY-SA 2.0', 985)}
""")

# 04 как сейчас: эфир рации — шум, который бот превращает в чистый сигнал
def RADIO(y0=745, x0=140, xs=1060, xc=1180, x1=1780, seed=4):
    import random; rnd = random.Random(seed); pts = []; burst = [(260, 470), (640, 860)]
    for x in range(x0, xc, 3):
        env = (16 + sum(64 * math.sin(math.pi * (x - a) / (b - a)) for a, b in burst if a <= x <= b)) * (1 if x < xs else max(0, 1 - (x - xs) / (xc - xs)))
        pts.append(f'{x},{y0 + rnd.uniform(-1, 1) * env:.0f}')
    dots = ''.join(f'<rect x="{rnd.uniform(x0, xs):.0f}" y="{y0 + rnd.gauss(0, 34):.0f}" width="2" height="2" fill="{INK}" opacity=".35"/>' for _ in range(520))
    # чистый цифровой сигнал бота: три импульса-события
    d = f'M{xc} {y0}'; pulses = [(1230, 1330), (1430, 1530), (1630, 1730)]
    for a, b in pulses: d += f' H{a} V{y0-60} H{b} V{y0}'
    d += f' H{x1}'
    return (SVG(f'<polyline points="{" ".join(pts)}" fill="none" stroke="{INK}" stroke-width="1.6" opacity=".6"/>' + dots
                + f'<path d="{d}" fill="none" stroke="{ACC_D}" stroke-width="4"/>'
                + f'<line x1="{xs}" y1="{y0-95}" x2="{xs}" y2="{y0+70}" stroke="{INK}" stroke-dasharray="6 6" opacity=".5"/>'), pulses)

radio, pulses = RADIO()
D.slide('paper', 'существующие решения', 'рация и журнал', f"""
{P('«кто рядом с D24?»', 'pk', 32, 160, 190)}
{T(150, 240, 'Рация', 140, cls='w')}
{P('B1 · Иванов · свободен?', 'pk', 32, 700, 380)}
{T(690, 430, 'Журнал', 140, cls='w')}
{P('по прямой', 'pk', 32, 1400, 190)}
{T(1390, 240, 'Схема', 140, cls='w')}
{ARROWS(['M590 320 H620 V500 H670', 'M1300 510 H1330 V320 H1380'], INK)}
{N(597, 390, 1)}{N(1307, 390, 2)}
{P('≈2 мин', 'pa', 32, 470, 540)}{P('на глаз', 'pa', 32, 1220, 540)}
{radio}
{P('эфир рации сейчас', 'pk', 26, 140, 640)}<div class="a" style="left:1180px;width:600px;top:640px;text-align:center">{P('LineOps', 'pa', 26)}</div>
{P('шшш…', 'pg', 26, 140, 835)}{P('«прием…»', 'po', 26, 260, 835)}{P('«повторите»', 'po', 26, 640, 835)}
""" + ''.join(P(t, 'pa', 24, a - 10, 835) for (a, b), t in zip(pulses, ('вызов', 'Принял', 'в пути'))) + f"""
{GB('Сегодня — опрос по рации и выбор «по прямой» на схеме. Бот LineOps присылает вызов с маршрутом сразу нужному инженеру: ответ одной кнопкой, без эфира. Время опроса по рации — допущение, нужен хронометраж.')}
""", fan=True)

# 05 существующие решения: сравнительный анализ по критериям конкурса
cols = ['LineOps', 'Рация+журнал', 'MRO / ERP', 'FMS перрона']
rows = [('Допуски B1/B2/A и тип ВС', ['да · авто', 'вручную', 'в нарядах', 'да']),
        ('Координаты в реалтайме', ['да', 'нет', 'нет', 'да']),
        ('Маршрут по дорогам SVO', ['Дейкстра', 'нет (на глаз)', 'нет', '? (по прямой)']),
        ('Дедлайн 15 минут', ['да · авто', 'вручную', 'нет', 'нет']),
        ('Вся очередь заявок', ['Венгерский', 'нет', 'нет', 'FIFO / жадный']),
        ('Аудит и объяснение выбора', ['да · открытый', 'нет', 'нет', '?']),
        ('Автономность / браузер', ['WASM / Web', '—', 'нет (клиент)', 'нет'])]
D.slide('paper', 'существующие решения', 'сравнение', IMG('assets/dots_knight.png', 30, 160, None, 760, 'opacity:.35') + TABLE(cols, rows, x_lab=140, x0=780, cw=245, y0=220, rh=72, hl_col=0) + f"""
{P('ограничения', 'pk', 28, 140, 770)}{P('координаты симулируются', 'po', 26, 380, 772)}{P('допуски демонстрационные', 'po', 26, 790, 772)}{P('нет подключения к ТОиР', 'po', 26, 1230, 772)}
{P('вывод', 'pa', 28, 140, 840)}{T(260, 842, 'LineOps решает оперативную задачу: кого из свободных специалистов направить прямо сейчас.', 24)}
{SRC('Сравнение по открытым техническим описаниям продуктов; «?» — не удалось подтвердить функцию в открытых источниках', 985)}
""")

# 05 цель и что сделано
D.slide('night', 'решение', 'цель проекта', f"""
{IMG('assets/moon.png', 560, 560, 800, 800)}
{RINGS()}
{C(175, P('сократить', 'w', 70), 70)}
{C(290, 'время от вызова до бригады у борта,', 48)}
{C(375, 'разработав ' + P('систему диспетчеризации ОТО', 'w', 50), 50)}
{C(470, f'<span style="position:relative;display:inline-block">{P("с маршрутами по дорогам SVO", "w", 46)}<span style="position:absolute;left:calc(100% + 20px);top:50%;transform:translateY(-50%) rotate(-4deg);transform-origin:left center;white-space:nowrap;font-size:32px;color:#8B9CFF;font-family:M,monospace;font-stretch:75%;letter-spacing:.01em">*и не только :)</span></span>', 46)}
{P('диспетчер', 'pw', 44, 160, 700)}{T(160, 780, 'готовое предложение<br>вместо опроса по рации', 28, extra='line-height:1.35;text-shadow:0 0 12px #07080D')}
{C(620, P('инженер', 'pa', 44), 44)}{C(700, '<span style="background:#07080D;padding:4px 10px">вызов и маршрут<br>сразу на телефоне</span>', 28, extra='line-height:1.5')}
{P('авиакомпания', 'pw', 44, 1380, 700)}{T(1380, 780, 'меньше минут простоя<br>борта у гейта', 28, extra='line-height:1.35;text-shadow:0 0 12px #07080D')}
""")

# отсеянный вариант: перечёркнут, приглушён и слегка зашумлён
def STRUCK(txt, x, y, size=26):
    import random; rnd = random.Random(len(txt) * 7 + x + y); w = int(len(txt) * size * .56) + 22
    dots = ''.join(f'<rect x="{x + rnd.uniform(0, w):.0f}" y="{y + rnd.uniform(0, size * 1.25):.0f}" width="2" height="2" fill="{PAPER}" opacity="{rnd.choice((.7, .9))}"/>' for _ in range(int(w * .28)))
    return P(txt, 'pk', size, x, y, 'opacity:.72;text-decoration:line-through;text-decoration-thickness:3px;text-decoration-color:#8B9CFF') + SVG(dots)

# 06 решение: базовый поток — радар вокруг самолёта
def RADAR(cx=960, cy=577):
    import math as m
    o = ''.join(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" stroke="{INK}" stroke-width="1.3" opacity="{op}"/>' for r, op in ((120, .22), (210, .2), (300, .16), (390, .12)))
    o += ''.join(f'<line x1="{cx}" y1="{cy}" x2="{cx + 390 * m.cos(m.radians(a)):.0f}" y2="{cy + 390 * m.sin(m.radians(a)):.0f}" stroke="{INK}" stroke-width="1" opacity=".1"/>' for a in range(0, 360, 30))
    a0, a1, R = m.radians(-74), m.radians(-38), 320          # сектор развёртки
    o += f'<path d="M{cx} {cy} L{cx + R * m.cos(a0):.0f} {cy + R * m.sin(a0):.0f} A{R} {R} 0 0 1 {cx + R * m.cos(a1):.0f} {cy + R * m.sin(a1):.0f} Z" fill="{ACC}" opacity=".22"/>'
    o += f'<line x1="{cx}" y1="{cy}" x2="{cx + R * m.cos(a1):.0f}" y2="{cy + R * m.sin(a1):.0f}" stroke="{ACC_D}" stroke-width="2.5"/>'
    pts = [(210, 200, 0), (300, 150, 0), (300, 330, 0), (120, 20, 0), (390, 100, 0), (210, 260, 0), (300, 245, 0), (390, 215, 0), (120, 150, 0), (210, 40, 0)]
    for r, a, _ in pts:
        px, py = cx + r * m.cos(m.radians(a)), cy + r * m.sin(m.radians(a)); o += f'<circle cx="{px:.0f}" cy="{py:.0f}" r="7" fill="{INK}" opacity=".7"/>'
    px, py = cx + 210 * m.cos(m.radians(-55)), cy + 210 * m.sin(m.radians(-55))          # выбранный инженер
    o += f'<line x1="{px:.0f}" y1="{py:.0f}" x2="{cx}" y2="{cy - 40}" stroke="{ACC_D}" stroke-width="3" stroke-dasharray="8 8"/>'
    o += f'<circle cx="{px:.0f}" cy="{py:.0f}" r="20" fill="none" stroke="{ACC_D}" stroke-width="2"/><circle cx="{px:.0f}" cy="{py:.0f}" r="34" fill="none" stroke="{ACC_D}" stroke-width="1.5" opacity=".5"/><circle cx="{px:.0f}" cy="{py:.0f}" r="9" fill="{ACC_D}"/>'
    return SVG(o) + P('B1 · 4,5 мин', 'pa', 24, int(px) - 70, int(py) + 40)
# 06 решение: базовый поток
D.slide('paper', 'решение', 'базовый поток', f"""
<div class="a" style="left:560px;top:150px;font-size:44px;color:#9A9AA6">{{</div>
{P('дефект', 'pg', 26, 610, 160)}{P('ATA 32 · шасси и тормоза → нужен B1', 'pg', 26, 760, 160)}
{P('стоянка', 'pk', 26, 610, 220)}{P('73 · Airbus A330-300', 'pk', 26, 760, 220)}
<div class="a" style="left:1360px;top:210px;font-size:44px;color:#9A9AA6">}}</div>
{ARROWS(['M960 268 V298'], INK)}
{IMG('assets/ascii_plane_top.png', 680, 300, 560, None, 'opacity:.75')}
{T(160, 340, 'Допуск', 84, cls='w')}{P('B1 · допущен на A330', 'pa', 28, 170, 440)}{STRUCK('B2 · неверная категория', 170, 500)}{STRUCK('B1 · нет допуска на A330', 170, 548)}{STRUCK('B1 · отметка истекла', 170, 596)}
{T(1290, 340, 'Кандидаты', 84, cls='w')}{P('статус', 'pk', 30, 1300, 440)}{P('загрузка', 'pk', 30, 1450, 440)}{P('усталость', 'pk', 30, 1300, 500)}
{T(160, 700, 'Маршрут', 84, cls='w')}{P('Дейкстра', 'po', 30, 170, 800)}{P('пешком · машина', 'po', 30, 170, 860)}
{T(1290, 700, 'Назначение', 84, cls='w')}{P('≤ 15 мин', 'pa', 30, 1300, 800)}{P('венгерский алгоритм', 'pa', 30, 1300, 860)}
{ARROWS(['M700 600 H660 V380 H620', 'M1220 600 H1260 V380 H1282', 'M1220 640 H1260 V740 H1282', 'M700 640 H660 V740 H650'], INK)}
{N(637, 455, 1)}{N(1237, 455, 2)}{N(637, 665, 3)}{N(1237, 665, 4)}
""", fan=True)

# 07 пример: St-204, B1 у ПТО-2
WALK = ['PTO_2', 'WAY_S_MID', 'WAY_S_EAST', 'WAY_AK1', 'STAND_204']
PARK = ['PTO_2', 'PARKING_2', 'WAY_S_MID', 'WAY_S_EAST', 'WAY_AK1', 'STAND_204']
LW = route_len(WALK); assert LW == 780 and route_len(PARK[:2]) == 50 and route_len(PARK[1:]) == 780
TUN = next(d for a, b, t, d in EDGES if t == 'TUNNEL')

# 08 алгоритм: матрица стоимости + лексикографический порядок
REQ = [('AOG · D24', 'B1'), ('URGENT · C25', 'B2'), ('ROUTINE · B12', 'B1'), ('ROUTINE · E38', 'A')]
WRK = ['B1·1', 'B1·2', 'B2·1', 'A·1', 'B1·3']
COST = [[4, 7, None, None, 3], [None, None, 6, None, None], [2, 5, None, None, 9], [9, 6, None, 3, 8]]
PICK = {(0, 4), (1, 2), (2, 0), (3, 3)}
def matrix():
    x0, y0, cw, ch = 470, 250, 122, 128
    o = ''.join(P(w, 'pk', 26, x0 + j * cw + 14, y0 - 60) for j, w in enumerate(WRK))
    for i, (r, q) in enumerate(REQ):
        o += T(140, y0 + i * ch + 28, r, 26) + P(q, 'pa', 24, 390, y0 + i * ch + 70)
        for j in range(5):
            v = COST[i][j]; on = (i, j) in PICK
            st = f'background:{ACC};' if on else ('border:2px solid #0A0A10;' if v is not None else 'border:2px dashed rgba(10,10,16,.25);')
            o += f'<div class="a" style="left:{x0+j*cw+4}px;top:{y0+i*ch+4}px;width:{cw-8}px;height:{ch-8}px;{st}display:flex;align-items:center;justify-content:center;font-size:28px">{"—" if v is None else f"{v} мин"}</div>'
    return o
LEX = [('1', 'приоритет', 'AOG › URGENT › ROUTINE'), ('2', 'уровень', 'точный допуск ≤ 15 мин › старший › дольше 15'),
       ('3', 'ETA', 'по графу дорог: пешком, машина, автопарк'), ('4', 'tie-break', 'усталость, защита баз, загрузка')]
D.slide('tint', 'преимущества решения', 'алгоритм', IMG('assets/ascii_brain.png', 330, 150, 1260, None, 'opacity:.42') + matrix() + T(140, 790, 'матрица стоимости · венгерский алгоритм', 28) + ''.join(
    N(1130, 190 + i * 175, n) + P(a, 'pk' if i < 3 else 'po', 38, 1200, 188 + i * 175) + T(1200, 252 + i * 175, b, 26, extra='width:580px;line-height:1.25')
    for i, (n, a, b) in enumerate(LEX)) + ARROWS(['M1153 245 V355', 'M1153 420 V530', 'M1153 595 V705'], INK) + GB(
    'Заявки и свободные сотрудники образуют матрицу; алгоритм Куна — Манкреса назначает сразу всю очередь. Стоимость лексикографическая: усталость не перевешивает время. Цифры матрицы — схема для пояснения.'))

# 09 сложные случаи
CLEAR = [2.5, 2.1, 3.7, 1.7, 3.9, 6.0]; SNOW = [3.7, 2.9, 5.7, 2.3, 6.1, 9.6]; ST6 = ['130', '146', '18', '40', '102A', '95']
def crew():
    rows = [('Кузнецов В. П.', 'B1', 2.9), ('Попов Е. В.', 'B1', 2.9), ('Александров Б.', 'A', 2.9)]
    x0, sc, o = 1050, 52, ''
    for i, (n, q, t) in enumerate(rows):
        y = 724 + i * 60
        o += T(700, y + 4, n, 26) + P(q, 'pa' if q == 'B1' else 'pw', 22, 960, y + 5)
        o += f'<div class="a" style="left:{x0}px;top:{y}px;width:{t*sc:.0f}px;height:42px;background:{ACC if q=="B1" else "#ECECF2"};color:#0A0A10;font-size:24px;line-height:42px;text-align:center">{ru(t)}</div>'
    xe = x0 + 2.9 * sc
    o += f'<div class="a" style="left:{xe:.0f}px;top:714px;width:3px;height:178px;background:#ECECF2"></div>'
    return o
def snow():
    x, y, h, bw, o = 1300, 540, 300, 80, ''
    for i in range(6):
        bx = x + i * bw
        for j, (v, c) in enumerate(((CLEAR[i], FG_N), (SNOW[i], ACC))):
            bh = h * v / 11.5; rx = bx + 4 + j * 34
            o += f'<rect x="{rx:.0f}" y="{y+h-bh-40:.0f}" width="30" height="{bh:.0f}" fill="{c}"/><text x="{rx+15:.0f}" y="{y+h-bh-46:.0f}" text-anchor="middle" font-size="16" fill="{FG_N}">{ru(v)}</text>'
        o += f'<text x="{bx+34:.0f}" y="{y+h-8}" text-anchor="middle" font-size="20" fill="{FG_N}">{ST6[i]}</text>'
    o += f'<line x1="{x}" y1="{y+h-40}" x2="{x+6*bw}" y2="{y+h-40}" stroke="{FG_N}" opacity=".5"/>'
    return SVG(o)
D.slide('deep', 'результат проекта', 'сложные случаи', f"""
{IMG('assets/art_hourglass.png', 840, 110, 240, None, 'opacity:.95')}
{P('60 с на ответ', 'pa', 28, 590, 330)}{ARROWS(['M820 352 H830'], FG)}{T(590, 385, 'без ответа вызов<br>уходит другому', 22, cls='mut', extra='line-height:1.3')}
{P('закрыт участок', 'pa', 24, 590, 485)}{T(590, 530, 'маршруты и ETA<br>пересчитаны', 22, cls='mut', extra='line-height:1.3')}
{P('AOG', 'pa', 56, 140, 170)}{T(140, 270, 'один B1 на всю смену', 34, cls='mut')}
{P('ROUTINE · рядом', 'pw', 30, 140, 360)}{P('AOG · далеко', 'pa', 30, 140, 440)}
{ARROWS(['M230 490 V565'], FG)}
{T(140, 580, 'специалист уходит<br>на AOG', 40, extra='line-height:1.2')}
{T(140, 720, 'плановый вызов ждёт с причиной:<br>«нет свободного Cat B1»', 26, cls='mut', extra='line-height:1.35')}
{P('ATA 72', 'pa', 56, 700, 640)}{T(960, 652, '2×B1 + A', 30, cls='mut')}
{crew()}
{P('снегопад', 'pa', 56, 1300, 170)}{T(1300, 270, 'ETA, мин · B1, URGENT', 28, cls='mut')}
{P('ясно', 'pw', 28, 1300, 330)}{P('снег', 'pa', 28, 1300, 385)}{T(1400, 387, '×1,3–1,5', 36)}
{T(1300, 445, 'все 6 вызовов ≤ 15 мин', 28, cls='mut')}
{snow()}
{GB('Сценарии 6, 4 и 7: AOG получает дефицитного специалиста; бригада ATA 72 с ETA 2,9 мин по последнему прибывшему (интуитивно 7,3); снегопад замедляет пешего до 3,5 км/ч и машину до 12.')}
""")

# 10 продукт
D.slide('night', 'результат проекта', 'система в действии', f"""
{IMG('assets/art_thinker.png', 650, 255, 470, None, 'opacity:1')}
{T(140, 150, 'Предлагает ' + A('быстрейшего') + '<br>инженера нужного допуска', 40, extra='line-height:1.25')}
{T(1080, 150, 'Предупреждает, если никто<br>не успевает ' + A('за 15 минут'), 40, extra='line-height:1.25;text-align:right;width:700px')}
{P('Граф дорог SVO', 'pw', 52, 140, 520)}{P('Допуски по типу ВС', 'pw', 52, 140, 620)}{P('Деталь со склада ЗИП', 'pw', 52, 140, 720)}{P('Закрытия на смене', 'pw', 52, 140, 820)}
{P('Приложение инженера', 'pa', 52, 1010, 540)}{P('Бот в Telegram', 'pa', 52, 1300, 640)}{P('LineOps Copilot', 'pa', 52, 1080, 740)}{P('Тревога AOG', 'pa', 52, 1400, 840)}
{SRC('142 стоянки SVO (713 вершин, 803 ребра) · 149 позиций каталога (76 с MEL) · 179 фраз LineOps Copilot · конструктор аэропорта и API', 985)}
""")

# 11 проверка
# 11 проверка: журнал npm run report (14 строк) + рост числа тестов
JOURNAL = [('Одиночные ', 'вызовы', ': 142 стоянки × B1/B2/A'), ('Иная расстановка + ', 'усталость', ''), ('Несколько вызовов ', 'подряд', ''), ('Бригада ', 'ATA 72', ' (2×B1 + A)'),
           ('Кадровый ', 'дефицит', ''), ('', 'AOG', ' получает дефицитного'), ('', 'Снегопад', ''), ('Нет кандидата в ', '15 минут', ''), ('Спецтранспорт с ', 'автопарка', ''),
           ('Очередь ', '200 заявок', ''), ('Допуск: нет допуска на ', 'тип ВС', ''), ('Допуск: просрочена ', 'отметка', ''), ('Допуск: ', 'единственный', ' допущенный'),
           ('Допуски: ', 'вся смена', ', 426 расчётов')]
def journal(x=140, y0=186, rh=48):
    o = ''
    for i, (a, k, b) in enumerate(JOURNAL):
        y = y0 + i * rh; acc = i >= 10
        o += P('✓', 'pa' if acc else 'pk', 28, x, y) + T(x + 58, y + 2, f'{i+1:02d}', 30) + T(x + 126, y + 2, f'{a}<span class="p po" style="display:inline-block;white-space:nowrap;padding:0 .22em;font-size:.96em">{k}</span>{b}', 30, extra='white-space:nowrap')
        o += T(x + 880, y + 4, SCEN[i][3].split()[0].replace('.', ',') + ' мс', 26, cls='mut', extra='width:150px;text-align:right')
        o += HLINE(x, y + rh - 6, 1040, .12)
    return o
def growth_chart(x=1230, y=200, w=500, h=250):
    H = json.load(open(os.path.join(HERE, 'tests_history.json'))); vmax = max(v for _, v in H) * 1.05
    X = lambda k: x + k * w / (len(H) - 1); Y = lambda v: y + h - h * v / vmax
    o = ''.join(f'<line x1="{x}" y1="{Y(v):.0f}" x2="{x+w}" y2="{Y(v):.0f}" stroke="{INK}" opacity=".12"/><text x="{x-10}" y="{Y(v)+6:.0f}" text-anchor="end" font-size="18" fill="{INK}">{v}</text>' for v in (0, 500, 1000))
    pts = ' '.join(f'{X(k):.0f},{Y(v):.0f}' for k, (d, v) in enumerate(H))
    o += f'<polyline points="{pts}" fill="none" stroke="{ACC_D}" stroke-width="5"/>'; dates = ''
    for k, (d, v) in enumerate(H):
        o += f'<circle cx="{X(k):.0f}" cy="{Y(v):.0f}" r="8" fill="{ACC}" stroke="{INK}" stroke-width="2"/>'
        # Подпись даты — у каждой второй точки и у последней: при 9+ точках подписи иначе наползают
        if k % 2 == 0 or k == len(H) - 1: dates += P(d, 'pk' if k < len(H) - 1 else 'pa', 22, int(X(k)) - 40, y + h + 14)
    return SVG(o) + dates
D.slide('paper', 'польза и ценность', 'контрольные тесты', IMG('assets/dots_einstein.png', 1180, 50, 720, None, 'opacity:.45;transform:scaleX(-1)') + f"""
{P('npm run report', 'pk', 22, 140, 118)}{P('01–10 из задания', 'po', 22, 400, 118)}{P('11–14 допуски: сверх задания', 'pa', 22, 640, 118)}{T(1000, 156, 'макс. расчёт', 20)}
""" + journal() + f"""
{T(1230, 120, 'число автотестов с 10.09', 24)}
""" + growth_chart() + f"""
{T(1230, 555, '143+207', 64, cls='w')}{T(1230, 650, 'Vitest + Go', 22)}
{T(1585, 555, f'{len(SCEN)}/{len(SCEN)}', 72, cls='w')}{T(1585, 650, 'сценариев', 22)}
{P(f'{ru(MAXMS)} мс', 'pa', 64, 1230, 730)}{T(1230, 815, 'расчёт, очередь 200 заявок<br>регламент &lt; 10 с', 22, extra='line-height:1.3')}
{GB('npm run report: сценарии на реальном ядре computeDispatchPlan, seed 20260930. Рост числа тестов — по коммитам: vitest на каждой версии.')}
""")

# 12 метрики
def metrics_chart():
    x, y, w, h, vmax = 840, 300, 940, 380, 18
    ser = [(lambda r: float(r[3]), '#9A9AA6'), (lambda r: float(r[2]), INK), (lambda r: float(r[1]), ACC)]
    labs = ['полная смена\n12 заявок', 'урезанная\n12 заявок', 'урезанная\n20 заявок', 'малая смена\n25 заявок']
    gw, bw, o = w / 4, 62, ''
    for i, r in enumerate(LOAD):
        gx = x + i * gw + (gw - bw * 3 - 8 * 2) / 2
        for j, (f, c) in enumerate(ser):
            v = f(r); bh = h * v / vmax; rx = gx + j * (bw + 8)
            o += f'<rect x="{rx:.0f}" y="{y+h-bh:.0f}" width="{bw}" height="{bh:.0f}" fill="{c}"/><text x="{rx+bw/2:.0f}" y="{y+h-bh-10:.0f}" text-anchor="middle" font-size="19" fill="{INK}">{ru(v)}</text>'
        for k, line in enumerate(labs[i].split('\n')):
            o += f'<text x="{x+i*gw+gw/2:.0f}" y="{y+h+36+k*28}" text-anchor="middle" font-size="22" fill="{INK}">{line}</text>'
    o += f'<line x1="{x}" y1="{y+h}" x2="{x+w}" y2="{y+h}" stroke="{INK}" stroke-width="2"/>'
    return SVG(o)
ICONS = [('react', 160, 860), ('typescript', 640, 610), ('vite', 1640, 120), ('nodedotjs', 1700, 760), ('docker', 470, 120),
         ('sqlite', 760, 830), ('telegram', 1230, 830), ('tailwindcss', 1500, 840), ('githubactions', 40, 600), ('vitest', 640, 380), ('python', 1180, 110)]
ICON_BG = IMG('assets/ascii_python_big.png', 120, 120, 900, None, 'opacity:.3')
sla = round(float(LOAD[2][4]) - float(LOAD[2][5]), 1)
d_eta = round(float(LOAD[2][2]) - float(LOAD[2][1]), 1)
gw = 940 / 4
D.slide('paper', 'польза и ценность', f'{int(FASTER)+int(SAME)+int(SLOWER)} назначений', ICON_BG + f"""
{P(ru(ETA_INT), 'pk', 96, 140, 180)}{T(400, 195, '→', 80)}{P(ru(ETA_LO), 'pa', 96, 500, 180)}
{T(140, 330, 'средний ETA к борту, мин<br>«интуитивный» выбор → LineOps', 28, extra='line-height:1.3')}
{P(FASTER, 'pa', 64, 140, 450)}{T(140, 540, 'быстрее', 28)}{P(SAME, 'pk', 64, 340, 450)}{T(340, 540, 'так же', 28)}{P(SLOWER, 'po', 64, 540, 450)}{T(540, 540, 'медленнее', 28)}
{T(140, 640, 'выборов, недопустимых<br>по допуску на тип ВС:', 28, extra='line-height:1.3')}
{P(f'{BAD} из {BADN}', 'pk', 56, 140, 740)}{T(450, 745, '→', 52)}{P(f'0 из {BADN}', 'pa', 56, 530, 740)}
{T(840, 170, 'при дефиците персонала: средний ETA, мин', 28)}
{P('по прямой', 'pg', 22, 840, 222)}{P('по графу', 'pk', 22, 1010, 222)}{P('LineOps', 'pa', 22, 1170, 222)}
{metrics_chart()}
{P(f'20 заявок: +{ru(sla)} п.п. SLA ≤ 15 мин', 'pa', 24, int(840 + 2 * gw - 60), 262)}
{GB(f'Выигрыш в пути на вызов всего {ru(GAIN_PATH)} мин: в {SAME} случаях из {int(FASTER)+int(SAME)+int(SLOWER)} ближайший по прямой и так ближайший по дорогам. Эффект растёт с дефицитом: при 20 заявках на урезанную смену ETA −{ru(d_eta)} мин.')}
""", fan=True)

# 13 экономика: docs/economics/ECONOMICS_REAL.md, минимальный пилот в одном SVO
ECO_REAL = [(a_, b_, f'{v[1] / 1e6:.1f}'.replace('.', ',') + ' млн ₽', v[2], k) for a_, b_, v, k in ECO]
ECO_HTML = ''.join(
    P(a_, k, 34, 140 + i * 560, 170) + T(140 + i * 560, 240, b_, 26, cls='mut')
    + T(140 + i * 560, 310, v, 72, cls='w') + T(140 + i * 560, 400, 'в год · окупаемость ' + pay, 26)
    for i, (a_, b_, v, pay, k) in enumerate(ECO_REAL))
D.slide('night', 'экономика проекта', 'хаб SVO', IMG('assets/ascii_bitcoin.png', 460, 90, 1000, None, 'opacity:.2') + ECO_HTML + f"""
<div class="a" style="left:140px;top:490px;width:1640px;padding:22px 28px;border:2px dashed #ECECF2;font-size:30px;line-height:1.5">
эффект за год = 790 техзадержек в SVO × сокращение × {P('3 500 ₽/мин', 'pa', 30)}<br>
<span class="mut">задержек и стоимость минуты: открытые данные Аэрофлота, Минтранса и EUROCONTROL</span></div>
{T(140, 690, 'рация и допуски — гипотезы: проверяются хронометражем в первый месяц пилота', 26, cls='mut')}
{P('CAPEX', 'po', 34, 140, 770)}{T(300, 765, '12,9 млн ₽', 56, cls='w')}{P('OPEX', 'po', 34, 760, 770)}{T(900, 765, '2,6 млн ₽/год', 56, cls='w')}
{GB('По измеренному выигрышу пилот в одном SVO окупается долго. Смысл LineOps: убрать ручной поиск по рации и ошибки допуска. Первый шаг пилота — хронометраж смены.')}
""")

# 14 реализация проекта: стейкхолдеры, этапы пилота, дорожная карта и запрос к жюри
c1 = f"""<div class="a" style="left:140px;top:170px;width:490px;height:630px;border:2px solid #0A0A10;padding:22px 24px;background:rgba(255,255,255,.6)">
{P('заинтересованные стороны', 'pk', 26)}
<div style="margin-top:20px">{P('ПАО «Аэрофлот»', 'pa', 26)}
<div style="font-size:23px;line-height:1.35;margin:8px 0 16px;color:#0A0A10">Соблюдение расписания (OTP), сокращение штрафов за задержки у гейта, исключение ошибок допусков инженеров.</div>
{P('АО «МАШ» · Шереметьево', 'pw', 26)}
<div style="font-size:23px;line-height:1.35;margin:8px 0 16px;color:#0A0A10">Безопасность и оптимизация трафика спецтранспорта на перроне, повышение оборачиваемости стоянок ВС.</div>
{P('Провайдеры ТОиР · «А-Техникс»', 'pw', 26)}
<div style="font-size:23px;line-height:1.35;margin:8px 0 0;color:#0A0A10">Снижение стресса диспетчеров ОТО, прозрачный хронометраж и аудит смены, защита от перегрузки бригад.</div>
</div></div>"""

c2 = f"""<div class="a" style="left:660px;top:170px;width:530px;height:630px;border:2px solid #0A0A10;padding:22px 24px;background:rgba(255,255,255,.6)">
{P('этапы пилотного запуска', 'pk', 26)}
<div style="margin-top:20px">
<div style="margin-bottom:16px"><span class="p pa" style="font-size:22px;font-weight:600">Этап 1 · 1 мес.</span>
<div style="font-size:23px;line-height:1.35;color:#0A0A10;margin-top:6px"><b>Полевой хронометраж смены:</b> замер времени радиопоиска и реального движения инженеров по перрону SVO; калибровка графа.</div></div>
<div style="margin-bottom:16px"><span class="p pa" style="font-size:22px;font-weight:600">Этап 2 · 2 мес.</span>
<div style="font-size:23px;line-height:1.35;color:#0A0A10;margin-top:6px"><b>Shadow mode пульта:</b> параллельная работа LineOps в диспетчерской ОТО без вмешательства; сверка назначений с ручным выбором.</div></div>
<div><span class="p pa" style="font-size:22px;font-weight:600">Этап 3 · 3 мес.</span>
<div style="font-size:23px;line-height:1.35;color:#0A0A10;margin-top:6px"><b>Мобильные терминалы:</b> опытная эксплуатация на одной смене (терминал B/C): 15 инженеров с ботом @lineops_bot и PWA; шлюз AODB.</div></div>
</div></div>"""

c3 = f"""<div class="a" style="left:1220px;top:170px;width:560px;height:630px;border:2px solid #0A0A10;padding:22px 24px;background:rgba(255,255,255,.6)">
{P('перспективы и запрос', 'pk', 26)}
<div style="margin-top:18px">
<div style="font-size:23px;font-weight:600;color:#0A0A10;margin-bottom:6px">Дорожная карта развития:</div>
<div style="font-size:22px;line-height:1.35;color:#0A0A10;margin-bottom:16px">
• <b>3–6 мес:</b> интеграция с телематикой ГЛОНАСС на перронных спецавтомобилях<br>
• <b>6–12 мес:</b> импорт топологий других хабов РФ (Пулково, Толмачёво) через OSM<br>
• <b>1–2 года:</b> предиктивная расстановка бригад по прогнозу прилётов
</div>
<div style="border-top:1px dashed #0A0A10;margin:12px 0"></div>
<div style="font-size:23px;font-weight:600;color:#0A0A10;margin-bottom:6px">Запрос к жюри и индустрии:</div>
<div style="font-size:22px;line-height:1.35;color:#0A0A10">
• Доступ к обезличенным логам смен ОТО для точной калибровки нормативов<br>
• Экспертные консультации инженеров ОТО «Аэрофлота» по регламентам ВС<br>
• Согласование пилотной зоны в терминальном комплексе Шереметьево
</div>
</div></div>"""

D.slide('paper', 'реализация проекта', 'пилот и перспективы', c1 + c2 + c3 + f"""
{GB('LineOps готов к пилотному внедрению: ядро автономно, модульно, развернуто на стенде charg3d.ru/lineops. План согласован с регламентами ОТО хаба SVO.')}
""")

# 15 финал: сверху Брянск, слева команда, в середине логотип LineOps, справа снизу исходники
QS = 170
_lg_w = 1380; _lg_x = 60; _lg_y = 440                         # оригинальный лого (docs/brand/lockup-on-light.png, 1197×297): крупно, слева
_lg_h = _lg_w * 297 / 1197
AX = 1540                                                     # правая колонка — авторы
D.slide('paper', '', '', f"""
{IMG('assets/bg_takeoff.png', 0, 0, 1920, 1080)}
{T(0, 70, P('Брянск', 'pa', 64), 64, extra='width:1920px;text-align:center')}
{T(0, 178, 'Лицей № 27', 34, cls='mut', extra='width:420px;margin-left:750px;text-align:center;letter-spacing:.18em;background:rgba(244,245,241,.9);padding:4px 0;border-radius:6px')}
{P('исходники', 'pw', 24, 100, 70)}{QR('https://github.com/dimk-charg3d/lineops', 100, 116, QS)}
{T(100, 296, 'исходный код<br>github.com/dimk-charg3d/lineops', 17, cls='mut', extra='width:400px;line-height:1.3')}
{P('прод', 'pa', 24, 1650, 70)}{QR('https://charg3d.ru/lineops/', 1650, 116, QS)}
{T(1520, 296, 'работающий продакшн<br>charg3d.ru/lineops', 17, cls='mut', extra='width:300px;text-align:right;line-height:1.3')}
{IMG('assets/logo_lineops_orig.png', _lg_x, _lg_y, _lg_w)}
{T(_lg_x, _lg_y + int(_lg_h) + 30, 'диспетчер линейного ТО · Шереметьево', 32, cls='mut', extra='width:1380px;text-align:center;background:rgba(244,245,241,.88);padding:6px 0;border-radius:6px')}
{P('команда', 'pa', 30, AX, 400)}
{T(AX, 480, 'Дмитрий<br>Фастовец', 44, extra='line-height:1.1')}{T(AX, 585, 'архитектура и разработка', 22, cls='mut')}
{T(AX, 665, 'Матвей<br>Глушенков', 44, extra='line-height:1.1')}{T(AX, 770, 'алгоритмика и анализ', 22, cls='mut')}
{T(AX, 850, 'Мария<br>Козлова', 44, extra='line-height:1.1')}{T(AX, 955, 'предметная область', 22, cls='mut')}{T(AX, 985, 'и требования', 22, cls='mut')}
""")

# ================= приложение =================
def BOX(x, y, w, h, title, lines, kind='pk', dash=False):
    st = f'border:2px {"dashed" if dash else "solid"} #0A0A10;'
    body = ''.join(f'<div style="font-size:26px;line-height:1.35;margin-top:6px">{l}</div>' for l in lines)
    return f'<div class="a" style="left:{x}px;top:{y}px;width:{w}px;height:{h}px;{st}padding:14px 18px;background:rgba(255,255,255,.55)">{P(title, kind, 30)}{body}</div>'

# A1 стек и архитектура
D.slide('tint', 'приложение', 'стек и архитектура', f"""
{IMG('assets/ascii_server.png', 745, 215, 440, None, 'opacity:.3')}{IMG('assets/ascii_gear.png', 1335, 255, 430, None, 'opacity:.28')}{IMG('assets/ascii_react.png', 140, 215, 90, None, 'opacity:.3')}{IMG('assets/ascii_telegram.png', 140, 625, 90, None, 'opacity:.3')}{IMG('assets/ascii_docker.png', 1700, 790, 70, None, 'opacity:.3')}
{BOX(140, 170, 470, 210, 'диспетчерская', ['React 19 · TypeScript', 'Vite · Tailwind CSS', 'карта: Canvas 2D'])}
{BOX(140, 410, 470, 170, 'приложение инженера', ['PWA, работает офлайн', 'вызов · маршрут · «Принял»'])}
{BOX(140, 610, 470, 170, 'бот в Telegram', ['вызов с маршрутом', 'тревога AOG, пульт'])}
{BOX(730, 170, 470, 610, 'сервер смены', ['Node 22 (3 завис.: ws, pg, resvg)', 'engine-go/ (Go-ядро и сервер)', 'ShiftEngine: часы, граф, назначение', '<b>SQLite / PostgreSQL (11 таблиц)</b>:', 'commands · decisions · snapshots · events', 'снимок смены каждые 10 с · права на сервере'], 'pa')}
{BOX(1320, 170, 460, 610, 'ядро · TS + Go', ['computeDispatchPlan · венгерский алгоритм', 'Дейкстра: SVO 142 ст. (713/803)', 'допуски: категория, тип ВС, срок', '149 позиций каталога (76 с MEL)', '179 фраз LineOps Copilot', 'единый алгоритм в браузере и на сервере'], 'pk')}
{ARROWS(['M610 270 H730', 'M610 495 H730', 'M610 695 H730', 'M1200 475 H1320'], INK)}
{T(618, 236, 'WS', 22, cls='mut')}{T(618, 460, 'WS', 22, cls='mut')}{T(618, 660, 'WS', 22, cls='mut')}
{P('Docker', 'pk', 26, 140, 830)}{P('CI → GHCR', 'pk', 26, 300, 830)}{P('nginx', 'pk', 26, 500, 830)}{P('143 Vitest + 207 Go', 'pa', 26, 640, 830)}{P(f'≈{ru(round(TS_LOC / 1000, 1))} тыс. строк TS', 'pa', 26, 990, 830)}{P(f'{COMMITS} коммитов с {FIRST[8:]}.{FIRST[5:7]}', 'po', 26, 1310, 830)}
{GB('Одно ядро в двух местах: без сервера смена идёт во вкладке (демо), с сервером он единственный источник истины. Граница: восстановление — с последнего снимка, до 10 с движения теряется.')}
""", no='A1')

# A2 14 сценариев: ASCII-карта SVO фоном, бары времени расчёта
_am, _, _ = AMAP(560, 190, 1100, fs=20, cw=13, ch=22)
_am = _am.replace('style="left:0px;top:0px;', 'style="opacity:.2;left:0px;top:0px;', 1)
def _ms(ms): return float(ms.split()[0])
D.slide('paper', 'приложение', '14 контрольных сценариев', _am + T(1700, 150, 'мс, макс.', 22) + ''.join(
    P(f'{n:02d}', 'pa' if n > 10 else 'pk', 24, 140, 176 + (n - 1) * 56) + T(240, 178 + (n - 1) * 56, name.replace(', остальные свободны, но не допущены', ', остальные не допущены'), 27)
    + f'<div class="a" style="left:1330px;top:{184 + (n - 1) * 56}px;width:{max(6, _ms(ms) / MAXMS * 230):.0f}px;height:26px;background:{ACC if n > 10 else INK}"></div>'
    + P('пройден', 'pk', 22, 1580, 182 + (n - 1) * 56) + T(1730, 178 + (n - 1) * 56, ms.split()[0].replace('.', ','), 27)
    + HLINE(140, 226 + (n - 1) * 56, 1640, .12)
    for n, name, _, ms in SCEN) + SRC('npm run report (seed 20260930) · docs/contest/Результаты_контрольных_тестов.md · 01–10 — задание, 11–14 — допуски на тип ВС (добавлены командой)', 985), no='A2')

# A3 методика экономики
ECO_TXT = [f'{ru(round(v[0], 2))} мин · ' + f'{v[1]/1e6:.1f}'.replace('.', ',') + ' млн ₽/год · ' + v[2] for _, _, v, _ in ECO]
PAR = [('Рейсов Аэрофлота в год', '172 720 (2025)', 'годовой отчёт ПАО «Аэрофлот» за 2025 год [1]'),
       ('Вылетов из SVO', '≈ 200 в сутки → 73 000 в год', 'пресс-служба Аэрофлота'),
       ('Задерживается рейсов', '10,7% (пунктуальность 89,3%)', 'годовой отчёт 2025, КПЭ [1]'),
       ('Доля техпричин', f'10,1% → {TECH_DELAYS} техзадержек в год', 'Минтранс, 2026 [2]'),
       ('Стоимость минуты задержки', '3 500 ₽ (1 000–15 000)', 'EUROCONTROL с российскими поправками [3]'),
       ('Выигрыш в пути', f'{ru(BASE_GAIN)} мин на техзадержку', 'измерено: npm run report'),
       ('Рация · ошибка допуска', f'{ru(RADIO_GAIN).rstrip("0").rstrip(",")} мин · {ru(LIC_GAIN)} мин', 'гипотезы, нужен хронометраж смены'),
       ('CAPEX · OPEX', '12,9 млн · 2,6 млн ₽/год', 'рынок 2026, минимальный пилот')]
D.slide('tint', 'приложение', 'методика экономики', IMG('assets/ascii_ruble_d.png', 1100, 90, 760, None, 'opacity:.16') + ''.join(
    T(140, 178 + i * 66, a, 27) + T(740, 178 + i * 66, P(b, 'pk' if 'допущение' not in c and 'оценка' not in c else 'po', 25), 25) + T(1330, 182 + i * 66, c, 22, cls='mut', extra='width:470px;line-height:1.2')
    + HLINE(140, 232 + i * 66, 1640, .12) for i, (a, b, c) in enumerate(PAR)) + f"""
{T(140, 700, f'эффект за год = {TECH_DELAYS} техзадержек × сокращение задержки × 3 500 ₽', 24)}{T(140, 735, 'окупаемость, мес. = CAPEX / ((эффект за год − OPEX) / 12)', 24)}
{P('измерено', 'pk', 24, 140, 780)}{T(470, 782, ECO_TXT[0], 24)}
{P('+ рация', 'pa', 24, 140, 830)}{T(470, 832, ECO_TXT[1], 24)}
{P('+ допуски', 'po', 24, 140, 880)}{T(470, 882, ECO_TXT[2], 24)}
{SRC('[1] Годовой отчёт ПАО «Аэрофлот» за 2025 год, ir.aeroflot.ru · [2] Минтранс через «Коммерсантъ», 09.10.2026, kommersant.ru/doc/9009574 · [3] EUROCONTROL Standard Inputs, ed. 10. Расчёт — docs/economics/ECONOMICS_REAL.md; выигрыш в пути измерен (' + ru(BASE_GAIN) + ' мин), рация и допуски — гипотезы', 950)}
""", no='A3')

# A4 допуски, геолокация, ПДн
D.slide('paper', 'приложение', 'допуски, геолокация и ПДн', f"""
{IMG('assets/ascii_pin.png', 760, 250, 480, None, 'opacity:.3')}{IMG('assets/ascii_shield.png', 1380, 640, 330, None, 'opacity:.3')}
{P('допуски', 'pa', 38, 140, 170)}
{P('WRONG_CATEGORY', 'pk', 24, 140, 250)}{T(140, 296, 'неверная категория B1/B2/A', 26, cls='mut')}
{P('NO_TYPE_RATING', 'pk', 24, 140, 360)}{T(140, 406, 'нет допуска на тип ВС', 26, cls='mut')}
{P('EXPIRED', 'pk', 24, 140, 470)}{T(140, 516, 'просрочена отметка', 26, cls='mut')}
{P('«отметка B1 на A350 истекла 2026-09-30»', 'po', 22, 140, 600)}
{T(140, 660, 'Одна функция evaluateWorker для назначения, маршрутов, готовности и панели «почему не он». Допуски в демо — синтетический набор, не данные авиакомпании.', 24, cls='mut', extra='width:520px;line-height:1.35')}
{P('геолокация', 'pa', 38, 720, 170)}{T(985, 180, 'промышленная версия', 26, cls='mut')}
{T(720, 250, '<b>сотрудник</b> — смартфон: ГЛОНАСС/GPS на перроне, Wi-Fi/BLE в ангарах, раз в 5–10 с', 25, extra='width:520px;line-height:1.3')}
{T(720, 370, '<b>машина</b> — бортовой ГЛОНАСС-трекер, раз в 5 с; нет данных — стоит на автопарке', 25, extra='width:520px;line-height:1.3')}
{T(720, 490, '<b>борт</b> — стоянка из суточного плана и AODB; нет данных — диспетчер указывает вручную', 25, extra='width:520px;line-height:1.3')}
{T(720, 610, '<b>статус</b> — «Принял», «На месте», «Работы завершены»', 25, extra='width:520px;line-height:1.3')}
{P('данные', 'pa', 38, 1340, 170)}
{T(1340, 250, 'В прототипе координаты <b>имитируются</b>: симуляция, ручной ввод, клик по карте.', 25, extra='width:440px;line-height:1.3')}
{T(1340, 390, 'Точность ≈10 м: ошибка даёт секунды пути, решение принимается на минутах.', 25, extra='width:440px;line-height:1.3')}
{T(1340, 530, 'Местоположение — <b>только во время смены</b> и только для назначения.', 25, extra='width:440px;line-height:1.3')}
{T(1340, 660, 'Старше 2 минут — «местоположение неточно», приоритета нет.', 25, extra='width:440px;line-height:1.3')}
{GB('Правила допуска закреплены автотестами: система не назначает без допуска ни при каких данных. Доля «бумажных» недопустимых выборов зависит от реального набора допусков.')}
""", no='A4')

# A5 источники и лицензии
D.slide('night', 'приложение', 'источники и лицензии', f"""
{P('данные', 'pa', 34, 140, 170)}
{T(140, 240, '[1] Годовой отчёт ПАО «Аэрофлот» за 2025 год — ir.aeroflot.ru<br>[2] Минтранс через «Коммерсантъ», 09.10.2026 — kommersant.ru/doc/9009574<br>[3] EUROCONTROL Standard Inputs for Economic Analyses, ed. 10, Cost of delay<br>[4] INFORM, история внедрения flydubai (данные поставщика)<br>[5] Koornneef H., Verhagen W., Curran R. Aerospace, 2021, 8(6), 154', 26, extra='line-height:1.5')}
{P('изображения', 'pa', 34, 140, 520)}
{T(140, 590, 'Superjet 100 в фас: SuperJet International, Wikimedia Commons, CC BY-SA 2.0<br>Эйнштейн (фото): O. J. Turner, 1947, общественное достояние · мозг: «Popular Science Monthly», т. 46, общественное достояние<br>Шахматный конь (фото): MichaelMaggs, Wikimedia Commons, CC BY-SA 2.5 · «Мыслитель» Родена (гипс, MAMC Страсбург): Commons, общественное достояние<br>Взлетающий A320 (финал): Sergey Korovkin 84, Wikimedia Commons, CC BY-SA 4.0<br>Иконки: Simple Icons, CC0 · логотипы «Движения первых» и Аэрофлота — товарные знаки владельцев<br>Космонавт — из колоды XI · Земля ночью: DMSP/NASA GSFC, общественное достояние · песочные часы, самолёт, Луна, карта перрона — сделаны командой', 22, extra='line-height:1.5')}
{T(140, 940, 'Фото обработаны в точечный рисунок и ASCII (производные работы под теми же лицензиями). Шрифт Martian Mono — SIL OFL 1.1.', 22, cls='mut', extra='line-height:1.45;width:1500px')}
""", no='A5')


# git · CI/CD: каждый push — запуск; космонавт из XI FFINAL
R = 'HEAD'
def gitout(*a): return subprocess.check_output(['git', '-C', REPO, *a]).decode()
G_N = int(gitout('rev-list', '--count', R))
G_DAYS = {}
for d in gitout('log', R, '--format=%ad', '--date=short').split(): G_DAYS[d] = G_DAYS.get(d, 0) + 1
G_HOURS = [int(h) for h in gitout('log', R, '--format=%ad', '--date=format:%H').split()]
G_NIGHT = sum(1 for h in G_HOURS if h >= 22 or h < 5)
G_PEAK = max(set(G_HOURS), key=G_HOURS.count)
G_ADD = sum(int(m) for m in re.findall(r'(\d+) insertion', gitout('log', R, '--shortstat', '--format=')))
G_RUNS = json.load(open(os.path.join(HERE, 'ci_runs.json')))   # gh api …/actions/runs: всего, успешных, среднее время успешного, с
def HEATMAP(x0, y0, cell=22, gap=5):
    import datetime as dt
    first = dt.date.fromisoformat(min(G_DAYS)); last = dt.date.fromisoformat(max(G_DAYS))
    start = first - dt.timedelta(days=first.weekday()); o = ''; d = start; mx = max(G_DAYS.values())
    while d <= last:
        w = (d - start).days // 7; k = G_DAYS.get(d.isoformat(), 0)
        x, y = x0 + w * (cell + gap), y0 + d.weekday() * (cell + gap)
        if k: o += f'<rect x="{x}" y="{y}" width="{cell}" height="{cell}" fill="{ACC}" opacity="{.35 + .65 * k / mx:.2f}"/>'
        else: o += f'<rect x="{x}" y="{y}" width="{cell}" height="{cell}" fill="none" stroke="#ECECF2" stroke-opacity=".18"/>'
        d += dt.timedelta(days=1)
    return SVG(o), (w + 1) * (cell + gap)
hm, hmw = HEATMAP(140, 200)
STAGES = [('git push', 'pw'), (f'{TESTS_N} {TESTS_W}', 'po'), ('образы web + api', 'po'), ('GHCR', 'po'), ('charg3d.ru', 'pa'), ('/healthz ✓', 'pa')]
SW = [127, 157, 245, 69, 157, 162]; SX = [140]
for w in SW[:-1]: SX.append(SX[-1] + w + 50)
D.slide('night', 'приложение', 'git · CI/CD', IMG('assets/art_astronaut.png', 1380, 90, 470, None, 'opacity:.95') + hm + f"""
{T(140, 160, 'неделя — столбец, день — клетка; ярче = больше коммитов', 20, cls='mut')}
{T(140 + hmw + 40, 196, str(G_N), 120, cls='w')}{T(140 + hmw + 40, 320, 'коммитов с 31.07', 30)}
{P(f'{G_NIGHT} — после 22:00', 'po', 26, 140, 430)}{P(f'пик в {G_PEAK}:00', 'pw', 26, 500, 430)}{P(f'+{G_ADD // 1000} тыс. строк', 'po', 26, 760, 430)}
{T(140, 520, 'T−0 · каждый push в main — это запуск', 34)}
""" + ''.join(P(t, k, 24, x, 600) for (t, k), x in zip(STAGES, SX))
  + ARROWS([f'M{a + w + 8} 616 H{b - 8}' for a, b, w in zip(SX, SX[1:], SW)], FG_N) + f"""
{P(f'≈{round(G_RUNS[2] / 60, 1)} мин'.replace('.', ','), 'pa', 56, 140, 720)}{T(140, 805, 'от push до прода, без рук:<br>сервер ничего не собирает', 24, cls='mut', extra='line-height:1.35')}
{P(f'{G_RUNS[1]} из {G_RUNS[0]}', 'pw', 56, 700, 720)}{T(700, 805, 'прогонов CI зелёные;<br>красный — прод не трогаем', 24, cls='mut', extra='line-height:1.35')}
{GB('Не ответил /healthz или WebSocket не дал 101 — deploy.sh сам откатывает прошлую версию. Хеш версии виден в шапке приложения и в /api/health.')}
""", no='A6')

# порядок слайдов задан напрямую в объявлении
SECTIONS = [('проблема', range(1, 5), '', 'dash'), ('решение', range(5, 10), 'sec-blue', 'fill'), ('проверка', range(10, 12), '', 'gray'), ('эффект', range(12, 14), 'sec-green', 'fill')]
SEC_CLASS = {}
for _, rng_, cls, mode in SECTIONS:
    for i in rng_: SEC_CLASS[i] = cls
for name, rng_, cls, mode in SECTIONS:
    for i in rng_:
        th, ti, bx, body, fan, no = D.S[i]
        dark = th in ('night', 'deep')
        col = ACC if dark else ACC_D
        rot = 38 if name == 'эффект' else 0
        D.S[i] = (th, ti, bx, body + PL(62, 56, 66, mode, col, rot=rot), fan, no)
D.build(OUT)
_p = os.path.join(OUT, 'index.html'); _h = open(_p, encoding='utf8').read()
_parts = _h.split('<section class="s ')
for i, cls in SEC_CLASS.items():
    if cls: _parts[i + 1] = _parts[i + 1].replace('"', ' ' + cls + '"', 1)
_css = """.night.sec-blue{background:#0F1440;--g1:rgba(139,156,255,.08);--g2:rgba(139,156,255,.19)}
.paper.sec-blue,.tint.sec-blue{background:#F1F2F9;--g1:rgba(75,85,214,.08);--g2:rgba(75,85,214,.18)}
.deep.sec-blue{background:#171B4A}
.night.sec-green{background:#09211A;--g1:rgba(127,224,181,.07);--g2:rgba(127,224,181,.17)}
.paper.sec-green{background:#F0F5F1;--g1:rgba(20,120,80,.08);--g2:rgba(20,120,80,.17)}
</style>"""
open(_p, 'w', encoding='utf8').write('<section class="s '.join(_parts).replace('</style>', _css, 1))
shutil.copytree(os.path.join(HERE, 'assets'), os.path.join(OUT, 'assets'), dirs_exist_ok=True)

# ---------- те же 15 слайдов в приложении: режим «Презентация» (src/pitch) ----------
if os.environ.get('SYNC_APP_PITCH') == '1':
    _h = open(_p, encoding='utf8').read()
    _css = re.search(r'<style>(.*?)</style>', _h, re.S).group(1)
    _secs = ['<section class="s ' + x for x in _h.split('</head>', 1)[1].split('<section class="s ')[1:]][:15]
    _secs[-1] = _secs[-1].split('</section>')[0] + '</section>'
    _tests = next(i for i, x in enumerate(_secs) if 'контрольные тесты' in x)
    # Пустой терминал поверх журнала: его заполняет живой прогон в приложении
    _secs[_tests] = _secs[_tests].replace('</section>', '<div class="term" id="live-term" style="display:none;left:120px;top:110px;width:1680px;z-index:5;font-size:27px"></div></section>')
    _body = '\n'.join(_secs)
    _pub = os.path.join(REPO, 'public/pitch')
    shutil.rmtree(os.path.join(_pub, 'assets'), ignore_errors=True); os.makedirs(os.path.join(_pub, 'assets'))
    for _f in sorted(set(re.findall(r'src="assets/([^"]+)"', _body))): shutil.copy(os.path.join(HERE, 'assets', _f), os.path.join(_pub, 'assets', _f))
    for _f in ('cyrillic.woff2', 'latin.woff2'): shutil.copy(os.path.join(OUT, 'fonts/martian', _f), os.path.join(_pub, 'fonts/martian', _f))
    _css = _css.replace('url(fonts/martian/', 'url(@@BASE@@pitch/fonts/martian/').replace('html,body{background:#000}', 'html,body{background:#000;overflow:hidden}')
    assert 'overflow:hidden' in _css
    _css += '.term{position:absolute;background:#0A0A10;color:#ECECF2;line-height:1.5;padding:26px 34px;white-space:pre;border:2px solid #8B9CFF;box-sizing:border-box}.term .ok{color:#8B9CFF}.term .dim{color:rgba(236,236,242,.5)}'
    _body = _body.replace('src="assets/', 'src="@@BASE@@pitch/assets/')
    open(os.path.join(REPO, 'src/pitch/slides.generated.ts'), 'w', encoding='utf8').write(
        '// Сгенерировано docs/presentation_xi/build/build.py — не править руками.\n'
        '// Те же 15 слайдов, что в LineOps_XI_15_v2.pdf, для режима «Презентация» в приложении.\n'
        f'export const PITCH_CSS = {json.dumps(_css, ensure_ascii=False)};\n'
        f'export const PITCH_BODY = {json.dumps(_body, ensure_ascii=False)};\n'
        f'export const PITCH_COUNT = {len(_secs)};\n'
        '/** Номер слайда с контрольными тестами (с 0): на нём доступен живой прогон */\n'
        f'export const PITCH_TESTS_SLIDE = {_tests};\n')
    print('для приложения:', len(_secs), 'слайдов, тесты на', _tests + 1)
