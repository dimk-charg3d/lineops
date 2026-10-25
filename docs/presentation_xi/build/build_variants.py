# 30 вариантов слайда «алгоритм назначения» для выбора (стиль XI, данные проекта).
# Общие данные и помощники берутся из build_short.py (всё до первого слайда) и его слайда 2.
#   python3 build_variants.py && node xi_skill/shoot.mjs out_variants
import os, re, json, math, random
HERE = os.path.dirname(os.path.abspath(__file__))
SHORT_SRC = open(os.path.join(HERE, 'build_short.py'), encoding='utf8').read()
exec(SHORT_SRC.split('# ================= 01 архитектура')[0])            # данные отчёта, подбор параметров, помощники
V = Deck('LineOps — 30 вариантов слайда «алгоритм»')
def CENTER(x, y, w, html, size): return T(x - w // 2, y, f'<div style="width:{w}px;text-align:center">{html}</div>', size)
NAMES_V = []
def S(theme, sub, body, name):
    V.slide(theme, 'алгоритм', sub, body); NAMES_V.append(name)

# --- вариант 1: две карты SVO (текущий слайд колоды) ---
D = V
exec(SHORT_SRC.split('# ================= 02 алгоритм')[1].split('\n', 1)[1].split('# ================= 03 метрики')[0])
NAMES_V.append('Две карты SVO: жадный и LineOps на настоящем прогоне')

# ---------- общие данные прогона ----------
INF = float('inf')
FULL = [r['name'].split()[0] for r in TASKS[0]['row']]
SHORT = [n[:2] for n in FULL]
C = [[INF if r['eta'] is None else r['eta'] for r in t['row']] for t in TASKS]
n_, m_ = len(C), len(C[0])
from itertools import permutations
best = min(permutations(range(m_), n_), key=lambda p: sum(C[i][p[i]] for i in range(n_)))
OPT = {(i, best[i]) for i in range(n_)}
GRD = {(i, FULL.index(t['greedy']['name'].split()[0])) for i, t in enumerate(TASKS)}
PRK = {'AOG': 'pa', 'URGENT': 'pk', 'ROUTINE': 'po'}
SG, SL = RUN['sumGreedy'], RUN['sumLineops']
def fmt(v):
    if v == INF: return '∞'
    v = round(v, 1) + 0.0
    return '0' if abs(v) < 1e-9 else ru(v)
def MATRIX(x0, y0, M, cw=84, ch=80, labels=True, mark=(), ring=(), zero_hi=False, dark=False, heat=False):
    ink = FG_N if dark else INK
    xs = x0 + (130 if labels else 0); w = cw * m_; h = ch * n_
    o = ''.join(f'<text x="{xs + j * cw + cw / 2:.0f}" y="{y0 - 16}" text-anchor="middle" font-size="18" fill="{ink}" opacity=".6">{nm}</text>' for j, nm in enumerate(SHORT))
    o += (f'<path d="M{xs + 14} {y0 - 6} H{xs} V{y0 + h + 6} H{xs + 14}" fill="none" stroke="{ink}" stroke-width="3"/>'
          f'<path d="M{xs + w - 14} {y0 - 6} H{xs + w} V{y0 + h + 6} H{xs + w - 14}" fill="none" stroke="{ink}" stroke-width="3"/>')
    for i in range(n_):
        for j in range(m_):
            v = M[i][j]; cx, cy = xs + j * cw + cw / 2, y0 + i * ch + ch / 2
            if heat and v != INF:
                o += f'<rect x="{xs + j * cw + 4}" y="{y0 + i * ch + 4}" width="{cw - 8}" height="{ch - 8}" fill="{ACC}" opacity="{max(.08, 1 - v / 9):.2f}"/>'
            if (i, j) in mark: o += f'<rect x="{xs + j * cw + 6}" y="{y0 + i * ch + 6}" width="{cw - 12}" height="{ch - 12}" fill="{ACC}"/>'
            elif zero_hi and v == 0: o += f'<rect x="{xs + j * cw + 6}" y="{y0 + i * ch + 6}" width="{cw - 12}" height="{ch - 12}" fill="none" stroke="{ACC_D}" stroke-width="2.5"/>'
            if (i, j) in ring: o += f'<circle cx="{cx:.0f}" cy="{cy:.0f}" r="31" fill="none" stroke="{ink}" stroke-width="2.5" stroke-dasharray="6 5"/>'
            o += f'<text x="{cx:.0f}" y="{cy + 10:.0f}" text-anchor="middle" font-size="28" fill="{INK if (i, j) in mark else ink}" opacity="{.35 if v == INF else 1}">{fmt(v)}</text>'
    lab = ''.join(P(t['priority'], PRK[t['priority']] if not (dark and t['priority'] == 'URGENT') else 'pw', 16, x0, y0 + i * ch + ch // 2 - 13) for i, t in enumerate(TASKS)) if labels else ''
    return SVG(o) + lab, xs + w
def BAR(x, y, w, h, col, extra=''): return f'<div class="a" style="left:{x:.0f}px;top:{y:.0f}px;width:{max(2, w):.0f}px;height:{h:.0f}px;background:{col};{extra}"></div>'
def CODE(x, y, w, lines, size=21, dark=True):
    bg = 'rgba(0,0,0,.35)' if dark else 'rgba(255,255,255,.7)'
    return f'<div class="a" style="left:{x}px;top:{y}px;width:{w}px;border:2px solid rgba(128,130,145,.5);background:{bg};padding:18px 22px;font-size:{size}px;line-height:1.6;white-space:pre">' + '\n'.join(lines) + '</div>'
A_ = lambda t: f'<span style="color:{ACC}">{t}</span>'
M_ = lambda t: f'<span class="mut">{t}</span>'
STEPS7 = [('1', 'ручные бригады', 'собранные диспетчером — первыми, по SLA'), ('2a', 'одиночные вызовы', 'венгерский алгоритм по всей очереди'),
          ('2b', 'бригады', 'критический слот + добор состава'), ('3', 'переброска в пути', 'свободный ближе на ≥ 3 мин — забирает'),
          ('4', 'каскад AOG', 'снять с плановой, если иначе не успеть'), ('5', 'перестановка', 'свободных — к стоянкам без прикрытия'),
          ('6', 'причины ожидания', '«нет свободного B1 с допуском на 777»'), ('7', 'аудит', 'каждое назначение — быстрейший доступный')]
WORKERS = RUN['workers']
bad_int = re.search(r'недопустимых «бумажных» выборов: (\d+) из (\d+)', REPORT).groups()

# --- 2: венгерский метод на настоящей матрице ---
rowmin = [min(r) for r in C]
R1 = [[v if v == INF else round(v - mm, 1) for v in r] for r, mm in zip(C, rowmin)]
zc = {j for i in range(n_) for j in range(m_) if R1[i][j] == 0}
theta = round(min(R1[i][j] for i in range(n_) for j in range(m_) if j not in zc and R1[i][j] != INF), 1)
R2 = [[v if (j in zc or v == INF) else round(v - theta, 1) for j, v in enumerate(r)] for r in R1]
m1, e1 = MATRIX(140, 470, C, ring=GRD); m2, e2 = MATRIX(e1 + 120, 470, R1, labels=False, zero_hi=True); m3, e3 = MATRIX(e2 + 120, 470, R2, labels=False, mark=OPT)
S('paper', 'венгерский метод', m1 + m2 + m3 + ARROWS([f'M{e1 + 24} 590 H{e1 + 96}', f'M{e2 + 24} 590 H{e2 + 96}'], INK) + f"""
{T(140, 150, 'min ∑ᵢ∑ⱼ c<sub>ij</sub>·x<sub>ij</sub>', 46)}{T(140, 225, M_('каждый вызов — один инженер, инженер — один вызов, ∞ — нет допуска'), 22)}
{T(140, 380, '① ETA, мин', 26)}{T(e1 + 120, 380, '② − минимум строки', 26)}{T(e2 + 120, 380, f'③ шаг θ = {ru(theta)}', 26)}
{T(140, 418, M_('◯ — выбор жадного'), 18)}{T(e1 + 120, 418, M_(' '.join('−' + ru(v) for v in rowmin)), 18)}{T(e2 + 120, 418, M_('нули дают назначение'), 18)}
{T(140, 860, P('жадный', 'pg', 24) + f' &nbsp;{ru(SG)} мин &nbsp;&nbsp; ' + P('венгерский', 'pa', 24) + f' &nbsp;{ru(SL)} мин', 30)}
{T(1100, 860, f'θ = {ru(theta)} — цена, которую AOG платит<br>за −3,9 мин у URGENT', 24, extra='line-height:1.4')}
""", 'Венгерский метод: три матрицы на настоящих ETA')

# --- 3: рельс из 7 шагов с подробностями ---
r3 = SVG(f'<line x1="200" y1="250" x2="1720" y2="250" stroke="{FG_N}" stroke-width="3"/>' + ''.join(
    f'<circle cx="{200 + i * 217:.0f}" cy="250" r="{32 if k == "2a" else 26}" fill="{ACC if k == "2a" else NIGHT}" stroke="{ACC if k in ("2a", "7") else FG_N}" stroke-width="3"/>'
    f'<text x="{200 + i * 217:.0f}" y="259" text-anchor="middle" font-size="22" fill="{INK if k == "2a" else FG_N}">{k}</text>' for i, (k, _, _) in enumerate(STEPS7)))
r3 += ''.join(CENTER(int(200 + i * 217), 300, 200, P(a, 'pa' if k == '2a' else 'pw', 20) + f'<div class="mut" style="font-size:17px;margin-top:10px;line-height:1.35">{b}</div>', 20) for i, (k, a, b) in enumerate(STEPS7))
S('night', 'один тик смены', r3 + f"""
{T(140, 150, 'computeDispatchPlan — один вызов функции на каждый тик смены', 30)}
<div class="a" style="left:140px;top:560px;width:1640px;display:grid;grid-template-columns:repeat(3,1fr);gap:28px">
<div style="border:2px solid {ACC};padding:22px;background:rgba(139,156,255,.1)">{P('вход', 'pa', 22)}<div style="font-size:21px;line-height:1.5;margin-top:12px">очередь вызовов, сотрудники с координатами и статусами, допуски, погода</div></div>
<div style="border:2px solid {FG_N};padding:22px">{P('ядро', 'pw', 22)}<div style="font-size:21px;line-height:1.5;margin-top:12px">чистая функция: без сети, без базы, без React — тот же код в браузере и на сервере</div></div>
<div style="border:2px solid {FG_N};padding:22px">{P('выход', 'pw', 22)}<div style="font-size:21px;line-height:1.5;margin-top:12px">назначения с маршрутами, причины ожидания, аудит каждого выбора</div></div></div>
{T(140, 900, M_(f'очередь из 200 заявок — до 60 мс · норматив конкурса 10 с'), 22)}
""", 'Рельс: 7 шагов одного тика и вход/выход функции')

# --- 4: воронка кандидатов для вызова на Boeing 777 ---
t777 = next(t for t in TASKS if '777' in t['aircraft'])
total = len(WORKERS); free_n = sum(1 for w in WORKERS if w['free']); cat_n = t777['freeOfCategory']; adm = t777['admitted']
FUN = [(total, 'в смене'), (free_n, 'свободны'), (cat_n, f'категория {t777["cat"]}'), (adm, f'допуск на {t777["aircraft"].replace("Boeing ", "")}'), (1, 'назначен')]
f4 = ''
for i, (v, lab) in enumerate(FUN):
    w = 1500 * v / total; x = 960 - w / 2; y = 200 + i * 140
    f4 += BAR(x, y, w, 100, ACC if i >= 3 else ('rgba(236,236,242,.18)' if i < 2 else 'rgba(236,236,242,.32)'))
    f4 += CENTER(960, y + 26, 900, f'<span style="font-size:40px;color:{INK if i >= 3 and w > 200 else FG_N}">{v}</span>', 40)
    f4 += T(140, y + 34, lab, 24) if True else ''
S('night', 'воронка кандидатов', f4 + f"""
{T(140, 140, M_(f'настоящий вызов ROUTINE · стоянка {t777["stand"]} · {t777["aircraft"]} · урезанная смена'), 22)}
{T(1300, 900, f'{t777["lineops"]["name"]} · ETA {ru(t777["lineops"]["eta"])} мин', 26)}
{T(140, 920, M_('без допуска на тип ВС назначения нет — ни при каких данных'), 22)}
""", 'Воронка: 10 сотрудников → 1 допущенный на 777')

# --- 5: двудольный граф настоящей очереди ---
ex, px = 520, 1360; EY = [200 + k * 150 for k in range(m_)]; PY_ = [260, 470, 680]
b5 = ''
for i in range(n_):
    for j in range(m_):
        if C[i][j] == INF: continue
        on = (i, j) in OPT; g = (i, j) in GRD
        b5 += f'<line x1="{ex + 30}" y1="{EY[j]}" x2="{px - 40}" y2="{PY_[i]}" stroke="{ACC if on else FG_N}" stroke-width="{6 if on else 1.5}" opacity="{1 if on else .3}"{" stroke-dasharray=" + chr(34) + "8 6" + chr(34) if g and not on else ""}/>'
        mx, my = ex + 30 + (px - 40 - ex - 30) * .62, EY[j] + (PY_[i] - EY[j]) * .62
        if on or g: b5 += f'<rect x="{mx - 34:.0f}" y="{my - 16:.0f}" width="68" height="30" fill="{ACC if on else NIGHT}" stroke="{ACC if on else FG_N}"/><text x="{mx:.0f}" y="{my + 7:.0f}" text-anchor="middle" font-size="18" fill="{INK if on else FG_N}">{ru(C[i][j])}</text>'
b5 += ''.join(f'<circle cx="{ex}" cy="{y}" r="28" fill="{ACC}"/><text x="{ex}" y="{y + 8}" text-anchor="middle" font-size="20" fill="{INK}">{SHORT[j]}</text>' for j, y in enumerate(EY))
S('night', 'двудольный граф', SVG(b5) + ''.join(GLYPH(PLANE, px - 36, y - 36, 72, 'fill', FG_N) + P(t['priority'], PRK[t['priority']] if t['priority'] != 'URGENT' else 'pw', 20, px + 50, y - 16) for t, y in zip(TASKS, PY_))
  + ''.join(T(160, y - 14, FULL[j], 22, cls='mut') for j, y in enumerate(EY)) + f"""
{T(140, 140, M_('инженеры B1 → вызовы · рёбра — допустимые пары · синие — выбранное паросочетание · пунктир — жадный'), 20)}
{T(1360, 860, P(ru(SG), 'pg', 28) + ' → ' + P(ru(SL), 'pa', 28) + ' мин', 30)}
""", 'Двудольный граф: инженеры × вызовы, паросочетание')

# --- 6: стоимость как многоразрядное число ---
def DIG(x, y, digits, label, col):
    o = ''.join(f'<div class="a" style="left:{x + k * 74}px;top:{y}px;width:66px;height:96px;background:{col};color:{INK};font-size:62px;display:flex;align-items:center;justify-content:center">{d}</div>' for k, d in enumerate(digits))
    return o + T(x, y + 108, label, 20, cls='mut')
S('night', 'лексикографический ключ', f"""
{T(140, 150, 'стоимость назначения — одно число, в котором разряды важнее друг друга', 30)}
{DIG(160, 300, '0', 'ярус', ACC)}{T(250, 320, '·', 60)}{DIG(300, 300, '005', 'минуты', FG_N)}{T(530, 320, ',', 60)}{DIG(570, 300, '7', '', FG_N)}{T(660, 320, '+', 60)}{DIG(720, 300, '003', 'ε × 100', 'rgba(236,236,242,.35)')}
{T(160, 480, 'c = 1000·ярус + ETA + ε', 40)}
<div class="a" style="left:1060px;top:280px;width:720px;font-size:24px;line-height:1.7">
{P('ярус 0', 'pa', 22)} точный допуск, успевает за 15 мин<br>{P('ярус 1', 'pw', 22)} старший допуск (B1 на вызов A)<br>{P('ярус 2', 'po', 22)} не успевает за 15 мин<br>{P('ε ≤ 0,09', 'pg', 22)} ротация, базы, загрузка</div>
{T(160, 650, 'Разряд «ярус» стоит 1000 минут: ни одна разница во времени его не перебьёт.<br>ε меньше точности ETA (0,1 мин): ротация не отнимет у вызова ни минуты.', 26, extra='line-height:1.5;width:1500px')}
{T(160, 880, M_('candidateKey в src/core/dispatcher.ts · TIER_GAP = 1000 · TIE_BUDGET = 0,09'), 20)}
""", 'Стоимость как число: разряды ярус · минуты · ε')

# --- 7: тепловая карта матрицы ---
m7, e7 = MATRIX(300, 280, C, cw=150, ch=130, heat=True, mark=OPT, dark=True)
S('night', 'матрица времени', m7 + f"""
{T(140, 150, M_('ETA каждого свободного B1 до каждого вызова, мин · ярче — быстрее · синие — выбор LineOps'), 22)}
{T(1460, 300, f'на AOG<br>Иванов и Петров<br>равны: {ru(C[0][0])}', 26, extra='line-height:1.4')}
{T(1460, 470, f'Кузнецов нужен<br>обоим: {ru(C[0][4])} и {ru(C[1][4])}', 26, extra='line-height:1.4')}
{T(1460, 640, 'на 777 годен<br>один Смирнов', 26, extra='line-height:1.4')}
""", 'Тепловая карта матрицы ETA с выбором')

# --- 8: гант — время до борта по вызовам ---
g8 = ''; X8 = lambda m: 420 + m / 15 * 1300
g8 += f'<div class="a" style="left:{X8(15):.0f}px;top:200px;width:4px;height:660px;background:{FG_N}"></div>' + T(int(X8(15)) - 80, 160, P('15 мин', 'pw', 22), 22)
for i, t in enumerate(TASKS):
    y = 240 + i * 210
    g8 += P(t['priority'], PRK[t['priority']] if t['priority'] != 'URGENT' else 'pw', 22, 140, y + 20) + T(140, y + 64, M_(t['aircraft']), 18)
    for k, (sol, col) in enumerate((('greedy', 'rgba(236,236,242,.3)'), ('lineops', ACC))):
        v = t[sol]['eta']; g8 += BAR(420, y + k * 56, X8(v) - 420, 44, col) + T(int(X8(v)) + 12, y + k * 56 + 8, f'{ru(v)} · {t[sol]["name"].split()[0]}', 20)
g8 += ''.join(T(int(X8(m)) - 10, 880, M_(str(m)), 18) for m in (0, 5, 10, 15))
S('night', 'кто когда приедет', g8 + T(1100, 940, P('жадный', 'pg', 20) + ' &nbsp; ' + P('LineOps', 'pa', 20), 20), 'Гант: прибытие по каждому вызову, жадный против LineOps')

# --- 9: псевдокод с пояснениями ---
code9 = [A_('function') + ' computeDispatchPlan(ctx) {',
         '  ' + M_('// 1. ручные бригады — первыми'),
         '  assignManualCrews(ctx)',
         '  ' + M_('// 2. стоимость каждой пары «вызов × сотрудник»'),
         '  for (task of queue) for (w of free)',
         '    if (!canServe(w, task)) cost = ' + A_('∞'),
         '    else cost = ' + A_('1000') + '·tier + eta + ε',
         '  plan = ' + A_('hungarian') + '(costMatrix)  ' + M_('// O(n³)'),
         '  ' + M_('// 3–5. переброска, каскад AOG, перестановка'),
         '  reassignInTransit(); cascade(); reposition()',
         '  ' + M_('// 6–7. объяснение и проверка'),
         '  return { plan, waitingReasons, ' + A_('audit') + ' }',
         '}']
S('night', 'код ядра', CODE(140, 170, 1050, code9, 24) + f"""
<div class="a" style="left:1260px;top:190px;width:520px;font-size:23px;line-height:1.5">
{P('canServe', 'pa', 22)}<div class="mut" style="margin:8px 0 26px">категория, допуск на тип ВС, срок отметки</div>
{P('eta', 'pw', 22)}<div class="mut" style="margin:8px 0 26px">Дейкстра по графу SVO: пешком, машина, тоннель</div>
{P('hungarian', 'pa', 22)}<div class="mut" style="margin:8px 0 26px">вся очередь сразу, минимум суммы</div>
{P('audit', 'pw', 22)}<div class="mut" style="margin-top:8px">никто не приехал бы раньше назначенного</div></div>
{T(140, 900, M_('упрощённо по src/core/dispatcher.ts · чистая функция без побочных эффектов'), 20)}
""", 'Псевдокод computeDispatchPlan с пояснениями')

# --- 10: дерево решений ---
def NODE_(x, y, txt, kind='q'):
    if kind == 'q': return f'<div class="a" style="left:{x - 150}px;top:{y - 36}px;width:300px;height:72px;border:2px solid {FG_N};display:flex;align-items:center;justify-content:center;font-size:22px;text-align:center;background:{NIGHT}">{txt}</div>'
    col = ACC if kind == 'ok' else 'rgba(236,236,242,.15)'
    return f'<div class="a" style="left:{x - 130}px;top:{y - 30}px;width:260px;height:60px;background:{col};color:{INK if kind == "ok" else FG_N};display:flex;align-items:center;justify-content:center;font-size:20px;text-align:center">{txt}</div>'
tree = [(380, 220, 'свободен?'), (380, 400, 'нужная категория?'), (380, 580, 'допуск на тип ВС?'), (380, 760, 'срок отметки?'),
        (1000, 400, 'успеет за 15 мин?'), (1000, 600, 'точная категория?')]
d10 = ''.join(NODE_(x, y, t) for x, y, t in tree)
d10 += NODE_(800, 220, 'занят: резерв или ждёт', 'no') + NODE_(800, 580, 'нет: ∞', 'no') + NODE_(800, 760, 'истекла: ∞', 'no')
d10 += NODE_(1500, 400, 'ярус 2', 'no') + NODE_(1500, 600, 'ярус 1', 'no') + NODE_(1000, 820, 'ярус 0 → в матрицу', 'ok')
d10 += ARROWS(['M380 258 V362', 'M380 438 V542', 'M380 618 V722', 'M530 220 H668', 'M530 580 H668', 'M530 760 H668', 'M530 790 H700 V400 H848', 'M1150 400 H1368', 'M1000 438 V562', 'M1150 600 H1368', 'M1000 638 V788'], FG_N)
d10 += T(560, 190, M_('нет'), 18) + T(560, 550, M_('нет'), 18) + T(560, 730, M_('да'), 18) + T(1190, 370, M_('нет'), 18) + T(1190, 570, M_('нет'), 18) + T(1010, 690, M_('да'), 18)
S('night', 'дерево решений', d10 + T(140, 140, M_('что ядро спрашивает про каждого сотрудника для каждого вызова'), 22), 'Дерево решений: какие вопросы ядро задаёт про каждого')

# --- 11: шесть стратегий ---
sec = REPORT.split('## Сравнение 6 стратегий: урезанная смена')[1].split('## ')[0]
ST6 = re.findall(r'^\| ([^|]+?) \| \d+/\d+ \| ([\d.]+) \| ([\d.]+) \| ([\d.]+)% \|', sec, re.M)
RUS = {'LineOps: global min-cost': 'LineOps', 'Greedy graph-based': 'жадный по графу', 'Greedy direct baseline': 'ближайший по прямой', 'FIFO qualification': 'FIFO', 'Sector/Zone-first': 'по зонам', 'Manual radio dispatch': 'по рации'}
b11 = ''
mx11 = max(float(e) for _, e, _, _ in ST6) * 1.1
for i, (nm, eta_, p95_, sla_) in enumerate(sorted(ST6, key=lambda r: float(r[1]))):
    y = 220 + i * 110; w = 1150 * float(eta_) / mx11; lo = nm.startswith('LineOps')
    b11 += T(140, y + 12, RUS.get(nm, nm), 24) + BAR(500, y, w, 64, ACC if lo else 'rgba(236,236,242,.25)') + T(int(500 + w) + 14, y + 14, f'{ru(eta_)} мин', 26)
S('night', 'шесть стратегий', b11 + T(140, 150, M_('урезанная смена 8/5/3, 12 заявок, одна и та же очередь · средний ETA'), 22) + T(140, 900, M_('npm run report · реальное ядро и граф SVO · одинаковое правило допусков'), 20), 'Шесть стратегий на одной очереди: средний ETA')

# --- 12: выигрыш растёт с дефицитом ---
labs12 = ['полная\n12 заявок', 'урезанная\n12', 'урезанная\n20', 'малая\n25']
X12 = lambda k: 300 + k * 460; Y12 = lambda v: 820 - (v - 8) / 7 * 560
c12 = ''
for key, col, nm in ((3, '#9A9AA6', 'по прямой'), (2, FG_N, 'жадный по графу'), (1, ACC, 'LineOps')):
    pts = ' '.join(f'{X12(k):.0f},{Y12(float(r[key])):.0f}' for k, r in enumerate(LOAD))
    c12 += f'<polyline points="{pts}" fill="none" stroke="{col}" stroke-width="{6 if key == 1 else 3}"/>' + ''.join(f'<circle cx="{X12(k):.0f}" cy="{Y12(float(r[key])):.0f}" r="8" fill="{col}"/>' for k, r in enumerate(LOAD))
    c12 += f'<text x="{X12(3) + 20:.0f}" y="{Y12(float(LOAD[3][key])) + 8:.0f}" font-size="22" fill="{col}">{nm} {ru(LOAD[3][key])}</text>'
c12 += ''.join(f'<text x="{X12(k):.0f}" y="{870 + ln * 26}" text-anchor="middle" font-size="20" fill="{FG_N}" opacity=".7">{s}</text>' for k, l in enumerate(labs12) for ln, s in enumerate(l.split('\n')))
S('night', 'чем меньше людей, тем важнее', SVG(c12) + T(140, 150, M_('средний ETA, мин · 100 случайных очередей на каждую нагрузку'), 22), 'Линии: выигрыш растёт с дефицитом людей')

# --- 13: водопад 19,8 → 16,2 ---
X13 = lambda v: 200 + v / 22 * 1500
d_aog = round(TASKS[0]['lineops']['eta'] - TASKS[0]['greedy']['eta'], 1); d_urg = round(TASKS[1]['lineops']['eta'] - TASKS[1]['greedy']['eta'], 1)
w13 = BAR(X13(0), 260, X13(SG) - X13(0), 90, 'rgba(236,236,242,.3)') + T(int(X13(SG)) + 16, 286, f'жадный {ru(SG)}', 28)
w13 += BAR(X13(SG), 400, X13(SG + d_aog) - X13(SG), 90, '#E8A33D') + T(int(X13(SG + d_aog)) + 16, 426, f'AOG +{ru(d_aog)}', 28)
w13 += BAR(X13(SG + d_aog + d_urg), 540, X13(SG + d_aog) - X13(SG + d_aog + d_urg), 90, ACC) + T(int(X13(SG + d_aog + d_urg)) - 230, 566, f'URGENT {ru(d_urg)}', 28)
w13 += BAR(X13(0), 680, X13(SL) - X13(0), 90, ACC) + T(int(X13(SL)) + 16, 706, f'LineOps {ru(SL)}', 28)
S('night', 'откуда выигрыш', w13 + T(140, 150, M_('сумма времени до борта по очереди, мин · настоящий прогон'), 22) + T(140, 860, 'AOG теряет 0,3 мин и всё равно в норме — URGENT получает инженера на 3,9 мин раньше', 26), 'Водопад: 19,8 → +0,3 → −3,9 → 16,2')

# --- 14: одна большая карта LineOps ---
MH0 = MH
mapL, Xm, Ym = MAP2(140 + int((1100 - MW * 1.0) / 2), 200, 'lineops')
S('night', 'маршруты на перроне', mapL + ''.join(TASKLAB(Xm, Ym, t) for t in TASKS) + f"""
<div class="a" style="left:1240px;top:220px;width:540px;font-size:23px;line-height:1.5">
{''.join(f"<div style='margin-bottom:26px'>{P(t['priority'], PRK[t['priority']] if t['priority'] != 'URGENT' else 'pw', 20)} &nbsp;{t['lineops']['name']}<div class='mut'>{t['lineops']['vehicle']} · {t['lineops']['distance']} м · {ru(t['lineops']['eta'])} мин</div></div>" for t in TASKS)}</div>
{T(1240, 800, M_('граф дорог SVO из OpenStreetMap · Дейкстра · тоннель 1,9 км'), 20)}
""", 'Одна карта SVO: маршруты LineOps с расшифровкой')

# --- 15: внештатные ситуации ---
CASES = [('AOG и один B1', 'плановый вызов ждёт с причиной, специалист уходит на AOG'), ('бригада ATA 72', '2×B1 + A: время по последнему прибывшему'),
         ('снегопад', 'пешком 3,5 км/ч, машина 12 — маршрут пересчитан'), ('никто не успевает', 'назначает быстрейшего и честно помечает > 15 мин')]
c15 = ''.join(f'<div class="a" style="left:{140 + (i % 2) * 830}px;top:{200 + (i // 2) * 340}px;width:800px;height:310px;border:2px solid {FG_N};padding:28px">'
              f'{P(a, "pa", 30)}<div style="font-size:26px;line-height:1.45;margin-top:26px">{b}</div></div>' for i, (a, b) in enumerate(CASES))
S('night', 'внештатные ситуации', c15 + T(140, 150, M_('контрольные сценарии 4–8 · все пройдены'), 22), 'Четыре внештатные ситуации карточками')

# --- 16: формула крупно с выносками ---
S('paper', 'формула стоимости', f"""
{CENTER(960, 330, 1640, 'c<sub>ij</sub> = 1000·ярус<sub>ij</sub> + ETA<sub>ij</sub> + ε<sub>ij</sub>', 76)}
{ARROWS(['M520 470 V560', 'M900 470 V560', 'M1320 470 V560', 'M1620 470 V560'], INK)}
{T(380, 580, P('стоимость', 'pk', 24) + '<div class="mut" style="font-size:20px;margin-top:10px;line-height:1.4">вызов i,<br>сотрудник j</div>', 24)}
{T(780, 580, P('ярус 0 / 1 / 2', 'pa', 24) + '<div class="mut" style="font-size:20px;margin-top:10px;line-height:1.4">точный допуск ·<br>старший · дольше 15</div>', 24)}
{T(1200, 580, P('минуты', 'pk', 24) + '<div class="mut" style="font-size:20px;margin-top:10px;line-height:1.4">Дейкстра по графу<br>с транспортом</div>', 24)}
{T(1520, 580, P('ε ≤ 0,09', 'po', 24) + '<div class="mut" style="font-size:20px;margin-top:10px;line-height:1.4">ротация,<br>загрузка</div>', 24)}
{CENTER(960, 820, 1640, M_('нет допуска → c = ∞ · ярус весит 1000 минут · ε меньше точности ETA'), 24)}
""", 'Формула стоимости крупно, с выносками')

# --- 17: время расчёта против норматива (логарифм) ---
ms17 = sorted(((float(d.split()[0]), b) for _, b, _, d in SCEN), reverse=True)[:8]
X17 = lambda v: 560 + (math.log10(max(v, .01)) + 2) / 6.3 * 1180
c17 = ''.join(f'<line x1="{X17(v):.0f}" y1="200" x2="{X17(v):.0f}" y2="880" stroke="{FG_N}" opacity=".15"/><text x="{X17(v):.0f}" y="910" text-anchor="middle" font-size="18" fill="{FG_N}" opacity=".6">{l}</text>' for v, l in ((.01, '0,01 мс'), (1, '1 мс'), (100, '100 мс'), (10000, '10 с')))
c17 += f'<line x1="{X17(10000):.0f}" y1="190" x2="{X17(10000):.0f}" y2="880" stroke="{ACC}" stroke-width="4"/>'
b17 = ''.join(T(140, 214 + i * 80, b[:30] + ('…' if len(b) > 30 else ''), 20) + BAR(560, 210 + i * 80, X17(v) - 560, 40, ACC if i == 0 else 'rgba(236,236,242,.35)') + T(int(X17(v)) + 12, 216 + i * 80, f'{ru(v)} мс', 20) for i, (v, b) in enumerate(ms17))
S('night', 'скорость расчёта', SVG(c17) + b17 + T(int(X17(10000)) - 160, 150, P('норматив 10 с', 'pa', 22), 22), 'Время расчёта против норматива 10 с (лог-шкала)')

# --- 18: аудит точками ---
N18 = int(AUD[1]); d18 = ''
for k in range(N18):
    r_, c_ = divmod(k, 13); x, y = 160 + c_ * 52, 230 + r_ * 62
    d18 += f'<circle cx="{x}" cy="{y}" r="18" fill="{ACC}"/>'
for k in range(int(bad_int[1])):
    r_, c_ = divmod(k, 13); x, y = 1040 + c_ * 52, 230 + r_ * 62
    bad = k < int(bad_int[0])
    d18 += f'<circle cx="{x}" cy="{y}" r="18" fill="{"none" if bad else "rgba(236,236,242,.35)"}" stroke="{FG_N}" stroke-width="2"/>' + (f'<line x1="{x - 13}" y1="{y - 13}" x2="{x + 13}" y2="{y + 13}" stroke="{FG_N}" stroke-width="2.5"/>' if bad else '')
S('night', 'аудит каждого назначения', SVG(d18) + f"""
{T(140, 140, P('LineOps', 'pa', 24) + f' &nbsp;{AUD[0]} из {AUD[1]} — быстрейший доступный', 26)}{T(1020, 140, P('по прямой', 'pw', 24) + f' &nbsp;{bad_int[0]} из {bad_int[1]} без допуска', 26)}
{T(140, 900, M_('сценарий 14: вся смена с демо-допусками, 39 стоянок × B1/B2/A · каждая точка — одно назначение'), 20)}
""", 'Аудит точками: 117 из 117 против 17 недопустимых')

# --- 19: скорость передвижения ---
X19 = lambda m: 300 + m / 3000 * 1400; Y19 = lambda t: 860 - t / 40 * 640
c19 = ''.join(f'<line x1="300" y1="{Y19(t):.0f}" x2="1700" y2="{Y19(t):.0f}" stroke="{FG_N}" opacity=".12"/><text x="280" y="{Y19(t) + 6:.0f}" text-anchor="end" font-size="18" fill="{FG_N}" opacity=".6">{t}</text>' for t in (0, 10, 20, 30, 40))
for nm, kmh, pen, col in (('пешком 4,5 км/ч', 4.5, 0, '#9A9AA6'), ('машина 20 км/ч', 20, .5, FG_N), ('тоннель 40 км/ч', 40, 1.5, ACC)):
    t3 = 3000 / (kmh * 1000 / 60) + pen
    c19 += f'<line x1="{X19(0)}" y1="{Y19(pen):.0f}" x2="{X19(3000)}" y2="{Y19(t3):.0f}" stroke="{col}" stroke-width="5"/><text x="{X19(3000) - 10:.0f}" y="{Y19(t3) - 14:.0f}" text-anchor="end" font-size="22" fill="{col}">{nm}</text>'
c19 += f'<line x1="300" y1="{Y19(15):.0f}" x2="1700" y2="{Y19(15):.0f}" stroke="{ACC}" stroke-dasharray="8 6" stroke-width="2"/>' + ''.join(f'<text x="{X19(m):.0f}" y="900" text-anchor="middle" font-size="18" fill="{FG_N}" opacity=".6">{m} м</text>' for m in (0, 1000, 2000, 3000))
S('night', 'почему важен транспорт', SVG(c19) + T(1500, int(Y19(15)) - 40, P('15 мин', 'pa', 20), 20) + T(140, 150, M_('время в пути от расстояния · пешком 1 км ≈ 13 мин — без машины норматив не выполнить'), 22), 'График: пешком, машина, тоннель и норматив 15 мин')

# --- 20: круговой цикл тика ---
c20 = f'<circle cx="760" cy="560" r="300" fill="none" stroke="{FG_N}" stroke-width="2" opacity=".4"/>'
l20 = ''
for i, (k, a, b) in enumerate(STEPS7):
    ang = -90 + i * 45; x = 760 + 300 * math.cos(math.radians(ang)); y = 560 + 300 * math.sin(math.radians(ang))
    c20 += f'<circle cx="{x:.0f}" cy="{y:.0f}" r="34" fill="{ACC if k == "2a" else NIGHT}" stroke="{ACC}" stroke-width="3"/><text x="{x:.0f}" y="{y + 8:.0f}" text-anchor="middle" font-size="22" fill="{INK if k == "2a" else FG_N}">{k}</text>'
    lx = 760 + 400 * math.cos(math.radians(ang)); ly = 560 + 380 * math.sin(math.radians(ang))
    l20 += CENTER(int(lx), int(ly) - 16, 260, P(a, 'pa' if k == '2a' else 'pw', 18), 18)
S('night', 'цикл тика', SVG(c20) + l20 + CENTER(760, 520, 400, 'тик смены', 40) + CENTER(760, 580, 400, M_('каждые несколько секунд'), 22) + f"""
<div class="a" style="left:1320px;top:300px;width:460px;font-size:24px;line-height:1.55">Каждый тик ядро заново решает всю очередь: новые вызовы, освободившиеся инженеры, изменившиеся маршруты.<br><br>{M_('План не «залипает»: если свободный окажется ближе на 3+ мин, едущего перебросят.')}</div>""", 'Круговой цикл тика с 7 шагами')

# --- 21: диспетчер и ядро ---
S('night', 'что видит человек и что считает ядро', f"""
<div class="a" style="left:140px;top:200px;width:780px;height:640px;border:2px dashed rgba(236,236,242,.4);padding:32px">{P('диспетчер с рацией', 'pw', 26)}
<div style="font-size:26px;line-height:1.9;margin-top:30px" class="mut">кто свободен? — спросить по рации<br>где он? — со слов<br>допуск на A350? — журнал<br>сколько ехать? — на глаз, по прямой<br>а второй вызов? — потом</div></div>
<div class="a" style="left:1000px;top:200px;width:780px;height:640px;border:2px solid {ACC};background:rgba(139,156,255,.08);padding:32px">{P('ядро LineOps', 'pa', 26)}
<div style="font-size:26px;line-height:1.9;margin-top:30px">статусы и координаты всех<br>допуски: категория, тип ВС, срок<br>ETA по графу дорог с машинами<br>вся очередь в одной матрице<br>за {ru(RUN["calcMs"])} мс</div></div>
""", 'Сравнение: что видит диспетчер и что считает ядро')

# --- 22: вывод терминала ---
term = [M_('$ ') + 'npx vitest slideData ' + M_('# настоящий прогон ядра'), '', f'очередь: {n_} вызова · свободных B1: {m_}']
for t in TASKS:
    term.append(f'{t["priority"]:<8} ст.{t["stand"]:<4} {t["aircraft"]:<18} допущено {t["admitted"]}/{t["freeOfCategory"]}')
term += ['', A_('LineOps') + ' (венгерский, вся очередь)']
term += [f'  {t["priority"]:<8} → {t["lineops"]["name"]:<16} {ru(t["lineops"]["eta"]):>4} мин  {t["lineops"]["vehicle"]}' for t in TASKS]
term += ['', M_('жадный (по одному, по приоритету)')]
term += [M_(f'  {t["priority"]:<8} → {t["greedy"]["name"]:<16} {ru(t["greedy"]["eta"]):>4} мин') for t in TASKS]
term += ['', f'сумма: {ru(SG)} → ' + A_(f'{ru(SL)} мин') + f' · расчёт {ru(RUN["calcMs"])} мс']
S('night', 'вывод прогона', CODE(140, 160, 1640, term, 23), 'Терминал: настоящий вывод прогона ядра')

# --- 23: таблица ранжирования кандидатов для AOG ---
t0 = TASKS[0]; rows23 = sorted(t0['row'], key=lambda r: (r['eta'] is None, r['eta'] or 0))
h23 = ''.join(T(x, 220, M_(h), 20) for x, h in ((160, 'сотрудник'), (620, 'допуск'), (860, 'ETA, мин'), (1100, 'ярус'), (1300, 'ключ c'), (1560, 'решение')))
for i, r in enumerate(rows23):
    y = 280 + i * 100; pick = r['name'] == t0['lineops']['name']; gr = r['name'] == t0['greedy']['name']
    h23 += BAR(140, y - 18, 1640, 80, 'rgba(139,156,255,.2)' if pick else 'transparent', f'border-bottom:1px solid rgba(236,236,242,.15)')
    h23 += T(160, y, r['name'], 26) + T(620, y, '✓' if r['eta'] is not None else '✕', 26) + T(860, y, ru(r['eta']) if r['eta'] else '—', 26) + T(1100, y, '0', 26)
    h23 += T(1300, y, ru(r['eta']) if r['eta'] else '∞', 26) + T(1560, y, P('LineOps', 'pa', 20) if pick else (P('жадный', 'pg', 20) if gr else ''), 22)
S('night', 'кандидаты на AOG', h23 + T(140, 150, M_(f'AOG · стоянка {t0["stand"]} · {t0["aircraft"]} · ключи равны у Иванова и Петрова — решает ε'), 22)
  + T(140, 860, 'Жадный берёт минимум строки (Кузнецов, 5,4). LineOps берёт Иванова: Кузнецов нужнее на URGENT.', 24), 'Таблица кандидатов на AOG с ключами')

# --- 24: санки сотрудники → вызовы ---
s24 = ''; LY = [220 + k * 130 for k in range(m_)]; RY = [280, 500, 720]
for (i, j) in OPT:
    y0_, y1_ = LY[j], RY[i]
    s24 += f'<path d="M560 {y0_} C960 {y0_} 960 {y1_} 1300 {y1_}" fill="none" stroke="{ACC}" stroke-width="{60 / C[i][j] * 2:.0f}" opacity=".75"/>'
for j, y in enumerate(LY):
    used = any(jj == j for _, jj in OPT)
    s24 += f'<rect x="520" y="{y - 30}" width="40" height="60" fill="{ACC if used else "rgba(236,236,242,.2)"}"/>'
S('night', 'потоки назначения', SVG(s24) + ''.join(T(160, y - 16, FULL[j] + M_(' · B1'), 24) for j, y in enumerate(LY))
  + ''.join(T(1340, y - 16, P(t['priority'], PRK[t['priority']] if t['priority'] != 'URGENT' else 'pw', 22) + f' &nbsp;{ru(t["lineops"]["eta"])} мин', 24) for t, y in zip(TASKS, RY))
  + T(140, 150, M_('толщина потока — чем быстрее приезд, тем толще · двое свободных остаются в резерве'), 22), 'Потоки: сотрудники → вызовы (санки)')

# --- 25: эскалация без ответа ---
X25 = lambda s: 300 + s / 120 * 1400
e25 = f'<line x1="300" y1="460" x2="1700" y2="460" stroke="{FG_N}" stroke-width="3"/>'
for s_, lab, col in ((0, 'вызов отправлен', ACC), (30, 'AOG: нет ответа 30 с', '#E8A33D'), (90, 'обычный: 90 с', FG_N)):
    e25 += f'<circle cx="{X25(s_):.0f}" cy="460" r="14" fill="{col}"/><line x1="{X25(s_):.0f}" y1="460" x2="{X25(s_):.0f}" y2="360" stroke="{col}" stroke-width="2"/>'
e25 += ''.join(f'<text x="{X25(s_):.0f}" y="510" text-anchor="middle" font-size="18" fill="{FG_N}" opacity=".6">{s_} с</text>' for s_ in range(0, 121, 30))
S('night', 'если инженер не ответил', SVG(e25) + T(int(X25(0)) - 20, 310, P('вызов', 'pa', 22), 22) + T(int(X25(30)) - 60, 310, P('AOG 30 с', 'pw', 22), 22) + T(int(X25(90)) - 70, 310, P('обычный 90 с', 'po', 22), 22) + f"""
<div class="a" style="left:300px;top:600px;width:1400px;font-size:26px;line-height:1.6">Нет «Принял» за отведённое время — вызов автоматически уходит следующему по ключу. AOG ждёт меньше: борт без права вылета.<br>{M_('src/core/replyTimeouts.ts · меняется в настройках регламента')}</div>""", 'Таймлайн эскалации: 30 с для AOG, 90 с для обычных')

# --- 26: переброска в пути ---
fr = FOREST[0]
S('night', 'переброска в пути', f"""
{T(140, 150, M_('свободный инженер забирает вызов у едущего, если приедет быстрее хотя бы на 3 мин'), 22)}
{SVG(f'<line x1="200" y1="420" x2="1000" y2="420" stroke="{FG_N}" stroke-width="3" stroke-dasharray="10 8"/><line x1="560" y1="640" x2="1000" y2="430" stroke="{ACC}" stroke-width="6"/>')}
{GLYPH(PLANE, 990, 380, 80, 'fill', FG_N)}{T(200, 370, 'едет: 9 мин', 24)}{T(520, 660, P('свободен: 4 мин', 'pa', 22), 22)}
{T(1200, 300, P('порог 3 мин', 'pa', 30), 30)}{T(1200, 380, 'выбран замером на 48 сменах:<br>2 → 3 мин, перебросок на 30% меньше', 24, extra='line-height:1.45')}
{T(1200, 540, P(f'без переброски: {ru(fr[1])} п.п.', 'pw', 26), 26)}{T(1200, 600, M_('доля прибытий ≤ 15 мин в пик'), 22)}
""", 'Переброска в пути: схема и результат замера')

# --- 27: каскад AOG ---
S('night', 'каскад ради AOG', f"""
{CENTER(960, 220, 1640, 'P = вес типа ВС × тяжесть неисправности / минуты до вылета', 40)}
<div class="a" style="left:240px;top:360px;width:640px;font-size:24px;line-height:1.9">{P('вес типа ВС', 'pa', 24)}<br>широкофюзеляжный 3 · узкий 1,5 · региональный 1</div>
<div class="a" style="left:1000px;top:360px;width:700px;font-size:24px;line-height:1.9">{P('тяжесть', 'pa', 24)}<br>двигатель, электроснабжение 2 · шасси, навигация 1 · ВСУ 0,5</div>
{CENTER(960, 640, 1640, 'AOG с P ≥ 5 может снять инженера с плановой работы, если иначе не успеть', 28)}
{CENTER(960, 720, 1640, M_('снимают только с работы с P ≤ 1,5 и выполненной меньше чем на 60%'), 22)}
{CENTER(960, 860, 1640, M_('в замере на 48 сменах ни разу не сработал — это механизм для редкой критической ситуации'), 20)}
""", 'Каскад AOG: формула приоритета и пороги')

# --- 28: минималистичный постер ---
S('night', 'одна цифра', f"""
{CENTER(960, 240, 1640, f'<span style="font-size:300px;letter-spacing:-.04em">{ru(RUN["calcMs"])}</span><span style="font-size:90px"> мс</span>', 300)}
{CENTER(960, 640, 1640, 'вся очередь, все допуски, все маршруты — одним расчётом', 34)}
{CENTER(960, 740, 1640, P(f'{ru(SG)} → {ru(SL)} мин', 'pa', 30) + ' &nbsp; ' + P('100% аудит', 'pw', 30) + ' &nbsp; ' + P('0 без допуска', 'po', 30), 30)}
""", 'Постер: одна цифра 0,6 мс и три факта')

# --- 29: лестница правил ---
RULES = ['граф дорог', 'сначала допуск', 'вся очередь сразу · венгерский', 'AOG › 15 мин › быстрее']
FAILS = [('по прямой', 'сквозь терминал'), ('по дороге', 'нет допуска'), ('жадно', f'{ru(SG)} вместо {ru(SL)}'), ('LineOps', 'всё вместе')]
CXS = [150 + i * 410 for i in range(4)]; l29 = ''
for i, (a, b) in enumerate(FAILS):
    win = i == 3
    l29 += CENTER(CXS[i] + 195, 200, 380, f'<span style="font-size:60px;color:{ACC if win else FG_N}">{"✓" if win else "✕"}</span>', 60)
    l29 += CENTER(CXS[i] + 195, 300, 380, P(a, 'pa' if win else 'pw', 26), 26) + CENTER(CXS[i] + 195, 350, 380, M_(b), 22)
for i, rule in enumerate(RULES):
    x = CXS[i]; y = 900 - (i + 1) * 80
    l29 += f'<div class="a" style="left:{x}px;top:{y}px;width:{1780 - x}px;height:72px;border:2px solid {ACC if i == 3 else FG_N};background:{"rgba(139,156,255,.28)" if i == 3 else "rgba(236,236,242,.06)"};display:flex;align-items:center;padding-left:20px;font-size:26px">{rule}</div>'
S('night', 'почему он такой', l29 + T(150, 470, M_('каждая неудача оставляет правило ↓'), 20), 'Лестница: три неудачи оставляют правила')

# --- 30: ε — настоящая ничья ---
ti = TASKS[0]; tie = [r for r in ti['row'] if r['eta'] == ti['lineops']['eta']]
S('paper', 'когда время равно', f"""
{T(140, 150, M_(f'AOG · стоянка {ti["stand"]}: у двух инженеров одинаковое ETA'), 24)}
{T(200, 260, f'{tie[0]["name"]}', 40)}{T(200, 320, f'<span style="font-size:90px">{ru(tie[0]["eta"])}</span> мин', 40)}
{T(1000, 260, f'{tie[1]["name"] if len(tie) > 1 else ""}', 40)}{T(1000, 320, f'<span style="font-size:90px">{ru(tie[1]["eta"]) if len(tie) > 1 else ""}</span> мин', 40)}
{CENTER(960, 330, 200, '=', 90)}
<div class="a" style="left:200px;top:540px;width:1520px;font-size:28px;line-height:1.6">Решает ε: кто меньше работал за смену (0,5), защита баз от оголения (0,3), текущая загрузка (0,2).<br>
{M_('Сумма ε по всей матрице ≤ 0,09 мин — меньше точности ETA (0,1 мин). Поэтому ротация выбирает только среди равных и никогда не отнимает у вызова время.')}</div>
{T(200, 880, P('ε ≤ 0,09', 'pa', 26) + ' &nbsp; ' + P('точность ETA 0,1', 'pk', 26), 26)}
""", 'Ничья: настоящий случай равных ETA и роль ε')

assert len(NAMES_V) == len(V.S) == 30, (len(NAMES_V), len(V.S))
OUTV = os.path.join(HERE, 'out_variants')
V.build(OUTV)
shutil.copytree(os.path.join(HERE, 'assets'), os.path.join(OUTV, 'assets'), dirs_exist_ok=True)
json.dump(NAMES_V, open(os.path.join(OUTV, 'names.json'), 'w', encoding='utf8'), ensure_ascii=False)
