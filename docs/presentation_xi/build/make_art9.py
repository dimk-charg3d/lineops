# Земля ночью: орто-проекция карты ночных огней DMSP/NASA (общественное достояние), центр — Европа/Россия; дуги маршрутов от SVO.
import math, numpy as np
from PIL import Image, ImageDraw, ImageFilter
rng = np.random.default_rng(88)
src = np.asarray(Image.open('photos/earth_night.jpg').convert('L'), float) / 255; SH, SW = src.shape
N = 1000; R = N / 2 - 10; LON0, LAT0 = math.radians(40), math.radians(46)
y, x = np.mgrid[0:N, 0:N].astype(float); X = (x - N / 2) / R; Y = -(y - N / 2) / R; rho = np.hypot(X, Y); inside = rho <= 1
c = np.arcsin(np.clip(rho, 0, 1)); sinc, cosc = np.sin(c), np.cos(c)
lat = np.arcsin(np.clip(cosc * math.sin(LAT0) + np.where(rho > 0, Y * sinc * math.cos(LAT0) / np.maximum(rho, 1e-9), 0), -1, 1))
lon = LON0 + np.arctan2(X * sinc, rho * math.cos(LAT0) * cosc - Y * math.sin(LAT0) * sinc)
u = ((np.degrees(lon) + 180) % 360) / 360 * (SW - 1); v = (90 - np.degrees(lat)) / 180 * (SH - 1)
lights = np.asarray(Image.fromarray((src * 255).astype(np.uint8)).resize((SW, SH)), float)[v.astype(int).clip(0, SH - 1), u.astype(int).clip(0, SW - 1)] / 255
limb = np.clip(1.25 - rho ** 2.2, .15, 1)                                         # край диска темнее — объём
a = np.clip((lights - .20) * 2.6, 0, 1) ** .8 * limb * inside
dot = (a > rng.random(a.shape) * .75) & inside
o = np.zeros((N, N, 4), np.uint8); o[dot] = (236, 236, 242, 255)
for dy_, dx_ in ((0, 1), (1, 0)): o[np.roll(np.roll(dot, dy_, 0), dx_, 1) & (rng.random(dot.shape) < .5)] = (236, 236, 242, 255)   # зёрна крупнее
# тонкая сетка меридианов/параллелей и кромка — едва заметно
img = Image.fromarray(o); d = ImageDraw.Draw(img)
def proj(la, lo):
    la, lo = math.radians(la), math.radians(lo)
    cc = math.sin(LAT0) * math.sin(la) + math.cos(LAT0) * math.cos(la) * math.cos(lo - LON0)
    px = math.cos(la) * math.sin(lo - LON0)
    py = math.cos(LAT0) * math.sin(la) - math.sin(LAT0) * math.cos(la) * math.cos(lo - LON0)
    return (N / 2 + R * px, N / 2 - R * py, cc)
d.ellipse((N / 2 - R, N / 2 - R, N / 2 + R, N / 2 + R), outline=(236, 236, 242, 120), width=2)
for lo in range(-180, 180, 30):
    pts = [proj(la, lo) for la in range(-85, 86, 5)]; seg = [(p[0], p[1]) for p in pts if p[2] > 0]
    if len(seg) > 1: d.line(seg, fill=(236, 236, 242, 40), width=1)
for la in range(-60, 90, 30):
    pts = [proj(la, lo) for lo in range(-180, 181, 5)]; seg = [(p[0], p[1]) for p in pts if p[2] > 0]
    if len(seg) > 1: d.line(seg, fill=(236, 236, 242, 40), width=1)
# маршруты: большие дуги от SVO
def gc(p, q, k=60):
    (la1, lo1), (la2, lo2) = [(math.radians(a), math.radians(b)) for a, b in (p, q)]
    dlt = math.acos(min(1, math.sin(la1) * math.sin(la2) + math.cos(la1) * math.cos(la2) * math.cos(lo2 - lo1)))
    out = []
    for i in range(k + 1):
        t = i / k; A = math.sin((1 - t) * dlt) / math.sin(dlt); B = math.sin(t * dlt) / math.sin(dlt)
        xx = A * math.cos(la1) * math.cos(lo1) + B * math.cos(la2) * math.cos(lo2); yy = A * math.cos(la1) * math.sin(lo1) + B * math.cos(la2) * math.sin(lo2); zz = A * math.sin(la1) + B * math.sin(la2)
        out.append((math.degrees(math.atan2(zz, math.hypot(xx, yy))), math.degrees(math.atan2(yy, xx))))
    return out
SVO = (55.97, 37.41)
for name, q in (('SPB', (59.8, 30.3)), ('AER', (43.45, 39.95)), ('KGD', (54.89, 20.59)), ('SVX', (56.74, 60.8)), ('KJA', (56.17, 92.49)), ('LED2', (41.3, 69.3)), ('IST', (41.26, 28.74)), ('DXB', (25.25, 55.36))):
    arc = gc(SVO, q); seg = []
    for i, (la, lo) in enumerate(arc):
        p = proj(la, lo); lift = 1 + .05 * math.sin(math.pi * i / len(arc))
        seg.append((N / 2 + (p[0] - N / 2) * lift, N / 2 + (p[1] - N / 2) * lift))
    for i in range(0, len(seg) - 1, 2): d.line([seg[i], seg[i + 1]], fill=(139, 156, 255, 255), width=4)
    ex, ey = seg[-1]; d.ellipse((ex - 8, ey - 8, ex + 8, ey + 8), fill=(139, 156, 255, 255))
sx, sy, _ = proj(*SVO); d.ellipse((sx - 20, sy - 20, sx + 20, sy + 20), outline=(139, 156, 255, 255), width=4); d.ellipse((sx - 10, sy - 10, sx + 10, sy + 10), fill=(139, 156, 255, 255))
img.save('assets/art_earth_night.png'); print('ok', (sx, sy))
