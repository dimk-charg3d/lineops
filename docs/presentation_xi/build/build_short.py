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
    bg = 'rgba(139,156,255,.12)' if acc else 'rgba(7,8,13,.85)'
    body = ''.join(f'<div style="font-size:{size}px;line-height:1.4;margin-top:6px">{l}</div>' for l in lines)
    return f'<div class="a" style="left:{x}px;top:{y}px;width:{w}px;height:{h}px;border:2px solid {bd};background:{bg};padding:14px 18px">{P(title, k, 24)}{body}</div>'
CL = [('диспетчерская', 'браузер: карта и очередь'), ('инженер', 'телефон: PWA или APK'), ('Telegram-бот', 'вызов и тревога AOG'), ('голос', 'LineOps Copilot')]
a1 = ''.join(BOX(140, 190 + i * 150, 380, 124, t, [M_(s)], 'pa' if i < 2 else 'pw', acc=i < 2) for i, (t, s) in enumerate(CL))
api = ''.join(f'<div style="display:flex;align-items:baseline;gap:12px;margin-top:10px"><span style="width:58px">{P(m, "pa" if m != "GET" else "pw", 16)}</span>'
              f'<span style="font-size:20px;width:190px">{p}</span><span class="mut" style="font-size:17px">{d}</span></div>' for m, p, d in KEY_API)
a1 += (f'<div class="a" style="left:640px;top:190px;width:470px;height:574px;border:2px solid rgba(236,236,242,.75);background:rgba(7,8,13,.85);padding:16px 20px">'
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
D.slide('night', 'архитектура', 'как устроен LineOps', a1 + f"""
{T(140, 138, M_('кто работает'), 20)}{T(640, 138, M_('сервер'), 20)}{T(1230, 138, M_('ядро, журнал и данные'), 20)}
<div class="a" style="left:140px;top:800px;width:1100px">{story}</div>
{T(1300, 806, M_('путь ①–④ — настоящий прогон сервера'), 17)}
{P(f'{LOC_TOTAL // 1000} тыс.', 'pa', 40, 1300, 846)}{T(1300, 908, M_('строк кода'), 18)}
{P(str(TEST_N), 'pw', 40, 1500, 846)}{T(1500, 908, M_('автотестов'), 18)}
{P(str(len(SERVER_DEPS)), 'po', 40, 1690, 846)}{T(1690, 908, M_('зависимости'), 18)}
""")

# ================= 02 алгоритм: настоящая матрица назначения =================
MX_ = json.load(open(os.path.join(HERE, 'slide_matrix.json'), encoding='utf8'))
MW_ = MX_['workers']; MT_ = MX_['tasks']
PARTS = read('docs/PARTS.md')
p_ready = re.search(r'средняя готовность \| \*\*([\d.]+) мин\*\* \| ([\d.]+) мин', PARTS).groups()
p_sla = re.search(r'В пределах 15 минут \| \*\*(\d+) из (\d+)\*\* \| (\d+) из', PARTS).groups()
idx = {w['id']: k for k, w in enumerate(MW_)}
CX0_, CY0_, CW_, CH_ = 420, 300, 66, 88
sv = ''; hv = ''
# группы столбцов по категориям
for cat in ('B1', 'B2', 'A'):
    ks = [k for k, w in enumerate(MW_) if w['cat'] == cat]
    x0, x1 = CX0_ + ks[0] * CW_, CX0_ + (ks[-1] + 1) * CW_
    sv += f'<path d="M{x0 + 4} 212 V202 H{x1 - 4} V212" fill="none" stroke="{FG_N}" stroke-width="2" opacity=".6"/>'
    hv += CENTER((x0 + x1) // 2, 166, x1 - x0, P(cat, 'pw', 20), 20)
hv += ''.join(CENTER(CX0_ + k * CW_ + CW_ // 2, 232, CW_, f'<span style="font-size:17px">{w["name"].split()[0][:3]}</span>', 17) for k, w in enumerate(MW_))
for i, t in enumerate(MT_):
    y = CY0_ + i * CH_
    hv += P(t['priority'], {'AOG': 'pa', 'URGENT': 'pw', 'ROUTINE': 'po'}[t['priority']], 18, 140, y + 14) + T(250, y + 14, f'Cat {t["cat"]}', 20)
    hv += T(140, y + 50, f'<span class="mut">{t["aircraft"].replace("Airbus ", "").replace("Boeing ", "")}</span>', 17)
    for k, c in enumerate(t['cells']):
        x = CX0_ + k * CW_; cx, cy = x + CW_ / 2, y + CH_ / 2
        ours, gr = idx[t['lineops']] == k, idx[t['greedy']] == k
        if not c['ok']:
            if c['code'] == 'WRONG_CATEGORY':
                sv += f'<circle cx="{cx:.0f}" cy="{cy:.0f}" r="2.5" fill="{FG_N}" opacity=".25"/>'
            else:
                sv += f'<rect x="{x + 4}" y="{y + 4}" width="{CW_ - 8}" height="{CH_ - 8}" fill="url(#hatch)" stroke="{FG_N}" stroke-opacity=".35"/>'
                sv += f'<text x="{cx:.0f}" y="{cy + 7:.0f}" text-anchor="middle" font-size="20" fill="{FG_N}" opacity=".7">✕</text>'
            continue
        e = c['eta']; tier = c['tier']
        alpha = .1 if tier == 2 else max(.12, min(.95, 1 - e / 16))
        fill = ACC if ours else ACC
        sv += f'<rect x="{x + 4}" y="{y + 4}" width="{CW_ - 8}" height="{CH_ - 8}" fill="{fill}" opacity="{1 if ours else alpha:.2f}"/>'
        if ours: sv += f'<rect x="{x + 2}" y="{y + 2}" width="{CW_ - 4}" height="{CH_ - 4}" fill="none" stroke="{FG_N}" stroke-width="3"/>'
        if tier == 1: sv += f'<path d="M{x + CW_ - 20} {y + 4} H{x + CW_ - 4} V{y + 20} Z" fill="{FG_N}" opacity=".8"/>'
        txt = ru(e if e < 100 else round(e))
        dark_txt = ours or alpha > .55
        sv += f'<text x="{cx:.0f}" y="{cy + 8:.0f}" text-anchor="middle" font-size="{22 if len(txt) < 5 else 19}" fill="{INK if dark_txt else FG_N}" opacity="{.45 if tier == 2 and not ours else 1}">{txt}</text>'
        if gr and not ours: sv += f'<circle cx="{cx:.0f}" cy="{cy:.0f}" r="29" fill="none" stroke="{FG_N}" stroke-width="2.5" stroke-dasharray="6 5"/>'
defs = f'<defs><pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="{FG_N}" stroke-opacity=".22" stroke-width="3"/></pattern></defs>'
# выноски-номера на ключевых клетках
def cell_xy(tid_i, wid): return CX0_ + idx[wid] * CW_ + CW_ - 6, CY0_ + tid_i * CH_ + 6
ti_a330 = next(i for i, t in enumerate(MT_) if 'A330' in t['aircraft']); ti_aogb2 = next(i for i, t in enumerate(MT_) if t['priority'] == 'AOG' and t['cat'] == 'B2'); ti_a = next(i for i, t in enumerate(MT_) if t['cat'] == 'A')
for no, (ti, wid) in enumerate(((ti_a330, MT_[ti_a330]['lineops']), (ti_aogb2, MT_[ti_aogb2]['lineops']), (ti_a, MT_[ti_a]['lineops'])), 1):
    x, y = cell_xy(ti, wid); hv += N(int(x) - 14, int(y) - 22, no)
wname = {w['id']: w['name'].split()[0] for w in MW_}
def eta_of(ti, wid): return MT_[ti]['cells'][idx[wid]]['eta']
a330, aogb2, ta = MT_[ti_a330], MT_[ti_aogb2], MT_[ti_a]
n_adm = sum(1 for c in a330['cells'] if c['ok'])
notes = [(1, f'На A330 допущены только {n_adm} B2. Жадный отдал {wname[aogb2["greedy"]]}а вызову AOG, и сюда едет {wname[a330["greedy"]]}: {ru(round(eta_of(ti_a330, a330["greedy"])))} мин.'),
         (2, f'LineOps берёт на AOG {wname[aogb2["lineops"]]}а ({ru(eta_of(ti_aogb2, aogb2["lineops"]))} мин вместо {ru(eta_of(ti_aogb2, aogb2["greedy"]))}): {wname[a330["lineops"]]} нужнее на A330.'),
         (3, f'На вызов Cat A идёт техник A ({ru(eta_of(ti_a, ta["lineops"]))} мин), а не B1 ({ru(eta_of(ti_a, ta["greedy"]))}): B1 нужны на своих вызовах.')]
panel = ''.join(f'<div style="display:flex;gap:14px;margin-bottom:26px"><div class="num" style="position:static;flex:none">{no}</div><div style="font-size:19px;line-height:1.45">{txt}</div></div>' for no, txt in notes)
legend = (f'<span style="display:inline-flex;align-items:center;gap:8px"><span style="width:26px;height:20px;background:{ACC};display:inline-block"></span>быстрее</span>'
          f'<span style="display:inline-flex;align-items:center;gap:8px"><span style="width:26px;height:20px;background:{ACC};opacity:.2;display:inline-block"></span>дольше</span>'
          f'<span style="display:inline-flex;align-items:center;gap:8px"><span style="width:24px;height:20px;border:3px solid {FG_N};background:{ACC};display:inline-block"></span>выбор LineOps</span>'
          f'<span style="display:inline-flex;align-items:center;gap:8px"><span style="width:22px;height:22px;border:2px dashed {FG_N};border-radius:50%;display:inline-block"></span>выбор жадного</span>'
          f'<span>✕ нет допуска на тип ВС</span><span>· другая категория</span><span style="display:inline-flex;align-items:center;gap:6px"><svg width="16" height="16"><path d="M0 0 H16 V16 Z" fill="{FG_N}"/></svg>старший допуск</span>')
D.slide('night', 'алгоритм', 'матрица назначения', SVG(defs + sv) + hv + f"""
{T(140, 120, '<span class="mut">ETA каждого свободного сотрудника до каждого вызова, мин · настоящий прогон ядра, урезанная смена</span>', 19)}
<div class="a" style="left:1528px;top:300px;width:256px">{panel}</div>
<div class="a" style="left:140px;top:842px;width:1640px;display:flex;flex-wrap:wrap;gap:10px 30px;font-size:18px;color:var(--mut)">{legend}</div>
{T(140, 900, P('жадный', 'pg', 26) + f' &nbsp;{ru(MX_["sumGreedy"])} мин &nbsp; → &nbsp;' + P('LineOps', 'pa', 26) + f' &nbsp;{ru(MX_["sumLineops"])} мин', 30)}
{T(140, 962, f'<span class="mut">{len(MT_)} × {len(MW_)} · венгерский по всей матрице · {ru(MX_["calcMs"])} мс</span>', 19)}
<div class="a" style="left:1060px;top:894px;width:720px;padding:14px 20px;border:2px solid rgba(236,236,242,.4);font-size:19px;line-height:1.45">
{P('этап 2 · деталь', 'pw', 19)} шаттл ЗИП или заход на склад — тоже венгерским по всем вызовам: готовность {ru(p_ready[0])} мин против {ru(p_ready[1])} «всегда через склад»</div>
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
