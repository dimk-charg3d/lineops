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
def CARD(x, y, w, h, tag, lines, kind='pk', theme='paper', acc=False, size=22, sub=None):
    dark = theme in DARK
    bd = ACC if acc else (FG_N if dark else INK)
    bg = 'rgba(139,156,255,.13)' if acc else ('rgba(7,8,13,.82)' if dark else 'rgba(255,255,255,.62)')
    if dark and kind == 'pk': kind = 'pw'
    head = P(tag, kind, 24) + (f'<span class="mut" style="font-size:19px;margin-left:12px">{sub}</span>' if sub else '')
    body = ''.join(f'<div style="font-size:{size}px;line-height:1.32;margin-top:5px">{l}</div>' for l in lines)
    return f'<div class="a" style="left:{x}px;top:{y}px;width:{w}px;height:{h}px;border:2px solid {bd};padding:12px 16px;background:{bg}">{head}{body}</div>'
def VTEXT(x, y, h, html, size=22, extra=''):
    return f'<div class="a" style="left:{x}px;top:{y}px;height:{h}px;writing-mode:vertical-rl;transform:rotate(180deg);text-align:center;font-size:{size}px;{extra}">{html}</div>'
def LABEL(x, y, t, theme='paper'): return T(x, y, t, 20, cls='mut', extra='letter-spacing:.14em;text-transform:uppercase')

# ================= 01 архитектура =================
A_X, A_W = 140, 400          # люди и клиенты
N_X, N_W = 600, 80           # граница: nginx
S_X, S_W = 740, 620          # сервер смены
R_X, R_W = 1420, 360         # данные и наблюдаемость
CLIENTS = [('начальник смены', 'голос', ['LineOps Copilot', 'офлайн-парсер, wake-word']),
           ('диспетчер', 'браузер', ['React 18 · TypeScript', 'карта перрона на Canvas 2D']),
           ('инженер', 'PWA · APK', ['вызов, маршрут, «Принял»', 'работает офлайн']),
           ('Telegram', 'бот', ['вызов с маршрутом', 'тревога AOG, пульт'])]
arch = ''
for i, (who, sub, ls) in enumerate(CLIENTS):
    arch += CARD(A_X, 170 + i * 160, A_W, 140, who, ls, 'pw', 'night', sub=sub)
arch += f'<div class="a" style="left:{N_X}px;top:170px;width:{N_W}px;height:620px;border:2px solid {FG_N};background:repeating-linear-gradient(45deg,rgba(236,236,242,.06) 0 8px,transparent 8px 16px)"></div>'
arch += VTEXT(N_X + 22, 170, 620, P('nginx', 'pw', 24) + '&nbsp; TLS · CSP · лимиты · X-Request-Id', 21, 'width:40px')
arch += f'<div class="a" style="left:{S_X}px;top:170px;width:{S_W}px;height:620px;border:2px dashed {FG_N};background:rgba(7,8,13,.5)"></div>'
arch += T(S_X + 18, 182, P('сервер смены', 'pw', 24) + '<span class="mut" style="font-size:19px;margin-left:12px">Node 22 · Docker</span>', 24)
arch += CARD(S_X + 20, 236, 280, 128, 'WebSocket', ['пульс 15 с, лимиты', 'коды закрытия'], 'po', 'night', size=20)
arch += CARD(S_X + 320, 236, 280, 128, 'REST API', ['OpenAPI · /api/docs', 'единый формат ошибок'], 'po', 'night', size=20)
arch += CARD(S_X + 20, 384, 580, 128, 'ShiftHost → ShiftEngine', ['часы смены, эскалация 30/90 с, уведомления,', 'права проверяет сервер, комнаты по коду'], 'po', 'night', size=20)
arch += CARD(S_X + 20, 532, 580, 238, 'ядро · computeDispatchPlan', ['', ''], 'pa', 'night', acc=True)
arch += ''.join(P(t, k, 22, S_X + 40 + dx, 590 + dy) for t, k, dx, dy in
                (('Дейкстра', 'pw', 0, 0), ('венгерский', 'pw', 150, 0), ('допуски', 'pw', 330, 0), ('аудит', 'pw', 460, 0),
                 ('каскад AOG', 'po', 0, 50), ('переброска', 'po', 170, 50), ('почему ждёт', 'po', 340, 50)))
arch += T(S_X + 40, 700, 'чистый TypeScript без побочных эффектов:<br>тот же код во вкладке и на сервере', 20, extra='line-height:1.3')
STORES = [('журнал смены', '', ['SQLite / PostgreSQL', 'commands · decisions · events', 'снимок каждые 10 с']),
          ('наблюдаемость', '', ['логи JSON, сквозной requestId', '/metrics (Prometheus)', '/api/timeline · CSV']),
          ('внешние данные', '', ['граф дорог SVO из OSM', 'METAR UUEE, кэш 5 мин', 'Telegram Bot API'])]
for i, (t, sub, ls) in enumerate(STORES):
    arch += CARD(R_X, 170 + i * 215, R_W, 190, t, ls, 'pw' if i else 'pa', 'night', sub=sub)
arch += ARROWS([f'M{A_X + A_W + 6} {240 + i * 160} H{N_X - 8}' for i in range(4)]
               + [f'M{N_X + N_W + 6} 300 H{S_X + 12}', f'M{N_X + N_W + 6} 448 H{S_X + 12}']
               + [f'M{S_X + S_W + 6} {265 + i * 215} H{R_X - 8}' for i in range(3)], FG_N)
arch += ARROWS([f'M{S_X + 310} 512 V524'], ACC)
D.slide('night', 'архитектура', 'LineOps', IMG('assets/ascii_server.png', 1440, 640, 320, None, 'opacity:.08') + arch + f"""
{LABEL(A_X, 128, 'люди')}{LABEL(N_X - 8, 128, 'граница')}{LABEL(S_X, 128, 'сервер')}{LABEL(R_X, 128, 'память и данные')}
<div class="a" style="left:140px;top:830px;width:1640px;display:flex;gap:18px;align-items:center;font-size:24px">
{P('три режима', 'pa', 24)}<span>демо во вкладке</span><span class="mut">·</span><span>{P('LineOps.html', 'po', 22)} один файл без сети</span><span class="mut">·</span><span>сервер смены для диспетчера, телефонов и бота</span></div>
{GB('Одно ядро — три режима. Сервер — единственный источник истины: журнал команд и решений, а не таблицы сущностей. Каждое решение можно восстановить и объяснить.')}
""")

# ================= 02 алгоритм =================
STEPS = [('1', 'ручные бригады', 'собраны диспетчером'), ('2a', 'одиночные', 'венгерский + резерв'),
         ('2b', 'бригады', 'по критическому слоту'), ('3', 'переброска', 'в пути, выигрыш ≥ 3 мин'),
         ('4', 'каскад AOG', 'снять с плановой'), ('5', 'перестановка', 'к стоянкам без прикрытия'),
         ('6', 'причины', '«почему ждёт»'), ('7', 'аудит', '«быстрейший доступный»')]
RX0, RX1, RY = 200, 1720, 205
rail = SVG(f'<line x1="{RX0}" y1="{RY}" x2="{RX1}" y2="{RY}" stroke="{INK}" stroke-width="3"/>'
           + ''.join(f'<circle cx="{RX0 + i * (RX1 - RX0) / 7:.0f}" cy="{RY}" r="{30 if k == "2a" else 24}" fill="{ACC if k == "2a" else PAPER}" stroke="{INK}" stroke-width="3"/>'
                     f'<text x="{RX0 + i * (RX1 - RX0) / 7:.0f}" y="{RY + 8}" text-anchor="middle" font-size="22" fill="{INK}">{k}</text>' for i, (k, _, _) in enumerate(STEPS)))
rail += ''.join(T(int(RX0 + i * (RX1 - RX0) / 7) - 95, 250, P(a, 'pa' if k == '2a' else 'pk', 22) + f'<div class="mut" style="font-size:17px;margin-top:6px;line-height:1.25">{b}</div>', 22, extra='width:190px;text-align:center')
                for i, (k, a, b) in enumerate(STEPS))
CALLS = [('AOG', 'St-204 · A350', 'B1'), ('URGENT', 'St-112 · SSJ', 'B2'), ('ROUTINE', 'St-118 · A320', 'B1'), ('ROUTINE', 'St-121 · 737', 'A')]
WRK = ['B1·1', 'B1·2', 'B2·1', 'A·1', 'B1·3']
COST = [[4.2, 'нет допуска', None, None, 3.1], [None, None, 6.4, None, None], [2.3, 5.0, None, None, 8.8], [9.1, 6.2, None, 3.4, 'отметка истекла']]
PICK = {(0, 4), (1, 2), (2, 0), (3, 3)}
MX, MY, CW, CH = 470, 470, 104, 96
mat = ''.join(P(w, 'pk', 22, MX + j * CW + 18, MY - 46) for j, w in enumerate(WRK))
for i, (pr, st, q) in enumerate(CALLS):
    mat += P(pr, 'pa' if pr == 'AOG' else 'pk', 20, 140, MY + i * CH + 14) + T(140, MY + i * CH + 50, st, 19, cls='mut') + P(q, 'po', 20, 400, MY + i * CH + 28)
    for j in range(5):
        v = COST[i][j]; on = (i, j) in PICK
        if v is None: st_, txt = 'border:2px dashed rgba(10,10,16,.22);', '<span class="mut">—</span>'
        elif isinstance(v, str): st_, txt = 'border:2px dashed rgba(10,10,16,.22);background:repeating-linear-gradient(45deg,rgba(10,10,16,.06) 0 6px,transparent 6px 12px);', f'<span style="font-size:15px;line-height:1.1;text-align:center">{v}</span>'
        else: st_, txt = (f'background:{ACC};border:2px solid {INK};' if on else 'border:2px solid rgba(10,10,16,.75);'), ru(v)
        mat += f'<div class="a" style="left:{MX + j * CW + 4}px;top:{MY + i * CH + 4}px;width:{CW - 8}px;height:{CH - 8}px;{st_}display:flex;align-items:center;justify-content:center;font-size:24px">{txt}</div>'
LEX = [('приоритет', 'AOG › URGENT › ROUTINE'), ('ярус', 'точный допуск и ≤ 15 мин › старший › дольше 15'),
       ('ETA, мин', 'Дейкстра по графу: пешком 4,5 · машина 20 · тоннель 40 км/ч'), ('tie-break', 'ротация, защита баз, загрузка — суммарно ≤ 0,09 мин')]
LX, LY = 1060, 430
lex = ''.join(f'<div class="a" style="left:{LX}px;top:{LY + i * 100}px;width:{720 - i * 40}px;height:84px;background:{ACC if i == 2 else ("rgba(10,10,16,.88)" if i < 2 else "rgba(10,10,16,.12)")};color:{INK if i >= 2 else FG_N};padding:10px 16px">'
              f'<div style="font-size:26px">{i + 1} · {a}</div><div style="font-size:17px;opacity:.8;margin-top:4px;white-space:nowrap">{b}</div></div>' for i, (a, b) in enumerate(LEX))
D.slide('tint', 'алгоритм', 'один тик смены', IMG('assets/ascii_brain.png', 1180, 360, 700, None, 'opacity:.12') + rail + mat + lex + f"""
{LABEL(140, 140, f'computeDispatchPlan · вся очередь из 200 заявок ≤ 60 мс, норма — 10 с')}
{LABEL(140, 380, 'шаг 2a · матрица «вызов × инженер»')}{LABEL(LX, 380, 'стоимость — вектор, сравнение слева направо')}
{T(140, 862, 'цифры — пример · синие: решение для всей очереди сразу', 18, cls='mut')}
{T(LX, 840, 'младший разряд никогда не перевешивает старший:<br>ротация не отнимет у вызова ни одной минуты', 20, extra='line-height:1.35')}
{GB(f'Венгерский алгоритм (Кун — Манкрес, O(n³)) назначает всю очередь сразу. Жадный «по одному» при дефиците людей проигрывает до {ru(round(MAX_GAIN, 1))} мин на очередь: он отдаёт первому вызову того, кто нужнее второму.')}
""")

# ================= 03 метрики =================
METRICS = [('прибытие от вызова', 'главная: это минуты простоя борта, и они стоят денег', ETA_INT, ETA_LO, 'мин'),
           ('доля ≤ 15 мин', 'регламент бинарный: 16 минут — уже нарушение', SLA_INT, SLA_LO, '%'),
           ('P95', 'хвост: один срыв — задержка рейса и пересадок', P95['Greedy direct baseline'], P95['LineOps: global min-cost'], 'мин'),
           ('быстрейший доступный', 'прямой критерий конкурса, аудит каждого назначения', None, f'{AUD[0]}/{AUD[1]}', '')]
met = ''
for i, (n, why, a, b, u) in enumerate(METRICS):
    y = 190 + i * 140
    met += P(n, 'pa' if i == 0 else 'pk', 26, 140, y) + T(140, y + 50, why, 19, cls='mut', extra='width:470px;line-height:1.3')
    val = (P(ru(a), 'pg', 30) + ' <span style="font-size:26px">→</span> ' if a else '') + P(ru(b), 'pa' if i == 0 else 'pk', 30)
    met += T(620, y + 4, val + f' <span style="font-size:20px">{u}</span>', 30, extra='white-space:nowrap')
    met += HLINE(140, y + 118, 760, .14)
met += T(620, 152, 'по прямой → LineOps', 18, cls='mut')
met += LABEL(140, 760, 'отвергнуто') + P('метры', 'pk', 22, 140, 800, 'opacity:.55;text-decoration:line-through') + T(260, 802, 'машина в 4–5 раз быстрее пешехода', 19, cls='mut') \
     + P('время расчёта', 'pk', 22, 140, 845, 'opacity:.55;text-decoration:line-through') + T(350, 847, 'миллисекунды, не узкое место', 19, cls='mut')
# лес доверительных интервалов
FX0, FX1, FY0, FRH = 1340, 1760, 230, 66
VMIN, VMAX = -9, 3
X = lambda v: FX0 + (v - VMIN) / (VMAX - VMIN) * (FX1 - FX0)
f = f'<line x1="{X(0):.0f}" y1="{FY0 - 20}" x2="{X(0):.0f}" y2="{FY0 + len(FOREST) * FRH}" stroke="{INK}" stroke-width="2"/>'
for v in (-8, -4, 0, 2):
    f += f'<text x="{X(v):.0f}" y="{FY0 + len(FOREST) * FRH + 30}" text-anchor="middle" font-size="18" fill="{INK}" opacity=".6">{"+" if v > 0 else ""}{v if v else "0 = выбрано"}</text>'
fl = ''
for i, (lab, d, ci) in enumerate(FOREST):
    y = FY0 + i * FRH + 20; sig = abs(d) > ci
    col = ACC_D if sig else '#9A9AA6'
    f += f'<line x1="{X(d - ci):.0f}" y1="{y}" x2="{X(d + ci):.0f}" y2="{y}" stroke="{col}" stroke-width="5" stroke-linecap="round"/>'
    f += f'<circle cx="{X(d):.0f}" cy="{y}" r="9" fill="{col if sig else PAPER}" stroke="{col}" stroke-width="3"/>'
    fl += T(1000, y - 14, lab, 19, extra='width:330px;text-align:right' + ('' if sig else ';opacity:.6'))
D.slide('paper', 'метрики', 'почему эти, а не другие', IMG('assets/dots_einstein.png', 1290, 560, 560, None, 'opacity:.12;transform:scaleX(-1)') + met + SVG(f) + fl + f"""
{LABEL(140, 140, 'что меряем и зачем')}{LABEL(1000, 140, 'параметры: 48 смен, пик, Δ доли ≤ 15 мин, п.п.')}
{T(1000, 182, P('значимо', 'pa', 18) + ' интервал не задевает 0 &nbsp; ' + P('шум', 'pg', 18) + ' эффект не заявляем', 18)}
<div class="a" style="left:1000px;top:800px;width:780px;font-size:21px;line-height:1.4">{P('2 → 3 мин', 'pa', 21)} порог переброски изменён замером: не хуже, перебросок на 30% меньше.
{P('каскад', 'po', 19)} {'ни разу не сработал в случайном потоке — пороги не калибруем' if CASCADE_NEVER else 'см. Подбор_параметров.md'}</div>
{GB(f'Одиночные вызовы: {ru(ETA_INT)} → {ru(ETA_LO)} мин; без допуска на тип ВС: {BAD} → {BAD_LO} из {BADN}. Главный выигрыш — при нехватке людей: до {ru(round(float(LOAD[3][3]) - float(LOAD[3][1]), 1))} мин на вызов.')}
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
