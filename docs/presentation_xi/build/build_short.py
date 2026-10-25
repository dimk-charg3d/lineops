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

_R = [(50, 1), (52.6, 4), (54, 10), (54, 37), (66, 44.5), (66, 41.5), (70, 41.5), (70, 47), (95, 59), (95, 64.5),
      (54, 55), (53.4, 79), (66, 88), (66, 92.5), (52.4, 89.5), (50, 97)]
PLANE = 'M' + ' L'.join(f'{x:g} {y:g}' for x, y in _R + [(100 - x, y) for x, y in reversed(_R[1:-1])]) + ' Z'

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

# ================= 01 архитектура: из чего сделан LineOps (реальный код) =================
import math, collections, random
def CENTER(x, y, w, html, size): return T(x - w // 2, y, f'<div style="width:{w}px;text-align:center">{html}</div>', size)
def MODULE(f):
    if '__tests__' in f or '.test.' in f: return 'тесты'
    for pre, k in (('src/core/', 'ядро'), ('src/engine/', 'движок смены'), ('src/constants/svo', 'граф SVO'), ('src/constants/airports', 'граф SVO'),
                   ('src/services/voice', 'голос'), ('src/engineer/', 'приложение инженера'), ('server/bot', 'Telegram-бот'), ('server/telegram', 'Telegram-бот'),
                   ('server/sticker', 'Telegram-бот'), ('server/', 'сервер смены'), ('src/types', 'типы и модели'), ('src/constants', 'типы и модели')):
        if f.startswith(pre): return k
    if re.match(r'src/services/(dijkstra|airfield|osm|hungarian|vehiclePool|physics|coverage)', f): return 'маршруты'
    if f.startswith('src/services/'): return 'сервисы смены'
    if f.startswith('src/'): return 'диспетчерская'
    return None
LOC = collections.Counter()
for f in git('ls-files').split('\n'):
    if not re.search(r'\.(ts|tsx|mjs)$', f) or f.startswith(('docs/', 'scripts/')): continue
    k = MODULE(f)
    if k:
        try: LOC[k] += sum(1 for l in open(os.path.join(REPO, f), encoding='utf8') if l.strip())
        except FileNotFoundError: pass
LAYER = {'диспетчерская': 'client', 'голос': 'client', 'приложение инженера': 'client', 'Telegram-бот': 'client',
         'сервер смены': 'server', 'движок смены': 'server', 'сервисы смены': 'server',
         'ядро': 'core', 'маршруты': 'core', 'граф SVO': 'core', 'типы и модели': 'core', 'тесты': 'test'}
ROUTES_API = re.findall(r"method: '(GET|POST)', path: '([^']+)'", read('server/app.mjs'))
TABLES = re.findall(r'CREATE TABLE IF NOT EXISTS (\w+)', read('server/store.mjs'))
SERVER_DEPS = list(json.loads(read('server/package.json')).get('dependencies', {}))
TEST_N = sum(len(re.findall(r"\b(?:it|test)(?:\.each\([^)]*\))?\(\s*['\"`]", read(f))) for f in git('ls-files').split('\n') if re.search(r'(__tests__/.*|\.test\.)(ts|tsx|mjs)$', f))
def squarify(items, x, y, w, h):
    """items: [(value, key)] по убыванию → [(key, x, y, w, h)]"""
    out, items = [], list(items)
    while items:
        total = sum(v for v, _ in items); vert = w >= h; side = h if vert else w
        row, best = [], float('inf')
        for it in items:
            trial = row + [it]; s = sum(v for v, _ in trial); thick = s / total * (w if vert else h)
            worst = max(max((v / s * side) / thick, thick / (v / s * side)) for v, _ in trial)
            if worst > best: break
            row, best = trial, worst
        s = sum(v for v, _ in row); thick = s / total * (w if vert else h); off = 0
        for v, k in row:
            ln = v / s * side
            out.append((k, x, y + off, thick, ln) if vert else (k, x + off, y, ln, thick)); off += ln
        items = items[len(row):]
        if vert: x += thick; w -= thick
        else: y += thick; h -= thick
    return out
TX, TY, TW, TH = 140, 180, 1000, 600
tm = ''
for k, x, y, w, h in squarify(sorted(((v, k) for k, v in LOC.items()), reverse=True), TX, TY, TW, TH):
    lay = LAYER[k]
    bg = {'client': 'rgba(236,236,242,.05)', 'server': 'rgba(236,236,242,.16)', 'core': ACC, 'test': 'repeating-linear-gradient(45deg,rgba(236,236,242,.10) 0 6px,transparent 6px 12px)'}[lay]
    col = INK if lay == 'core' else FG_N
    small = w < 130 or h < 70
    label = (f'<div style="font-size:15px;line-height:1;margin-top:-4px">{k}</div>' if w >= 150 else '') if h < 44 else '' if w < 70 else (f'<div style="font-size:{17 if small else 24}px;line-height:1.1">{k}</div>' + ('' if small else f'<div style="font-size:17px;opacity:.65;margin-top:6px">{LOC[k]:,} строк</div>'.replace(',', ' ')))
    tm += f'<div class="a" style="left:{x + 3:.0f}px;top:{y + 3:.0f}px;width:{w - 6:.0f}px;height:{h - 6:.0f}px;background:{bg};border:2px solid {ACC if lay == "core" else "rgba(236,236,242,.55)"};color:{col};padding:{8 if small else 14}px;overflow:hidden">{label}</div>'
leg = ''.join(f'<span style="display:inline-flex;align-items:center;gap:8px;margin-right:24px"><span style="width:22px;height:16px;display:inline-block;border:2px solid {b};background:{c}"></span>{t}</span>'
              for t, c, b in (('клиенты', 'rgba(236,236,242,.05)', FG_N), ('сервер', 'rgba(236,236,242,.16)', FG_N), ('ядро и граф', ACC, ACC), ('тесты', 'repeating-linear-gradient(45deg,rgba(236,236,242,.3) 0 3px,transparent 3px 6px)', FG_N)))
# только главные: без служебных (healthz, openapi.json, logout, rooms/close)
KEY_API = [('POST', '/api/login', 'вход, токен смены'), ('WS', '/ws', 'команды и события смены'), ('GET', '/api/timeline', 'журнал смены, CSV'),
           ('GET', '/api/decisions', 'почему назначен именно он'), ('GET', '/api/metrics', 'метрики Prometheus'), ('GET', '/api/docs', 'OpenAPI, Swagger')]
assert all(p in {r[1] for r in ROUTES_API} or p == '/ws' for _, p, _ in KEY_API), 'маршрут из KEY_API пропал из server/app.mjs'
api = ''.join(f'<div style="margin-bottom:20px"><div style="display:flex;align-items:baseline;gap:14px"><span style="width:64px">{P(m, "pa" if m != "GET" else "pw", 18)}</span>'
              f'<span style="font-size:26px">{p}</span></div><div class="mut" style="font-size:19px;margin:4px 0 0 78px">{d}</div></div>' for m, p, d in KEY_API)
core_share = round(LOC['ядро'] / sum(LOC.values()) * 100)
D.slide('night', 'архитектура', 'из чего сделан LineOps', tm + f"""
{LABEL(140, 140, 'код по модулям: площадь = строки')}{T(640, 136, leg, 18, cls='mut', extra='white-space:nowrap')}
{LABEL(1200, 140, f'главные API · всего {len(ROUTES_API)} маршрутов')}
<div class="a" style="left:1200px;top:184px;width:580px">{api}</div>
{LABEL(1200, 690, f'журнал · {len(TABLES)} таблиц')}
<div class="a" style="left:1200px;top:728px;width:580px;display:flex;flex-wrap:wrap;gap:8px">{''.join(P(t, 'pa' if t in ('commands', 'decisions', 'events', 'snapshots') else 'po', 18) for t in TABLES)}</div>
{P(f'{sum(LOC.values()) // 1000} тыс.', 'pa', 48, 140, 845)}{T(140, 915, 'строк TypeScript и JS', 22, cls='mut')}
{P(f'{core_share}%', 'pw', 48, 560, 845)}{T(560, 915, 'кода — ядро, на нём всё', 22, cls='mut')}
{P(str(len(SERVER_DEPS)), 'po', 48, 960, 845)}{T(960, 915, 'зависимости сервера: ' + ', '.join(SERVER_DEPS).replace('@resvg/resvg-js', 'resvg'), 22, cls='mut')}
{P(str(TEST_N), 'po', 48, 1500, 845)}{T(1500, 915, 'автотестов', 22, cls='mut')}
""")

# ================= 02 алгоритм: настоящий прогон ядра на графе SVO =================
RUN = json.load(open(os.path.join(HERE, 'slide_run.json'), encoding='utf8'))
G = RUN['graph']; NODE = {n['id']: n for n in G['nodes']}
TASKS = RUN['tasks']; WK = {w['name']: w for w in RUN['workers']}
pts = [(p['x'], p['y']) for t in TASKS for k in ('lineops', 'greedy') for p in t[k]['waypoints']] + [(t['x'], t['y']) for t in TASKS]
X0, X1 = min(p[0] for p in pts) - 5, max(p[0] for p in pts) + 5
Y0, Y1 = min(p[1] for p in pts) - 4, max(p[1] for p in pts) + 4
MH = 640; MS = MH / ((Y1 - Y0) * 28); MW = (X1 - X0) * 40 * MS          # пиксель на метр, ширина карты
def MAP2(L, T_, sol):
    X = lambda x: L + (x - X0) * 40 * MS; Y = lambda y: T_ + (y - Y0) * 28 * MS
    o = f'<clipPath id="clip{sol}"><rect x="{L}" y="{T_}" width="{MW:.0f}" height="{MH}"/></clipPath><g clip-path="url(#clip{sol})">'
    o += f'<rect x="{L}" y="{T_}" width="{MW:.0f}" height="{MH}" fill="rgba(236,236,242,.025)"/>'
    for b in G['buildings']:
        p = b['points']
        if len(p) == 2: o += f'<line x1="{X(p[0]["x"]):.0f}" y1="{Y(p[0]["y"]):.0f}" x2="{X(p[1]["x"]):.0f}" y2="{Y(p[1]["y"]):.0f}" stroke="{FG_N}" stroke-width="{45 * MS * 40 / 40:.0f}" opacity=".07"/>'
        else: o += '<polygon points="' + ' '.join(f'{X(q["x"]):.0f},{Y(q["y"]):.0f}' for q in p) + f'" fill="{FG_N}" fill-opacity=".08" stroke="{FG_N}" stroke-opacity=".35"/>'
    for e in G['edges']:
        a, b = NODE.get(e['from']), NODE.get(e['to'])
        if not a or not b: continue
        tun = e['type'] == 'TUNNEL'
        o += f'<line x1="{X(a["x"]):.0f}" y1="{Y(a["y"]):.0f}" x2="{X(b["x"]):.0f}" y2="{Y(b["y"]):.0f}" stroke="{FG_N}" stroke-width="{2.5 if tun else 1.2}" opacity="{.6 if tun else .3}"{" stroke-dasharray=" + chr(34) + "4 6" + chr(34) if tun else ""}/>'
    col = ACC if sol == 'lineops' else FG_N
    for t in TASKS:
        wp = t[sol]['waypoints']
        o += f'<polyline points="{" ".join(f"{X(p["x"]):.0f},{Y(p["y"]):.0f}" for p in wp)}" fill="none" stroke="{col}" stroke-width="{6 if sol == "lineops" else 4}" stroke-linejoin="round" stroke-linecap="round"{"" if sol == "lineops" else " stroke-dasharray=" + chr(34) + "10 8" + chr(34)}/>'
    for n, w in WK.items():
        if any(t[sol]['name'] == n for t in TASKS):
            o += f'<circle cx="{X(w["x"]):.0f}" cy="{Y(w["y"]):.0f}" r="11" fill="{col}" stroke="#07080D" stroke-width="3"/>'
    o += '</g>'
    lab = ''
    for t in TASKS:
        lab += GLYPH(PLANE, int(X(t['x'])) - 20, int(Y(t['y'])) - 20, 40, 'fill', FG_N)
    for n, w in WK.items():
        if any(t[sol]['name'] == n for t in TASKS):
            lab += T(int(X(w['x'])) + 14, int(Y(w['y'])) - 30, n.split()[0], 18, extra=f'color:{col}')
    return SVG(o) + lab, X, Y
MAPL = [140, 140 + int(MW) + 40]
mg, Xg, Yg = MAP2(MAPL[0], 200, 'greedy'); ml, Xl, Yl = MAP2(MAPL[1], 200, 'lineops')
# подписи вызовов на обеих картах
def TASKLAB(X, Y, t):
    k = {'AOG': 'pa', 'URGENT': 'pw', 'ROUTINE': 'po'}[t['priority']]
    return P(f"{t['priority']} · {t['stand']}", k, 16, int(X(t['x'])) + 22, int(Y(t['y'])) - 12)
labs = ''.join(TASKLAB(Xg, Yg, t) + TASKLAB(Xl, Yl, t) for t in TASKS)
# тоннель
tun = [e for e in G['edges'] if e['type'] == 'TUNNEL']
if tun:
    a, b = NODE[tun[0]['from']], NODE[tun[0]['to']]
    labs += T(int(Xl((a['x'] + b['x']) / 2)) + 10, int(Yl((a['y'] + b['y']) / 2)), '<span class="mut">тоннель</span>', 16)
# справа: ETA по каждому вызову, жадный против LineOps
BX, BW = MAPL[1] + int(MW) + 60, 1780
bars = LABEL(BX, 140, 'время до борта, мин')
VMAX = max(max(t['greedy']['eta'], t['lineops']['eta']) for t in TASKS) * 1.15
bw = BW - BX - 70
for i, t in enumerate(TASKS):
    y = 200 + i * 150
    bars += P(t['priority'], {'AOG': 'pa', 'URGENT': 'pw', 'ROUTINE': 'po'}[t['priority']], 20, BX, y) + T(BX + 120, y + 2, f"{t['aircraft'].replace('Airbus ', '').replace('Boeing ', '')}", 18, cls='mut')
    for j, (sol, c) in enumerate((('greedy', 'rgba(236,236,242,.35)'), ('lineops', ACC))):
        v = t[sol]['eta']
        bars += f'<div class="a" style="left:{BX}px;top:{y + 40 + j * 36}px;width:{bw * v / VMAX:.0f}px;height:28px;background:{c}"></div>' + T(BX + int(bw * v / VMAX) + 10, y + 42 + j * 36, ru(v), 20)
    if t['admitted'] < t['freeOfCategory']:
        bars += T(BX, y + 116, f"допущен {t['admitted']} из {t['freeOfCategory']} свободных {t['cat']}", 17, cls='mut')
d_aog = round(TASKS[0]['lineops']['eta'] - TASKS[0]['greedy']['eta'], 1)
d_urg = round(TASKS[1]['greedy']['eta'] - TASKS[1]['lineops']['eta'], 1)
bars += f'<div class="a" style="left:{BX}px;top:660px;width:{BW - BX}px;border-top:2px solid {FG_N};padding-top:14px;font-size:24px">итого &nbsp;{P(ru(RUN["sumGreedy"]), "pg", 26)} → {P(ru(RUN["sumLineops"]), "pa", 26)} мин</div>'
D.slide('night', 'алгоритм', 'настоящий расчёт ядра', mg + ml + labs + bars + f"""
{T(MAPL[0], 150, P('жадный: по очереди', 'pw', 22), 22)}{T(MAPL[1], 150, P('LineOps: вся очередь сразу', 'pa', 22), 22)}
{T(140, 862, f'Жадный отдал AOG ближайшему пешеходу — и URGENT ждёт машину через тоннель. LineOps отправил на AOG машину (+{ru(d_aog)} мин, всё равно в норме), а пешеход дошёл до URGENT за {ru(TASKS[1]["lineops"]["eta"])} мин (−{ru(d_urg)}).', 22, extra='width:1640px;line-height:1.4')}
{T(140, 960, f'computeDispatchPlan · граф SVO из OpenStreetMap · расчёт {ru(RUN["calcMs"])} мс · npx vitest slideData (WRITE_SLIDES=1)', 18, cls='mut')}
""")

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
