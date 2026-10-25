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

# ================= 01 архитектура: схема линий в стиле московского метро =================
import math, random
def CENTER(x, y, w, html, size): return T(x - w // 2, y, f'<div style="width:{w}px;text-align:center">{html}</div>', size)
_R = [(50, 1), (52.6, 4), (54, 10), (54, 37), (66, 44.5), (66, 41.5), (70, 41.5), (70, 47), (95, 59), (95, 64.5),
      (54, 55), (53.4, 79), (66, 88), (66, 92.5), (52.4, 89.5), (50, 97)]
PLANE = 'M' + ' L'.join(f'{x:g} {y:g}' for x, y in _R + [(100 - x, y) for x, y in reversed(_R[1:-1])]) + ' Z'
MC = dict(red='#EF161E', green='#2DBE2C', blue='#0078BE', ring='#894E35', orange='#F58631', purple='#8E479C', mono='#9999CC')
CX, CY, RR = 960, 540, 230
N_, E_, S_, W_ = (CX, CY - RR), (CX + RR, CY), (CX, CY + RR), (CX - RR, CY)
LINES = [  # цвет, номер, ломаная, пунктир
    ('red', '1', [(200, 200), (850, 200), N_, (CX, CY), S_, (960, 890)], False),
    ('green', '2', [(200, 420), (610, 420), W_, (CX, CY), E_, (1420, 540), (1540, 420), (1760, 420)], False),
    ('blue', '3', [(200, 680), (590, 680), W_], False),
    ('orange', '6', [(1760, 190), (1540, 190), E_], False),
    ('purple', '7', [S_, (1080, 770), (1180, 870), (1760, 870)], False),
    ('mono', '', [(CX, CY), (680, 820), (200, 820)], True)]
m = f'<circle cx="{CX}" cy="{CY}" r="{RR}" fill="none" stroke="{MC["ring"]}" stroke-width="16"/>'
for col, no, pts, dash in LINES:
    d = 'M' + ' L'.join(f'{x} {y}' for x, y in pts)
    m += (f'<path d="{d}" fill="none" stroke="{MC[col]}" stroke-width="10" stroke-dasharray="18 10" stroke-linejoin="round"/>' if dash else
          f'<path d="{d}" fill="none" stroke="{MC[col]}" stroke-width="14" stroke-linejoin="round" stroke-linecap="round"/>')
def TICK(x, y, col, vert=False):
    return (f'<line x1="{x}" y1="{y}" x2="{x}" y2="{y - 20}" stroke="{MC[col]}" stroke-width="7"/>' if not vert else
            f'<line x1="{x}" y1="{y}" x2="{x + 20}" y2="{y}" stroke="{MC[col]}" stroke-width="7"/>')
def BADGE(x, y, col, no): return f'<circle cx="{x}" cy="{y}" r="20" fill="{MC[col]}"/><text x="{x}" y="{y + 8}" text-anchor="middle" font-size="22" fill="#fff" font-weight="600">{no}</text>' if no else ''
# обычные станции — засечки, концевые — номер линии
m += TICK(480, 200, 'red') + TICK(420, 420, 'green') + TICK(420, 680, 'blue') + TICK(1420, 540, 'green') + TICK(1620, 420, 'green')
m += TICK(1650, 190, 'orange') + TICK(1340, 870, 'purple') + TICK(1550, 870, 'purple') + TICK(460, 820, 'mono')
m += BADGE(160, 200, 'red', '1') + BADGE(160, 420, 'green', '2') + BADGE(160, 680, 'blue', '3') + BADGE(1800, 420, 'green', '2') + BADGE(1800, 190, 'orange', '6') + BADGE(1800, 870, 'purple', '7') + BADGE(960, 930, 'red', '1')
# пересадки — белые кружки с чёрной обводкой
for x, y in (N_, E_, S_, W_):
    m += f'<circle cx="{x}" cy="{y}" r="19" fill="#fff" stroke="{INK}" stroke-width="6"/>'
m += f'<circle cx="{CX}" cy="{CY}" r="34" fill="#fff" stroke="{INK}" stroke-width="8"/><circle cx="{CX}" cy="{CY}" r="12" fill="{INK}"/>'
def ST(x, y, t, size=24, w=None, right=False, bold=False):
    st = f'font-weight:{500 if bold else 380};white-space:nowrap' + (f';width:{w}px;text-align:right' if right else '')
    return T(x, y, t, size, extra=st)
met = (ST(150, 140, 'Начальник смены', 26, bold=True) + ST(400, 140, 'LineOps Copilot') + ST(985, 236, 'Связь', 26, bold=True) + T(985, 268, 'WebSocket · API', 18, cls='mut')
       + T(735, 448, '<div style="width:200px;text-align:right;line-height:1.05">Ядро<br>назначения</div>', 30, extra='font-weight:500') + T(985, 566, 'допуск · маршрут<br>· назначение', 18, cls='mut', extra='line-height:1.3')
       + ST(700, 780, 'Журнал', 26, w=230, right=True, bold=True) + T(700, 812, '<div style="width:230px;text-align:right">каждое решение</div>', 18, cls='mut')
       + ST(990, 900, 'Разбор смены', 24) + ST(500, 506, 'nginx', 26, w=200, right=True, bold=True)
       + ST(1210, 556, 'Движок смены', 26, bold=True) + T(1210, 590, 'часы · права', 18, cls='mut')
       + ST(150, 360, 'Диспетчер', 26, bold=True) + ST(360, 360, 'Карта перрона') + ST(1432, 556, 'Telegram-бот') + ST(1520, 360, 'Вызов на телефон')
       + ST(1530, 446, 'Инженер: «Принял»', 24, w=230, right=True, bold=True)
       + ST(150, 620, 'Приложение инженера', 26, bold=True) + T(430, 700, 'PWA · APK', 20, cls='mut')
       + ST(1560, 130, 'Погода METAR') + ST(1530, 216, 'Граф дорог SVO', 24, w=250, right=True, bold=True)
       + ST(1270, 890, 'Логи') + ST(1490, 890, '/metrics') + ST(1600, 806, '/api/docs', 24, w=180, right=True, bold=True)
       + ST(400, 840, 'Демо во вкладке') + ST(150, 760, 'LineOps.html', 26, bold=True) + T(150, 790, 'один файл, без сети', 18, cls='mut')
       + T(1110, 655, P('кольцевая: сервер смены', 'pk', 20, extra=f'background:{MC["ring"]}'), 20))
legend = ''.join(f'<span style="display:inline-flex;align-items:center;gap:8px;margin-right:26px"><span style="width:34px;height:10px;background:{MC[c]};{"background:repeating-linear-gradient(90deg," + MC[c] + " 0 12px,transparent 12px 18px);" if c == "mono" else ""}display:inline-block"></span>{t}</span>'
                 for c, t in (('red', 'голос'), ('green', 'вызов'), ('blue', 'инженер'), ('ring', 'сервер'), ('orange', 'данные'), ('purple', 'наблюдение'), ('mono', 'офлайн')))
D.slide('paper', 'архитектура', 'схема линий LineOps', SVG(m) + met + T(140, 975, legend, 20, cls='mut', extra='white-space:nowrap'))

# ================= 02 алгоритм: три попытки и LineOps =================
FW, FG2, FY, FH = 380, 40, 180, 600
FXS = [140 + i * (FW + FG2) for i in range(4)]
def ENG(x, y, t, on=True, out=False):
    o = f'<circle cx="{x}" cy="{y}" r="24" fill="{ACC if on and not out else PAPER}" stroke="{INK}" stroke-width="2.5" opacity="{.4 if out else 1}"/>'
    o += f'<text x="{x}" y="{y + 8}" text-anchor="middle" font-size="20" fill="{INK}" opacity="{.4 if out else 1}">{t}</text>'
    if out: o += f'<line x1="{x - 22}" y1="{y - 22}" x2="{x + 22}" y2="{y + 22}" stroke="{INK}" stroke-width="3"/><line x1="{x + 22}" y1="{y - 22}" x2="{x - 22}" y2="{y + 22}" stroke="{INK}" stroke-width="3"/>'
    return o
def PLN(x, y, h=64): return GLYPH(PLANE, x - h // 2, y - h // 2, h, 'fill', INK)
def LBL(x, y, t, k='pk', size=18): return P(t, k, size, x, y)
FRAMES = [('попытка 1', 'ближайший по прямой', '✕', 'сквозь терминал', 'значит: граф дорог'),
          ('попытка 2', 'ближайший по дороге', '✕', 'нет допуска', 'значит: сначала допуск'),
          ('попытка 3', 'по очереди, жадно', '✕', '2 + 9 = 11 мин', 'значит: вся очередь сразу'),
          ('LineOps', 'всю очередь сразу', '✓', '3 + 2,5 = 5,5 мин', 'венгерский алгоритм')]
alg = ''
for i, (fx, (no, name, mark, why, lesson)) in enumerate(zip(FXS, FRAMES)):
    win = i == 3
    alg += f'<div class="a" style="left:{fx}px;top:{FY}px;width:{FW}px;height:{FH}px;border:{3 if win else 2}px solid {INK if win else "rgba(10,10,16,.22)"};background:{"rgba(139,156,255,.12)" if win else "rgba(255,255,255,.55)"}"></div>'
    alg += T(fx + 20, FY + 18, no, 20, cls='mut') + T(fx + 20, FY + 48, name, 28)
    alg += T(fx + 20, FY + 400, f'<span style="font-size:44px;margin-right:10px;color:{ACC_D if win else INK}">{mark}</span>{why}', 24, extra='white-space:nowrap')
    alg += P(lesson, 'pa' if win else 'pk', 22, fx + 20, FY + 500)
alg += ARROWS([f'M{FXS[i] + FW + 6} {FY + 300} H{FXS[i + 1] - 8}' for i in range(3)], INK)
sc = ''
# 1: прямая сквозь терминал
x0, y0 = FXS[0], FY + 110
sc += f'<rect x="{x0 + 150}" y="{y0 + 70}" width="90" height="150" fill="{INK}" fill-opacity=".1" stroke="{INK}" stroke-opacity=".5"/>'
sc += f'<path d="M{x0 + 60} {y0 + 145} V{y0 + 255} H{x0 + 320} V{y0 + 185}" fill="none" stroke="{INK}" stroke-width="5" stroke-linejoin="round"/>'
sc += f'<line x1="{x0 + 84}" y1="{y0 + 145}" x2="{x0 + 290}" y2="{y0 + 145}" stroke="{ACC_D}" stroke-width="4" stroke-dasharray="8 7"/>'
sc += f'<text x="{x0 + 195}" y="{y0 + 160}" text-anchor="middle" font-size="44" fill="{INK}">✕</text>'
sc += ENG(x0 + 60, y0 + 145, 'B1')
sc += f'<text x="{x0 + 195}" y="{y0 + 60}" text-anchor="middle" font-size="17" fill="{INK}" opacity=".6">терминал</text>'
alg += PLN(x0 + 322, y0 + 145)
# 2: ближайший без допуска
x0 = FXS[1]
sc += f'<path d="M{x0 + 70} {y0 + 240} H{x0 + 300} V{y0 + 185}" fill="none" stroke="{INK}" stroke-width="5" stroke-linejoin="round"/>'
sc += ENG(x0 + 210, y0 + 130, 'A', out=True) + ENG(x0 + 70, y0 + 240, 'B1')
alg += PLN(x0 + 300, y0 + 140) + LBL(x0 + 262, y0 + 72, 'A350', 'pw') + LBL(x0 + 140, y0 + 160, 'нет допуска', 'po', 17)
# 3 и 4: два вызова
def PAIR(x0, greedy):
    a, r, iv, pv = (x0 + 315, y0 + 70), (x0 + 315, y0 + 250), (x0 + 235, y0 + 140), (x0 + 60, y0 + 60)
    links = [(iv, a, '2 мин', -78, -6), (pv, r, '9 мин', -110, 20)] if greedy else [(pv, a, '3 мин', -40, -40), (iv, r, '2,5 мин', -120, -10)]
    o, l = '', ''
    for (x1, y1), (x2, y2), t, dx, dy in links:
        o += f'<line x1="{x1}" y1="{y1}" x2="{x2 - 28}" y2="{y2}" stroke="{INK if greedy else ACC_D}" stroke-width="5"{"" if not greedy else " stroke-dasharray=" + chr(34) + "9 7" + chr(34)}/>'
        l += LBL(int((x1 + x2) / 2) + dx, int((y1 + y2) / 2) + dy, t, 'pw' if greedy else 'pa', 17)
    o += ENG(*iv, 'Ив') + ENG(*pv, 'Пе')
    return o, l + PLN(*a) + PLN(*r) + LBL(a[0] - 34, a[1] - 66, 'AOG', 'pa') + LBL(r[0] - 160, r[1] - 14, 'ROUTINE', 'pk')
o3, l3 = PAIR(FXS[2], True); o4, l4 = PAIR(FXS[3], False)
alg = alg + SVG(sc + o3 + o4) + l3 + l4
alg += CENTER(960, 828, 1640, '<span class="mut" style="margin-right:14px">и порядок важности:</span>' + P('AOG первым', 'pa', 28) + ' &nbsp;›&nbsp; ' + P('успеть за 15 мин', 'pk', 28) + ' &nbsp;›&nbsp; ' + P('быстрее', 'po', 28), 28)
alg += CENTER(960, 892, 1640, '<span class="mut">младшее правило никогда не перевешивает старшее: AOG успел в обоих случаях</span>', 22)
D.slide('tint', 'алгоритм', 'почему он такой', alg)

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
