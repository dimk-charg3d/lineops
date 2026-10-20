# Четвёртая партия: гермошлем ГШ-6, эмодзи 🤯, Эйнштейн точечной печатью, космонавт из XI FFINAL.
import os, sys, numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xi_skill'))
import art
from PIL import Image, ImageOps
from artlib import feather
OUT = 'assets/'
rng = np.random.default_rng(21)

def lum(im): return np.asarray(ImageOps.autocontrast(ImageOps.grayscale(im), cutoff=1), float) / 255

# 1. гермошлем ГШ-6 (Stahlkocher, CC BY-SA 3.0): светлый фон убираем, шлем — точками на тёмном
im = Image.open('photos/gsh6.jpg').convert('RGB'); im = im.resize((900, int(900 * im.size[1] / im.size[0])), Image.LANCZOS)
g = lum(im); hsv = np.asarray(im.convert('HSV'), float) / 255
bg = (g > .8) & (hsv[..., 1] < .08)                                   # почти белый ненасыщенный фон
from PIL import ImageFilter
bgm = np.asarray(Image.fromarray((bg * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(5)).filter(ImageFilter.GaussianBlur(3)), float) / 255
a = np.clip(g * 1.05, 0, 1) ** .9 * (1 - bgm)
a = np.clip(a + rng.normal(0, .06, a.shape) * (a > .05), 0, 1)
art.stipple(a, OUT + 'art_helmet.png', sc=2)

# 2. эмодзи 🤯 (Noto Emoji, Apache 2.0): яркость → точки, взрыв — акцентом
em = Image.open('photos/emoji_mindblown.png').convert('RGBA').resize((520, 520), Image.LANCZOS)
arr = np.asarray(em, float) / 255; al = arr[..., 3]
l = arr[..., :3].mean(axis=2)
p = np.clip((.12 + .8 * l ** 1.4) * al, 0, 1)
dot = p > rng.random(al.shape)
o = np.zeros((*al.shape, 4), np.uint8)
yy = np.mgrid[0:al.shape[0], 0:al.shape[1]][0] / al.shape[0]
cloud = (l > .8) & (yy < .42)                                        # облако взрыва над головой — акцентом
o[dot] = (236, 236, 242, 255); o[dot & cloud] = (139, 156, 255, 255)
Image.fromarray(o).resize((1040, 1040), Image.NEAREST).save(OUT + 'art_mindblown.png')

# 3. Эйнштейн точечной печатью, тёмные точки для светлого слайда, с растворёнными краями
g = ImageOps.autocontrast(ImageOps.grayscale(Image.open('photos/einstein.jpg')), cutoff=1)
W0, H0 = g.size; g = g.crop((int(W0 * .08), 0, int(W0 * .92), int(H0 * .92)))
W0, H0 = g.size; g = g.resize((500, int(500 * H0 / W0)), Image.LANCZOS)
d = 1 - np.asarray(g, float) / 255; H, W = d.shape; yy, xx = np.mgrid[0:H, 0:W]
fade = np.clip((1 - np.hypot((xx / W - .5) / .46, (yy / H - .5) / .52)) / .35, 0, 1)
art.stipple(np.clip(d * 1.15, 0, 1) ** 1.05 * fade, OUT + 'dots_einstein.png', sc=2, col=(10, 10, 16))

# 4. космонавт из XI FFINAL (готовая точечная печать) — только увеличить без сглаживания
a = Image.open('photos/astronaut_ffinal.png').convert('RGBA')
a.resize((a.size[0] * 3, a.size[1] * 3), Image.NEAREST).save(OUT + 'art_astronaut.png')
print('ok')
