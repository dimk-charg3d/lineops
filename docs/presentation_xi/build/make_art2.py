# Вторая партия арта: ровная турбина, ASCII-фоны (мозг, Эйнштейн, иконки стека, биткоин), шумные логотипы обложки.
import os, sys, subprocess, io, numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xi_skill'))
import art
from PIL import Image, ImageOps, ImageFilter
OUT = 'assets/'
INKC, LIGHTC = (10, 10, 16), (236, 236, 242)

def svg_alpha(path, w):
    png = subprocess.check_output(['rsvg-convert', '-w', str(w), path])
    im = Image.open(io.BytesIO(png)).convert('RGBA')
    return im

# 1. турбина анфас, строго круглая: обечайка, 24 саблевидные лопатки, кок со спиралью
N = 1000; y, x = np.mgrid[0:N, 0:N] / N - .5; r = np.hypot(x, y) * 2; phi = np.arctan2(y, x)
light = np.clip(1.1 - np.hypot(x + .18, y + .22) * 1.25, .3, 1)
a = np.zeros((N, N))
t = np.clip((r - .88) / .12, 0, 1)
a = np.where((r > .88) & (r < 1), (.5 + .5 * np.sin(t * np.pi)) * light, a)
a = np.where((r > .845) & (r <= .88), .04, a)
B, rh, rt = 24, .25, .845
rr = np.clip(r - rh, 0, None)
loc = ((phi - .55 * rr ** 1.3) * B / (2 * np.pi)) % 1
bl = np.where(loc < .05, .03, .2 + .72 * (loc - .05) / .95) * (.7 + .3 * np.clip(rr / (rt - rh), 0, 1))
a = np.where((r >= rh) & (r <= rt), bl * light, a)
a = np.where((r > .23) & (r < rh), .08, a)
dome = np.sqrt(np.clip(1 - (r / .23) ** 2, 0, 1)); spiral = (((phi + r * 16) / (2 * np.pi)) % 1) < .16
a = np.where(r <= .23, (.22 + .55 * dome) * light + np.where(spiral & (r > .04), .3, 0), a)
a = np.where(r < .025, 1, a)
art.stipple(np.clip(a, 0, 1) ** 1.1, OUT + 'art_engine.png', sc=1)

# 2. мозг: гравюра PSM V46 D167 (PD) → ASCII тёмными знаками для светлого слайда
g = np.asarray(ImageOps.autocontrast(ImageOps.grayscale(Image.open('photos/brain.jpg')), cutoff=2), float) / 255
d = np.clip((1 - g - .12) * 1.6, 0, 1)
art.ascii_art(np.clip(d * 1.5, 0, 1), OUT + 'ascii_brain.png', cols=150, col=INKC)

# 3. Эйнштейн (O. J. Turner, 1947, PD) → ASCII, фон фото убран
g = np.asarray(ImageOps.autocontrast(ImageOps.grayscale(Image.open('photos/einstein.jpg')), cutoff=1), float) / 255
H, W = g.shape; yy, xx = np.mgrid[0:H, 0:W]
fade = np.clip((1 - np.hypot((xx / W - .5) / .5, (yy / H - .45) / .62)) / .25, 0, 1)
e = np.where(g < .1, 0, np.clip((1 - g) * 1.25, 0, 1)) * fade
art.ascii_art(e, OUT + 'ascii_einstein.png', cols=120, col=INKC, ramp=" .:-=+*#%@")

# 4. иконки стека и биткоин → ASCII
for n in ['react', 'typescript', 'vite', 'nodedotjs', 'docker', 'sqlite', 'telegram', 'tailwindcss', 'nginx', 'githubactions', 'vitest', 'python', 'bitcoin']:
    im = svg_alpha(f'icons/{n}.svg', 400)
    al = np.asarray(im, float)[..., 3] / 255
    big = n == 'bitcoin'
    art.ascii_art(al, OUT + f'ascii_{n}.png', cols=110 if big else 34, col=LIGHTC if big else INKC, ramp=" .:-=+*#%@" if big else " .:+#@")
art.ascii_art(np.asarray(svg_alpha('icons/python.svg', 600), float)[..., 3] / 255, OUT + 'ascii_python_big.png', cols=80, col=INKC, ramp=' .:-=+*#%@')

# 5. обложка: логотипы точечной печатью. LineOps — синие части акцентом, белые светлыми точками
def stipple_rgba(im, out, sc=2, dens=1.0, split_blue=False, noise=.0):
    arr = np.asarray(im, float) / 255; al = arr[..., 3]
    lum = arr[..., :3].mean(axis=2)
    rng = np.random.default_rng(3)
    halo = np.asarray(Image.fromarray((al * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(14)), float) / 255
    p = np.clip(al * dens * (.75 + .25 * rng.random(al.shape)), 0, 1) + halo * noise
    dot = p > rng.random(al.shape)
    o = np.zeros((*al.shape, 4), np.uint8)
    if split_blue:
        blue = (arr[..., 2] > arr[..., 0] + .25) & (al > .3)
        o[dot & blue] = (139, 156, 255, 255); o[dot & ~blue] = (*LIGHTC, 255)
    else:
        o[dot] = (*LIGHTC, 255)
    Image.fromarray(o).resize((al.shape[1] * sc, al.shape[0] * sc), Image.NEAREST).save(out)

lock = Image.open('../../brand/lockup-on-dark.png').convert('RGBA')
la = np.asarray(lock, float); bgmask = (la[..., :3].max(axis=2) < 40)          # тёмная подложка локапа → прозрачная
la[..., 3] = np.where(bgmask, 0, la[..., 3]); lock = Image.fromarray(la.astype(np.uint8))
lock = lock.resize((720, int(720 * lock.size[1] / lock.size[0])), Image.LANCZOS)
stipple_rgba(lock, OUT + 'logo_lineops.png', sc=2, dens=.62, split_blue=True, noise=.16)
dp = svg_alpha('icons/dvizhenie-pervyh.svg', 125); dpa = np.asarray(dp, float); dpa[..., :3] = 255; stipple_rgba(Image.fromarray(dpa.astype(np.uint8)), OUT + 'logo_dp.png', sc=2, dens=.9, noise=.14)
af = svg_alpha('icons/aeroflot.svg', 250); afa = np.asarray(af, float); afa[..., :3] = 255; stipple_rgba(Image.fromarray(afa.astype(np.uint8)), OUT + 'logo_aeroflot.png', sc=2, dens=.95, noise=.14)
print('ok')
