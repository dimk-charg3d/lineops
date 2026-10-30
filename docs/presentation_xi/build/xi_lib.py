# Общие примитивы колоды LineOps в стиле «XI» (из прототипа 8 окт., с путями под репозиторий)
# LineOps в стиле «XI»: узкий моно Martian, три вида плашек, один акцент, схемы вместо скриншотов.
# Карта перрона SVO рисуется из графа в LineOps/src/constants/index.ts, цифры — из README,
# docs/economics/ECONOMICS_AND_BENCHMARKS.md и docs/contest/Результаты_контрольных_тестов.md.
import math, os, re
from plane import PATH as PLANE
HERE = os.path.dirname(os.path.abspath(__file__))
ACC = '#8B9CFF'; ACC_D = '#4B55D6'; INK = '#0A0A10'; PAPER = '#F4F5F1'; FG_N = '#ECECF2'

# ---------- граф SVO ----------
SRC = open(os.path.join(HERE, 'svo_graph_snapshot.ts'), encoding='utf8').read()
NODES = {m[0]: (int(m[1]), int(m[2]), m[3]) for m in re.findall(r"\{ id: '(\w+)', (?:label|name): '[^']*', (?:code: '[^']*', )?x: (\d+), y: (\d+), type: '(\w+)'", SRC)}
LABEL = dict(re.findall(r"\{ id: '(STAND_\w+)', label: '([^']*)'", SRC))
CODE = {'PTO_1': 'ПТО-1', 'PTO_2': 'ПТО-2', 'PARKING_1': 'АП-1', 'PARKING_2': 'АП-2', 'AK_4': 'АК-4', 'AK_1': 'АК-1'}
EDGES = [(a, b, t, int(d)) for a, b, t, d in re.findall(r"from: '(\w+)', to: '(\w+)', type: '(\w+)', distance: (\d+)", SRC)]
BLD = [[(int(x), int(y)) for x, y in re.findall(r"\{x:(\d+), y:(\d+)\}", pts)] for pts in re.findall(r"points: \[(.*?)\]", SRC)]
RUNWAYS = [b for b in BLD if len(b) == 2]; BLD = [b for b in BLD if len(b) > 2]
STANDS = [k for k, v in NODES.items() if v[2] == 'STAND']
FAC = [k for k in CODE]
assert len(STANDS) == 17 and len(EDGES) == 36 and all(f in NODES for f in FAC), (len(STANDS), len(EDGES))

def route_len(path):
    tot = 0
    for a, b in zip(path, path[1:]):
        tot += next(d for x, y, t, d in EDGES if {x, y} == {a, b})
    return tot

CSS = """
@font-face{font-family:M;src:url(fonts/martian/cyrillic.woff2) format('woff2');font-weight:100 800;font-stretch:75% 112.5%;unicode-range:U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116}
@font-face{font-family:M;src:url(fonts/martian/latin.woff2) format('woff2');font-weight:100 800;font-stretch:75% 112.5%;unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2190-2199,U+2212,U+2215,U+FEFF,U+FFFD}
*{margin:0;padding:0;box-sizing:border-box}
html,body{background:#000}
.s{width:1920px;height:1080px;position:relative;overflow:hidden;font-family:M,monospace;font-stretch:75%;font-weight:350;letter-spacing:.01em;flex:none}
.night{background:#07080D;color:#ECECF2;--g1:rgba(255,255,255,.045);--g2:rgba(255,255,255,.10);--fg:#ECECF2;--mut:rgba(236,236,242,.55)}
.paper{background:#F4F5F1;color:#0A0A10;--g1:rgba(10,10,16,.05);--g2:rgba(10,10,16,.11);--fg:#0A0A10;--mut:rgba(10,10,16,.5)}
.tint{background:#F4F5F1;color:#0A0A10;--g1:rgba(75,85,214,.10);--g2:rgba(75,85,214,.22);--fg:#0A0A10;--mut:rgba(10,10,16,.5)}
.deep{background:#15183D;color:#ECECF2;--g1:rgba(139,156,255,.09);--g2:rgba(139,156,255,.2);--fg:#ECECF2;--mut:rgba(236,236,242,.55)}
.s:before{content:"";position:absolute;inset:40px;background-image:linear-gradient(var(--g2) 1px,transparent 1px),linear-gradient(90deg,var(--g2) 1px,transparent 1px),linear-gradient(var(--g1) 1px,transparent 1px),linear-gradient(90deg,var(--g1) 1px,transparent 1px);background-size:200px 200px,200px 200px,40px 40px,40px 40px;background-position:-1px -1px;border:1px solid var(--g2)}
.a{position:absolute}
.rl{position:absolute;font-size:13px;color:var(--mut);opacity:.6}
.ttl{position:absolute;left:0;right:0;top:22px;text-align:center;font-size:40px;line-height:1}
.ttl .no{opacity:.6}
.night .ttl>span:first-child,.deep .ttl>span:first-child{background:#ECECF2;color:#0A0A10;border-radius:8px;padding:5px 14px 7px}
.box{display:inline-block;border:2px solid currentColor;border-radius:8px;padding:2px 12px 5px;margin-left:14px}
.night .ttl .box,.deep .ttl .box{background:#ECECF2;color:#0A0A10;border-color:#ECECF2}
.p{display:inline-block;white-space:nowrap;border-radius:.13em;padding:.04em .22em .08em;line-height:1.12}
.pw{background:#ECECF2;color:#0A0A10}
.pk{background:#0A0A10;color:#ECECF2}
.pa{background:#8B9CFF;color:#0A0A10}
.po{box-shadow:inset 0 0 0 2px currentColor}
.pg{background:rgba(128,130,145,.28)}
.ac{color:#8B9CFF}
.paper .ac,.tint .ac{color:#4B55D6}
.mut{color:var(--mut)}
.w{font-weight:400;letter-spacing:-.01em;line-height:1}
.num{position:absolute;width:46px;height:46px;border-radius:50%;background:#8B9CFF;color:#0A0A10;font-size:24px;font-weight:500;display:flex;align-items:center;justify-content:center;font-stretch:100%}
.gb{position:absolute;left:60px;right:60px;bottom:60px;background:rgba(128,130,145,.18);padding:16px 24px;font-size:27px;line-height:1.35}
.cap{font-size:26px;line-height:1.3;color:var(--mut)}
svg text{font-family:M,monospace;font-stretch:75%}
.asc{position:absolute;margin:0;white-space:pre;font-family:M,monospace;font-stretch:75%;font-weight:450;letter-spacing:0;text-rendering:geometricPrecision;overflow:hidden}
.asc i{font-style:normal}
.asc .cw{color:#F6F6FA}.asc .ca{color:#8B9CFF}.asc .cm{color:rgba(236,236,242,.4)}
.paper .asc .cw,.tint .asc .cw{color:#0A0A10}.paper .asc .ca,.tint .asc .ca{color:#4B55D6}.paper .asc .cm,.tint .asc .cm{color:rgba(10,10,16,.4)}
.term{position:absolute;background:#0A0A10;color:#ECECF2;font-size:25px;line-height:1.5;padding:26px 34px;white-space:pre;border:2px solid #8B9CFF}
.term .ok{color:#8B9CFF}.term .dim{color:rgba(236,236,242,.5)}
@page{size:1920px 1080px;margin:0}
"""

# ---------- примитивы ----------
def P(txt, kind='pw', size=40, x=None, y=None, extra=''):
    st = f'font-size:{size}px;' + (f'left:{x}px;top:{y}px;' if x is not None else '') + extra
    cls = 'p ' + ' '.join(k if k.startswith('p') else 'p' + k for k in kind.split())
    return f'<span class="{cls}{" a" if x is not None else ""}" style="{st}">{txt}</span>'

def T(x, y, html, size=48, extra='', cls=''):
    return f'<div class="a {cls}" style="left:{x}px;top:{y}px;font-size:{size}px;line-height:1.2;{extra}">{html}</div>'

def C(y, html, size=52, extra='', cls=''):
    return f'<div class="a {cls}" style="left:0;right:0;top:{y}px;text-align:center;font-size:{size}px;line-height:1.25;{extra}">{html}</div>'

def N(x, y, n): return f'<div class="num" style="left:{x}px;top:{y}px">{n}</div>'
def A(t): return f'<span class="ac">{t}</span>'
def GB(t): return f'<div class="gb">{t}</div>'
def SRCN(s, y=990): return f'<div class="a cap" style="left:140px;top:{y}px;width:1640px;font-size:20px">{s}</div>'
def SVG(inner): return f'<svg class="a" style="left:0;top:0;pointer-events:none" width="1920" height="1080">{inner}</svg>'

AID = [0]
def ARROWS(paths, col):
    AID[0] += 1; mid = f'm{AID[0]}'
    m = f'<marker id="{mid}" markerWidth="12" markerHeight="12" refX="9" refY="6" orient="auto" markerUnits="userSpaceOnUse"><path d="M2 2 L9 6 L2 10" fill="none" stroke="{col}" stroke-width="2"/></marker>'
    ps = ''.join(f'<path d="{d}" marker-end="url(#{mid})"/>' if not d.startswith('!') else f'<path d="{d[1:]}"/>' for d in paths)
    return SVG(f'<defs>{m}</defs><g fill="none" stroke="{col}" stroke-width="2" stroke-dasharray="7 7">{ps}</g>')

def PLANE_G(x, y, h, mode='fill', col=ACC, rot=0):
    if mode == 'fill': st = f'fill="{col}"'
    elif mode == 'gray': st = 'fill="none" stroke="#9A9AA6" stroke-width="1.3"'
    else: st = f'fill="none" stroke="{col}" stroke-width="1.4" stroke-dasharray="4 3"'
    return f'<svg class="a" style="left:{x}px;top:{y}px" width="{h}" height="{h}" viewBox="0 0 100 100"><path d="{PLANE}" {st} stroke-linejoin="round" transform="rotate({rot} 50 50)"/></svg>'

def FAN(col):
    s = ''
    for a in (15, 30, 45, 60):
        t = math.tan(math.radians(a))
        s += f'<line x1="40" y1="1040" x2="{40+1000/t if a>45 else 1880}" y2="{1040-1840*t if a<=45 else 40}" stroke="{col}" stroke-width="1" opacity=".16"/><text x="{60+120}" y="{1040-140*t-6:.0f}" font-size="15" fill="{col}" opacity=".45">{a}°</text>'
    return SVG(s)

def rulers():
    out = ''
    for i, x in enumerate(range(40, 1881, 200)):
        out += f'<span class="rl" style="left:{x+4}px;top:22px">{i*5}</span><span class="rl" style="left:{x+4}px;top:1044px">{i*5}</span>'
    for i, y in enumerate(range(40, 1041, 200)):
        out += f'<span class="rl" style="left:14px;top:{y+2}px">{i*5}</span><span class="rl" style="left:1890px;top:{y+2}px">{i*5}</span>'
    return out

def VDIM(x, y1, y2, label, col=INK, lx=None, ly=None, kind='pa'):
    lx = x + 18 if lx is None else lx; ly = (y1 + y2) / 2 - 18 if ly is None else ly
    s = f'<line x1="{x}" y1="{y1}" x2="{x}" y2="{y2}" stroke="{col}" stroke-width="1.5"/>'
    s += ''.join(f'<line x1="{x-12}" y1="{y}" x2="{x+12}" y2="{y}" stroke="{col}" stroke-width="1.5"/><line x1="{x-8}" y1="{y+8}" x2="{x+8}" y2="{y-8}" stroke="{col}" stroke-width="1.5"/>' for y in (y1, y2))
    return SVG(s) + P(label, kind, 28, int(lx), int(ly))

# ---------- карта перрона ----------
MX0, MY0, MXW, MYH = 8, 2, 88, 90  # окно карты в единицах схемы (1 ед. = 40 м по x, 28 м по y)
def MAP(L, T_, W, dark=False, routes=(), marks=(), faded=False, show_labels=True, dist=False):
    s = W / (MXW * 40)
    X = lambda x: L + (x - MX0) * 40 * s
    Y = lambda y: T_ + (y - MY0) * 28 * s
    fg = FG_N if dark else INK
    o = ''
    for (x1, y1), (x2, y2) in RUNWAYS:
        o += f'<line x1="{X(x1):.0f}" y1="{Y(y1):.0f}" x2="{X(x2):.0f}" y2="{Y(y2):.0f}" stroke="{fg}" stroke-width="{60*s:.0f}" opacity=".08"/>'
        o += f'<line x1="{X(x1):.0f}" y1="{Y(y1):.0f}" x2="{X(x2):.0f}" y2="{Y(y2):.0f}" stroke="{fg}" stroke-width="1.5" stroke-dasharray="14 12" opacity=".35"/>'
    for b in BLD:
        o += '<polygon points="' + ' '.join(f'{X(x):.0f},{Y(y):.0f}' for x, y in b) + f'" fill="{fg}" fill-opacity=".05" stroke="{fg}" stroke-opacity=".35" stroke-width="1.2"/>'
    cx, cy, r = X(50), Y(67), 10 * 40 * s
    a0, a1 = .9 * math.pi, 2.1 * math.pi
    o += f'<path d="M{cx+r*math.cos(a0):.0f} {cy+r*math.sin(a0)*0.7:.0f} A{r:.0f} {r*0.7:.0f} 0 1 1 {cx+r*math.cos(a1):.0f} {cy+r*math.sin(a1)*0.7:.0f}" fill="{fg}" fill-opacity=".05" stroke="{fg}" stroke-opacity=".35" stroke-width="1.2"/>'
    op = .18 if faded else .45
    for a, b, t, d in EDGES:
        (x1, y1, _), (x2, y2, _) = NODES[a], NODES[b]
        if t == 'TUNNEL':
            o += f'<line x1="{X(x1):.0f}" y1="{Y(y1):.0f}" x2="{X(x2):.0f}" y2="{Y(y2):.0f}" stroke="{fg}" stroke-width="2.5" stroke-dasharray="3 6" opacity=".7"/>'
        else:
            o += f'<line x1="{X(x1):.0f}" y1="{Y(y1):.0f}" x2="{X(x2):.0f}" y2="{Y(y2):.0f}" stroke="{fg}" stroke-width="2" opacity="{op}"/>'
        if dist:
            o += f'<text x="{(X(x1)+X(x2))/2+6:.0f}" y="{(Y(y1)+Y(y2))/2-6:.0f}" font-size="13" fill="{fg}" opacity=".5">{d}</text>'
    for pth, col, dash, w in routes:
        pts = ' '.join(f'{X(NODES[n][0]):.0f},{Y(NODES[n][1]):.0f}' for n in pth)
        o += f'<polyline points="{pts}" fill="none" stroke="{col}" stroke-width="{w}" stroke-linejoin="round" stroke-linecap="round"{" stroke-dasharray=" + chr(34) + dash + chr(34) if dash else ""}/>'
    for k in STANDS:
        x, y, _ = NODES[k]
        o += f'<rect x="{X(x)-7:.0f}" y="{Y(y)-7:.0f}" width="14" height="14" fill="{PAPER if not dark else "#07080D"}" stroke="{fg}" stroke-width="2"/>'
        if show_labels:
            o += f'<text x="{X(x)+11:.0f}" y="{Y(y)-9:.0f}" font-size="17" fill="{fg}" opacity=".8">{LABEL[k]}</text>'
    for k in FAC:
        x, y, _ = NODES[k]
        o += f'<circle cx="{X(x):.0f}" cy="{Y(y):.0f}" r="6" fill="{fg}"/>'
        if show_labels:
            o += f'<text x="{X(x)+10:.0f}" y="{Y(y)+22:.0f}" font-size="16" fill="{fg}" opacity=".7">{CODE[k]}</text>'
    for node, txt, kind in marks:
        x, y, _ = NODES[node]
        col = ACC if kind == 'a' else fg
        o += f'<circle cx="{X(x):.0f}" cy="{Y(y):.0f}" r="15" fill="{col}" stroke="{PAPER if not dark else "#07080D"}" stroke-width="4"/>'
    html = SVG(o)
    for node, txt, kind in marks:
        x, y, _ = NODES[node]
        if txt:
            html += P(txt, 'pa' if kind == 'a' else ('pw' if dark else 'pk'), 24, int(X(x) + 18), int(Y(y) - 52))
    return html, X, Y

# ---------- слайды ----------
S = []
def slide(theme, title, box, body, fan=False):
    S.append((theme, title, box, body, fan))
def render(theme, no, title, box, body, fan):
    t = ''
    if title:
        t = f'<div class="ttl"><span><span class="no">{no}</span> {title}</span>' + (f'<span class="box">{box}</span>' if box else '') + '</div>'
    fanc = FAN(FG_N if theme in ('night', 'deep') else INK) if fan else ''
    return f'<section class="s {theme}">{rulers()}{fanc}{body}{t}</section>'
def divider(no, word, sub, art, theme='night'):
    slide(theme, '', '', art + P(no, 'pa', 64, 140, 300) + T(130, 380, word, 210, cls='w') + T(140, 700, sub, 40, cls='mut', extra='line-height:1.35;width:900px'))

