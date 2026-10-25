# LineOps · XI, короткая колода на 4 слайда: на защите основное время занимает демонстрация продукта,
# слайды закрывают то, чего демо не покажет: проблема и команда, устройство, доказательства, экономика.
# Числа: docs/Результаты_контрольных_тестов.md (npm run report), docs/ECONOMICS_REAL.md, docs/Подбор_параметров.md.
#   python3 build_short.py && node xi_skill/shoot.mjs out_short ../LineOps_XI_4.pdf
import sys, os, re, shutil, subprocess
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xi_skill'))
from xi import *
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
OUT = os.path.join(HERE, 'out_short')
def ru(v): return str(v).replace('.', ',')

# ---------- данные отчёта ----------
REPORT = open(os.path.join(REPO, 'docs/Результаты_контрольных_тестов.md'), encoding='utf8').read()
SCEN = re.findall(r'^\| (\d+) \| (.+?) \| (.+?) \| (.+?) \|$', REPORT, re.M)
assert len(SCEN) == 14 and all(c.strip() == 'пройден' for _, _, c, _ in SCEN), SCEN
m = re.search(r'\| Средний ETA, мин \| ([\d.]+) \| ([\d.]+) \|', REPORT); ETA_INT, ETA_LO = float(m.group(1)), float(m.group(2))
m = re.search(r'Недопустимых назначений \(по допуску\) \| (\d+) из (\d+) \| (\d+) из (\d+)', REPORT); BAD, BADN, BAD_LO = m.group(1), m.group(2), m.group(3)
LOAD = re.findall(r'^\| (.+?\d+ заявок?) \| 100 \| \*\*([\d.]+)\*\* \| ([\d.]+) \| ([\d.]+) \|', REPORT, re.M)
assert len(LOAD) == 4, LOAD

# ---------- экономика (docs/ECONOMICS_REAL.md, разделы 1 и 6) ----------
ECO = open(os.path.join(REPO, 'docs/ECONOMICS_REAL.md'), encoding='utf8').read()
for s in ('**790**', '**3 500 ₽**', '**3,9 млн ₽**', '**11,5 млн ₽**', '12,9 млн ₽', '2,6 млн ₽', '**≈ 17 мес.**', '2,5 мин сокращения'):
    assert s in ECO, f'ECONOMICS_REAL.md изменился: нет «{s}»'

# ---------- QR в точках (как в build.py) ----------
def QR(url, x, y, size, ink=INK, plate='#F7F7FA', acc='#2A32A0'):
    txt = subprocess.check_output(['qrencode', '-t', 'ASCII', '-m', '0', '-l', 'Q', '-o', '-', url]).decode().splitlines()
    rows = [[ln[i:i + 2] == '##' for i in range(0, len(ln), 2)] for ln in txt if ln.strip('# ') == '' and ln.strip()]
    n = len(rows); q = 4; cell = size / (n + 2 * q)
    fin = lambda r, c: (r < 7 and c < 7) or (r < 7 and c >= n - 7) or (r >= n - 7 and c < 7)
    o = f'<rect x="{x}" y="{y}" width="{size}" height="{size}" fill="{plate}"/>'
    for r in range(n):
        for c in range(n):
            if rows[r][c] and not fin(r, c):
                o += f'<rect x="{x+(q+c)*cell+cell*.03:.1f}" y="{y+(q+r)*cell+cell*.03:.1f}" width="{cell*.94:.1f}" height="{cell*.94:.1f}" rx="{cell*.34:.1f}" fill="{ink}"/>'
    for r0, c0 in ((0, 0), (0, n - 7), (n - 7, 0)):
        ox, oy = x + (q + c0) * cell, y + (q + r0) * cell
        o += f'<rect x="{ox+cell*.5:.1f}" y="{oy+cell*.5:.1f}" width="{cell*6:.1f}" height="{cell*6:.1f}" rx="{cell*.7:.1f}" fill="none" stroke="{ink}" stroke-width="{cell:.1f}"/>'
        o += f'<rect x="{ox+cell*2:.1f}" y="{oy+cell*2:.1f}" width="{cell*3:.1f}" height="{cell*3:.1f}" rx="{cell*.5:.1f}" fill="{acc}"/>'
    return SVG(o)

def NOISE(n=3800, seed=5):
    import random; rnd = random.Random(seed)
    return SVG(''.join(f'<rect x="{rnd.random()*1920:.0f}" y="{rnd.random()*1080:.0f}" width="2" height="2" fill="#ECECF2" opacity="{rnd.choice((.15,.25,.4))}"/>' for _ in range(n)))

def BOX(x, y, w, h, title, lines, kind='pk', size=24):
    body = ''.join(f'<div style="font-size:{size}px;line-height:1.35;margin-top:6px">{l}</div>' for l in lines)
    return f'<div class="a" style="left:{x}px;top:{y}px;width:{w}px;height:{h}px;border:2px solid #0A0A10;padding:14px 18px;background:rgba(255,255,255,.6)">{P(title, kind, 28)}{body}</div>'

D = Deck('LineOps — защита, 4 слайда')

# 01 титул и проблема
D.slide('night', '', '', f"""
{NOISE()}
{IMG('assets/plane_ascii.png', 1100, 120, None, 700, 'opacity:.45')}
{IMG('assets/logo_dp.png', 140, 90, 70)}{IMG('assets/logo_aeroflot.png', 1380, 96, 400)}
{T(250, 112, 'Инженеры транспорта · «Авиаперевозки»', 24, cls='mut')}
{IMG('assets/logo_lineops.png', 140, 200, 980)}
{T(140, 470, A('кого отправить к борту'), 60)}
{T(140, 550, 'диспетчеризация линейного ТО на перроне Шереметьево', 28, cls='mut')}
{P('790', 'pa', 64, 140, 650)}{T(370, 662, 'технических задержек Аэрофлота<br>в SVO за год', 26, extra='line-height:1.3')}
{P('15 мин', 'pw', 64, 900, 650)}{T(1190, 662, 'регламент прибытия<br>бригады к борту', 26, extra='line-height:1.3')}
{T(140, 770, 'Сегодня диспетчер ищет инженера по рации и выбирает по схеме «по прямой». Кто свободен, где он, есть ли допуск на этот тип ВС, есть ли машина — в голове.', 28, cls='mut', extra='width:1180px;line-height:1.4')}
{T(140, 910, 'Дмитрий Фастовец · Матвей Глушенков · Мария Козлова', 28)}
{T(140, 955, 'Лицей № 27, Брянск', 24, cls='mut')}
{P('прод', 'pa', 22, 1610, 740)}{QR('https://charg3d.ru/lineops/', 1610, 780, 170)}
{T(1500, 958, 'charg3d.ru/lineops', 22, cls='mut', extra='width:280px;text-align:right')}
{SRC('790 = 73 000 вылетов × 10,7% задержанных (КПЭ 2025) × 10,1% по техпричинам (Минтранс, 2026), расчёт в ECONOMICS_REAL.md', 1000)}
""")

# 02 как работает: путь вызова и архитектура
FLOW = [('вызов', ['стоянка, тип ВС', 'неисправность ATA', 'приоритет AOG']),
        ('допуск', ['категория B1/B2/A', 'допуск на тип ВС', 'срок отметки']),
        ('маршрут', ['Дейкстра по графу', 'дорог SVO (OSM)', 'пешком · машина']),
        ('назначение', ['вся очередь сразу:', 'венгерский алгоритм', 'AOG › 15 мин › ETA'])]
FX, FW, FG_ = 140, 370, 53
flow = ''.join(BOX(FX + i * (FW + FG_), 170, FW, 250, t, ls, 'pa' if i == 3 else 'pk') + N(FX + i * (FW + FG_) + FW - 60, 186, i + 1) for i, (t, ls) in enumerate(FLOW))
flow += ARROWS([f'M{FX + i * (FW + FG_) + FW + 6} 295 H{FX + (i + 1) * (FW + FG_) - 8}' for i in range(3)], INK)
arch = (BOX(140, 520, 470, 330, 'клиенты', ['диспетчерская: карта,', 'очередь, «почему не он»', 'приложение инженера', 'бот в Telegram', 'голос: LineOps Copilot'])
        + BOX(730, 520, 520, 330, 'сервер смены', ['Node 22 · WebSocket', 'журнал: SQLite / PostgreSQL', 'REST API + OpenAPI', 'логи JSON, requestId, /metrics', 'права проверяет сервер'], 'pa')
        + BOX(1370, 520, 410, 330, 'ядро · чистый TS', ['computeDispatchPlan', 'тот же код в браузере', 'и на сервере', 'параметры обоснованы', 'замером на 48 сменах'])
        + ARROWS(['M610 685 H722', 'M1250 685 H1362'], INK) + T(632, 650, 'WS', 22, cls='mut') + T(1268, 650, 'план', 22, cls='mut'))
D.slide('paper', 'как работает', None, flow
        + T(140, 125, 'путь вызова', 24, cls='mut') + arch + T(140, 470, 'архитектура', 24, cls='mut')
        + GB(f'Расчёт всей очереди из 200 заявок — до 60 мс при требовании 10 с. Никогда не назначает без допуска; при равном времени прибытия ротация не может перевесить минуты.'))

# 03 доказательства
def deficit_chart(x=1000, y=250, w=780, h=330, vmax=15):
    labs = ['полная\n12 заявок', 'урезанная\n12 заявок', 'урезанная\n20 заявок', 'малая\n25 заявок']
    gw, bw, o = w / 4, 70, ''
    for i, r in enumerate(LOAD):
        gx = x + i * gw + (gw - bw * 2 - 8) / 2
        for j, (v, c) in enumerate(((float(r[3]), '#9A9AA6'), (float(r[1]), ACC))):
            bh = h * v / vmax; rx = gx + j * (bw + 8)
            o += f'<rect x="{rx:.0f}" y="{y+h-bh:.0f}" width="{bw}" height="{bh:.0f}" fill="{c}"/><text x="{rx+bw/2:.0f}" y="{y+h-bh-10:.0f}" text-anchor="middle" font-size="20" fill="{INK}">{ru(round(v, 1))}</text>'
        for k, line in enumerate(labs[i].split('\n')):
            o += f'<text x="{x+i*gw+gw/2:.0f}" y="{y+h+34+k*26}" text-anchor="middle" font-size="21" fill="{INK}">{line}</text>'
    o += f'<line x1="{x}" y1="{y+h}" x2="{x+w}" y2="{y+h}" stroke="{INK}" stroke-width="2"/>'
    return SVG(o)
d_small = round(float(LOAD[3][3]) - float(LOAD[3][1]), 1)
D.slide('paper', 'доказательства', 'npm run report · npm run study', IMG('assets/dots_einstein.png', 1240, 40, 640, None, 'opacity:.15;transform:scaleX(-1)') + f"""
{T(140, 160, '14/14', 110, cls='w')}{T(140, 285, 'контрольных сценариев: 10 из задания,<br>4 по допускам сверх него', 24, extra='line-height:1.3')}
{P(ru(ETA_INT), 'pk', 64, 140, 390)}{T(330, 395, '→', 56)}{P(ru(ETA_LO), 'pa', 64, 420, 390)}{T(620, 405, 'мин', 30)}
{T(140, 480, 'средний ETA: «интуитивный» выбор<br>диспетчера → LineOps, одиночные вызовы', 24, extra='line-height:1.3')}
{P(f'{BAD} из {BADN}', 'pk', 48, 140, 590)}{T(440, 592, '→', 44)}{P(f'{BAD_LO} из {BADN}', 'pa', 48, 510, 590)}
{T(140, 665, 'выборов без допуска на тип ВС', 24)}
{P('≤ 60 мс', 'po', 40, 140, 730)}{T(370, 738, 'расчёт очереди<br>из 200 заявок', 22, extra='line-height:1.25')}{P('460+', 'po', 40, 600, 730)}{T(760, 738, 'авто-<br>тестов', 22, extra='line-height:1.25')}
{T(1000, 160, 'при нехватке людей: средний ETA, мин', 26)}
{P('по прямой', 'pg', 22, 1000, 205)}{P('LineOps', 'pa', 22, 1170, 205)}{P(f'до −{ru(d_small)} мин', 'pk', 22, 1560, 205)}
{deficit_chart()}
<div class="a" style="left:1000px;top:690px;width:780px;padding:16px 20px;border:2px dashed #0A0A10;font-size:23px;line-height:1.4">
{P('метрики', 'pa', 22)} прибытие от вызова · доля ≤ 15 мин · P95 · «быстрейший доступный» — 100%<br>
{P('параметры', 'pk', 22)} проверены на 48 сменах, порог переброски изменён замером 2 → 3 мин, где эффекта нет — не заявляем</div>
{GB('Выигрыш на одиночных вызовах мал: ближайший по прямой обычно и так ближайший по дорогам. Сила LineOps — в дефиците людей и машин и в допусках.')}
""")

# 04 эффект, аналоги, дальше
D.slide('night', 'эффект', 'для ПАО «Аэрофлот»', IMG('assets/ascii_ruble_d.png', 1180, 90, 640, None, 'opacity:.14') + f"""
<div class="a" style="left:140px;top:160px;width:1640px;padding:18px 26px;border:2px dashed #ECECF2;font-size:32px;line-height:1.45">
790 техзадержек × {P('1,4 мин', 'pa', 32)} (измерено) × 3 500 ₽/мин = {P('3,9 млн ₽ в год', 'pw', 32)} &nbsp;<span class="mut">только SVO</span></div>
{P('с гипотезами пилота', 'po', 26, 140, 330)}{T(140, 385, '+ 2 мин поиска по рации, + повторные вызовы без допуска', 24, cls='mut')}
{T(140, 430, '11,5 млн ₽', 72, cls='w')}{T(140, 520, 'в год · минимальный пилот окупается за ' + A('≈ 17 мес.'), 26)}
{P('пилот', 'po', 26, 960, 330)}{T(960, 385, 'CAPEX 12,9 млн ₽ · OPEX 2,6 млн ₽/год', 26)}
{T(960, 430, 'критерий успеха', 26, cls='mut')}{T(960, 470, A('2,5 мин') + ' на каждую техзадержку', 40)}
{T(960, 530, 'хронометраж в первый месяц', 24, cls='mut')}
{HLINE(140, 625, 1640, .25, FG_N)}
{P('ниша', 'pw', 26, 140, 670)}{T(330, 672, 'GroundStar, «Купол» (бывш. AMOS) — планы и наряды ТО. LineOps — слой «кого отправить прямо сейчас»: ETA по дорогам, допуски, регламент 15 мин', 24, extra='width:1450px;line-height:1.35')}
{P('дальше', 'pa', 26, 140, 790)}{P('хронометраж смены SVO', 'po', 24, 330, 792)}{P('интеграция с ИС «Купол»', 'po', 24, 700, 792)}{P('18 станций сети: эффект ×2,4', 'po', 24, 1100, 792)}
{P('честно', 'pw', 26, 140, 890)}{T(330, 892, 'по одному измеренному выигрышу пилот в SVO не окупается — поэтому гипотезы проверяются первыми', 24, cls='mut', extra='width:1450px')}
{SRC('ECONOMICS_REAL.md: курс ЦБ 24.10.2026, стоимость минуты по EUROCONTROL с российскими параметрами, затраты по рынку 2025–2026; ×2,4 — SVO ≈ 42% рейсов', 985)}
""")

D.build(OUT)
shutil.copytree(os.path.join(HERE, 'assets'), os.path.join(OUT, 'assets'), dirs_exist_ok=True)
