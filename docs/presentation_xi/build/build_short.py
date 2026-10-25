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

# ================= 01 архитектура =================
D_SMALL = ru(round(float(LOAD[3][3]) - float(LOAD[3][1]), 1))   # выигрыш при малой смене, мин
CLIENTS = [('начальник смены', 'голосом: LineOps Copilot'), ('диспетчер', 'карта и очередь в браузере'),
           ('инженер', 'телефон: вызов и маршрут'), ('Telegram-бот', 'вызов и тревога AOG')]
arch = ''.join(CARD(140, 180 + i * 160, 420, 135, t, [l], 'pw', 'night', size=24, tsize=28) for i, (t, l) in enumerate(CLIENTS))
arch += f'<div class="a" style="left:610px;top:180px;width:70px;height:615px;border:2px solid {FG_N};background:repeating-linear-gradient(45deg,rgba(236,236,242,.06) 0 8px,transparent 8px 16px)"></div>'
arch += VTEXT(625, 180, 615, P('nginx', 'pw', 26) + '&nbsp; защита и лимиты', 24, 'width:40px')
arch += f'<div class="a" style="left:730px;top:180px;width:640px;height:615px;border:2px dashed {FG_N};background:rgba(7,8,13,.5)"></div>'
arch += CARD(750, 200, 600, 120, 'связь', ['WebSocket и REST API с документацией'], 'po', 'night', size=24, tsize=28)
arch += CARD(750, 340, 600, 120, 'движок смены', ['часы, эскалация, уведомления, права'], 'po', 'night', size=24, tsize=28)
arch += CARD(750, 480, 600, 295, 'ядро назначения', [], 'pa', 'night', acc=True, tsize=30)
arch += ''.join(P(t, 'pw', 30, 775 + (i % 2) * 280, 560 + (i // 2) * 70) for i, t in enumerate(('допуски', 'маршруты', 'назначение', 'аудит')))
arch += T(775, 715, 'тот же код в браузере и на сервере', 22, cls='mut')
STORES = [('журнал', ['все команды и решения', 'SQLite / PostgreSQL']), ('наблюдаемость', ['логи и метрики', 'сквозной requestId']),
          ('данные', ['граф дорог SVO (OSM)', 'погода METAR'])]
arch += ''.join(CARD(1430, 180 + i * 205, 350, 185, t, ls, 'pa' if i == 0 else 'pw', 'night', size=24, tsize=28) for i, (t, ls) in enumerate(STORES))
arch += ARROWS([f'M566 {247 + i * 160} H602' for i in range(4)] + ['M686 260 H742', 'M686 400 H742']
               + [f'M1376 {272 + i * 205} H1422' for i in range(3)], FG_N)
arch += ARROWS(['M1050 462 V472'], ACC)
D.slide('night', 'архитектура', 'LineOps', arch + f"""
{T(140, 130, 'кто работает', 24, cls='mut')}{T(740, 130, 'сервер смены', 24, cls='mut')}{T(1430, 130, 'что хранится', 24, cls='mut')}
{GB('Одно ядро — и в браузере, и на сервере. Сервер записывает каждую команду и каждое решение, поэтому любое назначение можно объяснить.')}
""")

# ================= 02 алгоритм =================
STEPS = [('Кто может поехать?', 'категория B1/B2/A, допуск на тип ВС, действующая отметка. Без допуска — никогда.'),
         ('Кто приедет быстрее?', 'маршрут по реальному графу дорог SVO: пешком, на машине, через тоннель.'),
         ('Кому кого?', 'вся очередь сразу — венгерский алгоритм. Сначала AOG, потом «успеет за 15 мин», потом быстрее.')]
alg = ''.join(N(140, 186 + i * 200, i + 1) + T(210, 176 + i * 200, q, 44) + T(210, 244 + i * 200, a, 24, cls='mut', extra='width:700px;line-height:1.35')
              for i, (q, a) in enumerate(STEPS))
MX, MY, CW, CH = 1240, 300, 250, 140
alg += T(1000, 150, 'пример: два вызова B1, два свободных инженера<br>' + P('синее', 'pa', 20) + ' LineOps &nbsp; ◯ пунктир — жадный выбор', 22, cls='mut', extra='line-height:1.6')
alg += ''.join(T(MX + j * CW, MY - 52, f'<div style="width:{CW - 10}px;text-align:center">{P(w, "pk", 26)}</div>', 26) for j, w in enumerate(('Иванов', 'Петров')))
alg += ''.join(P(c, k, 28, 1000, MY + i * CH + 48) for i, (c, k) in enumerate((('AOG', 'pa'), ('ROUTINE', 'pk'))))
for i, row in enumerate(((2.0, 3.0), (2.5, 9.0))):
    for j, v in enumerate(row):
        ours, greedy = (i, j) in ((0, 1), (1, 0)), (i, j) in ((0, 0), (1, 1))
        st = f'background:{ACC};border:2px solid {INK};' if ours else 'border:2px solid rgba(10,10,16,.6);'
        ring = f'<div style="position:absolute;inset:14px;border:3px dashed {INK};border-radius:50%"></div>' if greedy else ''
        alg += f'<div class="a" style="left:{MX + j * CW}px;top:{MY + i * CH}px;width:{CW - 10}px;height:{CH - 10}px;{st}display:flex;align-items:center;justify-content:center;font-size:40px">{ring}{ru(v)}</div>'
alg += T(1000, 600, P('жадный «по очереди»', 'po', 24) + '&nbsp; 2 + 9 = <b>11 мин</b>', 28)
alg += T(1000, 660, P('LineOps', 'pa', 24) + '&nbsp; 3 + 2,5 = <b>5,5 мин</b>', 28)
alg += T(1000, 720, 'AOG в обоих случаях успевает за 15 минут', 22, cls='mut')
alg += T(140, 812, 'ещё в каждом тике:', 22, cls='mut') + ''.join(P(t, 'po', 22, x, 808) for t, x in
        (('переброска в пути', 400), ('каскад ради AOG', 690), ('причины ожидания', 950), ('проверка «быстрейший доступный»', 1235)))
D.slide('tint', 'алгоритм', 'три вопроса на каждый вызов', alg
        + GB(f'На реальном графе SVO при нехватке людей это до {D_SMALL} мин на вызов. Очередь из 200 заявок считается до 60 мс при норме 10 с.'))

# ================= 03 метрики =================
METRICS = [('время прибытия', 'главная: минуты простоя борта стоят денег', ETA_INT, ETA_LO, 'мин'),
           ('успели за 15 мин', 'регламент: 16 минут — уже нарушение', SLA_INT, SLA_LO, '%'),
           ('худшие 5% (P95)', 'один срыв — задержка рейса', P95['Greedy direct baseline'], P95['LineOps: global min-cost'], 'мин'),
           ('быстрейший доступный', 'критерий конкурса: проверяем каждое назначение', None, f'{AUD[0]}/{AUD[1]}', '')]
met = T(140, 130, 'что меряем', 24, cls='mut') + T(640, 130, 'интуитивно → LineOps', 22, cls='mut')
for i, (n, why, a, b, u) in enumerate(METRICS):
    y = 190 + i * 150
    met += P(n, 'pa' if i == 0 else 'pk', 30, 140, y) + T(140, y + 58, why, 22, cls='mut', extra='width:480px;line-height:1.3')
    val = (P(ru(a), 'pg', 34) + ' <span style="font-size:28px">→</span> ' if a else '') + P(ru(b), 'pa' if i == 0 else 'pk', 34)
    met += T(640, y, val + f' <span style="font-size:22px">{u}</span>', 34, extra='white-space:nowrap')
    met += HLINE(140, y + 130, 780, .14)
met += T(140, 800, 'Не меряем метры: машина в 4–5 раз быстрее пешехода.', 22, cls='mut')
FOREST6 = [r for r in FOREST if not r[0].startswith(('сначала успевающие', 'без резерва'))]
FX0, FX1, FY0, FRH = 1420, 1770, 320, 66
VMIN, VMAX = -9, 3
X = lambda v: FX0 + (v - VMIN) / (VMAX - VMIN) * (FX1 - FX0)
f = f'<line x1="{X(0):.0f}" y1="{FY0 - 10}" x2="{X(0):.0f}" y2="{FY0 + len(FOREST6) * FRH - 20}" stroke="{INK}" stroke-width="2"/>'
fl = ''
for i, (lab, d, ci) in enumerate(FOREST6):
    y = FY0 + i * FRH + 20; sig = abs(d) > ci; col = ACC_D if sig else '#9A9AA6'
    f += f'<line x1="{X(d - ci):.0f}" y1="{y}" x2="{X(d + ci):.0f}" y2="{y}" stroke="{col}" stroke-width="6" stroke-linecap="round"/>'
    f += f'<circle cx="{X(d):.0f}" cy="{y}" r="10" fill="{col if sig else PAPER}" stroke="{col}" stroke-width="3"/>'
    fl += T(1000, y - 16, lab, 22, extra='width:400px;text-align:right' + ('' if sig else ';opacity:.55'))
ya = FY0 + len(FOREST6) * FRH + 10
fl += T(int(X(0)) - 130, ya, '← хуже', 20, cls='mut') + T(int(X(0)) + 12, ya, 'лучше →', 20, cls='mut') + T(int(X(0)) - 100, FY0 - 48, '<div style="width:200px;text-align:center">0 = как сейчас</div>', 20, cls='mut')
D.slide('paper', 'метрики', 'почему эти, а не другие', met + SVG(f) + fl + f"""
{T(1000, 130, 'как выбраны параметры', 24, cls='mut')}
{T(1000, 180, 'Каждый проверен на 48 сменах в пик. Строка — что будет, если его поменять.', 24, extra='width:780px;line-height:1.35')}
{T(1000, 790, P('2 → 3 мин', 'pa', 24) + ' порог переброски изменён по замеру', 24)}
{T(1000, 845, P('серое', 'pg', 22) + ' разница в пределах шума — эффект не заявляем', 22)}
{GB(f'На контрольных тестах: назначений без допуска {BAD} → {BAD_LO} из {BADN}; при нехватке людей LineOps быстрее до {D_SMALL} мин на вызов.')}
""")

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
