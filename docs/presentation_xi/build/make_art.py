# Точечные иллюстрации колоды из фото (CC / общественное достояние, список — в приложении A6).
# python3 make_art.py  → assets/art_*.png. Только светлые точки на прозрачном: кладутся на тёмный фон.
import os, sys, numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xi_skill'))
import art
from PIL import Image, ImageFilter
from artlib import prep, lum, feather
OUT = 'assets/'

# 1. двигатель ПД-14 (фото В. Кузьмина, MAKS-2015): диск вентилятора со «спиннером»
im = prep('photos/pd14.jpg', (.27, .03, .73, .97), 760); a = lum(im); H, W = a.shape
m = feather(a.shape, .5, .5, .5, .5 * W / H, .16)
art.stipple(np.clip(a * 1.25, 0, 1) ** .5 * m, OUT + 'art_engine.png', sc=2)

# 2. инженер в воздухозаборнике. Надпись на спине закрашена размытием: опознавательных знаков нет
im = prep('photos/engine_engineer.jpg', (.05, 0, .95, 1), 900)
W0, H0 = im.size
box = (int(W0 * .36), int(H0 * .36), int(W0 * .66), int(H0 * .52))
im.paste(im.crop(box).filter(ImageFilter.GaussianBlur(14)), box)
a = lum(im); H, W = a.shape; m = feather(a.shape, .5, .5, .5, .5 * W / H, .08)
a = np.clip((a - .12) * 1.35, 0, 1) ** 1.5
art.stipple(a * m, OUT + 'art_engineer.png', sc=2)

# 3. инженер в жилете у шасси на перроне: небо вырезано по цвету, жилет подсвечен по цвету
from PIL import ImageOps
im = prep('photos/pusher.jpg', (0, 0, 1, 1), 1100); H, W = im.size[1], 1100
g = np.asarray(ImageOps.autocontrast(ImageOps.grayscale(im), cutoff=1), float) / 255
hsv = np.asarray(im.convert('HSV'), float) / 255; hue, sat, val = hsv[..., 0] * 360, hsv[..., 1], hsv[..., 2]
def soft(mask, mx=0, bl=2):
    img = Image.fromarray((mask * 255).astype(np.uint8))
    if mx: img = img.filter(ImageFilter.MaxFilter(mx))
    return np.asarray(img.filter(ImageFilter.GaussianBlur(bl)), float) / 255
sky = soft(((hue > 180) & (hue < 260) & (sat > .12)).astype(float), 3)
vest = soft(((hue > 40) & (hue < 110) & (sat > .45) & (val > .5)).astype(float))
a = np.clip(np.clip(g * (1 - sky * .97), 0, 1) * 1.15 + vest * .3, 0, 1) ** 1.5
art.stipple(a * feather(a.shape, .5, .5, .52, .52 * W / H, .5), OUT + 'art_apron.png', sc=2)
print('ok')
