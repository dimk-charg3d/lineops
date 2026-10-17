# Шестая партия: настоящие фото — белый конь (MichaelMaggs, CC BY-SA 2.5) и деревянные песочные часы (S Sepp, CC BY-SA 3.0).
import os, sys, numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xi_skill'))
import art
from PIL import Image, ImageOps, ImageFilter
OUT = 'assets/'

def biggest(mask):
    """Оставить крупнейшую связную область (заливка от центра масс)."""
    from collections import deque
    H, W = mask.shape; seen = np.zeros_like(mask, bool); best = None
    ys, xs = np.nonzero(mask[::4, ::4])
    for y0, x0 in zip(ys * 4, xs * 4):
        if seen[y0, x0] or not mask[y0, x0]: continue
        q = deque([(y0, x0)]); seen[y0, x0] = True; comp = []
        while q:
            y, x = q.popleft(); comp.append((y, x))
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                v, u = y + dy, x + dx
                if 0 <= v < H and 0 <= u < W and mask[v, u] and not seen[v, u]: seen[v, u] = True; q.append((v, u))
        if best is None or len(comp) > len(best): best = comp
    out = np.zeros_like(mask, bool)
    if best: yy, xx = zip(*best); out[list(yy), list(xx)] = True
    return out

def soften(m, r=3):
    im = Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.MedianFilter(7)).filter(ImageFilter.GaussianBlur(r))
    return np.asarray(im, float) / 255


# 1. конь: чёрный Staunton-конь (MichaelMaggs, CC BY-SA 2.5): фигура тёмная, доска светлая и пёстрая
# дырки внутри фигуры (тени, блики) заливаем: всё, что не достижимо снаружи
def fill_holes(m):
    from collections import deque
    H, W = m.shape; out = np.zeros_like(m, bool); q = deque()
    for y in range(H):
        for x in (0, W - 1): q.append((y, x))
    for x in range(W):
        for y in (0, H - 1): q.append((y, x))
    while q:
        y, x = q.popleft()
        if out[y, x] or m[y, x]: continue
        out[y, x] = True
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            v, u = y + dy, x + dx
            if 0 <= v < H and 0 <= u < W and not out[v, u] and not m[v, u]: q.append((v, u))
    return ~out
im = Image.open('photos/knight.jpg').convert('RGB'); im = im.resize((560, int(560 * im.size[1] / im.size[0])), Image.LANCZOS)
hsv = np.asarray(im.convert('HSV'), float) / 255; g = np.asarray(ImageOps.grayscale(im), float) / 255
raw = ((hsv[..., 1] < .40) & (g > .35)) | (g > .70)
raw = Image.fromarray((raw * 255).astype(np.uint8)).filter(ImageFilter.MedianFilter(7)).filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(5))
piece = fill_holes(biggest(np.asarray(raw, float) > 127))
mk = soften(piece, 1.5)
gg = np.asarray(ImageOps.autocontrast(ImageOps.grayscale(im), cutoff=1), float) / 255
d = np.clip((1 - gg) * 1.7 + .05, 0, 1) ** 1.1 * mk                  # объём из фотографии: тени гуще, света — бумага
art.stipple(d, OUT + 'dots_knight.png', sc=2, col=(10, 10, 16))
Image.fromarray((piece * 255).astype(np.uint8)).save('exp_knight_mask.png')

# 2. песочные часы на белом фоне: фон убираем, предмет — светлыми точками на тёмном
im = Image.open('photos/hourglass.jpg').convert('RGB'); im = im.resize((420, int(420 * im.size[1] / im.size[0])), Image.LANCZOS)
g = np.asarray(ImageOps.grayscale(im), float) / 255
obj = fill_holes(biggest(g < .9)); obj[int(obj.shape[0] * .905):, :] = False
mk = soften(obj, 1.5)
a = np.clip(.18 + .95 * g, 0, 1) ** 1.2 * mk
art.stipple(a, OUT + 'art_hourglass.png', sc=2)
print('ok')
