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

# ================= 01 архитектура: LineOps как самолёт, чертёж =================
import math, random
def CENTER(x, y, w, html, size): return T(x - w // 2, y, f'<div style="width:{w}px;text-align:center">{html}</div>', size)
_R = [(50, 1), (52.6, 4), (54, 10), (54, 37), (66, 44.5), (66, 41.5), (70, 41.5), (70, 47), (95, 59), (95, 64.5),
      (54, 55), (53.4, 79), (66, 88), (66, 92.5), (52.4, 89.5), (50, 97)]
PLANE = 'M' + ' L'.join(f'{x:g} {y:g}' for x, y in _R + [(100 - x, y) for x, y in reversed(_R[1:-1])]) + ' Z'
FY_, FHH = 545, 70                        # ось и полувысота фюзеляжа, нос вправо
def mirror(pts): return [(x, 2 * FY_ - y) for x, y in pts]
def poly(pts, extra=''): return '<polygon points="' + ' '.join(f'{x},{y}' for x, y in pts) + f'" {extra}/>'
LINE = f'fill="rgba(236,236,242,.04)" stroke="{FG_N}" stroke-width="2.5"'
WING = [(1130, FY_ - FHH), (930, FY_ - FHH), (790, 170), (875, 170)]
STAB = [(500, FY_ - FHH + 8), (420, FY_ - FHH + 8), (335, 345), (385, 345)]
pl = ''
for w in (WING, mirror(WING), STAB, mirror(STAB)): pl += poly(w, LINE)
pl += (f'<path d="M330 {FY_ - 40} Q360 {FY_ - FHH} 430 {FY_ - FHH} H1560 Q1650 {FY_ - FHH} 1690 {FY_} Q1650 {FY_ + FHH} 1560 {FY_ + FHH} H430 Q360 {FY_ + FHH} 330 {FY_ + 40} Z" '
       f'fill="#15183D" stroke="{FG_N}" stroke-width="3"/>')
for ey in (360, 2 * FY_ - 360):                       # двигатели под крыльями
    pl += f'<rect x="985" y="{ey - 24}" width="150" height="48" rx="24" fill="#15183D" stroke="{ACC}" stroke-width="3"/>'
    pl += f'<ellipse cx="1135" cy="{ey}" rx="8" ry="22" fill="{ACC}" opacity=".6"/>'
    pl += f'<line x1="1060" y1="{ey + (24 if ey < FY_ else -24)}" x2="1040" y2="{FY_ - FHH if ey < FY_ else FY_ + FHH}" stroke="{FG_N}" stroke-width="2" opacity=".5"/>'
pl += ''.join(f'<path d="M{1600 + k * 18} {FY_ - 30 + k * 2} l14 0 l6 12 l-14 0 Z" fill="{FG_N}" opacity=".8"/>' for k in range(3))   # окна кабины
for x0, x1, t in ((1290, 1470, 'связь'), (1050, 1270, 'движок смены'), (560, 1030, '')):    # отсеки
    pl += f'<rect x="{x0}" y="{FY_ - 44}" width="{x1 - x0}" height="88" fill="none" stroke="{FG_N}" stroke-dasharray="6 6" opacity=".55"/>'
pl += ''.join(f'<circle cx="{x}" cy="{FY_}" r="3" fill="{FG_N}" opacity=".35"/>' for x in range(590, 1020, 26))      # «салон»: ряды точек
pl += f'<rect x="392" y="{FY_ - 18}" width="70" height="36" fill="{ACC}"/><line x1="392" y1="{FY_}" x2="462" y2="{FY_}" stroke="#15183D" stroke-width="2"/>'
pl += f'<line x1="1690" y1="{FY_}" x2="1745" y2="{FY_}" stroke="{FG_N}" stroke-width="3"/>'                       # приёмник воздушного давления
# размерная линия
# выноски: точка на детали → излом → подпись
def CALL(px, py, qx, qy, lx, ly, title, sub, k='pw', w=340, right=False, below=False):
    s = f'<circle cx="{px}" cy="{py}" r="7" fill="{ACC}"/><polyline points="{px},{py} {qx},{qy} {lx},{ly}" fill="none" stroke="{ACC}" stroke-width="2"/>'
    al = 'right' if right else 'left'; x = lx - w if right else lx
    top = ly + 12 if below else ly - 104
    h = T(x, top, f'<div style="width:{w}px;text-align:{al}">{P(title, k, 26)}</div><div class="mut" style="width:{w}px;text-align:{al};font-size:20px;margin-top:8px;line-height:1.3">{sub}</div>', 26)
    return s, h
calls = [CALL(850, 250, 700, 200, 640, 200, 'крылья', 'каналы к людям:<br>приложение инженера, бот', w=330, right=True),
         CALL(427, FY_ - 18, 427, 330, 140, 330, 'самописец', 'журнал: каждая команда<br>и решение записаны', 'pa', w=300),
         CALL(1610, FY_ - 34, 1610, 250, 1780, 250, 'кабина', 'диспетчер у карты<br>и голос начальника смены', w=360, right=True),
         CALL(1100, 360, 1180, 330, 1200, 330, 'двигатели', 'ядро назначения — одно<br>и то же во вкладке<br>и на сервере', 'pa', w=380, below=True),
         CALL(1150, FY_ + 44, 1150, 760, 1200, 760, 'фюзеляж', 'сервер смены: связь,<br>движок, права —<br>в одном корпусе', w=290, below=True),
         CALL(1745, FY_, 1745, 740, 1745, 740, 'навигация', 'граф дорог SVO,<br>погода METAR', w=260, right=True, below=True),
         CALL(380, 730, 380, 820, 140, 820, 'оперение', 'nginx: защита и лимиты<br>держат курс', w=300, below=True)]
svg = SVG(pl + ''.join(c[0] for c in calls))
stamp = (f'<div class="a" style="left:1440px;top:912px;width:340px;height:96px;border:2px solid {FG_N};display:grid;grid-template-columns:1fr 1fr;font-size:17px">'
         f'<div style="grid-column:1/3;border-bottom:1px solid {FG_N};padding:6px 10px;font-size:22px">LineOps · общий вид</div>'
         f'<div style="border-right:1px solid {FG_N};padding:6px 10px" class="mut">лист 1 · 4</div><div style="padding:6px 10px" class="mut">Лицей № 27</div></div>')
D.slide('deep', 'архитектура', 'LineOps устроен как самолёт', svg + ''.join(c[1] for c in calls)
        + T(1300, 515, P('связь', 'po', 18), 18) + T(1062, 515, P('движок смены', 'po', 18), 18)
        + T(640, 975, '<span class="mut">одно ядро — в браузере, на сервере и в офлайн-файле</span>', 22) + stamp)

# ================= 02 алгоритм: лестница правил =================
CW2 = 410; CXS = [150 + i * CW2 for i in range(4)]            # левые края колонок
def CXc(i): return CXS[i] + CW2 // 2 - 10
BUS = 500
def ENG(x, y, t, out=False):
    o = f'<circle cx="{x}" cy="{y}" r="22" fill="{"none" if out else ACC}" stroke="{FG_N}" stroke-width="2" opacity="{.35 if out else 1}"/>'
    o += f'<text x="{x}" y="{y + 7}" text-anchor="middle" font-size="18" fill="{FG_N if out else INK}" opacity="{.35 if out else 1}">{t}</text>'
    if out: o += f'<line x1="{x - 20}" y1="{y - 20}" x2="{x + 20}" y2="{y + 20}" stroke="{FG_N}" stroke-width="3"/><line x1="{x + 20}" y1="{y - 20}" x2="{x - 20}" y2="{y + 20}" stroke="{FG_N}" stroke-width="3"/>'
    return o
def PLN(x, y, h=58): return GLYPH(PLANE, x - h // 2, y - h // 2, h, 'fill', FG_N)
sc, hp = '', ''
# 1: прямая сквозь терминал
x0, y0 = CXS[0] + 30, 170
sc += f'<rect x="{x0 + 130}" y="{y0 + 40}" width="90" height="150" fill="none" stroke="{FG_N}" stroke-width="2" opacity=".6"/>'
sc += ''.join(f'<line x1="{x0 + 130}" y1="{y0 + 40 + k * 15}" x2="{x0 + 220}" y2="{y0 + 40 + k * 15 + 30}" stroke="{FG_N}" opacity=".18"/>' for k in range(8))
sc += f'<path d="M{x0 + 30} {y0 + 115} V{y0 + 230} H{x0 + 320} V{y0 + 145}" fill="none" stroke="{FG_N}" stroke-width="3" opacity=".7"/>'
sc += f'<line x1="{x0 + 52}" y1="{y0 + 115}" x2="{x0 + 296}" y2="{y0 + 115}" stroke="{ACC}" stroke-width="3" stroke-dasharray="8 7"/>'
sc += f'<text x="{x0 + 175}" y="{y0 + 130}" text-anchor="middle" font-size="44" fill="{ACC}">✕</text>' + ENG(x0 + 30, y0 + 115, 'B1')
hp += PLN(x0 + 322, y0 + 115) + T(x0 + 128, y0 + 10, 'терминал', 18, cls='mut')
# 2: ближайший без допуска
x0 = CXS[1] + 30
sc += f'<path d="M{x0 + 40} {y0 + 220} H{x0 + 300} V{y0 + 150}" fill="none" stroke="{ACC}" stroke-width="4"/>'
sc += ENG(x0 + 200, y0 + 105, 'A', out=True) + ENG(x0 + 40, y0 + 220, 'B1')
hp += PLN(x0 + 300, y0 + 110) + P('A350', 'pw', 18, x0 + 268, y0 + 40) + P('нет допуска', 'po', 17, x0 + 140, y0 + 140)
# 3 и 4: два вызова
def PAIR(x0, greedy):
    a, r, iv, pv = (x0 + 310, y0 + 50), (x0 + 310, y0 + 225), (x0 + 225, y0 + 125), (x0 + 50, y0 + 45)
    links = [(iv, a, '2', -40, -2), (pv, r, '9', -60, 6)] if greedy else [(pv, a, '3', -10, -34), (iv, r, '2,5', -78, 0)]
    o, l = '', ''
    for (x1, y1), (x2, y2), t, dx, dy in links:
        o += f'<line x1="{x1}" y1="{y1}" x2="{x2 - 26}" y2="{y2}" stroke="{FG_N if greedy else ACC}" stroke-width="{3 if greedy else 5}"{" stroke-dasharray=" + chr(34) + "8 7" + chr(34) if greedy else ""}/>'
        l += P(t + ' мин', 'pw' if greedy else 'pa', 17, int((x1 + x2) / 2) + dx, int((y1 + y2) / 2) + dy)
    o += ENG(*iv, 'Ив') + ENG(*pv, 'Пе')
    return o, l + PLN(*a) + PLN(*r) + P('AOG', 'pa', 17, a[0] - 70, a[1] - 14) + P('ROUTINE', 'pw', 17, r[0] - 120, r[1] - 14)
for i, g in ((2, True), (3, False)):
    o, l = PAIR(CXS[i] + 30, g); sc += o; hp += l
# шина: попытки слева направо
bus = f'<line x1="150" y1="{BUS}" x2="1770" y2="{BUS}" stroke="{FG_N}" stroke-width="2" stroke-dasharray="10 8" opacity=".6"/>'
for i in range(4):
    win = i == 3; x = CXc(i)
    bus += f'<circle cx="{x}" cy="{BUS}" r="30" fill="{ACC if win else "#07080D"}" stroke="{ACC if win else FG_N}" stroke-width="3"/>'
    bus += f'<text x="{x}" y="{BUS + 13}" text-anchor="middle" font-size="36" fill="{INK if win else FG_N}">{"✓" if win else "✕"}</text>'
NAMES = [('ближайший по прямой', 'сквозь терминал не пройти'), ('ближайший по дороге', 'а допуска на A350 нет'),
         ('жадно, по одному', 'итого 11 мин вместо 5,5'), ('LineOps', '5,5 мин, и AOG успел')]
txt = ''.join(CENTER(CXc(i), BUS + 46, CW2 - 20, P(n, 'pa' if i == 3 else 'pw', 24), 24) + CENTER(CXc(i), BUS + 92, CW2 - 20, f'<span class="mut">{w}</span>', 20)
              for i, (n, w) in enumerate(NAMES))
# лестница правил: каждая неудача оставляет ступень, LineOps стоит на всех
RULES = ['граф дорог', 'сначала допуск', 'вся очередь сразу · венгерский', 'AOG › 15 мин › быстрее']
st = ''
for i, rule in enumerate(RULES):
    x = CXS[i]; y = 930 - (i + 1) * 62
    st += f'<div class="a" style="left:{x}px;top:{y}px;width:{1780 - x}px;height:56px;border:2px solid {ACC if i == 3 else FG_N};background:{"rgba(139,156,255,.28)" if i == 3 else "rgba(236,236,242,.07)"};display:flex;align-items:center;padding-left:18px;font-size:24px">{rule}</div>'
st += ''.join(f'<div class="a" style="left:{CXS[3]}px;top:{930 - (i + 1) * 62 + 2}px;width:{1778 - CXS[3]}px;height:52px;background:rgba(139,156,255,.22)"></div>' for i in range(3))
st += T(150, 668, 'каждая неудача оставляет правило ↓', 20, cls='mut')
D.slide('night', 'алгоритм', 'почему он такой', SVG(sc + bus) + hp + txt + st
        + CENTER(960, 112, 1640, '<span class="mut">три простые идеи ломаются — LineOps собирает то, чему они научили</span>', 22))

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
