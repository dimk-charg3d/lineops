# LineOps · XI, короткая колода на 4 слайда к защите с демонстрацией продукта:
# архитектура, алгоритм, метрики, CI/CD. Остальное показывает живое демо.
# Числа берутся при сборке: docs/contest/Результаты_контрольных_тестов.md (npm run report),
# docs/economics/Подбор_параметров.md (npm run study), git, ci_runs.json (gh run list).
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
REPORT = read('docs/contest/Результаты_контрольных_тестов.md')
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
STUDY = read('docs/economics/Подбор_параметров.md')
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
A_ = lambda t: f'<span class="ac">{t}</span>'
def KPI(x, y, label, old, new, delta='', col=None, dark=True, w=520):
    col = col or ACC
    return (f'<div class="a" style="left:{x}px;top:{y}px;width:{w}px">'
            f'<div style="display:flex;align-items:center;gap:14px;font-size:44px;white-space:nowrap">'
            f'<span class="p {"pw" if dark else "pk"}" style="font-size:40px">{old}</span>' + (f'<span style="color:{col};font-size:34px">→</span><span style="color:{col}">{new}</span>' if new else '') + '</div>'
            f'<div style="font-size:19px;margin-top:8px"><span class="mut">{label}</span> &nbsp;<span style="color:{col}">{delta}</span></div></div>')
def CONSTRUCT(col, op=.35, cx=1560, cy=1180, seed=0):
    """Чертёжные построения: дуги циркуля и лучи из одной точки, как фон разделов XI FFINAL"""
    o = ''.join(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" stroke="{col}" stroke-width="1.2" opacity="{op}"/>' for r in (520, 860, 1240))
    o += ''.join(f'<line x1="{cx}" y1="{cy}" x2="{cx + 2400 * math.cos(math.radians(a)):.0f}" y2="{cy + 2400 * math.sin(math.radians(a)):.0f}" stroke="{col}" stroke-width="1" opacity="{op * .8}"/>' for a in (196, 214, 232, 250, 268))
    o += f'<circle cx="260" cy="-180" r="760" fill="none" stroke="{col}" stroke-width="1.2" opacity="{op * .8}"/>'
    return SVG(o)
def PIXELS(col=FG_N, n=1500, seed=3):
    """Поле крупных пиксельных квадратов полосами, как фон «наше окружение» в XI FFINAL"""
    rnd = random.Random(seed); o = ''
    centers = [(rnd.uniform(-100, 2000), rnd.uniform(-100, 1180)) for _ in range(34)]
    for _ in range(n):
        cx, cy = rnd.choice(centers); x = cx + rnd.gauss(0, 120) + rnd.gauss(0, 60) * 2; y = cy + rnd.gauss(0, 50) - (x - cx) * .45
        sz = rnd.choice((6, 8, 10, 12, 14))
        o += f'<rect x="{x:.0f}" y="{y:.0f}" width="{sz}" height="{sz}" fill="{col}" opacity="{rnd.choice((.07, .12, .18, .28))}"/>'
    return SVG(o)
def PHOTO_BG(src, op=.42):
    """Точечное фото во весь слайд и большой тонкий круг, как «цель» в XI FFINAL"""
    return (f'<img class="a" src="{src}" style="left:0;top:0;width:1920px;height:1080px;object-fit:cover;opacity:{op};filter:grayscale(1) contrast(1.15)">'
            + '<div class="a" style="left:0;top:0;width:1920px;height:1080px;background:linear-gradient(180deg,rgba(7,8,13,.15) 0%,rgba(7,8,13,.35) 55%,rgba(7,8,13,.88) 74%)"></div>'
            + SVG(f'<circle cx="960" cy="560" r="470" fill="none" stroke="{FG_N}" stroke-width="1.4" opacity=".35"/>'))
def BLUEPRINT_BG():
    """Чертёжный лист: гигантский контур маскота тонкой линией и метки обреза по углам"""
    o = f'<g transform="translate(1180 -40) scale(11.5) rotate(90 50 50)"><path d="{PLANE}" fill="none" stroke="{ACC}" stroke-width=".12" opacity=".22"/></g>'
    o += f'<g transform="translate(1180 -40) scale(11.5) rotate(90 50 50)"><path d="{PLANE}" fill="none" stroke="{ACC}" stroke-width=".05" stroke-dasharray=".6 .6" opacity=".35" transform="translate(1.2 1.2)"/></g>'
    for x, y, dx, dy in ((70, 70, 1, 1), (1850, 70, -1, 1), (70, 1010, 1, -1), (1850, 1010, -1, -1)):
        o += f'<path d="M{x} {y + 34 * dy} V{y} H{x + 34 * dx}" fill="none" stroke="{FG_N}" stroke-width="2" opacity=".5"/><circle cx="{x}" cy="{y}" r="5" fill="none" stroke="{FG_N}" opacity=".5"/>'
    return SVG(o)
def NUMBERS_BG(values, seed=5):
    """Фактура «таблица стоимостей»: россыпь настоящих чисел матрицы, едва заметно"""
    rnd = random.Random(seed); o = ''
    for row in range(14):
        for col in range(24):
            if rnd.random() < .55: continue
            v = rnd.choice(values)
            o += f'<text x="{40 + col * 80 + rnd.uniform(-6, 6):.0f}" y="{100 + row * 72:.0f}" font-size="{rnd.choice((18, 22, 28))}" fill="{ACC}" opacity="{rnd.choice((.045, .065, .09))}">{v}</text>'
    return SVG(o)
M_ = lambda t: f'<span class="mut">{t}</span>'
def LABEL(x, y, t, theme='paper'): return T(x, y, t, 20, cls='mut', extra='letter-spacing:.14em;text-transform:uppercase')

# ================= 01 архитектура: схема системы и один настоящий вызов =================
import math, collections, random
def CENTER(x, y, w, html, size): return T(x - w // 2, y, f'<div style="width:{w}px;text-align:center">{html}</div>', size)
ROUTES_API = re.findall(r"method: '(GET|POST)', path: '([^']+)'", read('server/app.mjs'))
TABLES = re.findall(r'CREATE TABLE IF NOT EXISTS (\w+)', read('server/store.mjs'))
SERVER_DEPS = list(json.loads(read('server/package.json')).get('dependencies', {}))
TEST_N = sum(len(re.findall(r"\b(?:it|test)(?:\.each\([^)]*\))?\(\s*['\"`]", read(f))) for f in git('ls-files').split('\n') if re.search(r'(__tests__/.*|\.test\.)(ts|tsx|mjs)$', f))
LOC_TOTAL = sum(sum(1 for l in open(os.path.join(REPO, f), encoding='utf8') if l.strip()) for f in git('ls-files').split('\n')
                if re.search(r'\.(ts|tsx|mjs)$', f) and not f.startswith(('docs/', 'scripts/')) and os.path.exists(os.path.join(REPO, f)))
KEY_API = [('POST', '/api/login', 'вход'), ('WS', '/ws', 'команды и события'), ('GET', '/api/timeline', 'журнал смены'),
           ('GET', '/api/decisions', 'почему он'), ('GET', '/api/metrics', 'метрики'), ('GET', '/api/docs', 'OpenAPI')]
assert all(p in {r[1] for r in ROUTES_API} or p == '/ws' for _, p, _ in KEY_API), 'маршрут из KEY_API пропал из server/app.mjs'
TR = json.load(open(os.path.join(HERE, 'slide_trace.json'), encoding='utf8'))
STEP = {s['what']: s['ms'] for s in TR['steps']}
t_cmd = STEP['WS: CREATE_CALL']
t_dec = next(json.loads(l['line']) | {'_ms': l['ms']} for l in TR['log'] if '"decision"' in l['line'])['_ms']
DEC_MS = round(t_dec - t_cmd)

def BOX(x, y, w, h, title, lines, k='pw', acc=False, size=21):
    bd = ACC if acc else 'rgba(236,236,242,.75)'
    bg = '#161A33' if acc else 'rgba(7,8,13,.94)'
    body = ''.join(f'<div style="font-size:{size}px;line-height:1.4;margin-top:6px">{l}</div>' for l in lines)
    return f'<div class="a" style="left:{x}px;top:{y}px;width:{w}px;height:{h}px;border:2px solid {bd};background:{bg};padding:14px 18px">{P(title, k, 24)}{body}</div>'
CL = [('диспетчерская', 'браузер: карта и очередь'), ('инженер', 'телефон: PWA или APK'), ('Telegram-бот', 'вызов и тревога AOG'), ('голос', 'LineOps Copilot')]
a1 = ''.join(BOX(140, 190 + i * 150, 380, 124, t, [M_(s)], 'pa' if i < 2 else 'pw', acc=i < 2) for i, (t, s) in enumerate(CL))
api = ''.join(f'<div style="display:flex;align-items:baseline;gap:12px;margin-top:10px"><span style="width:58px">{P(m, "pa" if m != "GET" else "pw", 16)}</span>'
              f'<span style="font-size:20px;width:190px">{p}</span><span class="mut" style="font-size:17px">{d}</span></div>' for m, p, d in KEY_API)
a1 += (f'<div class="a" style="left:640px;top:190px;width:470px;height:574px;border:2px solid rgba(236,236,242,.75);background:rgba(7,8,13,.94);padding:16px 20px">'
       f'{P("сервер смены", "pw", 26)}<div class="mut" style="font-size:18px;margin-top:8px">Node · права проверяет сервер</div>'
       f'<div class="mut" style="font-size:16px;margin-top:22px;letter-spacing:.12em;text-transform:uppercase">главные API · всего {len(ROUTES_API)}</div>{api}<div class="mut" style="position:absolute;left:20px;right:20px;bottom:18px;font-size:17px;line-height:1.5">пульс WebSocket 15 с · лимиты запросов<br>логи JSON со сквозным requestId</div></div>')
a1 += BOX(1230, 190, 550, 250, 'ядро назначения', ['допуск → маршрут → вся очередь сразу', M_('тот же код в браузере и на сервере')], 'pa', acc=True)
a1 += T(1250, 350, P('canServe', 'pw', 18) + ' ' + P('Дейкстра', 'pw', 18) + ' ' + P('венгерский', 'pa', 18), 18) + T(1250, 396, M_(f'матрица {len(MT_)} × {len(MW_)} — {ru(MX_["calcMs"])} мс') if 'MT_' in globals() else M_('очередь 200 заявок — до 60 мс'), 18)
a1 += BOX(1230, 490, 260, 274, 'журнал', [f'{len(TABLES)} таблиц', M_('каждая команда и решение')])
a1 += BOX(1520, 490, 260, 274, 'данные', ['граф дорог SVO', M_('OpenStreetMap, допуски, погода')])
# связи
a1 += ARROWS(['M526 252 H632', 'M632 402 H534', 'M526 552 H632', 'M526 702 H632', 'M1116 300 H1222', 'M1360 446 V482', 'M1650 482 V446'], FG_N)
# путь реального вызова: номера на стрелках
PATH = [(560, 222, 1, 'CREATE_CALL'), (1150, 270, 2, f'+{DEC_MS} мс'), (1312, 452, 3, 'запись'), (560, 372, 4, 'вызов на телефон'), (560, 432, 5, '«Принял»')]
a1 += SVG(f'<path d="M526 252 H632" stroke="{ACC}" stroke-width="5"/><path d="M1116 300 H1222" stroke="{ACC}" stroke-width="5"/><path d="M1360 446 V482" stroke="{ACC}" stroke-width="5"/><path d="M632 402 H534" stroke="{ACC}" stroke-width="5"/><path d="M546 392 L532 402 L546 412" fill="none" stroke="{ACC}" stroke-width="4"/>')
a1 += N(556, 206, 1) + N(1146, 254, 2) + N(1377, 440, 3) + N(556, 356, 4)
STORY = [(1, f'диспетчер создаёт вызов AOG · {TR["task"]["stand"].replace("Стоянка ", "ст. ")} · {TR["task"]["aircraft"].replace("Airbus ", "")}'),
         (2, f'ядро выбирает {(lambda n: n[0] + ("а" if re.search(r"(ов|ев|ин|ын)$", n[0]) else "") + " " + " ".join(n[1:]))(TR["member"]["name"].split())} (B1, {ru(TR["member"]["eta"])} мин до борта) за {DEC_MS} мс'),
         (3, 'решение и причина записаны в журнал'),
         (4, 'вызов с маршрутом — на телефон, инженер жмёт «Принял»')]
story = ''.join(f'<div style="display:flex;gap:12px;align-items:center;margin-bottom:10px"><span class="num" style="position:static;width:34px;height:34px;font-size:18px;flex:none">{n}</span><span style="font-size:20px">{t}</span></div>' for n, t in STORY)
D.slide('night', 'архитектура', 'как устроен LineOps', BLUEPRINT_BG() + a1 + GLYPH(PLANE, 1700, 204, 58, 'fill', ACC, rot=90) + f"""
{T(140, 138, M_('кто работает'), 20)}{T(640, 138, M_('сервер'), 20)}{T(1230, 138, M_('ядро, журнал и данные'), 20)}
<div class="a" style="left:140px;top:800px;width:1100px">{story}</div>
{T(1300, 806, M_('путь ①–④ — настоящий прогон сервера'), 17)}
{P(f'{LOC_TOTAL // 1000} тыс.', 'pa', 40, 1300, 846)}{T(1300, 908, M_('строк кода'), 18)}
{P(str(TEST_N), 'pw', 40, 1500, 846)}{T(1500, 908, M_('автотестов'), 18)}
{P(str(len(SERVER_DEPS)), 'po', 40, 1690, 846)}{T(1690, 908, M_('зависимости'), 18)}
""")

# ================= 02 алгоритм: схема работы и два аналога =================
MX_ = json.load(open(os.path.join(HERE, 'slide_matrix.json'), encoding='utf8'))
MW_ = MX_['workers']; MT_ = MX_['tasks']
SW = re.findall(r'^\| (.+?\d+ заявок?) \| 100 \| \*\*([\d.]+)\*\* \| ([\d.]+) \| ([\d.]+) \| ([\d.]+)% / ([\d.]+)% / ([\d.]+)% \|', REPORT, re.M)
assert len(SW) == 4, SW
idx = {w['id']: k for k, w in enumerate(MW_)}
# --- схема: пять шагов ---
SY, SH = 214, 284
STEPS = [('вызовы', 'очередь', [f'{len(MT_)} вызовов', f'{len(MW_)} свободных'], 'pw'),
         ('допуск', 'кто может', ['категория B1/B2/A', 'тип ВС · срок отметки', M_('нельзя → ∞')], 'pw'),
         ('маршрут', 'кто быстрее', ['Дейкстра по графу SVO', 'пешком · машина · тоннель'], 'pw'),
         ('матрица', 'цена каждой пары', [], 'pa'),
         ('назначение', 'вся очередь сразу', ['венгерский алгоритм', 'минимум суммы времени', M_(f'{ru(MX_["calcMs"])} мс на {len(MT_)}×{len(MW_)}')], 'pa')]
BW_, GAP_ = 300, 35
a330_ = next(t for t in MT_ if 'A330' in t['aircraft']); n_b2 = sum(1 for w in MW_ if w['cat'] == 'B2'); adm_ = sum(1 for c in a330_['cells'] if c['ok'])
etas_ = [c['eta'] for t in MT_ for c in t['cells'] if c['ok']]
EX = [M_('пример: настоящая очередь'), A_(f'на A330 годны {adm_} из {n_b2} B2'), A_(f'от {ru(min(etas_))} до {ru(round(max(etas_)))} мин'),
      M_('1000·ярус + ETA + ε'), A_(f'{ru(MX_["sumGreedy"])} → {ru(MX_["sumLineops"])} мин')]
sch = ''
for i, (t, q, ls, k) in enumerate(STEPS):
    x = 140 + i * (BW_ + GAP_); acc = k == 'pa'
    body = ''.join(f'<div style="font-size:19px;line-height:1.45;margin-top:4px">{l}</div>' for l in ls)
    sch += (f'<div class="a" style="left:{x}px;top:{SY}px;width:{BW_}px;height:{SH}px;border:2px solid {ACC if acc else "rgba(236,236,242,.7)"};'
            f'background:{"#161A33" if acc else "rgba(7,8,13,.94)"};padding:14px 18px">'
            f'<div style="display:flex;justify-content:space-between;align-items:center">{P(t, k, 24)}<span class="mut" style="font-size:16px">{i + 1}</span></div>'
            f'<div class="mut" style="font-size:17px;margin:6px 0 12px">{q}</div>{body}'
            f'<div style="position:absolute;left:18px;right:12px;bottom:14px;font-size:20px;line-height:1.35">{EX[i]}</div></div>')
sch += ARROWS([f'M{140 + i * (BW_ + GAP_) + BW_ + 4} {SY + SH // 2} H{140 + (i + 1) * (BW_ + GAP_) - 6}' for i in range(4)], FG_N)
# мини-матрица внутри шага 4 — настоящие данные
mx0, my0, cs = 140 + 3 * (BW_ + GAP_) + 18, SY + 98, 16
mm = ''
for i, t in enumerate(MT_):
    for kk, c in enumerate(t['cells']):
        x, y = mx0 + kk * cs, my0 + i * 21
        if not c['ok']: mm += f'<rect x="{x + 2}" y="{y + 2}" width="{cs - 4}" height="{cs - 4}" fill="{FG_N}" opacity=".06"/>'; continue
        pick = idx[t['lineops']] == kk
        a = 1 if pick else (.08 if c['tier'] == 2 else max(.15, min(.7, 1 - c['eta'] / 16)))
        mm += f'<rect x="{x + 1}" y="{y + 1}" width="{cs - 2}" height="{cs - 2}" fill="{ACC}" opacity="{a:.2f}"/>'
        if pick: mm += f'<rect x="{x}" y="{y}" width="{cs}" height="{cs}" fill="none" stroke="{FG_N}" stroke-width="2"/>'
sch += SVG(mm)
sch += T(140, 516, M_('каждый тик заново: переброска в пути, каскад ради AOG, причины ожидания, аудит «быстрейший доступный»'), 18)
# --- два аналога и сравнение ---
AY = 606
def ANALOG(x, w, name, how, fail, val, k='pw'):
    return (f'<div class="a" style="left:{x}px;top:{AY}px;width:{w}px;height:286px;border:2px solid rgba(236,236,242,.45);background:rgba(7,8,13,.94);padding:18px 20px">'
            f'{P(name, k, 24)}<div style="font-size:20px;line-height:1.45;margin-top:14px">{how}</div>'
            f'<div class="mut" style="font-size:19px;line-height:1.45;margin-top:12px">✕ {fail}</div>'
            f'<div style="position:absolute;left:20px;bottom:16px;font-size:20px">{val}</div></div>')
last = SW[3]
an = ANALOG(140, 500, 'жадный · greedy', 'вызовы по очереди, каждому — быстрейший свободный по графу',
            'отдаёт дефицитного допущенного первому вызову — второму не остаётся',
            f'малая смена: {P(ru(round(float(last[2]), 1)), "pg", 22)} против {P(ru(round(float(last[1]), 1)), "pa", 22)} мин')
an += ANALOG(675, 500, 'ближайший по прямой', 'как диспетчер по схеме: кто ближе на карте, того и отправляет',
             'прямая идёт сквозь терминал и ВПП; не видит машин и тоннеля',
             f'малая смена: {P(ru(round(float(last[3]), 1)), "pg", 22)} против {P(ru(round(float(last[1]), 1)), "pa", 22)} мин')
# график: средний ETA по нагрузкам
gx, gy, gw, gh = 1230, AY + 40, 550, 210
vmax = 15
g = ''
labs = ['полная', 'урезан.', 'урезан.', 'малая']; subs = ['12 заявок', '12', '20', '25']
gwid = gw / 4; bw = 36
for kk, r in enumerate(SW):
    for j, (v, col) in enumerate(((float(r[3]), '#9A9AA6'), (float(r[2]), 'rgba(236,236,242,.75)'), (float(r[1]), ACC))):
        bh = gh * v / vmax; bx = gx + kk * gwid + (gwid - 3 * bw - 8) / 2 + j * (bw + 4)
        g += f'<rect x="{bx:.0f}" y="{gy + gh - bh:.0f}" width="{bw}" height="{bh:.0f}" fill="{col}"/>'
        if j == 2: g += f'<text x="{bx + bw / 2:.0f}" y="{gy + gh - bh - 8:.0f}" text-anchor="middle" font-size="16" fill="{ACC}">{ru(round(v, 1))}</text>'
    g += f'<text x="{gx + kk * gwid + gwid / 2:.0f}" y="{gy + gh + 24}" text-anchor="middle" font-size="16" fill="{FG_N}" opacity=".75">{labs[kk]}</text>'
    g += f'<text x="{gx + kk * gwid + gwid / 2:.0f}" y="{gy + gh + 44}" text-anchor="middle" font-size="15" fill="{FG_N}" opacity=".5">{subs[kk]}</text>'
g += f'<line x1="{gx}" y1="{gy + gh}" x2="{gx + gw}" y2="{gy + gh}" stroke="{FG_N}" opacity=".5"/>'
leg = (f'<span style="display:inline-flex;align-items:center;gap:6px"><span style="width:14px;height:14px;background:#9A9AA6;display:inline-block"></span>по прямой</span>'
       f'<span style="display:inline-flex;align-items:center;gap:6px"><span style="width:14px;height:14px;background:rgba(236,236,242,.75);display:inline-block"></span>жадный</span>'
       f'<span style="display:inline-flex;align-items:center;gap:6px"><span style="width:14px;height:14px;background:{ACC};display:inline-block"></span>LineOps</span>')
D.slide('night', 'алгоритм', 'как выбирается инженер', NUMBERS_BG([ru(c['eta']) for t in MT_ for c in t['cells'] if c['ok']] + ['∞'] * 6) + sch + an + SVG(g) + f"""
{KPI(140, 96, 'сумма по очереди, мин', ru(MX_['sumGreedy']), ru(MX_['sumLineops']), f'−{round((1 - MX_["sumLineops"] / MX_["sumGreedy"]) * 100)}%')}{KPI(760, 96, 'малая смена, мин на вызов', ru(round(float(last[2]), 1)), ru(round(float(last[1]), 1)), f'−{round((1 - float(last[1]) / float(last[2])) * 100)}%')}{KPI(1380, 96, 'расчёт всей матрицы', ru(MX_['calcMs']) + ' мс', '', '')}
{T(140, 562, M_('аналоги: тот же граф и те же допуски, отличается только способ выбора'), 19)}
{T(1230, AY, M_('средний ETA, мин · 100 очередей на нагрузку'), 17)}
<div class="a" style="left:1230px;top:{AY + 304}px;width:550px;display:flex;gap:18px;font-size:16px;color:var(--mut)">{leg}</div>
{T(140, 960, M_(f'npm run report · граф SVO из OpenStreetMap · в дефиците LineOps быстрее жадного на {ru(round(float(last[2]) - float(last[1]), 1))} мин на вызов'), 18)}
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
GRN = '#1E8E5A'
d_eta = round((1 - float(ETA_LO) / float(ETA_INT)) * 100, 1); d_sla = round(float(SLA_LO) - float(SLA_INT), 1)
p_old, p_new = float(P95['Greedy direct baseline']), float(P95['LineOps: global min-cost']); d_p95 = round((1 - p_new / p_old) * 100, 1)
CH3 = (KPI(140, 96, 'время до борта, мин', ru(ETA_INT), ru(ETA_LO), f'−{ru(d_eta)}%', GRN, dark=False)
       + KPI(740, 96, 'успели за 15 мин', ru(SLA_INT) + '%', ru(SLA_LO) + '%', f'+{ru(d_sla)} п.п.', GRN, dark=False)
       + KPI(1340, 96, 'худшие 5% (P95), мин', ru(p_old), ru(p_new), f'−{ru(d_p95)}%', GRN, dark=False))
D.slide('paper', 'метрики', 'что значит «лучше»', CONSTRUCT('#1E8E5A', .22) + CH3 + '<div class="a" style="left:0;top:84px;width:1920px;height:640px">' + SVG(c) + labels + f"""
{P('регламент 15 мин', 'pk', 24, int(TX(15)) - 110, 186)}
{T(TX0 + 14, 512, 'успели', 22, cls='mut')}{T(int(TX(15)) + 14, 512, 'не успели — пустые точки', 22, cls='mut')}
{T(int(TX(p95)) - 20, 226, 'хвост: худшие 5%', 22)}
{T(int(TX(m1)) + 22, 522, '◀ среднее', 20, cls='mut')}
{T(TX1 - 230, 612, 'минут от вызова', 20, cls='mut')}{T(140, 612, 'схема', 18, cls='mut')}
</div>""" + ''.join(
    f'<div class="a" style="left:{140 + i * 420}px;top:770px;width:390px;height:140px;border:2px solid {INK if ok else "rgba(10,10,16,.3)"};background:{"rgba(30,142,90,.14)" if ok else "transparent"};padding:14px 20px">'
    f'<div style="font-size:30px;{"" if ok else "opacity:.55;text-decoration:line-through"}"><span style="font-size:40px;margin-right:12px">{"✓" if ok else "✕"}</span>{w}</div>'
    f'<div class="mut" style="font-size:21px;margin-top:14px;line-height:1.35">{s}</div></div>'
    for i, (ok, w, s) in enumerate(((False, 'метры', 'машина в 4–5 раз быстрее пешехода'), (False, 'миллисекунды', 'расчёт — не узкое место'),
                                     (True, 'минуты до борта', 'простой самолёта стоит денег'), (True, 'быстрейший', 'проверяем каждое назначение'))))
  + CENTER(960, 940, 1640, '<span class="mut">все параметры проверены на 48 сменах; где эффекта нет — не заявляем · чипы — npm run report</span>', 20))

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
# свой фон у каждого раздела, как в XI FFINAL: синий, чёрный, мятный, тёмно-зелёный
SEC = ['sec-graphite', 'sec-indigo', 'sec-mint', 'sec-forest']
_p = os.path.join(OUT, 'index.html'); _h = open(_p, encoding='utf8').read().split('<section class="s ')
for i, cls in enumerate(SEC):
    if cls: _h[i + 1] = _h[i + 1].replace('"', ' ' + cls + '"', 1)
_css = '''.night.sec-navy{background:#0B1033;--g1:rgba(139,156,255,.07);--g2:rgba(139,156,255,.17)}
.night.sec-graphite{background:#0E1220;--g1:rgba(139,156,255,.06);--g2:rgba(139,156,255,.15)}
.night.sec-indigo{background:#0D1035;--g1:rgba(139,156,255,.05);--g2:rgba(139,156,255,.13)}
.paper.sec-mint{background:#F2FAF5;--g1:rgba(30,142,90,.17);--g2:rgba(30,142,90,.42)}
.night.sec-forest{background:#08201A;--g1:rgba(127,224,181,.06);--g2:rgba(127,224,181,.16)}
</style>'''
open(_p, 'w', encoding='utf8').write('<section class="s '.join(_h).replace('</style>', _css, 1))
