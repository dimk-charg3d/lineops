# LineOps · XI, короткая колода на 4 слайда в манере Biogaz / XI FFINAL: мало элементов, но крупных,
# облако пикселей на фоне, чипы, серая плашка-вывод. Данные те же, что в build_short.py (берутся оттуда при сборке).
#   python3 make_clouds.py && python3 build_xi_short.py && node xi_skill/shoot.mjs out_xi ../LineOps_XI_4.pdf
import sys, os, re, json, shutil, math, random
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, 'build_short.py'), encoding='utf8').read()
def seg(a, b): return src[src.index(a):src.index(b)]
# данные из старого генератора: слайды в нём не вызываем, берём только вычисления
exec(compile(src[:src.index("D.slide('night', 'архитектура'")], 'build_short.py', 'exec'), globals())
exec(compile(seg('# ================= 02', "D.slide('night', 'алгоритм'"), 'build_short.py', 'exec'), globals())
exec(compile(seg('# ================= 03', "D.slide('paper', 'метрики'"), 'build_short.py', 'exec'), globals())
exec(compile(seg('# ================= 04', "D.slide('night', 'CI/CD'"), 'build_short.py', 'exec'), globals())
OUT = os.path.join(HERE, 'out_xi')
D = Deck('LineOps — защита, 4 слайда')
CLOUD = lambda n, op=.22: IMG(f'assets/px_cloud_{n}.png', 0, 0, 1920, 1080, f'opacity:{op}')
def CH(w, size):  # ширина плашки с текстом
    return int(len(w) * size * .6 + size * .6)
def SYN(a, b, size):
    return CH(a, size)

# ================= 01 архитектура: четыре шага вызова вокруг сервера (раскладка «базовый агент» из XI FFINAL) =================
YB = 520
def ROW(items, y, size=26, gap=14):
    ws = [int(len(t) * size * .62 + size * .8) for t in items]; x = 960 - (sum(ws) + gap * (len(ws) - 1)) // 2; o = ''
    for t, w in zip(items, ws): o += P(t, 'pg', size, x, y); x += w + gap
    return o
_api = [p for _, p, _ in KEY_API]
chips_api = ROW(_api[:3], 120) + ROW(_api[3:], 176)
def STACK(x, y, items, size=28, right=False):
    return ''.join(P(t, k, size, x, y + i * 50) for i, (t, k) in enumerate(items))
STEP1 = STORY[0][1]; STEP2 = STORY[1][1]; STEP3 = STORY[2][1]; STEP4 = STORY[3][1]
s1 = chips_api + ARROWS(['M960 236 V396'], FG_N)
s1 += GLYPH(PLANE, 840, 405, 230, 'gray', ACC, rot=90, sw=1.4) + T(826, 650, P('сервер смены', 'pw', 34), 34)
s1 += T(650, 710, M_('Node 22 + engine-go (Go-ядро и сервер)<br>142 стоянки · 713 вершин · 803 ребра · 149 дефектов (76 MEL)<br>очередь 200 заявок — ' + ru(MAX_MS) + ' мс'), 21, extra='line-height:1.5;width:620px;text-align:center')
# четыре угла: чипы над словом, слово, строка с настоящими значениями
s1 += STACK(140, 230, [('диспетчерская', 'pw'), ('Telegram-бот', 'pw'), ('голос · 179 фраз', 'pw')]) + T(140, 370, 'Вызов', 96, cls='w') + T(140, 500, M_(STEP1), 25, extra='width:390px;line-height:1.3')
s1 += STACK(1380, 230, [('canServe', 'pw'), ('Дейкстра', 'pw'), ('венгерский', 'pa')]) + T(1380, 370, 'Решение', 96, cls='w') + T(1380, 500, M_(STEP2), 25, extra='width:470px;line-height:1.3')
s1 += STACK(140, 600, [('журнал', 'pw'), ('граф SVO', 'pw')]) + T(140, 700, 'Журнал', 96, cls='w') + T(140, 830, M_(f'{STEP3} · {len(TABLES)} таблиц БД'), 25, extra='width:430px;line-height:1.3')
s1 += STACK(1380, 600, [('PWA', 'pa'), ('APK', 'pa')]) + T(1380, 700, 'Инженер', 96, cls='w') + T(1380, 830, M_(STEP4), 25, extra='width:470px;line-height:1.3')
s1 += ARROWS([f'!M830 {YB} H560', f'!M1090 {YB} H1300'], FG_N)
s1 += ARROWS([f'M560 {YB} V430 H452', f'M1300 {YB} V430 H1368', f'M560 {YB} V760 H506', f'M1300 {YB} V760 H1368'], FG_N)
s1 += N(537, 452, 1) + N(1277, 452, 2) + N(537, 617, 3) + N(1277, 617, 4)
s1 += T(602, 960, P('приложение + уникальный алгоритм + бот', 'pw', 30), 30)
s1 += T(560, 912, P(f'{LOC_TOTAL // 1000} тыс. строк', 'pa', 26) + ' ' + P('143 Vitest + 207 Go', 'pw', 26) + ' ' + P(f'{len(SERVER_DEPS)} зависимости', 'po', 26), 26)
D.slide('night', 'архитектура', 'как устроен LineOps', CLOUD(1, .22) + s1)

# ================= 02 алгоритм =================
STP = [('вызовы', 'pw', f'{len(MT_)} вызовов · {len(MW_)} свободных', 'очередь'),
       ('допуск', 'pw', 'категория · тип ВС · срок отметки', f'на A330 годны {adm_} из {n_b2} B2'),
       ('маршрут', 'pw', 'Дейкстра по графу SVO', f'от {ru(min(etas_))} до {ru(round(max(etas_)))} мин'),
       ('матрица', 'pa', 'цена каждой пары', '1000·ярус + ETA + ε'),
       ('назначение', 'pa', 'венгерский алгоритм', f'{ru(MX_["sumGreedy"])} → {ru(MX_["sumLineops"])} мин')]
s2 = ''
for i, (w, k, body, ex) in enumerate(STP):
    y = 270 + i * 108
    s2 += N(140, y + 8, i + 1) + P(w, k, 46, 210, y) + T(570, y - 2, body, 26) + T(570, y + 38, A_(ex), 26)
s2 += ARROWS(['!M163 322 V690'], FG_N)
# матрица и график справа
mx0, my0, cs = 1230, 290, 20; mm = ''
for i, t in enumerate(MT_):
    for kk, c in enumerate(t['cells']):
        x, y = mx0 + kk * (cs + 2), my0 + i * 27
        if not c['ok']: mm += f'<rect x="{x + 4}" y="{y + 4}" width="{cs - 8}" height="{cs - 8}" fill="{FG_N}" opacity=".12"/>'; continue
        pick = idx[t['lineops']] == kk
        a_ = 1 if pick else (.1 if c['tier'] == 2 else max(.2, min(.8, 1 - c['eta'] / 16)))
        mm += f'<rect x="{x + 1}" y="{y + 1}" width="{cs - 2}" height="{cs - 2}" fill="{ACC}" opacity="{a_:.2f}"/>'
        if pick: mm += f'<rect x="{x}" y="{y}" width="{cs}" height="{cs}" fill="none" stroke="{FG_N}" stroke-width="2.5"/>'
s2 += SVG(mm) + T(1230, 252, M_('цена каждой пары, выбор — в рамке'), 24)
gx, gy, gw, gh = 1230, 655, 540, 160; g = ''; labs = ['полная', 'урезан.', 'урезан.', 'малая']; subs = ['12 заявок', '12', '20', '25']; gwid = gw / 4; bw = 34
for kk, r in enumerate(SW):
    for j, (v, col) in enumerate(((float(r[3]), '#9A9AA6'), (float(r[2]), 'rgba(236,236,242,.9)'), (float(r[1]), ACC))):
        bh = gh * v / 15; bx = gx + kk * gwid + (gwid - 3 * bw - 6) / 2 + j * (bw + 3)
        g += f'<rect x="{bx:.0f}" y="{gy + gh - bh:.0f}" width="{bw}" height="{bh:.0f}" fill="{col}"/>'
    g += f'<text x="{gx + kk * gwid + gwid / 2:.0f}" y="{gy + gh + 28}" text-anchor="middle" font-size="21" fill="{FG_N}" opacity=".8">{labs[kk]} · {subs[kk]}</text>' if False else f'<text x="{gx + kk * gwid + gwid / 2:.0f}" y="{gy + gh + 28}" text-anchor="middle" font-size="21" fill="{FG_N}" opacity=".8">{labs[kk]}</text>'
g += f'<line x1="{gx}" y1="{gy + gh}" x2="{gx + gw}" y2="{gy + gh}" stroke="{FG_N}" opacity=".5"/>'
for kk, r in enumerate(SW):  # значение LineOps — плашкой над группой, чтобы не налезало на соседние столбцы
    top = gy + gh - gh * max(float(r[1]), float(r[2]), float(r[3])) / 15 - 52; txt = ru(round(float(r[1]), 1))
    s2 += P(txt, 'pa', 26, int(gx + kk * gwid + gwid / 2 - (len(txt) * 26 * .6 + 16) / 2), int(top))
s2 += SVG(g) + T(1230, 500, M_('средний ETA, мин · 100 очередей'), 24)
s2 += T(1230, 868, P('по прямой', 'pg', 22) + ' ' + P('жадный', 'pw', 22) + ' ' + P('LineOps', 'pa', 22), 22)
kp = (KPI(140, 100, 'сумма по очереди, мин', ru(MX_['sumGreedy']), ru(MX_['sumLineops']), f'−{round((1 - MX_["sumLineops"] / MX_["sumGreedy"]) * 100)}%')
      + KPI(760, 100, 'малая смена, мин на вызов', ru(round(float(last[2]), 1)), ru(round(float(last[1]), 1)), f'−{round((1 - float(last[1]) / float(last[2])) * 100)}%')
      + KPI(1380, 100, 'расчёт всей матрицы', ru(MX_['calcMs']) + ' мс', '', ''))
D.slide('deep', 'алгоритм', 'как выбирается инженер', CLOUD(2, .16) + kp + s2
        + GB(f'Аналоги — тот же граф и те же допуски, меняется только способ выбора. На малой смене: жадный по очереди {ru(round(float(last[2]), 1))} мин, ближайший по прямой {ru(round(float(last[3]), 1))} мин, LineOps {ru(round(float(last[1]), 1))} мин на вызов.'))

# ================= 03 метрики =================
exec(compile(seg('# ================= 03', "D.slide('paper', 'метрики'"), 'build_short.py', 'exec'), globals())
CH3 = (KPI(140, 100, 'время до борта, мин', ru(ETA_INT), ru(ETA_LO), f'−{ru(d_eta)}%', GRN, dark=False)
       + KPI(740, 100, 'успели за 15 мин', ru(SLA_INT) + '%', ru(SLA_LO) + '%', f'+{ru(d_sla)} п.п.', GRN, dark=False)
       + KPI(1340, 100, 'худшие 5% (P95), мин', ru(p_old), ru(p_new), f'−{ru(d_p95)}%', GRN, dark=False))
strike = lambda t, sz: f'<span class="p pk" style="font-size:{sz}px;text-decoration:line-through;opacity:.6">{t}</span>'
D.slide('paper', 'метрики', 'что значит «лучше»', CONSTRUCT('#1E8E5A', .2) + CH3 + '<div class="a" style="left:0;top:84px;width:1920px;height:640px">' + SVG(c) + labels + f"""
{P('регламент 15 мин', 'pk', 28, int(TX(15)) - 120, 186)}
{T(TX0 + 14, 512, 'успели', 26, cls='mut')}{T(int(TX(15)) + 14, 512, 'не успели — пустые точки', 26, cls='mut')}
{T(int(TX(15)) + 24, 224, 'хвост: худшие 5%', 26)}
{T(TX1 - 240, 612, 'минут от вызова', 24, cls='mut')}
</div>""" + T(140, 810, strike('метры', 40) + ' ' + strike('миллисекунды', 40) + '&nbsp;&nbsp;→&nbsp;&nbsp;' + P('минуты до борта', 'pa', 40) + ' ' + P('быстрейший', 'pa', 40), 40)
  + GB('Простой самолёта стоит денег, поэтому меряем минуты до борта и проверяем каждое назначение. На графике все 576 назначений: 246 быстрее, 330 равно, 0 медленнее; малая смена 8,6 против 14,06 мин.'), fan=True)

# ================= 04 CI/CD =================
ST4 = [('git push', 'pw', 'в main'), ('test', 'pk', 'Vitest: SQLite + PostgreSQL 16, сборка фронта'), ('images', 'pk', 'web · api → GHCR, тег = хеш коммита'),
       ('smoke', 'pk', './LineOps.sh как у жюри, офлайн-файл в Chromium'), ('deploy', 'pk', 'ssh · pull :хеш · compose up'), ('charg3d.ru', 'pa', 'прод обновлён, хеш в /api/health')]
x, s4, bus = 140, '', []
for i, (w, k, note) in enumerate(ST4):
    wd = CH(w, 40) + 24
    s4 += P(w, k, 40, x, 520) + T(x, 592, M_(note), 24, extra=f'width:{max(wd, 230)}px;line-height:1.3')
    if i < len(ST4) - 1: bus.append(f'M{x + wd + 10} 546 H{x + max(wd, 230) + 40}')
    x += max(wd, 230) + 60
s4 += ARROWS(bus, FG_N)
D.slide('night', 'CI/CD', 'каждый push — запуск', CLOUD(4, .16) + IMG('assets/art_astronaut.png', 1560, 56, 240, None, 'opacity:.9') + hm + s4 + f"""
{T(140 + hmw + 60, 150, str(COMMITS), 170, cls='w')}{P('коммитов', 'pa', 34, 140 + hmw + 70, 340)}{T(140 + hmw + 330, 346, M_(f'{NIGHT_N} — после 22:00'), 28)}
{T(140, 130, M_(f'коммиты с {FIRST[8:]}.{FIRST[5:7]}: неделя — столбец, ярче = больше'), 22)}
{T(140, 800, P('✕ не healthy за 90 с', 'po', 30) + ' → ' + P('↺ откат на прошлый тег', 'pk', 30) + ' автоматически', 30)}
{P(f'≈{ru(round(RUN_S / 60, 1))} мин', 'pa', 64, 140, 880)}{T(140, 965, M_('от push до прода без рук'), 26)}
{P(f'{RUNS_OK} из {RUNS}', 'pw', 64, 640, 880)}{T(640, 965, M_('прогонов зелёные'), 26)}
{P(f'{RUNS_FAIL}', 'po', 64, 1180, 880)}{T(1180, 965, M_('раз CI не пустил сломанное в прод'), 26)}
{T(1460, 880, M_('сервер ничего не собирает:<br>только готовые образы'), 26, extra='line-height:1.35')}
""")

D.build(OUT)
shutil.copytree(os.path.join(HERE, 'assets'), os.path.join(OUT, 'assets'), dirs_exist_ok=True)
SEC = ['sec-graphite', '', 'sec-mint', 'sec-forest']
_p = os.path.join(OUT, 'index.html'); _h = open(_p, encoding='utf8').read().split('<section class="s ')
for i, cls in enumerate(SEC):
    if cls: _h[i + 1] = _h[i + 1].replace('"', ' ' + cls + '"', 1)
_css = '''.night.sec-graphite{background:#0E1220;--g1:rgba(139,156,255,.06);--g2:rgba(139,156,255,.15)}
.paper.sec-mint{background:#F2FAF5;--g1:rgba(30,142,90,.17);--g2:rgba(30,142,90,.42)}
.night.sec-forest{background:#08201A;--g1:rgba(127,224,181,.06);--g2:rgba(127,224,181,.16)}
</style>'''
open(_p, 'w', encoding='utf8').write('<section class="s '.join(_h).replace('</style>', _css, 1))
