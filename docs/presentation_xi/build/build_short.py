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

# ================= 01 архитектура: один настоящий вызов сквозь систему =================
import math, collections, random
def CENTER(x, y, w, html, size): return T(x - w // 2, y, f'<div style="width:{w}px;text-align:center">{html}</div>', size)
TR = json.load(open(os.path.join(HERE, 'slide_trace.json'), encoding='utf8'))
LOGS = [json.loads(l['line']) | {'_ms': l['ms']} for l in TR['log']]
STEP = {s['what']: s['ms'] for s in TR['steps']}
t_cmd = STEP['WS: CREATE_CALL']
dec = next(l for l in LOGS if l['msg'] == 'decision')
login = next(l for l in LOGS if l['msg'] == 'http' and l['path'] == '/api/login')
rel = lambda ms: f'+{round(ms - t_cmd)} мс'
LANES = [('диспетчерская', 'браузер'), ('сервер смены', 'Node · WebSocket'), ('ядро', 'computeDispatchPlan'), ('журнал', 'SQLite / PostgreSQL'), ('телефон инженера', 'PWA · бот')]
EV = [(0, 1, 'POST /api/login', f'{round(login["ms"])} мс', 'токен смены'),
      (0, 1, 'WS /ws', 'auth', 'смена открыта'),
      (0, 1, 'CREATE_CALL', 't = 0', f'AOG · {TR["task"]["stand"].replace("Стоянка ", "ст. ")}'),
      (1, 2, 'расчёт', rel(dec['_ms']), f'ETA {ru(dec["etaMin"])} мин · аудит ✓'),
      (2, 3, 'запись', rel(dec['_ms']), 'commands · decisions'),
      (1, 0, 'ack', rel(STEP['ack']), 'принято'),
      (1, 4, 'вызов', rel(STEP['телефон: вызов пришёл']), TR['member']['name'].split()[0]),
      (4, 3, '«Принял»', rel(STEP['«Принял»']), 'RESPOND в журнал')]
LX, LY0, LDY = 420, 190, 82
CX0, CDX = 520, 175
sq = ''.join(f'<line x1="{LX}" y1="{LY0 + i * LDY}" x2="1780" y2="{LY0 + i * LDY}" stroke="{FG_N}" stroke-width="1.5" opacity=".25"/>' for i in range(len(LANES)))
lab = ''.join(T(140, LY0 + i * LDY - 26, f'{P(n, "pa" if i == 2 else "pw", 22)}<div class="mut" style="font-size:16px;margin-top:4px">{s}</div>', 22) for i, (n, s) in enumerate(LANES))
for k, (a, b, name, tms, sub) in enumerate(EV):
    x = CX0 + k * CDX; ya, yb = LY0 + a * LDY, LY0 + b * LDY
    hot = k in (2, 3, 6, 7)
    col = ACC if hot else FG_N
    sq += f'<circle cx="{x}" cy="{ya}" r="7" fill="{col}"/><line x1="{x}" y1="{ya}" x2="{x}" y2="{yb + (-12 if yb > ya else 12)}" stroke="{col}" stroke-width="{4 if hot else 2.5}"/>'
    d = 1 if yb > ya else -1
    sq += f'<path d="M{x - 9} {yb - 16 * d} L{x} {yb - 2 * d} L{x + 9} {yb - 16 * d}" fill="none" stroke="{col}" stroke-width="3"/>'
    lab += CENTER(x, 138 if k % 2 == 0 else 112, 220, P(name, 'pa' if hot else 'pw', 19), 19)
    ylab = max(ya, yb) + 14
    lab += CENTER(x, LY0 + 4 * LDY + 26, 170, f'<span style="font-size:20px;color:{ACC if hot else FG_N}">{tms}</span><div class="mut" style="font-size:15px;line-height:1.25;margin-top:4px">{sub}</div>', 20)
# настоящие строки журнала этого прогона
def LOGLINE(l):
    t = l['ts'][11:23]
    keys = {'http': ('method', 'path', 'status', 'ms', 'reqId'), 'decision': ('taskId', 'priority', 'etaMin', 'auditOk'), 'ws_ready': ('actor', 'role')}.get(l['msg'], ())
    kv = ' '.join(f'<span class="mut">{k}=</span>{l[k]}' for k in keys if k in l)
    return f'<div style="white-space:nowrap;overflow:hidden;line-height:1.7"><span class="mut">{t}</span> <span style="color:{ACC}">{l["msg"]}</span> {kv}</div>'
pick = [l for l in LOGS if l['msg'] in ('http', 'ws_ready', 'decision')][:6]
term = (f'<div class="a" style="left:140px;top:640px;width:1060px;height:300px;border:2px solid rgba(236,236,242,.4);background:rgba(0,0,0,.35);padding:16px 20px;font-size:17px">'
        f'<div class="mut" style="font-size:15px;margin-bottom:8px">журнал сервера · настоящие строки этого прогона · JSON</div>' + ''.join(LOGLINE(l) for l in pick) + '</div>')
KEY_API = [('POST', '/api/login', 'вход, токен смены'), ('WS', '/ws', 'команды и события'), ('GET', '/api/timeline', 'журнал смены, CSV'),
           ('GET', '/api/metrics', 'метрики Prometheus'), ('GET', '/api/docs', 'OpenAPI, Swagger')]
api = ''.join(f'<div style="display:flex;align-items:baseline;gap:14px;margin-bottom:14px"><span style="width:62px">{P(m, "pa" if m != "GET" else "pw", 18)}</span>'
              f'<span style="font-size:22px;width:200px">{p}</span><span class="mut" style="font-size:18px">{d}</span></div>' for m, p, d in KEY_API)
D.slide('night', 'архитектура', 'как проходит один вызов', SVG(sq) + lab + term + f"""
{T(1260, 640, '<span class="mut" style="font-size:18px">главные API</span>', 18)}
<div class="a" style="left:1260px;top:684px;width:540px">{api}</div>
""")

# ================= 02 алгоритм: задача о назначениях на настоящей матрице =================
RUN = json.load(open(os.path.join(HERE, 'slide_run.json'), encoding='utf8'))
TASKS = RUN['tasks']
NAMES = [r['name'].split()[0][:2] for r in TASKS[0]['row']]
FULL = [r['name'].split()[0] for r in TASKS[0]['row']]
C = [[r['eta'] for r in t['row']] for t in TASKS]
INF = float('inf')
Cn = [[INF if v is None else v for v in row] for row in C]
rowmin = [min(r) for r in Cn]
R1 = [[v if v == INF else round(v - m, 1) for v in r] for r, m in zip(Cn, rowmin)]
# одна коррекция венгерского метода: нули строк конфликтуют в одном столбце → θ = мин. непокрытый элемент
from itertools import permutations
n = len(Cn); m_ = len(Cn[0])
best = min(permutations(range(m_), n), key=lambda p: sum(Cn[i][p[i]] for i in range(n)))
OPT = {(i, best[i]) for i in range(n)}
zero_cols = {j for i in range(n) for j in range(m_) if R1[i][j] == 0}
theta = round(min(R1[i][j] for i in range(n) for j in range(m_) if j not in zero_cols and R1[i][j] != INF), 1)
R2 = [[(round(v - theta, 1) if (j not in zero_cols and v != INF and any(R1[i][jj] == 0 and sum(1 for ii in range(n) if R1[ii][jj] == 0) > 1 for jj in range(m_))) else v) for j, v in enumerate(r)] for i, r in enumerate(R1)]
gname = {t['greedy']['name'].split()[0] for t in TASKS}
GREEDY = {(i, FULL.index(t['greedy']['name'].split()[0])) for i, t in enumerate(TASKS)}
assert {(i, FULL.index(t['lineops']['name'].split()[0])) for i, t in enumerate(TASKS)} <= {(i, j) for i in range(n) for j in range(m_) if Cn[i][j] == Cn[i][best[i]]} | OPT
def fmt(v):
    if v == INF: return '∞'
    v = round(v, 1) + 0.0
    return '0' if abs(v) < 1e-9 else ru(v)
def MATRIX(x0, y0, M, cw=78, ch=78, labels=True, mark=None, ring=None, zero_hi=False, title='', sub=''):
    o = ''; w = cw * m_; h = ch * n; xs = x0 + (110 if labels else 0)
    o += T(x0, y0 - 104, title, 26) + T(x0, y0 - 70, f'<span class="mut">{sub}</span>', 18)
    o += ''.join(CENTER(xs + j * cw + cw // 2, y0 - 34, cw, f'<span class="mut">{nm}</span>', 18) for j, nm in enumerate(NAMES))
    if labels:
        o += ''.join(P(t['priority'], {'AOG': 'pa', 'URGENT': 'pk', 'ROUTINE': 'po'}[t['priority']], 16, x0, y0 + i * ch + ch // 2 - 13) for i, t in enumerate(TASKS))
    br = (f'<path d="M{xs + 14} {y0 - 6} H{xs} V{y0 + h + 6} H{xs + 14}" fill="none" stroke="{INK}" stroke-width="3"/>'
          f'<path d="M{xs + w - 14} {y0 - 6} H{xs + w} V{y0 + h + 6} H{xs + w - 14}" fill="none" stroke="{INK}" stroke-width="3"/>')
    cells = ''
    for i in range(n):
        for j in range(m_):
            v = M[i][j]; cx, cy = xs + j * cw + cw / 2, y0 + i * ch + ch / 2
            if mark and (i, j) in mark: cells += f'<rect x="{xs + j * cw + 6}" y="{y0 + i * ch + 6}" width="{cw - 12}" height="{ch - 12}" fill="{ACC}"/>'
            elif zero_hi and v == 0: cells += f'<rect x="{xs + j * cw + 6}" y="{y0 + i * ch + 6}" width="{cw - 12}" height="{ch - 12}" fill="none" stroke="{ACC_D}" stroke-width="2.5"/>'
            if ring and (i, j) in ring: cells += f'<circle cx="{cx:.0f}" cy="{cy:.0f}" r="30" fill="none" stroke="{INK}" stroke-width="2.5" stroke-dasharray="6 5"/>'
            cells += f'<text x="{cx:.0f}" y="{cy + 10:.0f}" text-anchor="middle" font-size="28" fill="{INK}" opacity="{.35 if v == INF else 1}">{fmt(v)}</text>'
    return SVG(br + cells) + o, xs + w
MY = 560
m1, e1 = MATRIX(140, MY, Cn, ring=GREEDY, title='① cᵢⱼ — ETA, мин', sub='настоящие расчёты ядра · ∞ — нет допуска')
m2, e2 = MATRIX(e1 + 130, MY, R1, labels=False, zero_hi=True, title='② − минимум строки', sub=' '.join(f'−{ru(v)}' for v in rowmin))
m3, e3 = MATRIX(e2 + 130, MY, R2, labels=False, mark=OPT, title=f'③ шаг θ = {ru(theta)}', sub='нули дают назначение')
arrows = ARROWS([f'M{e1 + 26} {MY + 117} H{e1 + 104}', f'M{e2 + 26} {MY + 117} H{e2 + 104}'], INK)
sum_g = ' + '.join(ru(Cn[i][j]) for i, j in sorted(GREEDY)); sum_o = ' + '.join(ru(Cn[i][j]) for i, j in sorted(OPT))
formula = f"""
<div class="a" style="left:140px;top:150px;width:860px;font-size:34px;line-height:1.55">
min <span style="font-size:46px;vertical-align:-6px">∑</span>ᵢ<span style="font-size:46px;vertical-align:-6px">∑</span>ⱼ c<sub>ij</sub>·x<sub>ij</sub>
<div style="font-size:24px;line-height:1.7;margin-top:6px"><span class="mut">при</span> ∑ⱼ x<sub>ij</sub> = 1 <span class="mut">— на вызов один инженер</span><br>
∑ᵢ x<sub>ij</sub> ≤ 1 <span class="mut">— инженер на один вызов</span><br>x<sub>ij</sub> ∈ {{0, 1}}</div></div>
<div class="a" style="left:1060px;top:162px;width:720px;padding:22px 26px;border:2px solid {INK};background:rgba(255,255,255,.6)">
<div style="font-size:28px">c<sub>ij</sub> = 1000·ярус + ETA<sub>ij</sub> + ε</div>
<div style="font-size:20px;line-height:1.6;margin-top:10px" class="mut">ярус 0 — точный допуск и успевает за 15 мин<br>ярус 1 — старший допуск · ярус 2 — дольше 15 мин<br>ε ≤ 0,09 — ротация и загрузка, меньше точности ETA<br>нет допуска — ∞, такое назначение невозможно</div></div>"""
D.slide('paper', 'алгоритм', 'задача о назначениях', formula + m1 + m2 + m3 + arrows + f"""
{T(140, 860, P('жадный', 'pg', 24) + f'&nbsp; {sum_g} = <b>{ru(RUN["sumGreedy"])}</b> мин', 28)}
{T(140, 916, P('венгерский', 'pa', 24) + f'&nbsp; {sum_o} = <b>{ru(RUN["sumLineops"])}</b> мин', 28)}
{T(1000, 862, f'θ = {ru(theta)} мин — ровно столько AOG отдаёт,<br>чтобы URGENT получил на {ru(round(RUN["sumGreedy"] - RUN["sumLineops"] + theta, 1))} мин раньше', 24, extra='line-height:1.4')}
{T(140, 990, f'◯ пунктир — выбор жадного · Кун — Манкрес, O(n³) · расчёт {ru(RUN["calcMs"])} мс · матрица дополняется нулевыми строками до квадратной', 17, cls='mut')}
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
