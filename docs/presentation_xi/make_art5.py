# Пятая партия: нос SSJ-100 в фас, песочные часы, шахматный конь.
import os, sys, numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xi_skill'))
import art
from PIL import Image, ImageOps, ImageDraw, ImageFont, ImageFilter
from artlib import feather
OUT = 'assets/'
rng = np.random.default_rng(31)

# 1. Superjet 100 в фас (SuperJet International, CC BY-SA 2.0): облака вырезаны, самолёт по контуру — точками
im = Image.open('photos/ssj_front.jpg').convert('RGB'); K = im.size[0] / 900          # контур размечен на превью 900 px
mask = Image.new('L', im.size, 0); dr = ImageDraw.Draw(mask)
P_ = lambda pts: [(x * K, y * K) for x, y in pts]
dr.ellipse(P_([(378, 312), (510, 458)]), fill=255)                                    # фюзеляж
dr.polygon(P_([(453, 315), (458, 180), (465, 315)]), fill=255)                         # киль
dr.polygon(P_([(40, 345), (55, 354), (300, 402), (390, 420), (390, 390), (290, 384)]), fill=255)
dr.polygon(P_([(872, 342), (858, 352), (600, 400), (500, 418), (500, 390), (592, 381)]), fill=255)
dr.polygon(P_([(330, 326), (450, 336), (450, 342), (330, 331)]), fill=255)
dr.polygon(P_([(595, 324), (500, 335), (500, 341), (595, 329)]), fill=255)
for cx, cy in ((294, 444), (606, 441)): dr.ellipse(P_([(cx - 38, cy - 36), (cx + 38, cy + 36)]), fill=255)
for px in (300, 600): dr.rectangle(P_([(px - 8, 395), (px + 8, 412)]), fill=255)
mask = mask.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(2))
box = (int(30 * K), int(170 * K), int(885 * K), int(490 * K))
im, mask = im.crop(box), mask.crop(box)
im = im.resize((1100, int(1100 * im.size[1] / im.size[0])), Image.LANCZOS); mask = mask.resize(im.size, Image.LANCZOS)
g = np.asarray(ImageOps.autocontrast(ImageOps.grayscale(im), cutoff=1), float) / 255
mk = np.asarray(mask, float) / 255
a = np.clip(.15 + .9 * g, 0, 1) ** 1.3 * mk
halo = np.asarray(mask.filter(ImageFilter.GaussianBlur(18)), float) / 255 * .1          # лёгкая пыль вокруг контура
art.stipple(np.clip(a + halo * (1 - mk), 0, 1), OUT + 'art_ssj.png', sc=2)

# 2. песочные часы: колбы, песок почти пересыпался
N = 800; y, x = np.mgrid[0:N, 0:N].astype(float); cx = N / 2
a = np.zeros((N, N)); top, mid, bot = 110, 400, 690
half = lambda yy: np.where(yy < mid, 30 + 220 * np.abs((yy - mid) / (mid - top)) ** .8, 30 + 220 * np.abs((yy - mid) / (bot - mid)) ** .8)
inside = (y > top) & (y < bot) & (np.abs(x - cx) < half(y))
edge = inside & (np.abs(x - cx) > half(y) - 10)
light = np.clip(1.1 - np.abs(x - cx + 70) / 260, .3, 1)
a = np.where(inside, .1 * light, a); a = np.where(edge, .75 * light, a)
sand_top = inside & (y > 300) & (y < mid)                             # мало песка сверху
sand_bot = inside & (y > 560) & (np.abs(x - cx) < (y - 560) * 1.6 + 8)  # горка внизу
stream = (np.abs(x - cx) < 4) & (y >= mid - 5) & (y < 600)
a = np.where(sand_top | sand_bot, .85, a); a = np.where(stream, .95, a)
for yy in (top - 40, bot):
    a = np.where((y > yy) & (y < yy + 40) & (np.abs(x - cx) < 300), .6 * light, a)
for sx in (cx - 280, cx + 262):
    a = np.where((x > sx) & (x < sx + 18) & (y > top) & (y < bot), .5 * light, a)
art.stipple(np.clip(a, 0, 1), OUT + 'art_hourglass.png', sc=1)

# 3. шахматный конь ♞ из шрифта DejaVu Sans → тёмные точки (как Эйнштейн)
f = ImageFont.truetype('/usr/share/fonts/TTF/DejaVuSans.ttf', 640)
m = Image.new('L', (700, 760), 0); ImageDraw.Draw(m).text((20, -40), '♞', font=f, fill=255)
mm = np.asarray(m, float) / 255
sh = art.shade(mm, .3, .2, .35)
art.stipple(np.clip(sh * 1.1, 0, 1), OUT + 'dots_knight.png', sc=1, col=(10, 10, 16))
print('ok')
