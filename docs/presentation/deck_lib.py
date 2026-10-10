"""Общие стили, данные и генераторы визуализаций для презентации LineOps.

Данные графа SVO читаются прямо из src/constants/index.ts, поэтому карта и
расчеты маршрутов на слайдах совпадают с прототипом.
"""
import heapq
import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent

# ---------------------------------------------------------------- палитра
A1, A2 = '#3B6CF6', '#18B4D8'          # акцентный градиент (авиа-синий → небо)
GRAD = f'linear-gradient(135deg, {A1} 0%, {A2} 100%)'
INK, MUTED, SOFT = '#0F2942', '#4A5568', '#627D98'
LINE = '#D9E2EC'
OK, OK_BG = '#22764F', '#C6F0D8'
BAD, BAD_BG = '#B42318', '#FDE2E2'
WARN, WARN_BG = '#9A5B00', '#FEF3C7'
B1C, B2C, AC = '#3B6CF6', '#8B5CF6', '#14A37F'   # цвета квалификаций
AOGC, URGC, ROUC = '#E5484D', '#F59E0B', '#3B82F6'
GRAY = '#A9B8C8'

CSS = """
@font-face{font-family:'Golos Text';src:url('fonts/GolosText[wght].ttf') format('truetype');font-weight:400 900}
@font-face{font-family:'JetBrains Mono';src:url('fonts/JetBrainsMono[wght].ttf') format('truetype');font-weight:400 800}
*{margin:0;padding:0;box-sizing:border-box}
html,body{background:#0b1020}
section{width:1920px;height:1080px;position:relative;overflow:hidden;flex:none;font-family:'Golos Text',Arial,sans-serif;
  padding:112px 128px 150px;display:flex;flex-direction:column;gap:36px}
section.light{background:linear-gradient(135deg,#F0F4F8 0%,#D9E2EC 100%);color:#102A43}
section.dark{background:linear-gradient(135deg,#0F172A 0%,#1E293B 100%);color:#E2E8F0}
section>*{position:relative}
.blob{position:absolute!important;border-radius:50%;pointer-events:none}
.hd{display:flex;flex-direction:column;gap:20px;align-items:flex-start}
.tag{font-size:24px;font-weight:700;color:#FDFEFF;background:%GRAD%;padding:6px 18px;border-radius:999px}
.kicker{font-size:28px;font-weight:800;letter-spacing:4px;text-transform:uppercase;background:linear-gradient(90deg,#7FA3FF,#5FD4F0);-webkit-background-clip:text;background-clip:text;color:transparent}
h1{font-size:168px;font-weight:800;line-height:1;letter-spacing:-4px}
h2{font-size:64px;font-weight:800;line-height:1.1;color:%INK%;letter-spacing:-1px;max-width:1660px}
.dark h2{color:#FDFEFF}
h3{font-size:32px;font-weight:700;line-height:1.2;color:%INK%}
.dark h3{color:#F1F5F9}
p,li{font-size:26px;line-height:1.4}
.t{color:%MUTED%}.dark .t{color:#CBD5E1}
.s{color:%SOFT%}.dark .s{color:#94A3B8}
b,strong{font-weight:700;color:%INK%}.dark b,.dark strong{color:#F8FAFC}
.foot{position:absolute!important;left:128px;right:128px;bottom:52px;display:flex;justify-content:space-between;font-size:24px;color:%SOFT%}
.dark .foot{color:#94A3B8}
.body{flex:1;display:flex;gap:32px;min-height:0}
.row{display:flex;gap:24px}.col{display:flex;flex-direction:column;gap:20px}
.f1{flex:1}.f2{flex:2}.f3{flex:3}
.card{background:#FDFEFF;border:1px solid %LINE%;border-radius:24px;padding:32px;box-shadow:0 12px 32px rgba(16,42,67,.08);display:flex;flex-direction:column;gap:12px}
.dark .card{background:rgba(30,41,59,.72);border:1px solid #334155;box-shadow:none}
.card.flat{box-shadow:none}
.card.acc{background:%GRAD%;border:none;color:#fff}.card.acc h3,.card.acc b,.card.acc p{color:#fff}
.chip{font-size:24px;font-weight:600;padding:10px 22px;border-radius:999px;background:#FDFEFF;border:1px solid %LINE%;color:%INK%;white-space:nowrap}
.dark .chip{background:#1E293B;border:1px solid #334155;color:#E2E8F0}
.chips{display:flex;gap:14px;flex-wrap:wrap}
.big{font-weight:900;line-height:1;letter-spacing:-3px;background:linear-gradient(90deg,%A1%,%A2%);-webkit-background-clip:text;background-clip:text;color:transparent}
.dark .big{background:linear-gradient(90deg,#7FA3FF,#5FD4F0);-webkit-background-clip:text;background-clip:text}
.num{flex:none;width:60px;height:60px;border-radius:50%;background:%GRAD%;color:#fff;font-weight:800;font-size:28px;display:flex;align-items:center;justify-content:center}
.mono{font-family:'JetBrains Mono',monospace}
.pill{display:inline-block;font-size:22px;font-weight:700;padding:4px 14px;border-radius:10px}
.ok{background:%OK_BG%;color:%OK%}.bad{background:%BAD_BG%;color:%BAD%}.warn{background:%WARN_BG%;color:%WARN%}
.q{display:inline-flex;align-items:center;justify-content:center;font-weight:800;color:#fff;border-radius:12px;font-size:22px;padding:4px 12px}
.qB1{background:%B1C%}.qB2{background:%B2C%}.qA{background:%AC%}
table.grid{border-collapse:separate;border-spacing:6px;width:100%}
table.grid td,table.grid th{font-size:24px;padding:10px 16px;border-radius:12px;text-align:center}
table.grid th{color:#fff;font-weight:700}
table.grid td.l{text-align:left;background:#FDFEFF;color:%INK%}
table.grid th.l{text-align:left;background:none;color:%MUTED%}
table.plain{border-collapse:collapse;width:100%}
table.plain th,table.plain td{font-size:23px;padding:12px 14px;text-align:left;border-bottom:1px solid %LINE%}
table.plain th{color:%SOFT%;font-weight:600;font-size:20px;text-transform:uppercase;letter-spacing:1px}
table.plain td.r,table.plain th.r{text-align:right}
table.plain tr.hl td{background:rgba(59,108,246,.08);font-weight:700;color:%INK%}
ul.ticks{list-style:none;display:flex;flex-direction:column;gap:14px}
ul.ticks li{padding-left:44px;position:relative}
ul.ticks li:before{content:'';position:absolute;left:0;top:8px;width:26px;height:26px;border-radius:8px;background:%GRAD%}
ul.ticks.x li:before{background:#E5484D}
pre.code{font-family:'JetBrains Mono',monospace;font-size:27px;line-height:1.55;color:#E2E8F0;background:#0B1222;border:1px solid #334155;border-radius:24px;padding:36px 40px;white-space:pre}
.ck{color:#7FA3FF}.cs{color:#5FD4F0}.cc{color:#64748B}.cf{color:#F0B860}
.shot{border-radius:20px;overflow:hidden;box-shadow:0 30px 80px rgba(15,23,42,.35);border:1px solid #334155}
.shot img{width:100%;display:block}
svg{display:block;overflow:visible}
@page{size:1920px 1080px;margin:0}
@media print{html,body{background:none}.big,.kicker,.gt{background:none!important}.big{-webkit-text-fill-color:#3B6CF6}.dark .big,.kicker{-webkit-text-fill-color:#7FA3FF}.gt{-webkit-text-fill-color:#8EB0FF}section{break-after:page}section:last-of-type{break-after:auto}#notes{display:none}}
@media screen{body.view section{display:none!important}body.view section.on{display:flex!important}
body.view{display:flex;align-items:center;justify-content:center;height:100vh;overflow:hidden}
#notes{position:fixed;left:0;right:0;bottom:0;background:rgba(15,23,42,.92);color:#E2E8F0;font:18px/1.45 'Golos Text',sans-serif;padding:14px 24px;display:none;z-index:9}
body.shownotes #notes{display:block}}
"""
for k, v in dict(GRAD=GRAD, INK=INK, MUTED=MUTED, SOFT=SOFT, LINE=LINE, OK=OK, OK_BG=OK_BG, BAD=BAD,
                 BAD_BG=BAD_BG, WARN=WARN, WARN_BG=WARN_BG, A1=A1, A2=A2, B1C=B1C, B2C=B2C, AC=AC).items():
    CSS = CSS.replace(f'%{k}%', v)

VIEWER = r"""
let i=0;const S=[...document.querySelectorAll('section')];
function fit(){const k=Math.min(innerWidth/1920,innerHeight/1080);S.forEach(s=>{s.style.transform='scale('+k+')';s.style.transformOrigin='center';});}
function show(){S.forEach((s,j)=>s.classList.toggle('on',j===i));document.getElementById('notes').textContent=(i+1)+'/'+S.length+' · '+N[i];location.hash=i+1;}
if(!location.search.includes('print')){document.body.classList.add('view');i=Math.max(0,(parseInt(location.hash.slice(1))||1)-1);fit();show();
addEventListener('resize',fit);addEventListener('keydown',e=>{if(['ArrowRight','PageDown',' '].includes(e.key))i=Math.min(S.length-1,i+1);
else if(['ArrowLeft','PageUp'].includes(e.key))i=Math.max(0,i-1);else if(e.key==='Home')i=0;else if(e.key==='End')i=S.length-1;
else if(e.key==='n'||e.key==='т')document.body.classList.toggle('shownotes');
else if(e.key==='f'||e.key==='а')document.documentElement.requestFullscreen();else return;show();});
addEventListener('click',e=>{i=e.clientX>innerWidth/3?Math.min(S.length-1,i+1):Math.max(0,i-1);show();});}
"""

LOGO_PATH = ('M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5'
             'c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z')


def logo(size=400, radius=88):
    return (f'<div style="width:{size}px;height:{size}px;border-radius:{radius}px;background:{GRAD};'
            f'box-shadow:0 40px 120px rgba(59,108,246,.5);display:flex;align-items:center;justify-content:center">'
            f'<svg width="{size*0.58:.0f}" height="{size*0.58:.0f}" viewBox="0 0 24 24" fill="none" stroke="#fff" '
            f'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="{LOGO_PATH}"/></svg></div>')


# ---------------------------------------------------------------- иконки (lucide, stroke)
ICONS = {
    'radio': '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/>',
    'map': '<path d="M14.1 4.6 9.9 2.4a2 2 0 0 0-1.8 0L3.6 4.7A1 1 0 0 0 3 5.6v14.8a1 1 0 0 0 1.4.9l4.5-2.3a2 2 0 0 1 1.8 0l4.2 2.2a2 2 0 0 0 1.8 0l4.5-2.3a1 1 0 0 0 .6-.9V3.6a1 1 0 0 0-1.4-.9l-4.5 2.3a2 2 0 0 1-1.8 0z"/><path d="M15 5.8v15"/><path d="M9 3.2v15"/>',
    'clock': '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    'badge': '<path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"/><path d="m9 12 2 2 4-4"/>',
    'users': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9"/><path d="M16 3.1a4 4 0 0 1 0 7.8"/>',
    'route': '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
    'car': '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
    'siren': '<path d="M7 18v-6a5 5 0 1 1 10 0v6"/><path d="M5 21a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2z"/><path d="M21 12h1"/><path d="M18.5 4.5 18 5"/><path d="M2 12h1"/><path d="M12 2v1"/><path d="m4.9 4.9.7.7"/><path d="M12 12v6"/>',
    'shield': '<path d="M20 13c0 5-3.5 7.5-7.7 9a1 1 0 0 1-.7 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.2-2.7a1.2 1.2 0 0 1 1.5 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    'swap': '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
    'snow': '<path d="m10 20-1.25-2.5L6 18"/><path d="M10 4 8.75 6.5 6 6"/><path d="m14 20 1.25-2.5L18 18"/><path d="m14 4 1.25 2.5L18 6"/><path d="m17 21-3-6h-4"/><path d="m17 3-3 6 1.5 3"/><path d="M2 12h6.5L10 9"/><path d="m20 10-1.5 2 1.5 2"/><path d="M22 12h-6.5L14 15"/><path d="m4 10 1.5 2L4 14"/><path d="m7 21 3-6-1.5-3"/><path d="m7 3 3 6h4"/>',
    'zap': '<path d="M4 14a1 1 0 0 1-.8-1.6l9.9-10.2a.5.5 0 0 1 .9.5l-1.9 6A1 1 0 0 0 13 10h7a1 1 0 0 1 .8 1.6l-9.9 10.2a.5.5 0 0 1-.9-.5l1.9-6A1 1 0 0 0 11 14z"/>',
    'pin': '<path d="M20 10c0 5-5.5 10.2-7.4 11.8a1 1 0 0 1-1.2 0C9.5 20.2 4 15 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    'play': '<circle cx="12" cy="12" r="10"/><path d="m10 8 6 4-6 4z"/>',
    'list': '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
    'pencil': '<path d="M21.2 6.8a1 1 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8l-1.3 4.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5z"/><path d="m15 5 4 4"/>',
    'chart': '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    'cpu': '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>',
    'test': '<path d="M14.5 2v17.5c0 1.4-1.1 2.5-2.5 2.5c-1.4 0-2.5-1.1-2.5-2.5V2"/><path d="M8.5 2h7"/><path d="M14.5 16h-5"/>',
    'bell': '<path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/><path d="M3.3 15.3A1 1 0 0 0 4 17h16a1 1 0 0 0 .7-1.7C19.4 14 18 12.5 18 8A6 6 0 0 0 6 8c0 4.5-1.4 6-2.7 7.3"/>',
    'link': '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    'trend': '<path d="M16 7h6v6"/><path d="m22 7-8.5 8.5-5-5L2 17"/>',
    'globe': '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
    'fuel': '<path d="M3 22h12"/><path d="M4 9h10"/><path d="M14 22V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v18"/><path d="M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 4 0V9.8a2 2 0 0 0-.6-1.4L18 5"/>',
    'eye': '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    'alert': '<path d="m21.7 18-8-14a2 2 0 0 0-3.5 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    'bot': '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
    'wrench': '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
    'layers': '<path d="M12.8 2.2a2 2 0 0 0-1.6 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9a1 1 0 0 0 0-1.8z"/><path d="m2 12 9.2 4.2a2 2 0 0 0 1.6 0L22 12"/><path d="m2 17 9.2 4.2a2 2 0 0 0 1.6 0L22 17"/>',
    'target': '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
}


def icon(name, size=44, color=A1, sw=2):
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="{color}" stroke-width="{sw}" '
            f'stroke-linecap="round" stroke-linejoin="round" style="flex:none">{ICONS[name]}</svg>')


def icon_tile(name, size=72, dark=False):
    bg = 'rgba(127,163,255,.14)' if dark else 'rgba(59,108,246,.10)'
    col = '#7FA3FF' if dark else A1
    return (f'<div style="flex:none;width:{size}px;height:{size}px;border-radius:{size*0.28:.0f}px;background:{bg};'
            f'display:flex;align-items:center;justify-content:center">{icon(name, size*0.55, col)}</div>')


# ---------------------------------------------------------------- граф SVO из исходников
def load_graph():
    src = (ROOT / 'src/constants/index.ts').read_text(encoding='utf-8')

    def block(name):
        m = re.search(rf'export const {name}\s*=\s*\[(.*?)\n\];', src, re.S)
        return m.group(1)

    nodes = {}
    for m in re.finditer(r"\{ id: '([^']+)', (?:label|name): '([^']+)'(?:, code: '([^']+)')?, x: ([\d.]+), y: ([\d.]+), type: '([^']+)'",
                         block('SVO_NODES') + block('SVO_FACILITIES')):
        nid, label, code, x, y, typ = m.groups()
        nodes[nid] = dict(id=nid, label=code or label, x=float(x), y=float(y), type=typ, name=label)
    edges = [dict(a=a, b=b, type=t, d=float(d)) for a, b, t, d in
             re.findall(r"\{ from: '([^']+)', to: '([^']+)', type: '([^']+)', distance: ([\d.]+) \}", block('SVO_EDGES'))]
    buildings = []
    for m in re.finditer(r"\{ id: '([^']+)', name: '([^']+)', points: \[(.*?)\] \}", block('SVO_BUILDINGS')):
        pts = [(float(x), float(y)) for x, y in re.findall(r'x:([\d.]+), y:([\d.]+)', m.group(3))]
        buildings.append(dict(id=m.group(1), name=m.group(2), pts=pts))
    return nodes, edges, buildings


NODES, EDGES, BUILDINGS = load_graph()
ADJ = {}
for e in EDGES:
    ADJ.setdefault(e['a'], []).append((e['b'], e['d']))
    ADJ.setdefault(e['b'], []).append((e['a'], e['d']))
STANDS = [n for n in NODES.values() if n['type'] == 'STAND']


def dijkstra(src, dst):
    dist, prev, pq = {src: 0.0}, {}, [(0.0, src)]
    while pq:
        d, u = heapq.heappop(pq)
        if u == dst:
            break
        if d > dist.get(u, 1e18):
            continue
        for v, w in ADJ.get(u, []):
            nd = d + w
            if nd < dist.get(v, 1e18):
                dist[v], prev[v] = nd, u
                heapq.heappush(pq, (nd, v))
    path, u = [dst], dst
    while u != src:
        u = prev[u]
        path.append(u)
    return dist[dst], path[::-1]


def straight_m(a, b):
    na, nb = NODES[a], NODES[b]
    return math.hypot((na['x'] - nb['x']) * 40, (na['y'] - nb['y']) * 28)


# ---------------------------------------------------------------- карта SVO
def svo_map(width=1100, routes=(), dark=False, highlight=(), dim_labels=False, show_tunnel_label=True):
    """routes: [(path_ids, color, dashed)]; highlight: id узлов с подсветкой."""
    X = lambda v: v * 40
    Y = lambda v: v * 28
    vb = (60, 30, 3820, 2560)
    h = width * vb[3] / vb[2]
    road = '#475569' if dark else '#9FB3C8'
    bfill = 'rgba(148,163,184,.10)' if dark else 'rgba(255,255,255,.75)'
    bstroke = 'rgba(148,163,184,.25)' if dark else '#C7D3E0'
    txt = '#E2E8F0' if dark else INK
    sub = '#94A3B8' if dark else SOFT
    o = [f'<svg width="{width}" height="{h:.0f}" viewBox="{" ".join(map(str, vb))}" style="font-family:Golos Text">']
    # ВПП
    for b in BUILDINGS:
        if b['id'].startswith('RWY'):
            (x1, y1), (x2, y2) = b['pts']
            o.append(f'<line x1="{X(x1)}" y1="{Y(y1)}" x2="{X(x2)}" y2="{Y(y2)}" stroke="{"#334155" if dark else "#C3CFDC"}" stroke-width="70" stroke-linecap="round"/>')
            o.append(f'<line x1="{X(x1)}" y1="{Y(y1)}" x2="{X(x2)}" y2="{Y(y2)}" stroke="{"#64748B" if dark else "#fff"}" stroke-width="6" stroke-dasharray="60 50"/>')
            o.append(f'<text x="{X(x2)+70}" y="{Y(y2)+20}" font-size="56" fill="{sub}" font-weight="600">ВПП {b["name"]}</text>')
    # терминалы
    for b in BUILDINGS:
        if b['id'].startswith('RWY'):
            continue
        pts = ' '.join(f'{X(x)},{Y(y)}' for x, y in b['pts'])
        o.append(f'<polygon points="{pts}" fill="{bfill}" stroke="{bstroke}" stroke-width="6"/>')
    # купол терминала D (дуга)
    arc = []
    for k in range(41):
        a = (0.9 + 1.2 * k / 40) * math.pi
        arc.append(f'{X(50 + 10 * math.cos(a)):.0f},{Y(67 + 10 * math.sin(a)):.0f}')
    o.append(f'<polyline points="{" ".join(arc)}" fill="none" stroke="{bstroke}" stroke-width="40" stroke-linecap="round"/>')
    for name, x, y in [('Терминал B', 26, 21), ('Терминал C', 40, 21.6), ('Терминал D', 43, 74.5), ('Терминал E', 58, 76.5), ('Терминал F', 71, 86)]:
        o.append(f'<text x="{X(x)}" y="{Y(y)}" font-size="48" fill="{sub}" font-weight="600">{name}</text>')
    # дороги
    for e in EDGES:
        a, b = NODES[e['a']], NODES[e['b']]
        if e['type'] == 'TUNNEL':
            o.append(f'<line x1="{X(a["x"])}" y1="{Y(a["y"])}" x2="{X(b["x"])}" y2="{Y(b["y"])}" stroke="#0EA5E9" stroke-width="20" stroke-dasharray="40 26" stroke-linecap="round"/>')
        else:
            o.append(f'<line x1="{X(a["x"])}" y1="{Y(a["y"])}" x2="{X(b["x"])}" y2="{Y(b["y"])}" stroke="{road}" stroke-width="14" stroke-linecap="round"/>')
    if show_tunnel_label:
        o.append(f'<text x="{X(46.5)}" y="{Y(40.5)}" font-size="52" fill="#0EA5E9" font-weight="700">Тоннель МТК · 1 200 м</text>')
    # маршруты
    for path, color, dashed in routes:
        pts = ' '.join(f'{X(NODES[p]["x"])},{Y(NODES[p]["y"])}' for p in path)
        da = ' stroke-dasharray="70 40"' if dashed else ''
        o.append(f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="38" stroke-linecap="round" stroke-linejoin="round" opacity=".9"{da}/>')
    # узлы
    for n in NODES.values():
        x, y = X(n['x']), Y(n['y'])
        hl = n['id'] in highlight
        if n['type'] == 'WAYPOINT':
            o.append(f'<circle cx="{x}" cy="{y}" r="22" fill="{"#0F172A" if dark else "#fff"}" stroke="{road}" stroke-width="10"/>')
        elif n['type'] == 'STAND':
            w = 150 if n['label'].startswith('St') else 112
            fill = A1 if hl else ('#1E293B' if dark else '#fff')
            col = '#fff' if hl else txt
            o.append(f'<rect x="{x-w/2}" y="{y-44}" width="{w}" height="88" rx="22" fill="{fill}" stroke="{A1 if hl else ("#475569" if dark else "#B6C4D3")}" stroke-width="6"/>')
            o.append(f'<text x="{x}" y="{y+18}" font-size="50" font-weight="800" text-anchor="middle" fill="{col}">{n["label"]}</text>')
        else:
            colr = {'DUTY_STATION': '#F59E0B', 'PARKING': '#14A37F', 'HANGAR': '#8B5CF6'}[n['type']]
            o.append(f'<rect x="{x-40}" y="{y-40}" width="80" height="80" rx="18" fill="{colr}" transform="rotate(45 {x} {y})"/>')
            if not dim_labels:
                lab = n['label'].replace('🅿️ ', '')
                dx = {'PARKING_1': 60, 'PTO_1': -60, 'AK_4': -60, 'PTO_2': -70, 'PARKING_2': 60, 'AK_1': -60}[n['id']]
                dy = {'PARKING_1': -40, 'PTO_1': 30, 'AK_4': -60, 'PTO_2': 100, 'PARKING_2': 90, 'AK_1': 120}[n['id']]
                anchor = 'start' if dx > 0 else 'end'
                o.append(f'<text x="{x+dx}" y="{y+dy}" font-size="46" font-weight="700" text-anchor="{anchor}" fill="{colr}">{lab}</text>')
    o.append('</svg>')
    return ''.join(o)


def legend_item(color, label, shape='dot'):
    sh = {'dot': f'<span style="width:22px;height:22px;border-radius:50%;background:{color}"></span>',
          'dia': f'<span style="width:18px;height:18px;background:{color};transform:rotate(45deg);margin:0 3px"></span>',
          'line': f'<span style="width:34px;height:8px;border-radius:4px;background:{color}"></span>',
          'dash': f'<span style="width:34px;height:0;border-top:7px dashed {color}"></span>'}[shape]
    return f'<div style="display:flex;align-items:center;gap:12px;font-size:22px">{sh}<span>{label}</span></div>'


# ---------------------------------------------------------------- графики
def fmt(v, d=2):
    s = f'{v:.{d}f}'.replace('.', ',')
    return s


def hbars(rows, vmax, width=1000, label_w=380, bar_h=46, gap=22, unit='', d=2, dark=False, ticks=None, marker=None):
    """rows: [(label, value, color, bold)]."""
    txt = '#E2E8F0' if dark else INK
    sub = '#94A3B8' if dark else SOFT
    track = 'rgba(148,163,184,.14)' if dark else 'rgba(16,42,67,.06)'
    plot_w = width - label_w - 150
    H = len(rows) * (bar_h + gap) + 40
    o = [f'<svg width="{width}" height="{H}" style="font-family:Golos Text">']
    if ticks:
        for t in ticks:
            x = label_w + plot_w * t / vmax
            o.append(f'<line x1="{x}" y1="0" x2="{x}" y2="{H-34}" stroke="{sub}" stroke-opacity=".25" stroke-width="2"/>')
            o.append(f'<text x="{x}" y="{H-6}" font-size="20" fill="{sub}" text-anchor="middle">{fmt(t, 0)}</text>')
    for k, (label, v, color, bold) in enumerate(rows):
        y = k * (bar_h + gap)
        w = max(4, plot_w * min(v, vmax) / vmax)
        o.append(f'<text x="0" y="{y+bar_h/2+9}" font-size="25" font-weight="{800 if bold else 500}" fill="{txt}">{label}</text>')
        o.append(f'<rect x="{label_w}" y="{y}" width="{plot_w}" height="{bar_h}" rx="12" fill="{track}"/>')
        o.append(f'<rect x="{label_w}" y="{y}" width="{w:.1f}" height="{bar_h}" rx="12" fill="{color}"/>')
        o.append(f'<text x="{label_w+w+16:.1f}" y="{y+bar_h/2+10}" font-size="27" font-weight="800" fill="{txt}">{fmt(v, d)}{unit}</text>')
    if marker:
        mv, ml = marker
        x = label_w + plot_w * mv / vmax
        o.append(f'<line x1="{x}" y1="-14" x2="{x}" y2="{H-34}" stroke="{AOGC}" stroke-width="4" stroke-dasharray="10 8"/>')
        o.append(f'<text x="{x+10}" y="{H-6}" font-size="21" font-weight="700" fill="{AOGC}">{ml}</text>')
    o.append('</svg>')
    return ''.join(o)


def donut(parts, size=360, thick=64, center_big='', center_small='', dark=False):
    """parts: [(value, color)]."""
    tot = sum(v for v, _ in parts)
    r = (size - thick) / 2
    c = 2 * math.pi * r
    o = [f'<svg width="{size}" height="{size}" viewBox="0 0 {size} {size}" style="font-family:Golos Text">',
         f'<circle cx="{size/2}" cy="{size/2}" r="{r}" fill="none" stroke="{"#334155" if dark else "#E4EBF2"}" stroke-width="{thick}"/>']
    off = 0
    for v, col in parts:
        if v <= 0:
            continue
        L = c * v / tot
        o.append(f'<circle cx="{size/2}" cy="{size/2}" r="{r}" fill="none" stroke="{col}" stroke-width="{thick}" '
                 f'stroke-dasharray="{L-4:.1f} {c-L+4:.1f}" stroke-dashoffset="{-off:.1f}" transform="rotate(-90 {size/2} {size/2})"/>')
        off += L
    txt = '#F8FAFC' if dark else INK
    o.append(f'<text x="{size/2}" y="{size/2+18}" text-anchor="middle" font-size="{size*0.2:.0f}" font-weight="900" fill="{txt}">{center_big}</text>')
    o.append(f'<text x="{size/2}" y="{size/2+58}" text-anchor="middle" font-size="22" fill="{SOFT}">{center_small}</text>')
    o.append('</svg>')
    return ''.join(o)
