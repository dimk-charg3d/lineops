# Библиотека слайдов в стиле «XI»: from xi import *  (sys.path.insert на папку скилла)
import math, os, shutil
SKILL = os.path.dirname(os.path.abspath(__file__))
ACC = '#8B9CFF'; ACC_D = '#4B55D6'; INK = '#0A0A10'; PAPER = '#F4F5F1'; NIGHT = '#07080D'; DEEP = '#15183D'; FG_N = '#ECECF2'; GRAY = '#9A9AA6'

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
@page{size:1920px 1080px;margin:0}
"""
DARK = ('night', 'deep')
def fg_of(theme): return FG_N if theme in DARK else INK

# ---------- текст и плашки ----------
def P(txt, kind='pw', size=40, x=None, y=None, extra=''):
    """Плашка. kind: w (светлая), k (чёрная), a (акцент), o (обводка), g (серая); можно 'pa' или 'a'."""
    st = f'font-size:{size}px;' + (f'left:{x}px;top:{y}px;' if x is not None else '') + extra
    cls = 'p ' + ' '.join(k if k.startswith('p') else 'p' + k for k in kind.split())
    return f'<span class="{cls}{" a" if x is not None else ""}" style="{st}">{txt}</span>'
def T(x, y, html, size=48, extra='', cls=''):
    """Текст в точке. cls='w' — крупное слово-заголовок, 'mut' — приглушённый."""
    return f'<div class="a {cls}" style="left:{x}px;top:{y}px;font-size:{size}px;line-height:1.2;{extra}">{html}</div>'
def C(y, html, size=52, extra='', cls=''):
    """Строка по центру слайда."""
    return f'<div class="a {cls}" style="left:0;right:0;top:{y}px;text-align:center;font-size:{size}px;line-height:1.25;{extra}">{html}</div>'
def A(t): return f'<span class="ac">{t}</span>'
def N(x, y, n): return f'<div class="num" style="left:{x}px;top:{y}px">{n}</div>'
def GB(t): return f'<div class="gb">{t}</div>'
def SRC(s, y=990): return f'<div class="a cap" style="left:140px;top:{y}px;width:1640px;font-size:20px">{s}</div>'
def IMG(src, x, y, w=None, h=None, extra=''):
    return f'<img class="a" src="{src}" style="left:{x}px;top:{y}px;{f"width:{w}px;" if w else ""}{f"height:{h}px;" if h else ""}{extra}">'
def HLINE(x, y, w, op=.15, col='var(--fg)'): return f'<div class="a" style="left:{x}px;top:{y}px;width:{w}px;height:1px;background:{col};opacity:{op}"></div>'

# ---------- графика ----------
def SVG(inner, x=0, y=0, w=1920, h=1080):
    return f'<svg class="a" style="left:{x}px;top:{y}px;pointer-events:none" width="{w}" height="{h}">{inner}</svg>'
_AID = [0]
def ARROWS(paths, col=INK):
    """Пунктирные стрелки-шины. d — SVG-путь из H/V-отрезков; префикс '!' — без наконечника.
    id маркера уникален: иначе при показе одного слайда наконечники пропадают."""
    _AID[0] += 1; mid = f'xa{_AID[0]}'
    m = f'<marker id="{mid}" markerWidth="12" markerHeight="12" refX="9" refY="6" orient="auto" markerUnits="userSpaceOnUse"><path d="M2 2 L9 6 L2 10" fill="none" stroke="{col}" stroke-width="2"/></marker>'
    ps = ''.join(f'<path d="{d[1:]}"/>' if d.startswith('!') else f'<path d="{d}" marker-end="url(#{mid})"/>' for d in paths)
    return SVG(f'<defs>{m}</defs><g fill="none" stroke="{col}" stroke-width="2" stroke-dasharray="7 7">{ps}</g>')
def GLYPH(path, x, y, h, mode='fill', col=ACC, vb='0 0 100 100', rot=0, sw=1.3):
    """Маскот проекта (как ξ/κ/самолёт). mode: fill | gray (контур) | dash (пунктир акцентом)."""
    st = {'fill': f'fill="{col}"', 'gray': f'fill="none" stroke="{GRAY}" stroke-width="{sw}"',
          'dash': f'fill="none" stroke="{col}" stroke-width="{sw*1.1}" stroke-dasharray="4 3"'}[mode]
    vw, vh = map(float, vb.split()[2:])
    return f'<svg class="a" style="left:{x}px;top:{y}px" width="{h*vw/vh:.0f}" height="{h}" viewBox="{vb}"><path d="{path}" {st} stroke-linejoin="round" transform="rotate({rot} {vw/2} {vh/2})"/></svg>'
def LETTER(ch, x, y, size, mode='fill', col=ACC, font="'DejaVu Serif',Georgia,serif", italic=True):
    """Маскот-буква (ξ, κ, λ…) без извлечения контуров: SVG-текст с заливкой / контуром / пунктиром."""
    st = {'fill': f'fill="{col}"', 'gray': f'fill="none" stroke="{GRAY}" stroke-width="{size/90:.1f}"',
          'dash': f'fill="none" stroke="{col}" stroke-width="{size/70:.1f}" stroke-dasharray="{size/25:.0f} {size/35:.0f}"'}[mode]
    return (f'<svg class="a" style="left:{x}px;top:{y}px;overflow:visible" width="{size}" height="{size}"><text x="{size/2}" y="{size*.8}" text-anchor="middle" '
            f'font-size="{size}" style="font-family:{font};font-style:{"italic" if italic else "normal"}" {st}>{ch}</text></svg>')
def FAN(col):
    s = ''
    for a in (15, 30, 45, 60):
        t = math.tan(math.radians(a))
        s += f'<line x1="40" y1="1040" x2="{40+1000/t if a>45 else 1880}" y2="{1040-1840*t if a<=45 else 40}" stroke="{col}" stroke-width="1" opacity=".16"/><text x="180" y="{1040-140*t-6:.0f}" font-size="15" fill="{col}" opacity=".45">{a}°</text>'
    return SVG(s)
def VDIM(x, y1, y2, label, col=INK, lx=None, ly=None, kind='pa'):
    """Чертёжная размерная линия с засечками и плашкой (×10, +19%)."""
    lx = x + 18 if lx is None else lx; ly = (y1 + y2) / 2 - 18 if ly is None else ly
    s = f'<line x1="{x}" y1="{y1}" x2="{x}" y2="{y2}" stroke="{col}" stroke-width="1.5"/>'
    s += ''.join(f'<line x1="{x-12}" y1="{y}" x2="{x+12}" y2="{y}" stroke="{col}" stroke-width="1.5"/><line x1="{x-8}" y1="{y+8}" x2="{x+8}" y2="{y-8}" stroke="{col}" stroke-width="1.5"/>' for y in (y1, y2))
    return SVG(s) + P(label, kind, 28, int(lx), int(ly))
def RINGS(): return SVG(f'<circle cx="960" cy="560" r="470" fill="none" stroke="{FG_N}" opacity=".18"/><circle cx="960" cy="560" r="330" fill="none" stroke="{FG_N}" opacity=".12"/>')

def BARS(groups, x=140, y=300, w=1640, h=480, vmax=None, theme='paper', bw=None, fmt=lambda v: f'{v:g}'.replace('.', ','), colors=None, hi=None, labels_size=26):
    """Столбики. groups = [(подпись, [v1, v2, ...]), ...]; в группе 1–3 серии: чёрная/светлая, акцент, акцент-тёмный.
    hi = индекс группы, которую закрасить акцентом целиком (наш результат)."""
    fg = fg_of(theme); n = len(groups); k = max(len(v) for _, v in groups)
    vmax = vmax or max(max(v) for _, v in groups) * 1.1
    colors = colors or [fg, ACC, ACC_D][:k]
    gw = w / n; bw = bw or min(110, (gw - 40) / k)
    o = ''
    for i, (lab, vals) in enumerate(groups):
        gx = x + i * gw + (gw - bw * k - 8 * (k - 1)) / 2
        for j, v in enumerate(vals):
            bh = h * v / vmax; rx = gx + j * (bw + 8); c = ACC if hi == i else colors[j]
            o += f'<rect x="{rx:.0f}" y="{y+h-bh:.0f}" width="{bw:.0f}" height="{bh:.0f}" fill="{c}"/><text x="{rx+bw/2:.0f}" y="{y+h-bh-12:.0f}" text-anchor="middle" font-size="24" fill="{fg}">{fmt(v)}</text>'
        for li, line in enumerate(str(lab).split('\n')):
            o += f'<text x="{x+i*gw+gw/2:.0f}" y="{y+h+38+li*30}" text-anchor="middle" font-size="{labels_size}" fill="{fg}">{line}</text>'
    o += f'<line x1="{x}" y1="{y+h}" x2="{x+w}" y2="{y+h}" stroke="{fg}" stroke-width="2"/>'
    return SVG(o)
def LINE_CHART(series, xs, x=140, y=300, w=1640, h=460, vmax=100, theme='paper', ticks=(0, 25, 50, 75, 100)):
    """series = [(значения, 'main'|'ref')]: main — акцент с точками и подписями, ref — пунктир."""
    fg = fg_of(theme); n = len(xs)
    X = lambda j: x + j * w / (n - 1); Y = lambda v: y + h - h * v / vmax
    o = ''.join(f'<line x1="{x}" y1="{Y(v):.0f}" x2="{x+w}" y2="{Y(v):.0f}" stroke="{fg}" opacity=".12"/><text x="{x-14}" y="{Y(v)+7:.0f}" text-anchor="end" font-size="20" fill="{fg}" opacity=".5">{v}</text>' for v in ticks)
    for vals, kind in series:
        pts = ' '.join(f'{X(j):.0f},{Y(v):.0f}' for j, v in enumerate(vals))
        if kind == 'ref':
            o += f'<polyline fill="none" stroke="{fg}" stroke-width="3" stroke-dasharray="8 8" points="{pts}"/>'
        else:
            o += f'<polyline fill="none" stroke="{ACC}" stroke-width="7" points="{pts}"/>'
            for j, v in enumerate(vals):
                o += f'<circle cx="{X(j):.0f}" cy="{Y(v):.0f}" r="11" fill="{ACC}" stroke="{PAPER if theme not in DARK else NIGHT}" stroke-width="4"/><text x="{X(j):.0f}" y="{Y(v)-24:.0f}" text-anchor="middle" font-size="24" fill="{fg}">{v}</text>'
    o += ''.join(f'<text x="{X(j):.0f}" y="{y+h+40}" text-anchor="middle" font-size="20" fill="{fg}" opacity=".6">{t}</text>' for j, t in enumerate(xs))
    return SVG(o)
def TIMELINE(rows, events, active, x0=520, x1=1800, y0=300, dy=110, tmax=None, unit='минуты от начала', theme='paper', tag=None):
    """Дорожки процесса (как «Поиск/Чтение/Патч/Тест» в XI). events[row] = [(t, ok), ...]; active — подсвеченная дорожка."""
    fg = fg_of(theme); tmax = tmax or max(t for ev in events for t, _ in ev) * 1.05; sc = (x1 - x0) / tmax
    dim = '#C9CAD2' if theme not in DARK else 'rgba(236,236,242,.3)'
    o = ''
    for i, lab in enumerate(rows):
        y = y0 + i * dy; seen = i <= active
        o += T(140, y - 30, lab, 50, extra=f'opacity:{1 if seen else .35}') + HLINE(x0, y, x1 - x0)
        for t, ok in events[i]:
            c = ACC if i == active else (fg if seen else dim)
            o += f'<div class="a" style="left:{x0+t*sc-10:.0f}px;top:{y-10}px;width:20px;height:20px;border-radius:50%;{"background:"+c if ok else "border:3px solid "+c}"></div>'
    ay = y0 + len(rows) * dy - 30
    o += f'<div class="a" style="left:{x0}px;top:{ay}px;width:{x1-x0}px;height:2px;background:var(--fg);opacity:.5"></div>'
    step = max(1, round(tmax / 6 / 5) * 5)
    for m in range(0, int(tmax) + 1, step): o += T(x0 + m * sc - 12, ay + 12, str(m), 20, cls='mut')
    o += T(x0 + (x1 - x0) / 2 - 200, ay + 44, unit, 20, cls='mut')
    if tag and events[active]:
        o += P(tag, 'pk' if theme not in DARK else 'pw', 28, int(x0 + events[active][0][0] * sc), y0 + active * dy - 70)
    return o
def TABLE(cols, rows, x_lab=140, x0=700, cw=216, y0=230, rh=82, hl_col=0, theme='paper'):
    """Сравнение с аналогами: да → акцент, нет → чёрная, иное → обводка. Колонка hl_col подсвечена."""
    tab = f'<div class="a" style="left:{x0+hl_col*cw}px;top:{y0-80}px;width:{cw}px;height:{70+len(rows)*rh}px;background:rgba(139,156,255,.25)"></div>'
    tab += ''.join(T(x0 + j * cw + 14, y0 - 60, c, 28) for j, c in enumerate(cols))
    for i, (lab, vals) in enumerate(rows):
        y = y0 + i * rh
        tab += T(x_lab, y + 14, lab, 32) + HLINE(x_lab, y + rh - 10, 1780 - x_lab, .12)
        for j, v in enumerate(vals):
            k = 'pa' if v in ('да', 'yes') else ('pk' if v in ('нет', 'no') else 'po')
            if theme in DARK and k == 'pk': k = 'pw'
            tab += P(v, k, 26, x0 + j * cw + 14, y + 16)
    return tab

def rulers():
    out = ''
    for i, x in enumerate(range(40, 1881, 200)):
        out += f'<span class="rl" style="left:{x+4}px;top:22px">{i*5}</span><span class="rl" style="left:{x+4}px;top:1044px">{i*5}</span>'
    for i, y in enumerate(range(40, 1041, 200)):
        out += f'<span class="rl" style="left:14px;top:{y+2}px">{i*5}</span><span class="rl" style="left:1890px;top:{y+2}px">{i*5}</span>'
    return out

# ---------- колода ----------
class Deck:
    def __init__(self, title):
        self.title = title; self.S = []
    def slide(self, theme, title, box, body, fan=False, no=None):
        """theme: night | paper | tint | deep. title='' — без шапки (обложка, разделы). no — свой номер (напр. 'A1')."""
        self.S.append((theme, title, box, body, fan, no))
    def divider(self, no, word, sub, art='', theme='night'):
        self.slide(theme, '', '', art + P(no, 'pa', 64, 140, 300) + T(130, 380, word, 210, cls='w') + T(140, 700, sub, 40, cls='mut', extra='line-height:1.35;width:900px'))
    def build(self, out_dir):
        os.makedirs(os.path.join(out_dir, 'assets'), exist_ok=True)
        shutil.copytree(os.path.join(SKILL, 'fonts', 'martian'), os.path.join(out_dir, 'fonts', 'martian'), dirs_exist_ok=True)
        for f in os.listdir(os.path.join(SKILL, 'assets')):
            dst = os.path.join(out_dir, 'assets', f)
            if not os.path.exists(dst): shutil.copy(os.path.join(SKILL, 'assets', f), dst)
        html, num = [], 0
        for theme, title, box, body, fan, no in self.S:
            if no is None and title:
                num += 1; no = f'{num:02d}'
            t = ''
            if title:
                t = f'<div class="ttl"><span><span class="no">{no or ""}</span> {title}</span>' + (f'<span class="box">{box}</span>' if box else '') + '</div>'
            html.append(f'<section class="s {theme}">{rulers()}{FAN(fg_of(theme)) if fan else ""}{body}{t}</section>')
        doc = f'<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>{self.title}</title><style>{CSS}</style></head><body>\n' + '\n'.join(html) + \
              '\n<script>var n=+location.hash.slice(1);if(n){document.querySelectorAll(".s").forEach((e,i)=>{if(i+1!=n)e.style.display="none"})}</script></body></html>'
        open(os.path.join(out_dir, 'index.html'), 'w', encoding='utf8').write(doc)
        print(len(html), 'slides →', os.path.join(out_dir, 'index.html'))
