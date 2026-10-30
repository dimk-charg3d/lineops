# LineOps XI: сжатая колода из 15 слайдов. Запуск: python3 build_xi15.py  → index.html, затем node shoot.mjs → PDF
# Цифры — из README, docs/economics/ECONOMICS_AND_BENCHMARKS.md и docs/contest/Результаты_контрольных_тестов.md (npm run report).
import glob, html, json, os, re, subprocess
from xi_lib import *
import xi_lib
from make_ascii import ascii_logo, ascii_plane, ascii_approach, ascii_globe, ascii_map, ascii_bars

DOCS = os.path.join(HERE, '..', '..')
CW = 0.6  # ширина знака в долях кегля

def ASC(x, y, w, body, cols, rows, extra='', rowh=None):
    """Блок ASCII: cols знаков ровно на w пикселей (geometricPrecision — без округления ширины знака)"""
    fs = w / cols / CW
    lh = rowh or fs
    return f'<pre class="asc" style="left:{x}px;top:{y}px;width:{w}px;height:{lh * rows:.0f}px;font-size:{fs:.3f}px;line-height:{lh:.3f}px;{extra}">{body}</pre>'

def TERM(x, y, w, lines, fs=25):
    return f'<div class="term" style="left:{x}px;top:{y}px;width:{w}px;font-size:{fs}px">{chr(10).join(lines)}</div>'

# ---------- данные ----------
md = open(os.path.join(DOCS, 'contest', 'Результаты_контрольных_тестов.md'), encoding='utf8').read()
CTRL = re.findall(r'^\| (\d+) \| (.+?) \| (пройден|не пройден) \| ([\d.]+) мс \|$', md, re.M)
assert len(CTRL) == 14 and all(r[2] == 'пройден' for r in CTRL), len(CTRL)
TESTS_TOTAL = 385  # npm test
COMMITS = int(subprocess.check_output(['git', '-C', HERE, 'rev-list', '--count', 'HEAD']).decode())
TS_K = round(sum(sum(1 for _ in open(os.path.join(d, f), encoding='utf8')) for d, _, fs in os.walk(os.path.join(HERE, '..', '..', '..', 'src')) for f in fs if f.endswith(('.ts', '.tsx')) and not f.endswith('.generated.ts')) / 1000)

def plural(n, one, few, many):
    return one if n % 10 == 1 and n % 100 != 11 else few if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14 else many
MAXMS = max(float(r[3]) for r in CTRL)
CAPMS = 60  # верхняя граница: «≤ 60 мс» (замер колеблется 46–56 мс), требование задания < 10 с

# 01 обложка
LOGO, lc, lr = ascii_logo(440)
APPR = ascii_approach(330, 36)
slide('night', '', '', f"""
{ASC(140, 60, 1640, APPR, 330, 36, 'opacity:.78')}
{ASC(140, 380, 1640, LOGO, lc, lr, 'font-weight:600')}
{T(140, 820, A('кого отправить к борту'), 64)}
{P('Инженеры транспорта', 'w', 32, 140, 930)}{P('ОТО на перроне · SVO', 'po', 32, 520, 930)}{P('charg3d.ru/lineops', 'pa', 32, 930, 930)}
<div class="a cap" style="left:1320px;top:936px;width:470px;font-size:20px;text-align:right">Лицей № 27, Брянск · Фастовец Д., Глушенков М., Козлова М.</div>
""")

# 02 проблема
slide('night', 'проблема', None, f"""
{ASC(960, 80, 920, ascii_plane(120, 70, 35, size=58, cx=.5, cy=.5), 120, 70, 'opacity:.9')}
{P('Аэрофлот · хаб Шереметьево', 'w', 40, 140, 190)}
{T(140, 290, A('117 500') + ' рейсов в 2024 году', 54)}
{T(140, 370, A('≈160') + ' вылетов из SVO в сутки', 54)}
{T(140, 470, 'дефект перед вылетом —<br>бригада ОТО у борта', 54, extra='line-height:1.25')}
{P('кто свободен?', 'pa', 34, 140, 690)}{P('где он сейчас?', 'pa', 34, 480, 690)}{P('есть ли допуск B1?', 'pa', 34, 880, 690)}
{T(140, 770, '15 мин', 190, cls='w')}
{SRCN('«Коммерсантъ», 11.07.2025; вылеты из SVO — оценка команды (117 500 / 2 / 365); 15 минут — регламент конкурса', 990)}
""")

# 03 как назначают сейчас
slide('paper', 'как назначают сейчас', None, f"""
{P('«кто рядом с D24?»', 'pk', 30, 160, 230)}
{T(150, 280, 'Рация', 130, cls='w')}
{P('B1 · Иванов · свободен?', 'pk', 30, 700, 450)}
{T(690, 500, 'Журнал', 130, cls='w')}
{P('по прямой', 'pk', 30, 1400, 230)}
{T(1390, 280, 'Схема', 130, cls='w')}
{ARROWS(['M560 360 H600 V560 H660', 'M1260 580 H1300 V360 H1370'], INK)}
{N(577, 430, 1)}{N(1277, 430, 2)}
{P('≈2 мин', 'pa', 28, 520, 610)}{P('на глаз', 'pa', 28, 1240, 610)}
{GB('Ближайший по прямой — не всегда ближайший по дорогам: тоннель, объезды терминалов, машина в автопарке. Время опроса по рации — допущение, нужен хронометраж смены.')}
""", fan=True)

# 04 решение: конвейер
PIPE = """\
+------------+     +------------+     +--------------+     +------------+     +----------------+
| ВЫЗОВ      | --> | ДОПУСК     | --> | КАНДИДАТЫ    | --> | МАРШРУТ    | --> | НАЗНАЧЕНИЕ     |
| стоянка    |     | B1 / B2 / A|     | свободные,   |     | по дорогам |     | венгерский     |
| дефект ATA |     | тип ВС     |     | статус,      |     | Дейкстра   |     | алгоритм       |
| приоритет  |     | отметки    |     | координаты   |     | пешком/авто|     | + аудит выбора |
+------------+     +------------+     +--------------+     +------------+     +----------------+
      |                                                                              |
      +------------------------- ≤ 15 мин: иначе эскалация начальнику смены ---------+"""
slide('deep', 'решение', None, f"""
{ASC(140, 200, 1640, html.escape(PIPE), 98, 8, 'color:#ECECF2;font-weight:500', rowh=34)}
{P('смена SVO', 'w', 40, 140, 560)}
{T(140, 640, '40', 150, cls='w')}{T(380, 700, 'инженеров', 40)}
{P('22 B1', 'pa', 34, 140, 830)}{P('12 B2', 'pa', 34, 330, 830)}{P('6 A', 'pa', 34, 520, 830)}{P('20 машин', 'po', 34, 650, 830)}
{T(1100, 590, 'на расчёт:', 36, cls='mut')}{P(f'≤ {CAPMS} мс', 'pa', 120, 1100, 650)}
{T(1100, 840, 'даже при очереди из 200 заявок', 34)}
""")

# 05 граф перрона
MAPH, mc, mr = ascii_map(112, 37)
slide('paper', 'граф перрона', 'SVO', f"""
{ASC(140, 130, 1280, MAPH, mc, mr, 'font-weight:600', rowh=21)}
{T(1480, 170, '17', 130, cls='w')}{T(1480, 310, 'стоянок', 34)}
{P('2 ПТО · 2 автопарка', 'pk', 28, 1480, 400)}{P('2 ангара', 'pk', 28, 1480, 455)}
{T(1480, 560, '36', 130, cls='w')}{T(1480, 700, 'участков дорог', 34)}
{P('тоннель МТК · 1200 м', 'pa', 28, 1480, 790)}
{T(1480, 870, '[B10] стоянка  (ПТО) база<br># тоннель  . дорога', 24, cls='mut', extra='line-height:1.5')}
{SRCN('Граф из кода прототипа (src/constants/index.ts): кратчайшие пути — Дейкстра, пешком 4,5 км/ч, машина 20 км/ч', 990)}
""")

# 06 пример: St-204
WALK = ['PTO_2', 'WAY_S_MID', 'WAY_S_EAST', 'WAY_AK1', 'STAND_204']
PARK = ['PTO_2', 'PARKING_2', 'WAY_S_MID', 'WAY_S_EAST', 'WAY_AK1', 'STAND_204']
FAR = ['AK_1', 'WAY_AK1', 'WAY_S_EAST', 'WAY_S_MID', 'PTO_2', 'WAY_TUNNEL_S', 'WAY_TUNNEL_N', 'PTO_1', 'WAY_N_WEST', 'STAND_102']
lw, lf = route_len(WALK), route_len(FAR)
assert lw == 780 and lf == 2780
M2, c2, r2 = ascii_map(112, 37, route=[(PARK, '@', 'ca'), (WALK[:2], '*', 'cw')])
slide('paper', 'пример', 'St-204', f"""
{ASC(140, 130, 1280, M2, c2, r2, 'font-weight:600', rowh=21)}
{P('St-204', 'pk', 40, 1480, 170)}{T(1480, 240, 'шасси · нужен B1', 30, cls='mut')}
{P('пешком  ****', 'po', 36, 1480, 360)}{T(1480, 430, f'{lw} м по дорогам', 30)}{T(1480, 475, '10,4 мин', 72, cls='w')}
{P('через АП-2  @@@@', 'pa', 36, 1480, 640)}{T(1480, 710, '50 м пешком + машина', 28)}{T(1480, 755, A('4,5 мин'), 72, cls='w')}
{P('−5,9 мин', 'pk', 40, 1480, 840)}
{GB('Дальняя стоянка: LineOps сравнивает «идти» и «взять машину в автопарке» — и выбирает быстрейшее. Машина списывается из пула.')}
""")

# 07 нет 15 минут
M3, c3, r3 = ascii_map(112, 37, route=[(FAR, '@', 'ca')])
ALERT = """\
+-------------------------------+
|  ! НЕ УСПЕВАЕМ В 15 МИНУТ     |
|  предложение есть, но с       |
|  подтверждением начальника    |
|  смены. Не молча.             |
+-------------------------------+"""
slide('paper', 'базовый поток', 'нет 15 минут', f"""
{ASC(140, 130, 1280, M3, c3, r3, 'font-weight:600', rowh=21)}
{T(1480, 170, f'{lf} м', 80, cls='w')}{T(1480, 270, 'через тоннель МТК', 30, cls='mut')}
{P('37,1 мин', 'pa', 72, 1480, 360)}{T(1480, 470, '> 15 мин регламента', 30)}
{ASC(1480, 560, 400, html.escape(ALERT), 33, 6, 'font-weight:600', rowh=36)}
{GB('Единственный свободный B2 — в южном ангаре, машин нет. Система всё равно предлагает быстрейшего, но не молча.')}
""")

# 08 алгоритм: матрица
REQ = [('AOG · D24', 'B1'), ('URGENT · C25', 'B2'), ('ROUTINE · B12', 'B1'), ('ROUTINE · E38', 'A')]
WRK = ['B1·1', 'B1·2', 'B2·1', 'A·1', 'B1·3']
COST = [[4, 7, None, None, 3], [None, None, 6, None, None], [2, 5, None, None, 9], [9, 6, None, 3, 8]]
PICK = {(0, 4), (1, 2), (2, 0), (3, 3)}
def matrix():
    x0, y0, cw, ch = 560, 280, 150, 96
    o = ''.join(P(w, 'pk', 26, x0 + j * cw + 30, y0 - 56) for j, w in enumerate(WRK))
    for i, (r, q) in enumerate(REQ):
        o += T(140, y0 + i * ch + 26, r, 28) + P(q, 'pa', 22, 460, y0 + i * ch + 30)
        for j in range(5):
            v = COST[i][j]; on = (i, j) in PICK
            st = f'background:{ACC};' if on else ('border:2px solid #0A0A10;' if v is not None else 'border:2px dashed rgba(10,10,16,.25);')
            o += f'<div class="a" style="left:{x0+j*cw+6}px;top:{y0+i*ch+6}px;width:{cw-12}px;height:{ch-12}px;{st}display:flex;align-items:center;justify-content:center;font-size:30px">{"—" if v is None else f"{v} мин"}</div>'
    return o
slide('tint', 'алгоритм', 'венгерский', matrix() + f"""
{T(1380, 250, 'матрица', 64)}{T(1380, 330, 'стоимости', 64)}
{P('Кун — Манкрес', 'pa', 30, 1380, 450)}{T(1380, 510, 'минимум суммы<br>по всей очереди,<br>не по одной заявке', 30, cls='mut', extra='line-height:1.35')}
{T(1380, 720, '— допуск не подходит', 24, cls='mut')}
{GB('Заявки и свободные сотрудники — матрица; алгоритм выбирает назначения сразу для всей очереди. Цифры — схема для пояснения.')}
""")

# 09 приоритеты и AOG
LADDER = """\
1. приоритет   AOG > URGENT > ROUTINE
2. уровень     точный допуск <= 15 мин
               -> старший допуск
               -> больше 15 мин
3. ETA         по графу: пешком / машина
4. tie-break   усталость, база, загрузка"""
slide('deep', 'алгоритм', 'приоритеты и AOG', f"""
{ASC(140, 200, 920, html.escape(LADDER), 46, 7, 'font-weight:500', rowh=58)}
{T(140, 640, 'стоимость лексикографическая:', 34, cls='mut')}{T(140, 690, 'усталость никогда не перевешивает ETA', 34)}
{P('ROUTINE · рядом', 'w', 36, 1120, 230)}{P('AOG · далеко', 'pa', 36, 1120, 320)}
{PLANE_G(1180, 420, 300, 'dash', ACC)}
{T(1120, 740, 'специалист уходит на AOG,', 38)}{T(1120, 790, 'плановая заявка ждёт', 38, cls='mut')}
{GB('Контрольный сценарий 6: AOG — назначен (ETA 26,5 мин, другого B1 нет), плановый вызов — в очереди. Есть и перехват специалиста с уже начатого планового вызова.')}
""")

# 10 проверка: терминал
def short(n):
    return (n[:56] + '…') if len(n) > 57 else n
term = ['<span class="dim">$ npm run report   # seed 20260930, ядро computeDispatchPlan</span>', '']
for i, name, res, ms in CTRL:
    term.append(f'<span class="ok">[ OK ]</span> {int(i):02d} {short(name):<57} <span class="dim">{ms:>5} мс</span>')
term += ['', '[' + '#' * 40 + f'] <span class="ok">14/14</span>  <span class="dim">npm test: {TESTS_TOTAL} {plural(TESTS_TOTAL, "тест", "теста", "тестов")} — 320 зелёных + 1 пропущен</span>']
slide('night', 'проверка', 'контрольные тесты', TERM(140, 130, 1640, term, 26) + f"""
{SRCN('Сценарии задания на реальном ядре; те же проверки — в npm test. Время расчёта: не более 60 мс при требовании < 10 с', 975)}
""")

# 11 метрики
bars = ascii_bars([('LineOps', 3.23, True), ('жадный', 3.23, False), ('по прямой', 3.93, False), ('зона базы', 3.55, False), ('рация +2м', 5.23, False), ('FIFO', 5.39, False)], 40, 7)
slide('paper', 'метрики', '76 вызовов', f"""
{P('3,75', 'pk', 110, 140, 170)}{T(470, 185, '→', 100)}{P('3,42', 'pa', 110, 620, 170)}
{T(140, 320, 'средний ETA к борту, мин: «интуитивный» выбор → LineOps', 30)}
{P('15', 'pa', 80, 140, 430)}{T(140, 540, 'быстрее', 30)}{P('61', 'pk', 80, 400, 430)}{T(400, 540, 'так же', 30)}{P('0', 'po', 80, 640, 430)}{T(640, 540, 'медленнее', 30)}
{T(140, 640, 'средний ETA, 6 стратегий на одной очереди из 12 заявок, мин (полная смена)', 26, cls='mut')}
{ASC(140, 690, 1640, html.escape(chr(10).join(bars)), 66, 6, 'font-weight:500', rowh=44)}
{SRCN('«Интуитивный» — ближайший свободный нужного допуска по прямой. В 61 случае из 76 он и так ближайший по дорогам — выигрыш 0,33 мин в среднем, мы его не раздуваем.', 990)}
""", fan=True)

# 12 экономика
ECO = [('консервативный', 'только путь, 0,33 мин', '1,4 млн ₽', 'не окупается', 'pk'),
       ('базовый', 'путь + 2 мин поиска', '9,6 млн ₽', '≈ 13 мес.', 'pa'),
       ('оптимистичный', 'путь + 3 мин, €166/мин', '84,3 млн ₽', '≈ 1 мес.', 'po')]
slide('night', 'экономика', 'хаб SVO', ''.join(
    P(a, k.replace('pk', 'pw'), 34, 140 + i * 560, 180) + T(140 + i * 560, 250, b, 26, cls='mut') + T(140 + i * 560, 330, c, 72, cls='w') + T(140 + i * 560, 420, 'в год · окупаемость ' + d, 26)
    for i, (a, b, c, d, k) in enumerate(ECO)) + f"""
{TERM(140, 540, 1640, ['мин/сутки = вызовы ОТО × выигрыш на вызов × доля на критическом пути', 'эффект    = мин × <span class="ok">4 275 ₽/мин</span>   <span class="dim"># €45 × 95 ₽ — задержка у гейта до 30 мин</span>', '≈8,8 вызова в сутки · 30% на критическом пути'], 28)}
{P('CAPEX', 'po', 36, 140, 790)}{T(140, 850, '8,5 млн ₽', 80, cls='w')}{P('OPEX', 'po', 36, 980, 790)}{T(980, 850, '1,8 млн ₽/год', 80, cls='w')}
{SRCN('Только выигрыш в пути внедрение не окупает: смысл — убрать ручной поиск по рации. Поэтому первый шаг пилота — хронометраж смены. Оценка команды', 990)}
""")

# 13 аналоги
cols = ['LineOps', 'Рация', 'GroundStar', 'AMOS/TRAX', 'SAP/Maximo']
rows = [('Допуски B1/B2/A', ['да', 'вручную', 'да', 'да', 'частично']), ('Координаты и статус', ['да', 'нет', 'да', 'нет', 'нет']),
        ('ETA по дорогам перрона', ['да', 'нет', '?', 'нет', 'нет']), ('Регламент 15 мин', ['да', 'вручную', 'нет', 'нет', 'нет']),
        ('Очередь заявок целиком', ['да', 'нет', 'да', 'нет', 'нет']), ('Аудит выбора', ['да', 'нет', '?', 'нет', 'нет']),
        ('Наряды и история ТО', ['нет', 'нет', 'нет', 'да', 'да']), ('Без внедрения', ['прототип', 'да', 'нет', 'нет', 'нет'])]
tab = f'<div class="a" style="left:700px;top:150px;width:216px;height:{70 + len(rows) * 86}px;background:rgba(139,156,255,.25)"></div>'
tab += ''.join(T(700 + j * 216 + 14, 170, c, 28) for j, c in enumerate(cols))
for i, (lab, vals) in enumerate(rows):
    y = 230 + i * 86
    tab += T(140, y + 14, lab, 32) + f'<div class="a" style="left:140px;top:{y + 74}px;width:1640px;height:1px;background:#0A0A10;opacity:.12"></div>'
    for j, v in enumerate(vals):
        tab += P(v, 'pa' if v == 'да' else ('pk' if v == 'нет' else 'po'), 26, 700 + j * 216 + 14, y + 16)
slide('paper', 'аналоги', None, tab + SRCN('LineOps не заменяет MRO-систему, а добавляет оперативный слой «кого отправить прямо сейчас». По открытым описаниям продуктов · «?» — не удалось проверить', 975))

# 14 LineOps сегодня
GLOBE = ascii_globe(110, 56)
slide('night', 'LineOps сегодня', None, f"""
{ASC(1010, 90, 880, GLOBE, 110, 56, 'opacity:.85;font-weight:500')}
{C(110, '11 недель', 92).replace('left:0;right:0', 'left:0;width:1000px')}
{T(140, 250, 'с первого коммита 31.07.2026', 32, cls='mut')}
{P(str(COMMITS), 'pw', 96, 140, 360)}{T(140, 500, plural(COMMITS, 'коммит', 'коммита', 'коммитов'), 52)}
{P(str(TESTS_TOTAL), 'pa', 120, 140, 590)}{T(140, 750, plural(TESTS_TOTAL, 'автотест', 'автотеста', 'автотестов'), 52)}
{P(f'~{TS_K}K', 'pw', 96, 560, 360)}{T(560, 500, 'строк TS', 52)}
{P('14', 'pa', 96, 560, 600)}{T(560, 720, 'контрольных<br>сценариев', 42, extra='line-height:1.15')}
{P('Telegram-бот', 'po', 34, 140, 870)}{P('смены-комнаты', 'po', 34, 520, 870)}{P('открытый стенд', 'po', 34, 910, 870)}
<div class="a cap" style="left:140px;top:960px;width:1000px;font-size:20px">React 18, TypeScript, Vite, Canvas 2D, Node, Vitest. Расчёт — в браузере диспетчера</div>
""")

# 15 финал
slide('paper', 'проверьте за 30 секунд', None, f"""
{N(140, 200, 1)}{T(220, 198, 'наведите камеру на QR', 48)}
{N(140, 340, 2)}{T(220, 338, '«Сценарии» → снегопад или AOG', 48)}
{N(140, 480, 3)}{T(220, 478, '«Аналитика» → контрольные тесты', 48)}
{N(140, 620, 4)}{T(220, 618, 'Telegram → @lineops_bot → ID смены', 48)}
{ARROWS(['M163 255 V330', 'M163 395 V470', 'M163 535 V610'], INK)}
{C(790, 'видно, ' + P('почему', 'pa', 72) + ' выбран именно он', 60)}
<img class="a" src="assets/qr.png" style="left:1380px;top:180px;width:420px;height:420px;border:2px solid #0A0A10;background:#fff;padding:20px">
{P('charg3d.ru/lineops', 'pk', 30, 1380, 630)}
{T(140, 920, 'Дмитрий Фастовец · Матвей Глушенков · Мария Козлова', 34)}
<div class="a cap" style="left:140px;top:975px;font-size:22px">Лицей № 27, Брянск · @charg3d_dev · dmitrijwork2010@gmail.com</div>
""", fan=True)

# ---------- сборка ----------
OUT = []; num = 0
for theme, title, box, body, fan in xi_lib.S:
    no = ''
    if title:
        num += 1; no = f'{num:02d}'
    OUT.append(xi_lib.render(theme, no, title, box, body, fan))
page = '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>LineOps XI</title><style>' + xi_lib.CSS + '</style></head><body>\n' + '\n'.join(OUT) + '\n<script>var n=+location.hash.slice(1);if(n){document.querySelectorAll(".s").forEach((e,i)=>{if(i+1!=n)e.style.display="none"})}</script></body></html>'
open(os.path.join(HERE, 'index.html'), 'w', encoding='utf8').write(page)
json.dump([{'theme': t, 'title': ti, 'box': b} for t, ti, b, _, _ in xi_lib.S], open(os.path.join(HERE, 'slides.json'), 'w'), ensure_ascii=False)
print(len(OUT), 'slides')

# ---------- 10 слайдов для приложения (режим «Презентация», src/pitch) ----------
APP_SLIDES = [1, 2, 4, 5, 6, 7, 8, 10, 11, 15]   # номера слайдов колоды (с 1)
app_html, k = [], 0
for n in APP_SLIDES:
    theme, title, box, body, fan = xi_lib.S[n - 1]
    no = ''
    if title:
        k += 1; no = f'{k:02d}'
    app_html.append(xi_lib.render(theme, no, title, box, body, fan))
app_css = xi_lib.CSS.replace('url(fonts/martian/', 'url(@@BASE@@pitch/fonts/martian/')
app_css = app_css.replace('html,body{background:#000}', 'html,body{background:#000;overflow:hidden}')
body_html = '\n'.join(app_html).replace('src="assets/qr.png"', 'src="@@BASE@@pitch/qr.png"')
# терминал с результатами: id нужен, чтобы приложение подставило результат живого прогона
body_html = body_html.replace('<div class="term" style="left:140px;top:130px', '<div class="term" id="live-term" style="left:140px;top:130px')
ts = ('// Сгенерировано docs/presentation_xi/build/build_xi15.py — не править руками.\n'
      '// 10 слайдов колоды LineOps XI для режима «Презентация» в приложении.\n'
      f'export const PITCH_CSS = {json.dumps(app_css, ensure_ascii=False)};\n'
      f'export const PITCH_BODY = {json.dumps(body_html, ensure_ascii=False)};\n'
      f'export const PITCH_COUNT = {len(APP_SLIDES)};\n'
      f'/** Номер слайда с терминалом контрольных тестов (с 0) — на нём доступен живой прогон */\n'
      f'export const PITCH_TESTS_SLIDE = {APP_SLIDES.index(10)};\n')
dst = os.path.join(HERE, '../../../src/pitch'); os.makedirs(dst, exist_ok=True)
open(os.path.join(dst, 'slides.generated.ts'), 'w', encoding='utf8').write(ts)
pub = os.path.join(HERE, '../../../public/pitch'); os.makedirs(pub + '/fonts/martian', exist_ok=True)
import shutil
for f in ('cyrillic.woff2', 'latin.woff2'): shutil.copy(os.path.join(HERE, 'fonts/martian', f), pub + '/fonts/martian/' + f)
shutil.copy(os.path.join(HERE, 'assets/qr.png'), pub + '/qr.png')
print('для приложения:', len(APP_SLIDES), 'слайдов,', len(ts) // 1024, 'КБ')
