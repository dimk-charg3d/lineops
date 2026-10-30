"""Сборка презентации LineOps: python3 build.py → index.html (1920×1080, просмотр и печать в PDF).

Просмотр: открыть index.html, ← → листать, n — заметки докладчика, f — полный экран.
PDF: chromium --headless --print-to-pdf=LineOps.pdf "file://.../index.html?print"
"""
import statistics
from deck_lib import *  # noqa: F403

SLIDES, NOTES = [], []
FOOT = 'LineOps · Умная диспетчеризация ОТО'


def blobs(kind):
    if kind == 'dark':
        return (f'<div class="blob" style="left:1100px;top:-40px;width:820px;height:820px;background:radial-gradient(circle at 45% 45%,{A1}AA 0%,#0E749055 45%,transparent 70%);opacity:.75"></div>'
                f'<div class="blob" style="left:-60px;top:800px;width:560px;height:320px;background:radial-gradient(circle,{A2}66 0%,transparent 70%);opacity:.8"></div>')
    return (f'<div class="blob" style="left:1440px;top:0;width:420px;height:420px;background:radial-gradient(circle at 45% 45%,{A1}44 0%,{A2}22 45%,transparent 70%)"></div>')


def slide(body, tag=None, title=None, kind='light', foot=FOOT, notes='', style='', blob=True, kicker=False):
    hd = ''
    if tag or title:
        t = (f'<p class="kicker">{tag}</p>' if (kicker or kind == 'dark') else f'<p class="tag">{tag}</p>') if tag else ''
        hd = f'<div class="hd">{t}{f"<h2>{title}</h2>" if title else ""}</div>'
    SLIDES.append(dict(kind=kind, html=(blobs(kind) if blob else '') + hd + body, foot=foot, style=style))
    NOTES.append(notes)


def card(title, text, ic=None, extra='', cls=''):
    top = icon_tile(ic) if ic else ''
    return f'<div class="card {cls}" style="{extra}">{top}<h3>{title}</h3><p class="t">{text}</p></div>'


def divider(num, title, sub, items):
    chips = ''.join(f'<p class="chip">{x}</p>' for x in items)
    slide(f'''<div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:36px">
<p class="big" style="font-size:260px">{num}</p>
<h1 style="font-size:120px;color:#fff">{title}</h1>
<p style="font-size:40px;color:#CBD5E1;max-width:1300px">{sub}</p>
<div class="chips">{chips}</div></div>''', kind='dark', notes=f'Раздел {num}: {title}.')


def q(code):
    return f'<span class="q q{code}">{code}</span>'


# =============================================================== 1. ОБЛОЖКА
slide(f'''<div style="position:absolute;left:1352px;top:300px">{logo()}</div>
<div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:36px">
<p style="font-size:30px;color:#94A3B8">Технологическое направление «Авиаперевозки» · задание ПАО «Аэрофлот»</p>
<h1 class="gt" style="background:linear-gradient(90deg,#8EB0FF 0%,#5FD4F0 100%);-webkit-background-clip:text;background-clip:text;color:transparent">LineOps</h1>
<p style="font-size:44px;line-height:1.3;width:1120px;color:#E2E8F0">Умная диспетчеризация оперативного техобслуживания воздушных судов на&nbsp;перроне: кто прибудет к&nbsp;борту быстрее — и&nbsp;почему</p>
<div class="chips"><p class="chip">Граф дорог SVO</p><p class="chip">Венгерский алгоритм</p><p class="chip">Регламент 15&nbsp;минут</p><p class="chip">321 автотест</p><p class="chip">Сервер смены</p></div>
<p style="font-size:28px;color:#94A3B8">Фастовец Дмитрий · Глушенков Матвей · Козлова Мария — Лицей №27, Брянск, 2026</p>
</div>''', kind='dark', foot='charg3d.ru/lineops',
      notes='Здравствуйте! Мы команда Лицея №27 из Брянска, проект LineOps — система, которая за миллисекунды решает, кого из инженеров отправить к самолёту, чтобы он прибыл быстрее всех и с нужным допуском.')

# =============================================================== 2. ЗАДАНИЕ
slide(f'''<div class="body">
<div class="col f1" style="justify-content:center">
<p class="big" style="font-size:300px">15</p>
<p style="font-size:44px;font-weight:800;color:{INK}">минут</p>
<p class="t" style="font-size:30px;max-width:620px">максимальное время прибытия сотрудника к&nbsp;ВС после вызова экипажа по&nbsp;регламенту ПАО «Аэрофлот»</p>
</div>
<div class="col f1" style="justify-content:center;gap:24px">
<div class="card"><h3>Кейс</h3><p class="t">«Умная диспетчеризация для оперативного техобслуживания ВС на&nbsp;перроне» — задание ПАО «Аэрофлот»</p></div>
<div class="card"><h3>Пользователь</h3><p class="t">Дежурный диспетчер / начальник смены ЦУП ОТО в&nbsp;базовом хабе <b>Шереметьево (SVO)</b></p></div>
<div class="card"><h3>Цель</h3><p class="t">Сократить время от&nbsp;вызова экипажа до&nbsp;прибытия <b>полной бригады с&nbsp;нужным допуском</b></p></div>
</div></div>''', tag='Задание', title='Самолёт ждёт инженера — рейс ждёт самолёт',
      notes='Исходное требование кейса — сотрудник должен прибыть к самолёту не позднее 15 минут после вызова экипажа. Всё в проекте строится вокруг этого норматива.')

# =============================================================== 3. ПРОБЛЕМА
slide(f'''<div class="row" style="flex:1">
{card("Где люди — неизвестно", "Диспетчер не видит точного местоположения и&nbsp;загрузки инженеров — уточняет по&nbsp;рации", "radio")}
{card("«Ближе на схеме» ≠ быстрее", "Реальный путь идёт по&nbsp;перронным дорогам и&nbsp;тоннелю: прямая линия обманывает", "map")}
{card("Допуски в голове", "B1 / B2 / A и&nbsp;регламентный состав бригады по&nbsp;главе ATA нужно помнить наизусть", "badge")}
{card("Очередь вызовов", "Несколько заявок конкурируют за&nbsp;одних людей, AOG должен получить специалиста первым", "users")}
</div>
<div class="card acc" style="flex-direction:row;align-items:center;gap:28px;padding:28px 36px">{icon("alert", 56, "#fff")}<p style="font-size:30px;font-weight:600">Каждая минута поиска по&nbsp;рации — минута, которую самолёт стоит у&nbsp;гейта с&nbsp;пассажирами на&nbsp;борту</p></div>''',
      tag='Проблема', title='Диспетчер решает задачу оптимизации в уме и по рации',
      notes='Сегодня диспетчер сверяет данные по бумаге, опрашивает людей по рации и выбирает ближайшего на схеме. Но реальный путь по перрону другой, а допуски и составы бригад приходится помнить.')

# =============================================================== 4. МАСШТАБ
stats = [('117 500', 'рейсов Аэрофлота за&nbsp;2024&nbsp;год', '«Коммерсантъ», 11.07.2025'),
         ('≈160', 'вылетов Аэрофлота из&nbsp;SVO в&nbsp;сутки', 'оценка: 117 500 / 2 / 365'),
         ('≈8,8', 'вызовов ОТО по&nbsp;дефекту в&nbsp;сутки', 'допущение: 5,5% рейсов'),
         ('€45', 'стоимость минуты задержки у&nbsp;гейта', 'EUROCONTROL Standard Inputs, ed.&nbsp;10'),
         ('6,8%', 'рейсов Аэрофлота с&nbsp;задержкой более часа в&nbsp;2024', '«Коммерсантъ»'),
         ('$98', 'прямые затраты минуты блок-времени', 'Airlines for America')]
cells = ''.join(f'<div class="card" style="gap:8px"><p class="big" style="font-size:96px">{a}</p><p style="font-size:28px;font-weight:600;color:{INK}">{b}</p><p class="s" style="font-size:21px">{c}</p></div>' for a, b, c in stats)
slide(f'<div style="flex:1;display:grid;grid-template-columns:repeat(3,1fr);gap:24px">{cells}</div>',
      tag='Масштаб', title='Минута у гейта стоит денег — и их много',
      foot='Источники: «Коммерсантъ», EUROCONTROL, Airlines for America · допущения требуют данных Аэрофлота',
      notes='Немного масштаба: 117,5 тысяч рейсов в год, около 160 вылетов из Шереметьево в сутки. Минута задержки у гейта по EUROCONTROL стоит 45 евро. Это фундамент экономической модели.')

# =============================================================== 5. ВРЕМЕННАЯ ШКАЛА ДО/ПОСЛЕ
def timeline():
    W, sc = 1580, 1580 / 16
    def seg(x, w, color, label, light=False):
        return (f'<rect x="{x}" y="0" width="{w}" height="88" rx="16" fill="{color}"/>'
                f'<text x="{x+w/2}" y="56" text-anchor="middle" font-size="26" font-weight="700" fill="{"#fff" if not light else INK}">{label}</text>')
    o = [f'<svg width="{W+40}" height="470" style="font-family:Golos Text">']
    o.append(f'<text x="0" y="30" font-size="30" font-weight="800" fill="{INK}">Сегодня: рация + «ближайший на схеме»</text>')
    o.append('<g transform="translate(0,50)">' + seg(0, 2 * sc, '#F59E0B', 'Рация ≈2') + seg(2 * sc + 6, 3.75 * sc, '#94A3B8', 'Путь 3,75 мин') + '</g>')
    o.append(f'<text x="{5.75*sc+20}" y="108" font-size="34" font-weight="900" fill="{INK}">5,75 мин</text>')
    o.append(f'<text x="0" y="230" font-size="30" font-weight="800" fill="{INK}">С LineOps: готовое предложение + маршрут по графу</text>')
    o.append(f'<g transform="translate(0,250)"><rect x="0" y="0" width="10" height="88" rx="4" fill="{A2}"/>'
             f'<rect x="16" y="0" width="{3.42*sc}" height="88" rx="16" fill="url(#g1)"/>'
             f'<text x="{16+3.42*sc/2}" y="56" text-anchor="middle" font-size="26" font-weight="700" fill="#fff">Путь 3,42 мин</text></g>')
    o.append(f'<text x="{3.42*sc+40}" y="308" font-size="34" font-weight="900" fill="{A1}">3,42 мин</text>')
    o.append(f'<text x="0" y="380" font-size="22" fill="{SOFT}">↑ расчёт ≤ 60 мс</text>')
    # ось
    o.append(f'<line x1="0" y1="420" x2="{W}" y2="420" stroke="{SOFT}" stroke-opacity=".4" stroke-width="2"/>')
    for m in range(0, 17, 2):
        o.append(f'<text x="{m*sc}" y="456" font-size="20" fill="{SOFT}" text-anchor="middle">{m}</text>')
    o.append(f'<line x1="{15*sc}" y1="0" x2="{15*sc}" y2="425" stroke="{AOGC}" stroke-width="4" stroke-dasharray="10 8"/>')
    o.append(f'<text x="{15*sc-10}" y="200" font-size="22" font-weight="700" fill="{AOGC}" text-anchor="end">регламент 15 мин</text>')
    o.append(f'<defs><linearGradient id="g1"><stop offset="0" stop-color="{A1}"/><stop offset="1" stop-color="{A2}"/></linearGradient></defs></svg>')
    return ''.join(o)


slide(f'''<div class="row" style="flex:1;align-items:center"><div>{timeline()}</div></div>
<div class="chips"><p class="chip">−2,33 мин на вызов (базовый сценарий)</p><p class="chip">путь: измерено на 76 назначениях</p><p class="chip">поиск по рации: допущение, нужен хронометраж</p></div>''',
      tag='Было → стало', title='Минус поиск по рации, минус лишние метры',
      notes='Вот вызов на временной шкале. Сегодня — около двух минут на поиск по рации плюс путь «ближайшего на схеме», в среднем 3,75 минуты. С LineOps предложение готово за миллисекунды, а путь по графу — 3,42 минуты. Путь измерен на прототипе, поиск по рации — наше допущение, его надо прохронометрировать.')

# =============================================================== 6. РЕШЕНИЕ
steps = [('pin', 'Заявка', 'Диспетчер выбирает стоянку и&nbsp;неисправность по&nbsp;ATA — 2&nbsp;клика'),
         ('cpu', 'Расчёт', 'Квалификация, состав бригады, ETA каждого свободного по&nbsp;графу дорог и&nbsp;транспорту'),
         ('route', 'Назначение', 'Быстрейшая бригада, маршрут на&nbsp;карте, предупреждение о&nbsp;нарушении 15&nbsp;мин')]
cols = ''.join(f'''<div class="card" style="flex:1;gap:18px;padding:40px">
<div style="display:flex;align-items:center;gap:20px"><div class="num">{k+1}</div>{icon_tile(ic)}</div>
<h3 style="font-size:40px">{t}</h3><p class="t" style="font-size:28px">{d}</p></div>''' + ('<div style="display:flex;align-items:center">' + icon('trend', 48, A1) + '</div>' if k < 2 else '') for k, (ic, t, d) in enumerate(steps))
slide(f'''<div class="row" style="flex:1;align-items:stretch">{cols}</div>
<div class="chips"><p class="chip">Квалификация B1 / B2 / A</p><p class="chip">Статус и загрузка</p><p class="chip">ETA по дорогам</p><p class="chip">Спецтранспорт</p><p class="chip">Приоритет AOG</p><p class="chip">Аудит каждого решения</p></div>''',
      tag='Решение', title='Заявка → быстрейший подходящий сотрудник → маршрут',
      notes='LineOps — это три шага. Диспетчер вводит стоянку и неисправность. Система считает всё сама. На выходе — бригада, маршрут и предупреждение, если регламент под угрозой.')

# =============================================================== 7. АНАЛОГИ
Y, N_, P, U = ('ok', 'Да'), ('bad', 'Нет'), ('warn', 'Частично'), ('warn', 'нет данных')
rows = [('Допуски B1 / B2 / A', [('warn', 'по памяти'), ('ok', 'Да'), P, ('ok', 'Да')], 'Да'),
        ('Автоматическое распределение задач', [N_, P, N_, ('ok', 'Да')], 'Да'),
        ('ETA по дорогам перрона и спецтранспорт', [N_, N_, N_, U], 'Да'),
        ('Подбор под регламент 15 мин', [N_, N_, N_, U], 'Да + аудит'),
        ('Уведомление сотрудника с подтверждением', [('warn', 'рация'), ('ok', 'планшет'), P, ('ok', 'планшет')], 'Да'),
        ('Открытый код, проверка жюри в браузере', [N_, N_, N_, N_], 'Да'),
        ('Измеренный эффект', [('warn', '—'), U, U, ('ok', '3–4 ч → 30 с')], '3,75 → 3,42 мин')]
heads = [('Ручной диспетчер', '#64748B'), ('AMOS / TRAX / Ramco', '#2B6CB0'), ('SAP EAM / Maximo', '#C05621'), ('INFORM GroundStar', '#2F855A')]
th = f'<th class="l">Возможность</th><th style="background:{GRAD}">LineOps</th>' + ''.join(f'<th style="background:{c}">{h}</th>' for h, c in heads)
tb = ''
for name, vals, mine in rows:
    tds = ''.join(f'<td class="{cl}" style="opacity:.85">{v}</td>' for cl, v in vals)
    tb += f'<tr><td class="l">{name}</td><td class="ok" style="font-weight:800">{mine}</td>{tds}</tr>'
slide(f'<table class="grid"><tr>{th}</tr>{tb}</table>', tag='Аналоги', title='Ближайший аналог — INFORM GroundStar; LineOps открыт и проверяем',
      foot='По открытым описаниям продуктов · GroundStar у flydubai: распределение задач 3–4 ч → 30 с (данные INFORM) · LineOps: средний путь, 76 назначений',
      style='padding-top:100px;gap:28px',
      notes='Учёт заявок есть у всех MRO-систем. Ближайший аналог — INFORM GroundStar: у flydubai он сократил распределение задач с трёх-четырёх часов до тридцати секунд. Это подтверждает, что идея работает. Наше отличие — открытый прототип, где правило «не дольше другого доступного» и регламент 15 минут проверяются аудитом каждого назначения.')

# =============================================================== 8. НИША — СЛОИ
layers = [('Расписание и AODB', 'SITA / Amadeus / GroundStar — рейсы, гейты, ресурсы аэропорта', '#94A3B8', False),
          ('LineOps — оперативный слой', 'кого отправить прямо сейчас: допуск, место, маршрут, 15 мин, очередь', GRAD, True),
          ('MRO / M&amp;E система авиакомпании', 'AMOS, TRAX, SAP — учёт ТО, наряды, история дефектов, допуски', '#64748B', False),
          ('Люди и техника на перроне', 'инженеры B1/B2/A, спецавтомобили, автопарки, базы ПТО', '#334155', False)]
ls = ''
for k, (t, d, bg, me) in enumerate(layers):
    ls += (f'<div style="margin-left:{k*40}px;margin-right:{(3-k)*40}px;background:{bg};border-radius:24px;padding:{36 if me else 26}px 40px;'
           f'color:#fff;display:flex;justify-content:space-between;align-items:center;{"box-shadow:0 30px 70px rgba(59,108,246,.45);transform:scale(1.03)" if me else "opacity:.9"}">'
           f'<p style="font-size:{38 if me else 30}px;font-weight:800">{t}</p><p style="font-size:24px;max-width:780px;text-align:right;opacity:.9">{d}</p></div>')
slide(f'<div class="col" style="flex:1;justify-content:center;gap:18px">{ls}</div>',
      tag='Ниша', title='Не замена учёту ТО, а слой решений поверх него',
      notes='Важно позиционирование. LineOps не заменяет MRO-систему и не конкурирует с системами аэропорта. Это тонкий оперативный слой между учётом и людьми на перроне.')

divider('01', 'Предметная область', 'Как устроено оперативное ТО: допуски, главы ATA, приоритеты', ['B1 · B2 · A', 'ATA Spec 100', 'AOG > URGENT > ROUTINE'])

# =============================================================== 9. КВАЛИФИКАЦИИ
mat = [('B1', ['ok', 'bad', 'ok']), ('B2', ['bad', 'ok', 'ok']), ('A', ['bad', 'bad', 'ok'])]
mt = '<tr><th class="l">Сотрудник ↓ / слот →</th>' + ''.join(f'<th class="q{c}" style="font-size:28px">{c}</th>' for c in ['B1', 'B2', 'A']) + '</tr>'
for w, cs in mat:
    mt += f'<tr><td class="l" style="font-size:28px">{q(w)}</td>' + ''.join(
        f'<td class="{c}" style="font-size:40px;font-weight:900;height:100px">{"✓" if c == "ok" else "✕"}</td>' for c in cs) + '</tr>'
slide(f'''<div class="body">
<div class="col f1">
<div class="card" style="flex-direction:row;gap:24px;align-items:center">{q("B1")}<div><h3>Механика</h3><p class="t">двигатели, планер, шасси</p></div><p class="big" style="font-size:64px;margin-left:auto">55%</p></div>
<div class="card" style="flex-direction:row;gap:24px;align-items:center">{q("B2")}<div><h3>Авионика</h3><p class="t">электросеть, навигация, дисплеи</p></div><p class="big" style="font-size:64px;margin-left:auto">30%</p></div>
<div class="card" style="flex-direction:row;gap:24px;align-items:center">{q("A")}<div><h3>Линейный техник</h3><p class="t">осмотры, долив, простые операции</p></div><p class="big" style="font-size:64px;margin-left:auto">15%</p></div>
<p class="s">Доли — типовая смена SVO в прототипе: 40 человек, 20 машин</p>
</div>
<div class="col f1" style="justify-content:center"><table class="grid">{mt}</table>
<p class="t">B1 и B2 строго разделены. На слот Cat A старший инженер идёт <b>только если ни один Cat A не успевает за 15 мин</b> — чтобы не тратить дефицитных B1/B2.</p></div>
</div>''', tag='Допуски', title='Три квалификации и правило подмены',
      notes='Три кода допуска. B1 — механика, B2 — авионика, A — простые операции. B1 и B2 не взаимозаменяемы. Старший может закрыть слот A, но только как резерв.')

# =============================================================== 10. ATA
from_ata = [('ATA 24', 'Электропитание / генераторы', ['B2'], False), ('ATA 32', 'Шасси и тормоза', ['B1'], False),
            ('ATA 34', 'Навигация и авионика', ['B2'], False), ('ATA 49', 'Аварийный ВСУ (APU)', ['B1', 'A'], True),
            ('ATA 72', 'Двигатель', ['B1', 'B1', 'A'], True)]
r = ''
for code, name, crew, multi in from_ata:
    people = ''.join(q(c) for c in crew)
    r += (f'<div class="card" style="flex-direction:row;align-items:center;gap:32px;padding:18px 32px">'
          f'<p class="mono" style="font-size:30px;font-weight:800;color:{A1};width:150px">{code}</p>'
          f'<p style="font-size:30px;font-weight:600;color:{INK};flex:1">{name}</p>'
          f'<div style="display:flex;gap:18px">{people}</div>'
          f'<p class="pill {"warn" if multi else "ok"}" style="width:230px;text-align:center">{"бригада " + str(len(crew)) + " чел." if multi else "1 специалист"}</p></div>')
slide(f'<div class="col" style="flex:1;gap:16px">{r}</div>', tag='Каталог неисправностей', title='Глава ATA определяет состав бригады автоматически',
      foot='ATA Specification 100 · состав бригады — регламентная модель прототипа, настраивается',
      notes='Диспетчеру не нужно помнить составы. Выбрал главу ATA — система знает, что для двигателя нужны два B1 и один A, и отправит бригаду только полным составом.')

# =============================================================== 11. ПРИОРИТЕТЫ
pr = [('AOG', 'Aircraft On Ground', 'Борт не может вылететь. Может забрать специалиста с&nbsp;планового вызова', AOGC, 20000),
      ('URGENT', 'Срочно', 'Риск задержки вылета. Обслуживается раньше планового', URGC, 8000),
      ('ROUTINE', 'Плановый', 'Есть запас времени до&nbsp;вылета. Очередь по&nbsp;запасу до&nbsp;нарушения SLA', ROUC, 0)]
st = ''
for k, (c, n, d, col, w) in enumerate(pr):
    st += (f'<div style="display:flex;align-items:stretch;gap:24px;margin-left:{k*90}px">'
           f'<div style="width:300px;background:{col};border-radius:24px;color:#fff;display:flex;flex-direction:column;justify-content:center;padding:24px 32px">'
           f'<p style="font-size:44px;font-weight:900">{c}</p><p style="font-size:22px;opacity:.9">{n}</p></div>'
           f'<div class="card" style="flex:1;flex-direction:row;align-items:center;justify-content:space-between"><p class="t" style="font-size:28px;max-width:900px">{d}</p>'
           f'<p class="mono" style="font-size:28px;font-weight:700;color:{col}">+{w:,}</p></div></div>'.replace(',', ' '))
slide(f'<div class="col" style="flex:1;justify-content:center;gap:24px">{st}</div><p class="t">Бонус приоритета в функции стоимости (справа) больше любой разницы в ETA — дефицитный специалист всегда достаётся более срочной заявке.</p>',
      tag='Приоритеты', title='AOG забирает специалиста первым',
      notes='Три приоритета. AOG — самолёт на земле, он получает дефицитного инженера даже ценой снятия с планового вызова. Числа справа — реальные веса из ядра.')

divider('02', 'Как это работает', 'От вызова экипажа до маршрута на карте — граф, Дейкстра, венгерский алгоритм', ['Граф SVO', 'Дейкстра', 'Венгерский алгоритм', 'Аудит'])

# =============================================================== 12. БЛОК-СХЕМА
flow = [('Вызов', 'борт, стоянка, ATA', 'siren'), ('Квалификация', 'ATA → состав бригады', 'badge'), ('Кандидаты', 'свободные + скоро освободятся', 'users'),
        ('ETA', 'Дейкстра: пешком / авто / через автопарк', 'route'), ('Назначение', 'венгерский алгоритм + аудит', 'cpu'), ('Уведомление', 'маршрут на телефон, «Принял» → убытие', 'target')]
fl = ''
for k, (t, d, ic) in enumerate(flow):
    fl += (f'<div class="card" style="flex:1;align-items:center;text-align:center;gap:14px;padding:28px 18px">{icon_tile(ic, 84)}'
           f'<p class="mono s" style="font-size:20px">ШАГ {k+1}</p><h3 style="font-size:30px">{t}</h3><p class="t" style="font-size:22px">{d}</p></div>')
    if k < 5:
        fl += f'<div style="display:flex;align-items:center;color:{A1};font-size:40px;font-weight:900">→</div>'
slide(f'''<div class="row" style="gap:12px">{fl}</div>
<div class="row" style="flex:1">
<div class="card" style="flex:1;background:{WARN_BG};border-color:#F6D58E"><h3>Нет свободных?</h3><p class="t">Заявка ждёт в&nbsp;очереди с&nbsp;понятной причиной: «нет свободного Cat B2». AOG может забрать специалиста с&nbsp;планового вызова.</p></div>
<div class="card" style="flex:1;background:{BAD_BG};border-color:#F5B5B5"><h3>Никто не успевает за 15 мин?</h3><p class="t">Система предлагает быстрейшего, помечает нарушение регламента и&nbsp;требует подтверждения диспетчера.</p></div>
<div class="card" style="flex:1"><h3>Сотрудник отказался или молчит?</h3><p class="t">Вызов сразу уходит следующему быстрейшему. Нет ответа 90&nbsp;секунд — то&nbsp;же самое автоматически.</p></div>
</div>''', tag='Алгоритм', title='Шесть шагов обработки заявки',
      notes='Блок-схема: вызов, квалификация, кандидаты, расчёт ETA, назначение и уведомление сотрудника. И три нештатные ветки — нет свободных людей, никто не успевает, сотрудник отказался.')

# =============================================================== 13. КАРТА SVO
tot_len = sum(e['d'] for e in EDGES)
slide(f'''<div class="body">
<div class="card flat" style="padding:16px;flex:none">{svo_map(880)}</div>
<div class="col f1" style="justify-content:center;gap:22px">
<div class="row" style="gap:16px"><div class="card f1" style="gap:4px"><p class="big" style="font-size:72px">{len(STANDS)}</p><p class="t">стоянок</p></div><div class="card f1" style="gap:4px"><p class="big" style="font-size:72px">{len(EDGES)}</p><p class="t">рёбер дорог</p></div></div>
<div class="row" style="gap:16px"><div class="card f1" style="gap:4px"><p class="big" style="font-size:72px">{fmt(tot_len/1000,2)}</p><p class="t">км дорог в графе</p></div><div class="card f1" style="gap:4px"><p class="big" style="font-size:72px">4</p><p class="t">базы ПТО и АК</p></div></div>
<div class="col" style="gap:12px;padding-left:8px">{legend_item("#F59E0B","Базы ПТО (дежурство)","dia")}{legend_item("#8B5CF6","Ангарные комплексы","dia")}{legend_item("#14A37F","Автопарки спецтехники","dia")}{legend_item("#0EA5E9","Межтерминальный тоннель","dash")}</div>
</div></div>''', tag='Модель перрона', title='Перрон SVO как граф: север, юг и тоннель',
      foot='Карта построена из src/constants/index.ts — те же данные, что в прототипе · поле 4 × 2,8 км',
      notes='Перрон Шереметьево в прототипе — граф: 17 стоянок, базы ПТО, ангары, автопарки и межтерминальный тоннель длиной 1200 метров. Эта карта нарисована прямо из исходников проекта.')

# =============================================================== 14. ПРЯМАЯ VS ДОРОГИ
d1, p1 = dijkstra('STAND_B12', 'STAND_D24')
s1 = straight_m('STAND_B12', 'STAND_D24')
ratios = []
for i_, a in enumerate(STANDS):
    for b in STANDS[i_ + 1:]:
        ratios.append(dijkstra(a['id'], b['id'])[0] / straight_m(a['id'], b['id']))
mx = max(ratios)
slide(f'''<div class="body">
<div class="card flat" style="padding:16px;flex:none">{svo_map(880, routes=[(['STAND_B12', 'STAND_D24'], '#E5484D', True), (p1, A1, False)], highlight={'STAND_B12', 'STAND_D24'}, dim_labels=True, show_tunnel_label=False)}</div>
<div class="col f1" style="justify-content:center;gap:24px">
<div class="card" style="gap:6px">{legend_item("#E5484D","По прямой на схеме","dash")}<p class="big" style="font-size:80px;background:none;color:#E5484D;-webkit-text-fill-color:#E5484D">{fmt(s1/1000,2)} км</p></div>
<div class="card" style="gap:6px">{legend_item(A1,"По дорогам и тоннелю","line")}<p class="big" style="font-size:80px">{fmt(d1/1000,2)} км</p></div>
<p style="font-size:30px;color:{INK}"><b>×{fmt(d1/s1,2)}</b> — реальный путь B12 → D24 длиннее «прямой». По всем парам стоянок — до <b>×{fmt(mx,1)}</b>.</p>
</div></div>''', tag='Почему не «по прямой»', title='Ближайший на схеме — не ближайший на перроне',
      notes=f'Пример: от B12 до D24 по прямой {fmt(s1/1000,2)} км, а по дорогам через тоннель — {fmt(d1/1000,2)} км. Для некоторых пар стоянок разница почти в три раза. Поэтому интуитивный выбор ошибается.')

# =============================================================== 15. ТЕПЛОКАРТА ETA
bases = [('PTO_1', 'ПТО-1'), ('AK_4', 'АК-4'), ('PTO_2', 'ПТО-2'), ('AK_1', 'АК-1/2')]
def cell(v):
    if v <= 7.5:
        bg, c = OK_BG, OK
    elif v <= 15:
        bg, c = WARN_BG, WARN
    else:
        bg, c = BAD_BG, BAD
    return f'<td style="background:{bg};color:{c};font-weight:700">{fmt(v,1)}</td>'
hdr = '<tr><th class="l">Стоянка</th>' + ''.join(f'<th style="background:{GRAD}">{n}</th>' for _, n in bases) + '<th style="background:#334155">Лучшая база</th></tr>'
half = (len(STANDS) + 1) // 2
def heat(sts):
    rr = hdr
    for s in sts:
        vals = [dijkstra(b, s['id'])[0] / 75 for b, _ in bases]
        best = bases[vals.index(min(vals))][1]
        rr += f'<tr><td class="l mono" style="font-weight:700">{s["label"]}</td>' + ''.join(cell(v) for v in vals) + f'<td class="l" style="font-weight:600">{best}</td></tr>'
    return f'<table class="grid" style="border-spacing:5px">{rr}</table>'
slide(f'''<div class="row" style="flex:1;gap:40px;align-items:flex-start">
<div class="f1" style="font-size:22px">{heat(STANDS[:half])}</div><div class="f1">{heat(STANDS[half:])}</div></div>''',
      tag='Покрытие перрона', title='Пешком от базы: где регламент 15 мин под угрозой',
      foot='Расчёт Дейкстрой по графу SVO, пешком 4,5 км/ч, без сборов · зелёный ≤ 7,5 · жёлтый ≤ 15 · красный > 15 мин',
      style='gap:28px;padding-top:100px',
      notes='Теплокарта: время пешком от каждой базы до каждой стоянки. Видно, что юг с севера пешком за 15 минут не достать — нужны машины и правильное распределение людей по базам.')

# =============================================================== 16. СКОРОСТИ И ПОГОДА
clear = [1.5, 2.1, 1.9, 2.1, 1.3, 1.5]
snow = [2.2, 3.2, 2.9, 3.1, 1.8, 2.1]
labs = ['B10', 'C27', 'D12', 'E38', 'St-201', 'St-102']
def dumbbell():
    W, H, L = 740, 470, 130
    sx = lambda v: L + (W - L - 60) * v / 4
    o = [f'<svg width="{W}" height="{H}" style="font-family:Golos Text">']
    for t in range(0, 5):
        o.append(f'<line x1="{sx(t)}" y1="0" x2="{sx(t)}" y2="{H-40}" stroke="{SOFT}" stroke-opacity=".2" stroke-width="2"/><text x="{sx(t)}" y="{H-8}" font-size="20" fill="{SOFT}" text-anchor="middle">{t} мин</text>')
    for k, (a, b, l) in enumerate(zip(clear, snow, labs)):
        y = 30 + k * 70
        o.append(f'<text x="0" y="{y+9}" font-size="26" font-weight="700" fill="{INK}" class="mono">{l}</text>')
        o.append(f'<line x1="{sx(a)}" y1="{y}" x2="{sx(b)}" y2="{y}" stroke="#9FB3C8" stroke-width="8" stroke-linecap="round"/>')
        o.append(f'<circle cx="{sx(a)}" cy="{y}" r="16" fill="#F59E0B"/><circle cx="{sx(b)}" cy="{y}" r="16" fill="{A2}"/>')
        o.append(f'<text x="{sx(b)+28}" y="{y+9}" font-size="22" font-weight="700" fill="{INK}">+{round((b/a-1)*100)}%</text>')
    o.append('</svg>')
    return ''.join(o)
sp = hbars([('Пешком · ясно', 4.5, '#F59E0B', False), ('Пешком · снег', 3.5, A2, False), ('Спецавто · ясно', 20, '#F59E0B', True), ('Спецавто · снег', 12, A2, True)],
           22, width=700, label_w=250, unit=' км/ч', d=1)
slide(f'''<div class="body">
<div class="card f1" style="gap:20px"><h3>Скорости движения</h3>{sp}<p class="t">Снегопад включается одной кнопкой — все ETA пересчитываются</p></div>
<div class="card f1" style="gap:12px"><h3>ETA на тех же вызовах: ясно → снег</h3>
<div style="display:flex;gap:24px">{legend_item("#F59E0B","Ясно")}{legend_item(A2,"Снегопад")}</div>{dumbbell()}</div>
</div>''', tag='Внештатные условия', title='Снегопад: скорости падают — ETA честно растут',
      foot='Контрольный сценарий 7 · npm run report, seed 20260930',
      notes='Погода — часть модели. В снегопад пешком 3,5 км/ч, на машине 12. На одних и тех же вызовах ETA выросли на 40-50%, и все по-прежнему в регламенте.')

# =============================================================== 17. СПЕЦТРАНСПОРТ
_, pw = dijkstra('PTO_2', 'STAND_204')
_, pc = dijkstra('PARKING_2', 'STAND_204')
slide(f'''<div class="body">
<div class="card flat" style="padding:16px;flex:none">{svo_map(840, routes=[(pw, '#94A3B8', True), (['PTO_2', 'PARKING_2'] , '#F59E0B', False), (pc, A1, False)], highlight={'STAND_204'}, dim_labels=False, show_tunnel_label=False)}</div>
<div class="col f1" style="justify-content:center;gap:22px">
<div class="card" style="flex-direction:row;align-items:center;gap:24px">{icon_tile("users")}<div class="f1"><p class="t">Пешком от ПТО-2</p><p style="font-size:30px;font-weight:700;color:{INK}">780 м по дорогам</p></div><p class="big" style="font-size:72px;background:none;color:#94A3B8;-webkit-text-fill-color:#94A3B8">10,4</p></div>
<div class="card" style="flex-direction:row;align-items:center;gap:24px;border:3px solid {A1}">{icon_tile("car")}<div class="f1"><p class="t">50 м до Автопарка-2 → 1 мин посадка → авто</p><p style="font-size:30px;font-weight:700;color:{INK}">выбрано системой</p></div><p class="big" style="font-size:72px">4,5</p></div>
<div class="row" style="gap:16px"><p class="chip">Машина списана из пула: 2 → 1</p><p class="chip">Пул пуст → снова пешком</p></div>
<p class="t">Половина машин закреплена за сотрудниками, остальные стоят на автопарках. Для пешего инженера система сравнивает оба варианта.</p>
</div></div>''', tag='Спецтранспорт', title='Пешком или через автопарк — решает расчёт',
      foot='Контрольный сценарий 9 · время в минутах',
      notes='Пеший инженер у ПТО-2, вызов на дальнюю стоянку St-204. Пешком 10,4 минуты. Через автопарк — дойти 50 метров, сесть в машину, и он на месте через 4,5 минуты. Машина списывается из пула и возвращается после работы.')

# =============================================================== 18. ЦЕЛЕВАЯ ФУНКЦИЯ
lev = [('1', 'Приоритет заявки', 'AOG > URGENT > ROUTINE', '20 000 / 8 000 / 0', AOGC, 100),
       ('2', 'Уровень кандидата', 'точная квал. ≤15 → старшая на Cat A ≤15 → превышение 15', '× 1 000', '#8B5CF6', 78),
       ('3', 'ETA по графу дорог', 'включая пересадку на спецтранспорт и погоду', 'минуты', A1, 56),
       ('4', 'Tie-break', 'усталость, защита баз, загрузка — только при равном ETA', '≤ 0,09', '#94A3B8', 34)]
lv = ''
for n, t, d, w, c, pct in lev:
    lv += (f'<div style="display:flex;align-items:center;gap:28px"><div class="num" style="background:{c}">{n}</div>'
           f'<div style="width:{pct}%;background:{c};border-radius:20px;padding:22px 32px;color:#fff;display:flex;justify-content:space-between;align-items:center;gap:20px">'
           f'<div><p style="font-size:32px;font-weight:800">{t}</p><p style="font-size:22px;opacity:.9">{d}</p></div><p class="mono" style="font-size:26px;font-weight:700;white-space:nowrap">{w}</p></div></div>')
slide(f'<div class="col" style="flex:1;justify-content:center;gap:18px">{lv}</div><p class="t" style="font-size:24px">Лексикографический порядок: следующий критерий работает, только если предыдущие равны. Поэтому «усталость» <b>никогда</b> не отправит более медленного инженера.</p>',
      tag='Функция стоимости', title='Порядок критериев вместо «магических весов»',
      foot='src/core/dispatcher.ts · PRIORITY_BONUS, TIER_GAP, TIE_BUDGET',
      notes='Сердце алгоритма — функция стоимости. Мы не смешиваем критерии в кашу с весами. Сначала приоритет, потом уровень кандидата, потом ETA, и только при равенстве — справедливость распределения.')

# =============================================================== 19. ВЕНГЕРСКИЙ
M = [[2, 3, 9, 8], [3, 9, 8, 7], [9, 8, 4, 6]]
greedy = {(0, 0), (1, 3), (2, 2)}
opt = {(0, 1), (1, 0), (2, 2)}
def matrix(sel, color):
    h = '<tr><th class="l"></th>' + ''.join(f'<th style="background:#64748B">Инж. {j+1}</th>' for j in range(4)) + '</tr>'
    for i_, row in enumerate(M):
        h += f'<tr><td class="l" style="font-weight:700">Заявка {i_+1}</td>'
        for j, v in enumerate(row):
            on = (i_, j) in sel
            h += f'<td style="font-size:32px;font-weight:{900 if on else 500};background:{color if on else "#FDFEFF"};color:{"#fff" if on else SOFT}">{v}</td>'
        h += '</tr>'
    return f'<table class="grid">{h}</table>'
slide(f'''<div class="body">
<div class="card f1"><div style="display:flex;justify-content:space-between;align-items:baseline"><h3>Жадно: каждая заявка берёт ближайшего</h3></div>{matrix(greedy, "#94A3B8")}
<p style="font-size:30px;color:{INK}">2 + 7 + 4 = <b style="font-size:44px">13 мин</b></p><p class="t">Заявка 1 забрала инженера 1, который был ещё нужнее заявке 2</p></div>
<div class="card f1" style="border:3px solid {A1}"><h3>Венгерский алгоритм: минимум по всей очереди</h3>{matrix(opt, A1)}
<p style="font-size:30px;color:{INK}">3 + 3 + 4 = <b style="font-size:44px;color:{A1}">10 мин</b></p><p class="t">Глобально оптимально за O(n³): очередь 200 заявок — ≤ 60 мс</p></div>
</div>''', tag='Венгерский алгоритм', title='Когда заявки конкурируют за людей, жадность проигрывает',
      foot='Иллюстративная матрица ETA, мин · реальные замеры — на слайдах сравнения стратегий',
      notes='Почему венгерский алгоритм. Жадный подход: первая заявка забирает ближайшего — а он был критичен для второй. Глобальное сопоставление решает всю очередь сразу: 10 минут суммарно вместо 13.')

# =============================================================== 20. ДОП. ЛОГИКА
extras = [('swap', 'Резерв освобождающегося', 'Инженер заканчивает работу рядом — его резервируют, а не гонят другого через весь перрон'),
          ('route', 'Замена в пути', 'Освободился более близкий — система заменит сотрудника, который ещё едет'),
          ('siren', 'Каскад AOG', 'AOG забирает специалиста с планового вызова, плановая заявка возвращается в очередь'),
          ('users', 'Только полным составом', 'Бригада выезжает целиком; ETA бригады = прибытие последнего'),
          ('car', 'Пул автопарка', 'Машина списывается при назначении и возвращается после работ'),
          ('shield', 'Аудит каждого решения', 'Проверка: не было ли доступного кандидата быстрее? Результат — в журнал')]
g = ''.join(card(t, d, ic) for ic, t, d in extras)
slide(f'<div style="flex:1;display:grid;grid-template-columns:repeat(3,1fr);gap:24px">{g}</div>', tag='Сверх задания', title='Логика, которую диспетчер делал в голове',
      notes='Кроме основного назначения — шесть механизмов, которые опытный диспетчер держит в голове: резерв, замена в пути, каскад AOG, полный состав, автопарк и аудит.')

# =============================================================== 21. СТАТУСЫ
def states():
    S_ = [('Свободен', 'на базе / патруль', '#22C55E'), ('Посадка', 'инструмент, машина', '#F59E0B'), ('В пути', 'по графу к ВС', '#3B82F6'),
          ('На борту', 'устраняет дефект', '#E5484D'), ('Возврат', 'на базу приписки', '#F59E0B')]
    W, bw, gap = 1660, 290, 52
    o = [f'<svg width="{W}" height="420" style="font-family:Golos Text"><defs><marker id="ar" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="{SOFT}"/></marker></defs>']
    for k, (t, d, c) in enumerate(S_):
        x = k * (bw + gap)
        o.append(f'<rect x="{x}" y="60" width="{bw}" height="170" rx="28" fill="#FDFEFF" stroke="{c}" stroke-width="5"/>')
        o.append(f'<circle cx="{x+40}" cy="105" r="14" fill="{c}"/>')
        o.append(f'<text x="{x+66}" y="114" font-size="32" font-weight="800" fill="{INK}">{t}</text>')
        o.append(f'<text x="{x+28}" y="180" font-size="23" fill="{MUTED}">{d}</text>')
        if k < 4:
            o.append(f'<line x1="{x+bw+6}" y1="145" x2="{x+bw+gap-6}" y2="145" stroke="{SOFT}" stroke-width="4" marker-end="url(#ar)"/>')
    xe = 4 * (bw + gap) + bw / 2
    o.append(f'<path d="M{xe} 232 C {xe} 380, {bw/2} 380, {bw/2} 236" fill="none" stroke="{SOFT}" stroke-width="4" stroke-dasharray="12 10" marker-end="url(#ar)"/>')
    o.append(f'<text x="{W/2-20}" y="372" font-size="24" fill="{SOFT}" text-anchor="middle">резерв: назначение на следующий вызов прямо с борта →</text>')
    o.append('</svg>')
    return ''.join(o)
slide(f'<div style="flex:1;display:flex;align-items:center">{states()}</div><p class="t">Шесть статусов в ядре: FREE_STATIONARY, FREE_PATROLLING, BOARDING_VEHICLE, IN_TRANSIT, WORKING_ON_SITE, RETURNING_TO_BASE — на карте каждый виден цветом.</p>',
      tag='Жизненный цикл', title='Что происходит с инженером после назначения',
      notes='Жизненный цикл сотрудника: свободен, посадка, в пути, работа на борту, возврат. Резерв позволяет назначить следующий вызов прямо с борта.')

divider('03', 'Архитектура', 'Чистое ядро, которое одинаково работает в симуляторе и в тестах', ['React 18 + TypeScript', 'Node.js + SQLite', 'Vitest', '≈24 000 строк'])

# =============================================================== 22. АРХИТЕКТУРА
def box(t, d, c, w='100%'):
    return f'<div style="width:{w};background:#FDFEFF;border:2px solid {c};border-radius:18px;padding:16px 22px"><p class="mono" style="font-size:22px;font-weight:700;color:{c}">{t}</p><p class="t" style="font-size:20px">{d}</p></div>'
arch = f'''<div class="col" style="flex:1;gap:16px;justify-content:center">
<p class="s" style="font-size:20px;letter-spacing:2px">ИНТЕРФЕЙС</p>
<div class="row" style="gap:14px">{box("CanvasMap","карта, маршруты, анимация","#8B5CF6")}{box("RightPanel","вызовы, новый вызов, смена","#8B5CF6")}{box("EngineerPhone","уведомление и ответ сотрудника","#8B5CF6")}{box("LocationBuilder","редактор полигона","#8B5CF6")}</div>

<p class="s" style="font-size:20px;letter-spacing:2px">СМЕНА · ОДНО ЯДРО В БРАУЗЕРЕ И НА СЕРВЕРЕ</p>
<div class="row" style="gap:14px">{box("engine/ShiftEngine.ts","команды, время, снимок смены","#F59E0B")}{box("server/host.mjs","WebSocket, роли, журнал, SQLite","#F59E0B")}{box("partsLogistics.ts","шаттлы ЗИП, венгерский","#F59E0B")}</div>

<div style="background:{GRAD};border-radius:22px;padding:22px 30px;color:#fff;display:flex;justify-content:space-between;align-items:center"><p class="mono" style="font-size:30px;font-weight:800">core/dispatcher.ts · computeDispatchPlan()</p><p style="font-size:22px">чистая функция · без React · детерминирована</p></div>

<div class="row" style="gap:14px">{box("hungarian.ts","назначение O(n³)",A1)}{box("dijkstra.ts","граф SVO, all-pairs",A1)}{box("airfieldGraph.ts","свой перрон",A1)}{box("vehiclePool.ts","машины автопарков",A1)}{box("crewNotifications.ts","уведомления",A1)}</div>
</div>'''
slide(f'<div class="body">{arch}<div class="col" style="width:400px;justify-content:center">{card("Проверка", "controlTests.ts — 14 сценариев на том же ядре; algorithmBenchmark.ts — 6 стратегий на одном снимке", "test")}{card("Сервер смены", "Диспетчер, начальник смены и телефоны инженеров видят одну смену; без сервера — работает в браузере", "globe")}</div></div>',
      tag='Архитектура', title='Модули разделены по ответственности', style='gap:24px',
      notes='Архитектура: интерфейс, ядро смены и чистое ядро назначения. Одно и то же ядро смены работает в браузере и на сервере: сервер принимает команды диспетчера и ответы инженеров, ведёт журнал в SQLite и рассылает изменения всем экранам.')

# =============================================================== 23. КОД
code = '''<span class="ck">const</span> plan = <span class="cf">computeDispatchPlan</span>({
  tasks, workers, standById,
  calculateEta,      <span class="cc">// граф дорог + транспорт + погода</span>
  findNaiveNearest   <span class="cc">// «интуитивный» выбор — для аудита</span>
})

plan.dispatchedTasks   <span class="cc">// бригады, маршруты, ETA</span>
plan.waitingReasons    <span class="cc">// <span class="cs">"нет свободного Cat B2"</span></span>
plan.notifications     <span class="cc">// предупреждения &gt; 15 мин</span>
plan.stats[i].auditOk  <span class="cc">// был ли кто-то быстрее? → false = баг</span>'''
slide(f'''<div class="body"><pre class="code f2">{code}</pre>
<div class="col f1" style="justify-content:center">
<div class="card"><h3>Одна функция — везде</h3><p class="t">Форма вызова показывает предложение того же ядра, которое затем назначит бригаду</p></div>
<div class="card"><h3>Детерминизм</h3><p class="t">Один вход — один результат. Тесты с фиксированным seed воспроизводятся у жюри</p></div>
</div></div>''', tag='Код', title='Ядро — чистая функция', kind='dark',
      notes='Вот как выглядит вызов ядра. На вход — заявки, сотрудники и функция расчёта ETA. На выходе — назначения, причины ожидания, предупреждения и аудит по каждому решению.')

# =============================================================== 23б. ЧЕГО НЕТ У АНАЛОГОВ
uniq = [
    ('wrench', 'Деталь со склада ЗИП', '4,9', 'мин против 11,8', 'шаттл везёт блок параллельно с бригадой; в регламенте 51 из 51 против 33 из 51'),
    ('users', 'Людей не хватает', '5,1', 'мин против 8,2', 'малая смена, 25 заявок: глобальное назначение против «первый ближайший»; лучше в 99 из 100 очередей'),
    ('siren', 'Тревога AOG', '30', 'секунд на ответ', 'сирена и вибрация на весь экран телефона; молчит — вызов следующему и эскалация начальнику смены'),
    ('swap', 'Отказ в пути', '1', 'замена вместо пересборки', '«Не могу продолжить»: остальные едут дальше, на место встаёт ближайший подходящий'),
    ('layers', 'Сервер смены', '≤ 10', 'с потерь при сбое', 'одно ядро на всех экранах, журнал решений в SQLite, вход по ролям'),
    ('snow', 'Погода по METAR', '6', 'режимов', 'реальная сводка Шереметьево меняет скорости и длительность работ'),
]
g = ''.join(f'''<div class="card" style="gap:8px;padding:26px">{icon_tile(ic, 56, True)}<h3 style="font-size:26px">{t}</h3>
<div style="display:flex;align-items:baseline;gap:12px"><p class="big" style="font-size:72px">{v}</p><p class="t" style="font-size:22px">{u}</p></div>
<p class="t" style="font-size:20px">{d}</p></div>''' for ic, t, v, u, d in uniq)
slide(f'<div style="flex:1;display:grid;grid-template-columns:repeat(3,1fr);gap:20px">{g}</div>',
      tag='Сверх задания', title='Чего нет у аналогов — и что это даёт', kind='dark',
      foot='Цифры — npm test и docs/contest/Результаты_контрольных_тестов.md, граф SVO, фиксированный seed',
      notes='То, чего нет ни у одного из решений, которые мы нашли. Деталь со склада: шаттл везёт блок параллельно с бригадой — готовность к работам 4,9 минуты вместо 11,8. Когда людей не хватает, глобальное назначение даёт 5 минут против 8. Тревога AOG на телефоне, отказ в пути с заменой одного человека, сервер смены с журналом, погода по реальной сводке.')

# =============================================================== 24. ХАРАКТЕРИСТИКИ
specs = [('≤ 60 мс', 'расчёт на очереди из 200 заявок'), ('321', 'автотестов проходят · npm test'), ('14 / 14', 'контрольных сценариев'),
         ('40 / 20', 'сотрудников / машин в типовой смене'), ('≈24 000', 'строк кода, 185 коммитов'), ('0 ₽', 'стоимость демо: без лицензий')]
cells = ''.join(f'<div class="card" style="gap:8px;justify-content:center"><p class="big" style="font-size:100px">{a}</p><p class="t" style="font-size:28px">{b}</p></div>' for a, b in specs)
slide(f'<div style="flex:1;display:grid;grid-template-columns:repeat(3,1fr);gap:24px">{cells}</div>', tag='Характеристики', title='Прототип в цифрах',
      notes='Технические характеристики: не более 60 миллисекунд на очередь из 200 заявок, 321 автотест, 14 контрольных сценариев.')

# =============================================================== 25. ПРОИЗВОДИТЕЛЬНОСТЬ
ms = [('1 · 51 одиночный вызов', 50.0), ('2 · Иная расстановка', 2.0), ('3 · Серия вызовов', 2.4), ('4 · Бригада ATA 72', 2.7), ('5 · Кадровый дефицит', 0.8),
      ('6 · AOG-перехват', 0.7), ('7 · Снегопад', 2.0), ('8 · Нет кандидата ≤ 15', 0.4), ('9 · Спецтранспорт', 1.7), ('10 · Очередь 200 заявок', 56.0)]
bars = hbars([(l, v, A1 if v > 10 else A2, v > 10) for l, v in ms], 60, width=1100, label_w=400, bar_h=34, gap=16, unit=' мс', d=1)
slide(f'''<div class="body"><div class="f2">{bars}</div>
<div class="col f1" style="justify-content:center"><div class="card acc" style="gap:4px"><p style="font-size:120px;font-weight:900;line-height:1">×166</p><p style="font-size:28px">запас до лимита 10 секунд из задания</p></div>
<div class="card"><p class="t">Очередь 40 заявок — <b>≈27 мс</b><br>Очередь 200 заявок — <b>≈56 мс</b></p></div></div></div>''',
      tag='Производительность', title='Самый тяжёлый расчёт — не более 60 миллисекунд',
      foot='Максимальное время расчёта предложения по сценарию · npm run report',
      notes='Лимит в задании — 10 секунд на расчёт. Наш худший случай — не более 60 миллисекунд, запас более чем в 150 раз.')

divider('04', 'Демонстрация', 'Живой симулятор перрона SVO: сценарии в один клик и свой полигон', ['8 сценариев', 'Редактор перрона', 'Аналитический центр'])

# =============================================================== 26. ИНТЕРФЕЙС
slide(f'''<div class="body"><div class="shot" style="width:1180px;flex:none"><img src="img/screen_map.png"></div>
<div class="col f1" style="justify-content:center;gap:28px">
<div style="display:flex;gap:16px">{icon("map",40)}<p class="t"><b>Карта SVO</b> — стоянки, базы, люди и маршруты в реальном времени</p></div>
<div style="display:flex;gap:16px">{icon("list",40)}<p class="t"><b>Вызовы</b> — статус бригады и запас до регламентных 15 минут</p></div>
<div style="display:flex;gap:16px">{icon("eye",40)}<p class="t"><b>«Почему они» и «почему не они»</b> — кандидаты, отказы по допуску на тип ВС и сроку отметки</p></div>
<div style="display:flex;gap:16px">{icon("clock",40)}<p class="t"><b>Готовность перрона</b> — какие стоянки сейчас не успевают в 15 минут и кого переставить</p></div>
</div></div>''', tag='Демонстрация работы', title='Экран диспетчера: сценарий «Перехват AOG»', kind='dark',
      notes='Экран диспетчера: карта с людьми и маршрутами, справа очередь заявок с запасом до нарушения регламента, и у каждого решения объяснение — почему выбран именно этот сотрудник.')

# =============================================================== 27. ФОРМА ВЫЗОВА
slide(f'''<div class="body"><div class="shot" style="width:1180px;flex:none"><img src="img/screen_form.png"></div>
<div class="col f1" style="justify-content:center;gap:24px">
<div style="display:flex;gap:18px;align-items:flex-start"><div class="num">1</div><p class="t">Стоянка — из списка или кликом по карте</p></div>
<div style="display:flex;gap:18px;align-items:flex-start"><div class="num">2</div><p class="t">Неисправность по главе ATA</p></div>
<div style="display:flex;gap:18px;align-items:flex-start"><div class="num">3</div><p class="t">Предложение ядра появляется сразу: сотрудник, ETA, транспорт</p></div>
<div style="display:flex;gap:18px;align-items:flex-start"><div class="num">4</div><p class="t">«Отправить бригаду» — маршрут на карте, уведомление сотруднику</p></div>
</div></div>''', tag='Форма вызова', title='Вызов за два клика', kind='dark',
      notes='Форма вызова. Выбрал стоянку и неисправность — внизу уже видно, кого предлагает ядро и через сколько он будет на месте.')

# =============================================================== 28. СЦЕНАРИИ
sc = [('play', 'Базовый вызов', 'ATA 72, бригада 2×B1 + A'), ('list', 'Серия вызовов', '4 вызова подряд'), ('siren', 'AOG-перехват', 'приоритет за дефицитного'),
      ('users', 'Кадровый дефицит', 'очередь и причины ожидания'), ('pin', 'Удалённые стоянки', 'выбор спецтранспорта'), ('snow', 'Снегопад', 'скорости снижены, ETA растут'),
      ('zap', 'Поток вызовов', 'поток на все стоянки'), ('wrench', 'Деталь со склада', 'шаттл ЗИП параллельно с бригадой')]
g = ''.join(f'<div class="card" style="gap:10px">{icon_tile(ic, 64, True)}<h3 style="font-size:28px">{t}</h3><p class="t" style="font-size:22px">{d}</p></div>' for ic, t, d in sc)
slide(f'<div style="flex:1;display:grid;grid-template-columns:repeat(4,1fr);gap:22px">{g}</div><p class="t">Жюри может добавлять вызовы, двигать сотрудников, менять квалификацию, транспорт и численность смены — и сразу проверить результат на вкладке «Контрольные тесты».</p>',
      tag='Сценарии', title='Восемь сценариев — в один клик', kind='dark',
      notes='Восемь сценариев показа. Каждый запускается одним кликом из чистой смены и подсказывает, на что смотреть.')

# =============================================================== 29. ПОЛИГОН
def custom_poly():
    els = [('RUNWAY', 'ВПП 06L/24R', 50, 12, 76, 4), ('TERMINAL', 'Терминал А', 50, 26, 28, 8), ('DUTY_STATION', 'ПТО-1', 28, 64, 8, 6),
           ('PARKING', 'Автопарк', 50, 68, 12, 6), ('HANGAR', 'Ангар ТОиР', 72, 64, 14, 7)] + [('STAND', s, x, 38, 7, 5) for s, x in [('101', 18), ('102', 28), ('103', 40), ('104', 60), ('105', 72), ('106', 82)]]
    pos = {e[1]: (e[2], e[3]) for e in els}
    links = [('101', '102'), ('102', '103'), ('103', '104'), ('104', '105'), ('105', '106'), ('102', 'ПТО-1'), ('103', 'Автопарк'), ('104', 'Автопарк'), ('105', 'Ангар ТОиР'), ('ПТО-1', 'Автопарк'), ('Автопарк', 'Ангар ТОиР')]
    col = {'RUNWAY': '#475569', 'TERMINAL': '#334155', 'DUTY_STATION': '#F59E0B', 'PARKING': '#14A37F', 'HANGAR': '#8B5CF6', 'STAND': A1}
    o = ['<svg width="1000" height="560" viewBox="0 0 1000 800" style="font-family:Golos Text">']
    for a, b in links:
        (x1, y1), (x2, y2) = pos[a], pos[b]
        o.append(f'<line x1="{x1*10}" y1="{y1*10}" x2="{x2*10}" y2="{y2*10}" stroke="#64748B" stroke-width="8" stroke-linecap="round"/>')
    for k, l, x, y, w, h in els:
        o.append(f'<rect x="{(x-w/2)*10}" y="{(y-h/2)*10}" width="{w*10}" height="{h*10}" rx="14" fill="{col[k]}" opacity="{0.9 if k != "TERMINAL" else 0.6}"/>')
        o.append(f'<text x="{x*10}" y="{y*10+9}" font-size="{26 if k == "STAND" else 24}" font-weight="700" fill="#fff" text-anchor="middle">{l}</text>')
    o.append('</svg>')
    return ''.join(o)
slide(f'''<div class="body"><div class="card" style="flex:none;padding:24px;background:#0F172A;border-color:#334155">{custom_poly()}</div>
<div class="col f1" style="justify-content:center">
<ul class="ticks"><li>Стоянки, базы, автопарки, ангары, терминалы и ВПП — перетаскиванием</li><li>Дороги рисуются явными связями</li><li>Маршрутизация Дейкстрой по нарисованному графу</li><li>Нет пути — назначение блокируется, пустой маршрут не считается прибытием</li></ul>
</div></div>''', tag='Режим CUSTOM', title='Свой перрон за пять минут — любой аэропорт',
      foot='Демо-полигон по умолчанию · src/constants/index.ts → DEFAULT_CUSTOM_ELEMENTS',
      notes='Режим полигона: можно нарисовать любой аэродром, и вся логика назначения сразу работает на нём. Это задел на тиражирование на другие базы.')

divider('05', 'Проверка', 'Каждое требование задания закреплено автотестом на реальном ядре', ['14 контрольных сценариев', 'seed 20260930', '6 стратегий', 'npm run report'])

# =============================================================== 30. 10/10
tests = [('Одиночные вызовы', '17 стоянок × B1/B2/A — 51/51', 46.5), ('Иная расстановка', 'случайные позиции + усталость', 1.9), ('Серия вызовов', '6 вызовов, никто не назначен дважды', 2.4),
         ('Бригада ATA 72', 'полный состав, ETA по последнему', 2.7), ('Кадровый дефицит', 'B1 не идёт на авионику', 0.8), ('AOG-перехват', 'дефицитный B1 — на AOG', 0.7),
         ('Снегопад', 'ETA растут, все ≤ 15', 2.0), ('Нет кандидата ≤ 15', 'предложен быстрейший + флаг', 0.4), ('Спецтранспорт', '10,4 → 4,5 мин, пул 2 → 1', 1.7), ('Очередь 200', 'расчёт ≤ 60 мс', 47.9),
         ('Нет допуска на тип', 'ближайший отсеян, назначен допущенный', 2.0), ('Отметка истекла', 'просроченный не назначается', 1.2), ('Один допущенный', 'второй вызов ждёт, а не уходит недопущенному', 1.8),
         ('Допуски в смене', '51/51 допустимы; «бумажно» — 14 недопустимы', 2.6)]
g = ''.join(f'''<div class="card" style="gap:8px;padding:24px"><div style="display:flex;justify-content:space-between;align-items:center"><p class="mono" style="font-size:24px;font-weight:800;color:{A1}">#{k+1}</p><span class="pill ok">✓ пройден</span></div>
<h3 style="font-size:24px">{t}</h3><p class="t" style="font-size:19px">{d}</p></div>''' for k, (t, d, m) in enumerate(tests))
slide(f'<div style="flex:1;display:grid;grid-template-columns:repeat(5,1fr);gap:16px">{g}</div>', tag='Контрольные тесты', title='14 сценариев на реальном ядре — все пройдены',
      foot='docs/contest/Результаты_контрольных_тестов.md · то же доступно в приложении: «Тесты» → «Контрольные тесты»',
      notes='Четырнадцать контрольных сценариев, все на реальном ядре и на графе SVO, включая четыре про допуски. Все пройдены. Жюри может запустить их сами кнопкой в приложении.')

# =============================================================== 31. СЕРИЯ ВЫЗОВОВ
series = [('B12', 'B1', 'ROUTINE', 'Соколов И. К.', 0.9, 2.1, 'авто'), ('B14', 'B1', 'URGENT', 'Иванов А. В.', 1.2, 2.6, 'авто'),
          ('C21', 'B2', 'ROUTINE', 'Никитин А. Е.', 3.3, 3.3, 'пешком'), ('C25', 'B2', 'URGENT', 'Захаров Е. Л.', 7.9, 7.9, 'пешком'),
          ('D14', 'A', 'ROUTINE', 'Фролов Г. В.', 0.2, 0.2, 'пешком'), ('D18', 'B1', 'AOG', 'Кузнецов В. П.', 1.3, 1.3, 'авто')]
pc_ = {'AOG': AOGC, 'URGENT': URGC, 'ROUTINE': ROUC}
rows_ = ''
for st_, cat, pr_, who, eta, naive, tr in series:
    bw_ = 360
    bar = (f'<div style="position:relative;width:{bw_}px;height:40px">'
           f'<div style="position:absolute;left:0;top:0;height:18px;width:{bw_*naive/8:.0f}px;background:#CBD5E1;border-radius:6px"></div>'
           f'<div style="position:absolute;left:0;top:22px;height:18px;width:{bw_*eta/8:.0f}px;background:{GRAD};border-radius:6px"></div></div>')
    rows_ += (f'<tr><td class="mono" style="font-weight:800">{st_}</td><td>{q(cat)}</td><td><span class="pill" style="background:{pc_[pr_]};color:#fff">{pr_}</span></td>'
              f'<td>{who}</td><td>{tr}</td><td>{bar}</td><td class="r"><b>{fmt(eta,1)}</b> <span class="s">/ {fmt(naive,1)}</span></td></tr>')
slide(f'''<table class="plain"><tr><th>Стоянка</th><th>Допуск</th><th>Приоритет</th><th>Назначен</th><th>Транспорт</th><th>ETA: интуитивно / LineOps</th><th class="r">мин</th></tr>{rows_}</table>
<div class="chips"><p class="chip">6 из 6 обслужены</p><p class="chip">6 уникальных сотрудников</p><p class="chip">аудит: быстрейший доступный 6/6</p></div>''',
      tag='Сценарий 3', title='Шесть вызовов подряд: каждый — быстрейшему доступному',
      notes='Пример детальной проверки: шесть вызовов подряд. Серые полоски — интуитивный выбор, синие — LineOps. На B12 и B14 выигрыш больше минуты: система посадила инженера в машину.')

# =============================================================== 32. БРИГАДА ATA 72
def gantt():
    W, sc_ = 1100, 1100 / 8.5
    mem = [('Кузнецов В. П.', 'B1', 1.3, 'авто'), ('Попов Е. В.', 'B1', 1.3, 'авто'), ('Кузьмин Ф. А.', 'A', 3.3, 'пешком')]
    o = [f'<svg width="{W+300}" height="380" style="font-family:Golos Text">']
    for k, (n, c, eta, tr) in enumerate(mem):
        y = k * 90
        colr = {'B1': B1C, 'A': AC}[c]
        o.append(f'<text x="0" y="{y+38}" font-size="26" font-weight="700" fill="{INK}">{n}</text>')
        o.append(f'<rect x="260" y="{y+8}" width="{eta*sc_}" height="46" rx="12" fill="{colr}"/>')
        o.append(f'<text x="{260+eta*sc_+14}" y="{y+40}" font-size="24" font-weight="700" fill="{INK}">{c} · {fmt(eta,1)} мин · {tr}</text>')
    x33 = 260 + 3.3 * sc_
    x79 = 260 + 7.9 * sc_
    o.append(f'<line x1="{x33}" y1="0" x2="{x33}" y2="300" stroke="{A1}" stroke-width="4"/>')
    o.append(f'<text x="{x33}" y="335" font-size="26" font-weight="800" fill="{A1}" text-anchor="middle">бригада в сборе: 3,3</text>')
    o.append(f'<line x1="{x79}" y1="0" x2="{x79}" y2="300" stroke="#94A3B8" stroke-width="4" stroke-dasharray="10 8"/>')
    o.append(f'<text x="{x79}" y="335" font-size="26" font-weight="700" fill="#94A3B8" text-anchor="middle">интуитивно: 7,9</text>')
    o.append('</svg>')
    return ''.join(o)
slide(f'''<div style="flex:1;display:flex;align-items:center">{gantt()}</div>
<p class="t">Двигатель на D24, AOG. Заявка отправляется только полным составом, ETA бригады — по последнему прибывающему. <b>Минус 4,6 мин</b> к интуитивному выбору.</p>''',
      tag='Сценарий 4', title='Бригада 2×B1 + A собрана за 3,3 минуты',
      notes='Регламентная бригада для двигателя — два B1 и один A. Два механика едут на машине и на месте через 1,3 минуты, линейный техник подходит пешком через 3,3. Интуитивный выбор дал бы 7,9.')

# =============================================================== 33. ДЕФИЦИТ + AOG + >15
slide(f'''<div class="row" style="flex:1">
<div class="card f1"><p class="tag" style="align-self:flex-start">Сценарий 5</p><h3>Кадровый дефицит</h3>
<p class="t">Смена: 3 B1, 1 B2, 0 A. Три вызова по авионике.</p>
<div style="display:flex;gap:10px;margin:8px 0">{q("B2")}<span class="pill ok">назначен</span></div>
<div style="display:flex;gap:10px">{q("B2")}<span class="pill warn">⏳ нет свободного Cat B2</span></div>
<div style="display:flex;gap:10px">{q("B2")}<span class="pill warn">⏳ нет свободного Cat B2</span></div>
<p class="t" style="margin-top:auto"><b>B1 на авионику не отправлен</b> — подмена запрещена</p></div>
<div class="card f1"><p class="tag" style="align-self:flex-start">Сценарий 6</p><h3>AOG получает дефицитного</h3>
<p class="t">В смене один B1. Плановый вызов рядом, AOG — далеко.</p>
<div style="display:flex;flex-direction:column;gap:10px;margin:8px 0"><div style="display:flex;gap:10px;align-items:center"><span class="pill" style="background:{AOGC};color:#fff">AOG</span><span class="pill ok">DISPATCHED</span></div>
<div style="display:flex;gap:10px;align-items:center"><span class="pill" style="background:{ROUC};color:#fff">ROUTINE</span><span class="pill warn">QUEUED</span></div></div>
<p class="t" style="margin-top:auto">Приоритет важнее расстояния: <b>специалист едет на AOG</b></p></div>
<div class="card f1"><p class="tag" style="align-self:flex-start">Сценарий 8</p><h3>Никто не успевает</h3>
<p class="t">Единственный B2 — пешком в дальнем ангаре, вызов на St-102, машин нет.</p>
<p class="big" style="font-size:110px;background:none;color:{AOGC};-webkit-text-fill-color:{AOGC}">37,1</p><p class="t">мин &gt; 15 → предупреждение и подтверждение диспетчера</p></div>
</div>''', tag='Граничные случаи', title='Когда людей не хватает — система объясняет почему',
      notes='Граничные случаи. Дефицит — заявки ждут с понятной причиной. AOG — дефицитный специалист уходит на критичный вызов. Если никто не успевает, система не молчит: предлагает лучшего и требует подтверждения.')

# =============================================================== 34. ИНТУИТИВНО VS LINEOPS
slide(f'''<div class="body" style="align-items:center">
<div class="col" style="align-items:center;width:520px">{donut([(15, A1), (61, "#CBD5E1"), (0, AOGC)], 440, 76, "76", "назначений")}
<div style="display:flex;gap:24px">{legend_item(A1,"быстрее · 15")}{legend_item("#CBD5E1","так же · 61")}{legend_item(AOGC,"медленнее · 0")}</div></div>
<div class="col f1" style="gap:24px">
<div class="row"><div class="card f1"><p class="t">Интуитивно</p><p class="big" style="font-size:110px;background:none;color:#94A3B8;-webkit-text-fill-color:#94A3B8">3,75</p><p class="t">мин, средний ETA</p></div>
<div class="card f1" style="border:3px solid {A1}"><p class="t">LineOps</p><p class="big" style="font-size:110px">3,42</p><p class="t">мин, средний ETA</p></div></div>
<div class="row"><div class="card f1"><p class="big" style="font-size:72px">100%</p><p class="t">назначений — быстрейший доступный (аудит)</p></div><div class="card f1"><p class="big" style="font-size:72px">−9%</p><p class="t">к среднему времени в пути</p></div>
<div class="card f1" style="border:3px solid {AOGC}"><p class="big" style="font-size:72px;background:none;color:{AOGC};-webkit-text-fill-color:{AOGC}">14 из 51</p><p class="t">«бумажных» выборов недопустимы по допуску · у LineOps 0</p></div></div>
</div></div>''', tag='Против интуиции', title='LineOps ни разу не оказался медленнее',
      foot='«Интуитивно» — ближайший свободный по прямой на схеме, едет по дорогам · сценарии 1–3, 5, 6',
      notes='Сравнение с интуитивным выбором на 76 назначениях. В 61 случае ближайший по прямой — это и есть лучший, и мы честно это показываем. В 15 случаях LineOps быстрее, медленнее — ни разу. Среднее время в пути минус 9 процентов.')

# =============================================================== 35-36. СТРАТЕГИИ
full = [('LineOps · венгерский', 3.23, 8.3, '100%', 380), ('Жадный по графу', 3.23, 7.6, '100%', 380), ('Ближайший по прямой', 3.93, 8.3, '100%', 432),
        ('Закрепление за зоной', 3.55, 7.6, '100%', 403), ('Ручной по рации', 5.23, 9.6, '100%', 380), ('FIFO по списку', 5.39, 9.9, '100%', 994)]
cut = [('LineOps · венгерский', 10.07, 24.7, '72,7%', 1165), ('Жадный по графу', 10.07, 24.7, '72,7%', 1165), ('Ближайший по прямой', 10.15, 24.7, '72,7%', 982),
       ('Закрепление за зоной', 10.07, 24.7, '72,7%', 1165), ('Ручной по рации', 12.07, 26.7, '72,7%', 1165), ('FIFO по списку', 11.17, 34, '72,7%', 1559)]
def strat(data, vmax, title, sub, note):
    b = hbars([(n, e, A1 if k == 0 else GRAY, k == 0) for k, (n, e, *_r) in enumerate(data)], vmax, width=1000, label_w=330, bar_h=58, gap=28, unit=' мин')
    t = ''.join(f'<tr class="{"hl" if k == 0 else ""}"><td class="r">{fmt(p95,1)}</td><td class="r">{sla}</td><td class="r">{dist} м</td></tr>' for k, (_n, _e, p95, sla, dist) in enumerate(data))
    slide(f'''<div class="body"><div class="col f2"><p class="s" style="font-size:22px;letter-spacing:1px">СРЕДНИЙ ETA</p>{b}</div>
<div class="col f1"><table class="plain"><tr><th class="r">P95</th><th class="r">≤ 15 мин</th><th class="r">Путь</th></tr>{t}</table></div></div>
<p class="t">{note}</p>''', tag='Бенчмарк · ' + sub, title=title,
          foot='algorithmBenchmark.ts · одна очередь из 12 заявок и одинаковое правило квалификации для всех стратегий',
          notes='Шесть стратегий на одном снимке очереди. ' + note.replace('<b>', '').replace('</b>', ''))
strat(full, 7.5, 'Полная смена: LineOps быстрее FIFO в 1,7 раза', 'полная смена', 'Смена 22 B1 / 12 B2 / 6 A, 20 машин — заявки почти не конкурируют. <b>Главный выигрыш даёт граф дорог</b>: жадный по графу равен LineOps (3,23 мин), «по прямой» — 3,93, ручной по рации — 5,23, FIFO — 5,39.')
strat(cut, 12.5, 'Урезанная смена: честно — жадный по графу не хуже', 'дефицит', 'Смена 8 B1 / 5 B2 / 3 A, 6 машин — одни специалисты нужны нескольким заявкам. LineOps и жадный по графу дают одинаковые <b>10,07 мин</b>, ближайший по прямой — 10,15, FIFO — 11,17, ручной по рации — 12,07. На одной случайной очереди глобальная оптимизация не обгоняет жадный по графу — говорим прямо.')

# =============================================================== 37. ЧЕСТНЫЙ ВЫВОД
slide(f'''<div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:48px">
<p style="font-size:200px;line-height:.6;color:#5FD4F0;font-weight:900">“</p>
<p style="font-size:64px;font-weight:800;line-height:1.2;color:#fff;max-width:1600px">Главный выигрыш даёт расчёт по&nbsp;реальному графу перрона. Глобальная оптимизация помогает, когда заявки конкурируют за&nbsp;людей.</p>
<p style="font-size:36px;color:#CBD5E1">Мы показываем честные цифры, а&nbsp;не кратные обещания.</p></div>''', kind='dark', tag='Вывод из тестов',
      notes='Главный вывод тестирования. Мы сознательно не выдаём скромный выигрыш оптимизации за кратное улучшение.')

divider('06', 'Экономика', 'Сколько стоит минута у гейта и когда LineOps окупится', ['EUROCONTROL €45/мин', 'CAPEX 8,5 млн ₽', 'окупаемость ≈ 13 мес.'])

# =============================================================== 38. ИСХОДНЫЕ ДАННЫЕ
src_rows = [('Рейсов Аэрофлота в год', '117 500', 'ok', 'Коммерсантъ, 2024'), ('Вылетов из SVO в сутки', '≈ 160', 'warn', 'оценка'),
            ('Доля рейсов с вызовом ОТО', '5,5% → 8,8/сут', 'bad', 'допущение'), ('Стоимость минуты у гейта', '€45 (база) · €166', 'ok', 'EUROCONTROL'),
            ('Курс', '95 ₽/€', 'bad', 'допущение'), ('Ручной поиск по рации', '2,0 мин (0–3)', 'bad', 'допущение · хронометраж'),
            ('Доля на критическом пути', '30% (30–50%)', 'bad', 'допущение'), ('Выигрыш в пути', '0,33 мин', 'ok', 'измерено')]
t = ''.join(f'<tr><td>{a}</td><td class="r mono" style="font-weight:700;color:{INK}">{b}</td><td class="r"><span class="pill {c}">{d}</span></td></tr>' for a, b, c, d in src_rows)
slide(f'''<div class="body"><div class="f2"><table class="plain">{t}</table></div>
<div class="col f1" style="justify-content:center">{legend_item(OK_BG.replace("C6F0D8","22C55E"),"Источник или замер")}{legend_item("#F59E0B","Оценка")}{legend_item("#E5484D","Допущение — подтвердить с Аэрофлотом")}
<div class="card"><p class="t">Все параметры вынесены в калькулятор на вкладке <b>«Экономика и ROI»</b> — их можно поменять на защите</p></div></div></div>''',
      tag='Исходные данные', title='Разделяем измеренное, источники и допущения',
      notes='Мы явно разделяем: что измерено, что взято из источников и что является допущением. Допущения подсвечены красным, их нужно подтвердить на данных авиакомпании.')

# =============================================================== 39. ФОРМУЛА
def term(v, l, c=INK):
    return f'<div style="display:flex;flex-direction:column;align-items:center;gap:6px"><p style="font-size:64px;font-weight:900;color:{c}">{v}</p><p class="s" style="font-size:21px;text-align:center;max-width:220px">{l}</p></div>'
op = lambda s: f'<p style="font-size:56px;font-weight:300;color:{SOFT};padding-bottom:40px">{s}</p>'
slide(f'''<div class="col" style="flex:1;justify-content:center;gap:56px">
<div class="card" style="flex-direction:row;align-items:center;justify-content:space-around;padding:44px">{term("8,8","вызовов в сутки")}{op("×")}{term("2,33","мин выигрыша на вызов",A1)}{op("×")}{term("30%","на критическом пути")}{op("=")}{term("6,2","мин задержки в сутки",A1)}</div>
<div class="card" style="flex-direction:row;align-items:center;justify-content:space-around;padding:44px">{term("6,2","мин в сутки")}{op("×")}{term("4 275 ₽","минута у гейта (€45)")}{op("×")}{term("365","дней")}{op("=")}{term("9,6 млн ₽","в год, хаб SVO",A1)}</div>
<p class="mono t" style="font-size:24px">Окупаемость = CAPEX / ((годовой эффект − OPEX) / 12) = 8,5 / ((9,6 − 1,8) / 12) ≈ 13,1 мес.</p></div>''',
      tag='Формула эффекта', title='Базовый сценарий в две строки',
      notes='Формула прозрачна: вызовы в сутки на выигрыш на вызов и на долю на критическом пути — получаем минуты задержки, умножаем на стоимость минуты. Базовый сценарий — 9,6 миллиона рублей в год.')

# =============================================================== 40. ТРИ СЦЕНАРИЯ
scn = [('Консервативный', 'только путь (измерено) · 30% · €45', 1.4, 'не окупается (ниже OPEX)', '#94A3B8'),
       ('Базовый', 'путь + 2 мин рации · 30% · €45', 9.6, '≈ 13 мес.', A1),
       ('Оптимистичный', 'путь + 3 мин · 50% · €166', 84.3, '≈ 1 мес.', A2)]
cards_ = ''
for n, d, v, pb, c in scn:
    h = 30 + 330 * v / 84.3
    cards_ += (f'<div class="col f1" style="justify-content:flex-end;align-items:center;gap:14px">'
               f'<p style="font-size:54px;font-weight:900;color:{INK}">{fmt(v,1)} <span style="font-size:30px">млн ₽</span></p>'
               f'<div style="width:100%;height:{h:.0f}px;background:{c};border-radius:24px 24px 8px 8px"></div>'
               f'<h3>{n}</h3><p class="t" style="font-size:22px;text-align:center">{d}</p><span class="pill {"ok" if "мес" in pb else "bad"}" style="font-size:26px">{pb}</span></div>')
slide(f'<div class="row" style="flex:1;gap:48px;align-items:stretch">{cards_}</div>', tag='Сценарии', title='Эффект в год для хаба SVO',
      foot='OPEX 1,8 млн ₽/год · консервативный эффект 1,4 млн — ниже OPEX, поэтому первый шаг пилота: хронометраж реального поиска',
      notes='Три сценария. Консервативный — только измеренный выигрыш в пути — внедрение не окупает. Экономический смысл LineOps — в отказе от ручного поиска. Базовый — 13 месяцев окупаемости, оптимистичный — месяц.')

# =============================================================== 41. ОКУПАЕМОСТЬ
def payback():
    W, H, L, B = 1180, 560, 90, 60
    xm, ymin, ymax = 36, -10, 25
    sx = lambda m: L + (W - L - 40) * m / xm
    sy = lambda v: (H - B) - (H - B - 20) * (v - ymin) / (ymax - ymin)
    o = [f'<svg width="{W}" height="{H}" style="font-family:Golos Text">']
    for v in range(-10, 26, 5):
        o.append(f'<line x1="{L}" y1="{sy(v)}" x2="{W-40}" y2="{sy(v)}" stroke="{SOFT}" stroke-opacity="{.5 if v == 0 else .15}" stroke-width="{3 if v == 0 else 2}"/>')
        o.append(f'<text x="{L-14}" y="{sy(v)+7}" font-size="20" fill="{SOFT}" text-anchor="end">{v}</text>')
    for m in range(0, 37, 6):
        o.append(f'<text x="{sx(m)}" y="{H-B+34}" font-size="20" fill="{SOFT}" text-anchor="middle">{m}</text>')
    o.append(f'<text x="{W-40}" y="{H-4}" font-size="20" fill="{SOFT}" text-anchor="end">месяцев после запуска</text>')
    o.append(f'<text x="{W-40}" y="{sy(ymax)-8}" font-size="20" fill="{SOFT}" text-anchor="end">млн ₽, накопленный результат</text>')
    for net, c, lab, dash in [((1.4 - 1.8) / 12, '#94A3B8', 'Консервативный', True), ((9.6 - 1.8) / 12, A1, 'Базовый', False), ((84.3 - 1.8) / 12, A2, 'Оптимистичный', False)]:
        mend = min(xm, (ymax + 8.5) / net) if net > 0 else xm
        o.append(f'<line x1="{sx(0)}" y1="{sy(-8.5)}" x2="{sx(mend)}" y2="{sy(-8.5+net*mend)}" stroke="{c}" stroke-width="7" stroke-linecap="round"{" stroke-dasharray=\"16 12\"" if dash else ""}/>')
        be = 8.5 / net
        if 0 < be <= xm:
            o.append(f'<circle cx="{sx(be)}" cy="{sy(0)}" r="12" fill="#fff" stroke="{c}" stroke-width="6"/>')
        if net > 0 and mend < xm:
            o.append(f'<text x="{sx(mend)+16}" y="{sy(ymax)+24}" font-size="24" font-weight="800" fill="{c}">{lab} · ≈1 мес.</text>')
        else:
            o.append(f'<text x="{sx(xm)-10}" y="{sy(-8.5+net*xm)-18}" font-size="24" font-weight="800" fill="{c}" text-anchor="end">{lab}</text>')
    o.append(f'<text x="{sx(8.5/((9.6-1.8)/12))+18}" y="{sy(0)+40}" font-size="24" font-weight="800" fill="{A1}">≈13,1 мес.</text>')
    o.append('</svg>')
    return ''.join(o)
slide(f'''<div class="body"><div class="card" style="flex:none;padding:28px">{payback()}</div>
<div class="col f1" style="justify-content:center"><div class="card"><p class="t">Старт</p><p class="big" style="font-size:72px">−8,5</p><p class="t">млн ₽ CAPEX</p></div>
<div class="card"><p class="t">Через 3 года (база)</p><p class="big" style="font-size:72px">+14,9</p><p class="t">млн ₽ накопленно</p></div></div></div>''',
      tag='Окупаемость', title='Базовый сценарий выходит в плюс на 13-м месяце',
      notes='Кривая накопленного результата. Стартуем с минус 8,5 миллиона, базовый сценарий выходит в ноль примерно через 13,1 месяца, за три года — плюс 14,9 миллиона.')

# =============================================================== 42. CAPEX/OPEX
capex = [(3.5, A1, 'Промышленная версия: сервер, авторизация, журнал'), (2.0, '#8B5CF6', 'Интеграция с ТОиР, заявками, табелем'),
         (2.0, '#14A37F', 'Геолокация: 80 устройств × 25 000 ₽'), (1.0, '#F59E0B', 'Пилот и обучение диспетчеров')]
opex = [(0.4, A1, 'Серверная инфраструктура'), (1.0, '#8B5CF6', 'Сопровождение и развитие'), (0.4, '#14A37F', 'Связь и обслуживание трекеров')]
def leg(items):
    return ''.join(f'<div style="display:flex;align-items:center;gap:14px"><span style="width:22px;height:22px;border-radius:6px;background:{c};flex:none"></span><p style="font-size:24px;flex:1">{l}</p><p class="mono" style="font-size:24px;font-weight:700;color:{INK}">{fmt(v,1)}</p></div>' for v, c, l in items)
slide(f'''<div class="row" style="flex:1">
<div class="card f1" style="flex-direction:row;align-items:center;gap:36px">{donut([(v, c) for v, c, _ in capex], 320, 56, "8,5", "млн ₽ CAPEX")}<div class="col f1" style="gap:14px">{leg(capex)}</div></div>
<div class="card f1" style="flex-direction:row;align-items:center;gap:36px">{donut([(v, c) for v, c, _ in opex], 320, 56, "1,8", "млн ₽/год OPEX")}<div class="col f1" style="gap:14px">{leg(opex)}</div></div>
</div><div class="card acc" style="flex-direction:row;align-items:center;gap:24px;padding:26px 36px">{icon("globe",48,"#fff")}<p style="font-size:28px;font-weight:600">При тиражировании на другие базы Аэрофлота CAPEX на промышленную версию и интеграцию не повторяется — эффект растёт пропорционально сети</p></div>''',
      tag='Затраты', title='Внедрение — 8,5 млн ₽, прототип — 0 ₽', foot='Оценка команды · прототип: браузер и один контейнер Docker, без лицензий',
      notes='Затраты: 8,5 миллиона капитальных — в основном промышленная версия, интеграция и трекеры. 1,8 миллиона в год на эксплуатацию.')

# =============================================================== 43. КАЧЕСТВЕННЫЕ ВЫГОДЫ
qb = [('eye', 'Прозрачность', 'У каждого назначения проверяемое обоснование — меньше споров в смене'),
      ('clock', 'Регламент измерим', 'Превышение 15 мин видно заранее и требует подтверждения'),
      ('trend', 'Пунктуальность', 'Меньше задержек по вине ОТО — вклад в OTP и рейтинги'),
      ('chart', 'Прогноз дефицита', 'Начальник смены видит нехватку B1/B2/A до назначения')]
g = ''.join(card(t, d, ic) for ic, t, d in qb)
slide(f'<div style="flex:1;display:grid;grid-template-columns:repeat(2,1fr);gap:24px">{g}</div>', tag='Не только деньги', title='Операционные и имиджевые выгоды',
      notes='Помимо денег — прозрачность решений, измеримый регламент, вклад в пунктуальность и прогноз дефицита квалификаций.')

# =============================================================== 44. ПРОГНОЗ ДЕФИЦИТА
def supply_demand():
    data = [('B1', 0, 3, B1C), ('B2', 3, 1, B2C), ('A', 0, 4, AC)]
    W, H = 900, 440
    o = [f'<svg width="{W}" height="{H}" style="font-family:Golos Text">']
    sc_ = 70
    for k, (c, dem, sup, col) in enumerate(data):
        x = 60 + k * 290
        base = H - 70
        o.append(f'<rect x="{x}" y="{base-dem*sc_}" width="90" height="{max(dem*sc_,4)}" rx="12" fill="{col}"/>')
        o.append(f'<rect x="{x+100}" y="{base-sup*sc_}" width="90" height="{max(sup*sc_,4)}" rx="12" fill="{col}" opacity=".35"/>')
        o.append(f'<text x="{x+45}" y="{base-dem*sc_-14}" font-size="30" font-weight="900" fill="{INK}" text-anchor="middle">{dem}</text>')
        o.append(f'<text x="{x+145}" y="{base-sup*sc_-14}" font-size="30" font-weight="900" fill="{INK}" text-anchor="middle">{sup}</text>')
        o.append(f'<text x="{x+95}" y="{base+44}" font-size="32" font-weight="800" fill="{col}" text-anchor="middle">{c}</text>')
        if dem > sup:
            o.append(f'<text x="{x+95}" y="40" font-size="26" font-weight="800" fill="{AOGC}" text-anchor="middle">дефицит {dem-sup} · HIGH</text>')
    o.append('</svg>')
    return ''.join(o)
slide(f'''<div class="body"><div class="card" style="flex:none;padding:28px 36px">{supply_demand()}<div style="display:flex;gap:28px">{legend_item(INK,"спрос в очереди")}{legend_item("#CBD5E1","свободно")}</div></div>
<div class="col f1" style="justify-content:center"><p class="t" style="font-size:30px">Данные сценария 5: смена 3 B1 / 1 B2 / 0 A, три вызова по авионике.</p>
<p class="t">Свободные B1/B2 учитываются в резерве Cat A. Риск <b>HIGH</b> — когда дефицит ≥ 50% спроса.</p>
<div class="card acc"><p style="font-size:28px;font-weight:600">Начальник смены видит нехватку B2 до того, как заявки начнут ждать — и может запросить усиление</p></div></div></div>''',
      tag='Предиктивная нагрузка', title='Дефицит квалификации — до назначения, а не после', foot='src/services/predictiveLoad.ts',
      notes='Модуль прогноза сравнивает спрос в очереди и свободных людей по каждой квалификации и заранее подсвечивает риск.')

divider('07', 'Команда и путь', 'Кто делал, как использовали ИИ и что дальше', ['3 человека', 'ИИ под контролем тестов', 'пилот в SVO'])

# =============================================================== 45. КОМАНДА
team = [('ФД', 'Фастовец Дмитрий', 'Главный разработчик', 'Архитектура, код, интеграция модулей, тесты и финальная проверка'),
        ('ГМ', 'Глушенков Матвей', 'Данные и алгоритмика', 'Критерии назначения, сценарии нагрузки, сравнительное тестирование и оптимизация'),
        ('КМ', 'Козлова Мария', 'Исследование и цели', 'Предметная область, требования из положения, анализ существующих решений')]
g = ''.join(f'''<div class="card f1" style="align-items:flex-start;gap:18px;padding:40px"><div style="width:120px;height:120px;border-radius:32px;background:{GRAD};color:#fff;font-size:48px;font-weight:900;display:flex;align-items:center;justify-content:center">{a}</div>
<h3 style="font-size:36px">{n}</h3><p class="pill ok" style="background:rgba(59,108,246,.12);color:{A1}">{r}</p><p class="t">{d}</p></div>''' for a, n, r, d in team)
slide(f'<div class="row" style="flex:1">{g}</div>', tag='Команда', title='Три роли — одна система', foot='МБОУ «Лицей №27 им. Героя Советского Союза И. Е. Кустова», г. Брянск',
      notes='Наша команда: Дмитрий — разработка, Матвей — алгоритмы и данные, Мария — предметная область и требования.')

# =============================================================== 46. ИИ
slide(f'''<div class="row" style="flex:1">
<div class="card f1">{icon_tile("bot")}<h3>Сгенерировано ИИ</h3><ul class="ticks"><li>Код интерфейса, карта, редактор полигона</li><li>Модуль уведомлений и тесты к нему</li><li>Черновики тестов и документов</li></ul></div>
<div class="card f1">{icon_tile("test")}<h3>Доработано командой</h3><ul class="ticks"><li>Целевая функция и аудит</li><li>Бенчмарк: единые правила стратегий</li><li>Экономика: данные EUROCONTROL</li></ul></div>
<div class="card f1">{icon_tile("users")}<h3>Сделано командой</h3><ul class="ticks"><li>Требования из положения</li><li>Модель ОТО: B1/B2/A, ATA, 15 мин, граф SVO</li><li>Приёмка каждого изменения</li></ul></div>
<div class="card f1" style="border:3px solid #F5B5B5">{icon_tile("alert")}<h3>Где ИИ ошибался</h3><ul class="ticks x"><li>«Усталость» отправляла более медленного: 4 из 51</li><li>Метрики без замеров</li><li>Нечестный бенчмарк</li></ul></div>
</div><div class="card acc" style="padding:20px 32px"><p style="font-size:28px;font-weight:700">Ограничение ИИ: правдоподобно ошибается там, где требование не закреплено проверкой. Поэтому каждое требование задания — автотест</p></div>''',
      tag='Искусственный интеллект', title='ИИ пишет — тесты проверяют — команда отвечает', style='gap:22px',
      notes='Мы разделяем три вещи: что сгенерировал ИИ, что мы после проверки переделали, и что сделали сами. ИИ ошибался: учёт усталости в четырёх случаях из пятидесяти одного отправлял более медленного инженера. Это поймал аудит. Отсюда правило: каждое требование — автотест.')

# =============================================================== 47. ОГРАНИЧЕНИЯ
lim = [('Координаты — симуляция', 'Нет GPS-трекеров: позиции сотрудников и машин моделируются'),
       ('Нет интеграций', 'ТОиР, расписание вылетов и источники заявок не подключены'),
       ('Допущения в экономике', 'Доля вызовов, время поиска по рации и критический путь — нужны данные Аэрофлота'),
       ('Топология упрощена', '17 стоянок и 36 рёбер — модель, а не полная схема SVO')]
g = ''.join(f'<div class="card" style="flex-direction:row;gap:24px;align-items:flex-start">{icon_tile("alert")}<div><h3>{t}</h3><p class="t">{d}</p></div></div>' for t, d in lim)
slide(f'<div style="flex:1;display:grid;grid-template-columns:repeat(2,1fr);gap:24px">{g}</div>', tag='Ограничения', title='Что прототип пока не умеет — честно',
      notes='Честно об ограничениях: координаты симулируются, интеграций нет, часть экономики — допущения, топология упрощена. Всё это — пункты плана пилота.')

# =============================================================== 48. ROADMAP
road = [('Сейчас', 'Прототип', 'Граф SVO, ядро, допуски, 14/14 сценариев, 321 автотест, демо по ссылке', True),
        ('Этап 1', 'Хронометраж', 'Замер реального поиска по рации и доли критического пути', False),
        ('Этап 2', 'Геолокация', 'Приложение на смартфоне, трекеры машин, отправка в мессенджер', False),
        ('Этап 3', 'Интеграция', 'MRO-система, расписание вылетов, табель смены', False),
        ('Этап 4', 'Прогноз', 'Нагрузка смены по истории вызовов, рекомендации расстановки', False),
        ('Этап 5', 'Тиражирование', 'Другие базы Аэрофлота — без повторного CAPEX', False)]
items = ''
for k, (w, t, d, now) in enumerate(road):
    items += (f'<div class="col f1" style="gap:16px;align-items:flex-start">'
              f'<div style="width:44px;height:44px;border-radius:50%;background:{GRAD if now else "#FDFEFF"};border:5px solid {A1};z-index:1"></div>'
              f'<p class="mono" style="font-size:22px;font-weight:700;color:{A1}">{w}</p><h3>{t}</h3><p class="t" style="font-size:22px">{d}</p></div>')
slide(f'''<div style="flex:1;display:flex;flex-direction:column;justify-content:center;position:relative">
<div style="position:absolute;left:20px;right:60px;top:calc(50% - 118px);height:6px;background:linear-gradient(90deg,{A1},{A2},#CBD5E1);border-radius:3px"></div>
<div class="row" style="gap:28px">{items}</div></div>''', tag='Развитие', title='От прототипа к пилоту в Шереметьево',
      notes='Дорожная карта: начинаем с хронометража — он подтвердит экономику. Затем геолокация, интеграция, прогноз и тиражирование.')

# =============================================================== 49. ПРИМЕНЕНИЕ
apps = [('globe', 'Другие аэропорты сети', 'Режим полигона переносит логику на любой перрон'), ('fuel', 'Наземное обслуживание', 'Заправка, буксировка, противообледенение'),
        ('wrench', 'Ангарное ТО', 'Распределение инженеров по бортам и работам'), ('target', 'Любые выездные службы', 'Везде, где специалиста нужно быстро отправить по территории')]
g = ''.join(card(t, d, ic) for ic, t, d in apps)
slide(f'<div style="flex:1;display:grid;grid-template-columns:repeat(4,1fr);gap:24px">{g}</div>', tag='Применение', title='Ядро не привязано к самолётам',
      notes='Ядро универсально: квалификация, граф, время прибытия. Это подходит для любой выездной службы.')

# =============================================================== 50. ФИНАЛ
qr = (HERE / 'img/qr.svg').read_text(encoding='utf-8')
qr = qr[qr.index('<svg'):].replace('width="2.65cm" height="2.65cm"', 'width="340" height="340"').replace('#ffffff', 'none').replace('#000000', '#0F2942')
slide(f'''<div style="position:absolute;left:1340px;top:135px;width:452px;height:510px;border-radius:40px;background:rgba(232,240,255,.94);box-shadow:0 0 160px rgba(59,108,246,.55);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px">{qr}<p style="font-size:30px;font-weight:800;color:#0F2942">charg3d.ru/lineops</p></div>
<div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:34px">
<p class="kicker">Спасибо за внимание</p>
<h1 style="font-size:120px;color:#fff;line-height:1.05">Отправьте бригаду<br><span class="gt" style="background:linear-gradient(90deg,#8EB0FF,#5FD4F0);-webkit-background-clip:text;background-clip:text;color:transparent">за 30 секунд</span></h1>
<div class="col" style="gap:20px">
<div style="display:flex;gap:22px;align-items:center"><div class="num">1</div><p style="font-size:32px">Наведите камеру на QR-код</p></div>
<div style="display:flex;gap:22px;align-items:center"><div class="num">2</div><p style="font-size:32px">Выберите сценарий «Базовый вызов»</p></div>
<div style="display:flex;gap:22px;align-items:center"><div class="num">3</div><p style="font-size:32px">Откройте «Тесты» → «Контрольные тесты»</p></div></div>
<div class="chips"><p class="chip">Быстрейший доступный — 100%</p><p class="chip">≤ 60 мс</p><p class="chip">Окупаемость ≈ 13 мес.</p></div>
</div>''', kind='dark', foot='LineOps · Лицей №27, Брянск · 2026',
      notes='Спасибо! Приложение открывается по QR-коду, без регистрации. Готовы ответить на вопросы.')

# =============================================================== 51. FAQ (приложение)
faq = [('Откуда координаты сотрудников?', 'В прототипе — симуляция. В пилоте — трекеры или мобильное приложение (заложено в CAPEX).'),
       ('Зачем венгерский, если жадный почти так же хорош?', 'При полной смене — да. При дефиците жадный забирает «чужих» специалистов; глобальное решение не хуже никогда.'),
       ('Почему экономика не окупается в консервативном сценарии?', 'Измеренный выигрыш в пути мал. Смысл — в отказе от поиска по рации; это надо замерить на пилоте.'),
       ('Что если перрон изменится?', 'Граф правится в редакторе полигона; маршрутизация пересчитывается сразу.'),
       ('Можно ли доверять назначению?', 'Каждое решение проходит аудит «был ли кто-то быстрее» и объясняется в интерфейсе.'),
       ('Как проверить самим?', 'npm test и npm run report — или кнопка «Контрольные тесты» в приложении, seed фиксирован.')]
g = ''.join(f'<div class="card" style="gap:10px;padding:28px"><h3 style="font-size:28px">{a}</h3><p class="t" style="font-size:23px">{b}</p></div>' for a, b in faq)
slide(f'<div style="flex:1;display:grid;grid-template-columns:repeat(2,1fr);gap:20px">{g}</div>', tag='Приложение · вопросы жюри', title='Частые вопросы', style='gap:28px',
      notes='Слайд для вопросов экспертов, в основной рассказ можно не включать.')


# =============================================================== 52. ТЕЛЕФОН ИНЖЕНЕРА (уведомление)
slide(f'''<div class="body"><div class="shot" style="width:1180px;flex:none"><img src="img/screen_phone.png"></div>
<div class="col f1" style="justify-content:center;gap:24px">
<div style="display:flex;gap:18px;align-items:flex-start"><div class="num">1</div><p class="t">Система сама отправляет сообщение назначенному: стоянка, неисправность, маршрут, время, крайний срок</p></div>
<div style="display:flex;gap:18px;align-items:flex-start"><div class="num">2</div><p class="t"><b>«Принял»</b> — фиксируется время убытия, сотрудник начинает движение</p></div>
<div style="display:flex;gap:18px;align-items:flex-start"><div class="num">3</div><p class="t"><b>«Не могу»</b> или 90 секунд молчания — вызов уходит следующему; у AOG — полноэкранная тревога с сиреной и 30 секунд</p></div>
<div style="display:flex;gap:18px;align-items:flex-start"><div class="num">4</div><p class="t">Сломалась машина в пути — <b>«Не могу продолжить»</b>: заменяется только он, остальные едут дальше</p></div>
</div></div>''', tag='Уведомление сотрудника', title='Телефон инженера: вызов, маршрут, подтверждение', kind='dark',
      notes='Вторая сторона системы — телефон инженера. При назначении ему приходит сообщение с маршрутом. Нажал «Принял» — зафиксировано время убытия. Нажал «Не могу» или молчит полторы минуты — система сама подбирает замену; для AOG — 30 секунд и тревога на весь экран. Если уже в пути что-то случилось, кнопка «Не могу продолжить» заменяет только этого человека. Работает и на настоящем телефоне через сервер.')

# =============================================================== 53. РАЗВИТИЕ И ПРИМЕНЕНИЕ (объединённый)
steps = [('Сейчас', 'Прототип', 'Ядро, уведомления, редактор полигона, 321 автотест, демо по ссылке', True),
         ('Этап 1', 'Хронометраж', 'Замер поиска по рации и доли вызовов на критическом пути', False),
         ('Этап 2', 'Геолокация', 'Приложение на смартфоне, ГЛОНАСС-трекеры машин, стоянка ВС из AODB', False),
         ('Этап 3', 'Интеграция', 'MRO-система, расписание, табель смены, корпоративный мессенджер', False),
         ('Этап 4', 'Тиражирование', 'Другие базы Аэрофлота — без повторной разработки', False)]
items = ''
for w, t, d, now in steps:
    items += (f'<div class="col f1" style="gap:14px;align-items:flex-start">'
              f'<div style="width:40px;height:40px;border-radius:50%;background:{GRAD if now else "#FDFEFF"};border:5px solid {A1}"></div>'
              f'<p class="mono" style="font-size:22px;font-weight:700;color:{A1}">{w}</p><h3>{t}</h3><p class="t" style="font-size:22px">{d}</p></div>')
uses = [('globe', 'Другие аэропорты', 'Схема любого перрона собирается в редакторе'), ('fuel', 'Наземное обслуживание', 'Заправка, буксировка, противообледенение'),
        ('wrench', 'Ангарное ТО', 'Инженеры по бортам и работам'), ('target', 'Выездные службы', 'Где специалиста нужно быстро отправить по территории')]
ug = ''.join(f'<div class="card" style="flex:1;flex-direction:row;gap:18px;align-items:center;padding:22px 26px">{icon_tile(ic, 60)}<div><h3 style="font-size:26px">{t}</h3><p class="t" style="font-size:21px">{d}</p></div></div>' for ic, t, d in uses)
slide(f'''<div class="row" style="gap:28px">{items}</div>
<p class="s" style="font-size:20px;letter-spacing:2px">ГДЕ ЕЩЁ ПРИМЕНИМО ЯДРО</p>
<div class="row" style="gap:18px">{ug}</div>''', tag='Развитие и применение', title='От прототипа к пилоту в Шереметьево — и дальше',
      notes='План: сначала хронометраж — он подтвердит экономику. Затем геолокация, интеграция и тиражирование. Ядро не привязано к самолётам: квалификация, граф, время прибытия подходят любой выездной службе.')


# =============================================================== СБОРКА
# Конкурсная версия: положение требует 10–15 страниц. Полная колода остаётся
# в index.html как расширенный материал для вопросов жюри.
CONTEST_TITLES = [
    'LineOps',                                           # титул
    'Диспетчер решает задачу оптимизации',               # актуальность
    'Шесть шагов обработки заявки',                      # принцип работы, блок-схема
    'Порядок критериев вместо',                          # алгоритм
    'Модули разделены по ответственности',               # архитектура
    'Чего нет у аналогов',                               # сверх задания: ЗИП, нагрузка, AOG, сервер
    'Экран диспетчера',                                  # демонстрация работы
    'Телефон инженера',                                  # уведомление
    '14 сценариев на реальном ядре',                     # контрольные тесты
    'LineOps ни разу не оказался медленнее',             # сравнение с интуитивным выбором
    'Ближайший аналог',                                  # аналоги
    'Эффект в год для хаба SVO',                         # экономика: эффект
    'Внедрение — 8,5 млн',                               # экономика: затраты
    'ИИ пишет — тесты проверяют',                        # ИИ
    'От прототипа к пилоту в Шереметьево — и дальше',    # развитие и применение
]


def render(slides, notes, name):
    import json
    out = ['<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
           '<title>LineOps — презентация</title>'
           '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Golos+Text:wght@400..900&family=JetBrains+Mono:wght@400..700&display=swap">'
           f'<style>{CSS}</style></head><body>']
    for k, s in enumerate(slides):
        pg = '' if k == 0 else str(k + 1)
        out.append(f'<section class="{s["kind"]}" style="{s["style"]}">{s["html"]}<div class="foot"><span>{s["foot"]}</span><span>{pg}</span></div></section>')
    out.append(f'<div id="notes"></div><script>const N={json.dumps(notes, ensure_ascii=False)};{VIEWER}</script></body></html>')
    (HERE / name).write_text('\n'.join(out), encoding='utf-8')
    print(f'{len(slides)} слайдов → {HERE / name}')


def build():
    import re
    render(SLIDES, NOTES, 'index.html')
    picked = []
    for title in CONTEST_TITLES:
        hits = [k for k, s in enumerate(SLIDES) if title in re.sub('<[^>]+>', '', ''.join(re.findall(r'<h[12][^>]*>.*?</h[12]>', s['html'], re.S)))]
        assert hits, f'слайд не найден: {title}'
        picked.append(hits[0])
    assert 10 <= len(picked) <= 15
    render([SLIDES[k] for k in picked], [NOTES[k] for k in picked], 'contest.html')


build()
