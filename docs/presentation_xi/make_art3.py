# Третья партия: сирена AOG (точечная печать) и большой ASCII-самолёт сверху для «базового потока».
import os, sys, numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xi_skill'))
import art
from PIL import Image, ImageDraw
OUT = 'assets/'
_R = [(50, 1), (52.6, 4), (54, 10), (54, 37), (66, 44.5), (66, 41.5), (70, 41.5), (70, 47), (95, 59), (95, 64.5),
      (54, 55), (53.4, 79), (66, 88), (66, 92.5), (52.4, 89.5), (50, 97)]
POLY = _R + [(100 - x, y) for x, y in reversed(_R[1:-1])]

# 1. сирена: купол-маячок на основании, лучи в стороны
N = 700; y, x = np.mgrid[0:N, 0:N].astype(float)
cx, cy = 350, 400
a = np.zeros((N, N))
r = np.hypot((x - cx) / 130, (y - cy) / 150)
dome = (r < 1) & (y < cy)
a = np.where(dome, .35 + .6 * np.clip(1.1 - np.hypot((x - cx + 45) / 120, (y - cy + 90) / 120), 0, 1), a)   # блик слева сверху
a = np.where(dome & (np.abs(x - cx) < 14), .95, a)                                                         # лампа-нить
band = (np.abs(x - cx) < 175) & (y >= cy) & (y < cy + 40)
a = np.where(band, .55, a)
base = (np.abs(x - cx) < 150) & (y >= cy + 40) & (y < cy + 110)
a = np.where(base, .3 + .25 * (1 - (y - cy - 40) / 70), a)
a = np.where((np.abs(x - cx) < 30) & (y > cy - 175) & (y < cy - 150), .8, a)                               # верхняя шапка
# лучи
ang = np.degrees(np.arctan2(y - (cy - 70), x - cx))
for a0 in (0, 180):
    d = np.abs(((ang - a0 + 180) % 360) - 180)
    ray = (d < 13) & (np.hypot(x - cx, y - cy + 70) > 150)
    a = np.where(ray & (a == 0), .35 * np.clip(1 - (np.hypot(x - cx, y - cy + 70) - 150) / 200, 0, 1), a)
art.stipple(np.clip(a, 0, 1), OUT + 'art_siren.png', sc=1)

# 2. самолёт сверху, нос вверх, ASCII (тёмные знаки для бумаги)
cols, cw, ch = 72, 10, 17
H = int(cols * cw / ch * 1.0)
m = art.poly_mask(POLY, cols * cw, cols * cw, box=100, scale=.98)
m = art.shade(m, .32, .25, .55)
art.ascii_art(m, OUT + 'ascii_plane_top.png', cols=cols, col=(10, 10, 16))
print('ok')

# 3. Эйнштейн монохромом: ч/б фото с растворёнными краями (альфа), для левой части светлого слайда
from PIL import ImageOps
g = ImageOps.autocontrast(ImageOps.grayscale(Image.open('photos/einstein.jpg')), cutoff=1)
W0, H0 = g.size; g = g.crop((int(W0 * .08), 0, int(W0 * .92), int(H0 * .92)))
W0, H0 = g.size; g = g.resize((900, int(900 * H0 / W0)), Image.LANCZOS)
d = 1 - np.asarray(g, float) / 255                                  # тёмное фото → плотность краски
H, W = d.shape; yy, xx = np.mgrid[0:H, 0:W]
fade = np.clip((1 - np.hypot((xx / W - .5) / .52, (yy / H - .42) / .6)) / .3, 0, 1)
alpha = np.clip(d * 1.1, 0, 1) * fade
rgba = np.zeros((H, W, 4), np.uint8); rgba[..., :3] = 10; rgba[..., 3] = (alpha * 255).astype(np.uint8)
Image.fromarray(rgba).save(OUT + 'mono_einstein.png')
print('ok3')
