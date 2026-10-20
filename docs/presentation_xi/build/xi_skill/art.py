# Растровый арт для XI-колод: точечная печать, ASCII, зерно. Только numpy + Pillow.
# python3 art.py demo <out_dir>  — показать все режимы на встроенной фигуре.
import os, sys, numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps
SKILL = os.path.dirname(os.path.abspath(__file__))
FONT = os.path.join(SKILL, 'fonts', 'JetBrainsMono[wght].ttf')
rng = np.random.default_rng(7)
LIGHT = (240, 242, 250)

def load_gray(path, crop=None, size=None):
    """Фото → массив 0..1. crop=(x0,y0,x1,y1) в долях кадра, size=(w,h)."""
    g = ImageOps.grayscale(Image.open(path).convert('RGB'))
    if crop:
        W, H = g.size; g = g.crop((int(W * crop[0]), int(H * crop[1]), int(W * crop[2]), int(H * crop[3])))
    if size: g = g.resize(size, Image.LANCZOS)
    return np.asarray(g, float) / 255

def poly_mask(points, W, H, box=100, scale=1.0, angle=0, cx=.5, cy=.5):
    """Силуэт из многоугольника в системе box×box (центр box/2) → маска W×H. angle — по часовой, градусы."""
    im = Image.new('L', (W, H), 0); d = ImageDraw.Draw(im)
    a = np.radians(angle); ca, sa = np.cos(a), np.sin(a); s = min(W, H) * scale / box
    d.polygon([(cx * W + ((x - box / 2) * ca - (y - box / 2) * sa) * s, cy * H + ((x - box / 2) * sa + (y - box / 2) * ca) * s) for x, y in points], fill=255)
    return np.asarray(im, float) / 255

def shade(a, lx=.3, ly=.2, lo=.18):
    """Объём: свет из точки (lx, ly) в долях кадра."""
    H, W = a.shape; y, x = np.mgrid[0:H, 0:W]
    return a * np.clip(1.15 - np.hypot(x / W - lx, y / H - ly) * 1.3, lo, 1)

def stipple(a, out, sc=2, col=LIGHT, gamma=1.0, circle=None):
    """Точечная печать (планеты, силуэты): точка там, где яркость > случайного порога. Прозрачный PNG."""
    a = np.clip(a, 0, 1) ** gamma
    dot = a > rng.random(a.shape)
    if circle:
        H, W = a.shape; yy, xx = np.mgrid[0:H, 0:W]; dot &= np.hypot(xx - W / 2, yy - H / 2) < min(W, H) / 2 * circle
    arr = np.zeros((*a.shape, 4), np.uint8); arr[dot] = (*col, 255)
    Image.fromarray(arr).resize((a.shape[1] * sc, a.shape[0] * sc), Image.NEAREST).save(out)

def ascii_art(a, out, cols=100, cw=10, ch=17, ramp=" .:-=+*#%@", col=(235, 236, 245), size=16):
    """ASCII-портрет. a — массив яркости ЛЮБОГО размера: пересэмплируется с учётом ячейки cw×ch (иначе фигура вытянется)."""
    H, W = a.shape; rows = int(cols * H / W * cw / ch)
    sm = np.asarray(Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).resize((cols, rows), Image.LANCZOS), float) / 255
    f = ImageFont.truetype(FONT, size)
    im = Image.new('RGBA', (cols * cw, rows * ch), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    for r in range(rows):
        for q in range(cols):
            v = sm[r, q]
            if v < .05: continue
            d.text((q * cw, r * ch), ramp[min(len(ramp) - 1, int(v * len(ramp)))], font=f, fill=(*col, int(120 + 135 * v)))
    im.save(out)

def grain(a, out, contrast=1.25, noise=.09, black=.08):
    """Фото-обложка (полоса 1920×600) или фон: контраст + зерно, ч/б JPEG."""
    a = np.clip((a - black) * contrast, 0, 1) + rng.normal(0, noise, a.shape)
    Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).save(out, quality=90)

def sphere(n=520):
    """Запасная «планета», если нет фото: шар с кратерами из шума."""
    y, x = np.mgrid[0:n, 0:n] / n - .5; r = np.hypot(x, y)
    a = np.clip(1 - r * 2, 0, 1) ** .35 * (r < .5)
    lit = np.clip(.95 - np.hypot(x + .18, y + .18) * 1.4, .15, 1)
    tex = np.asarray(Image.fromarray((rng.random((n // 16, n // 16)) * 255).astype(np.uint8)).resize((n, n), Image.BICUBIC), float) / 255
    return a * lit * (.75 + .35 * tex)

if __name__ == '__main__' and len(sys.argv) > 2 and sys.argv[1] == 'demo':
    out = sys.argv[2]; os.makedirs(out, exist_ok=True)
    star = [(50, 2), (61, 38), (98, 38), (68, 60), (79, 96), (50, 74), (21, 96), (32, 60), (2, 38), (39, 38)]
    stipple(shade(poly_mask(star, 500, 500)), f'{out}/demo_dots.png')
    ascii_art(shade(poly_mask(star, 600, 600, angle=15)), f'{out}/demo_ascii.png', cols=90)
    stipple(sphere(), f'{out}/demo_sphere.png', gamma=1.4, circle=.985)
    print('ok')
