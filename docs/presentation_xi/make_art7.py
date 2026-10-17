# Седьмая партия: ASCII-силуэты для приложения — щит (ПДн), геометка, рубль, шестерёнка, сервер.
import os, sys, math, numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xi_skill'))
import art
from PIL import Image, ImageDraw, ImageFont
OUT = 'assets/'; N = 800
INKC = (10, 10, 16); LIGHTC = (236, 236, 242)

def canvas(): return Image.new('L', (N, N), 0), None
def save(im, name, col, cols=64, shade=False):
    a = np.asarray(im, float) / 255
    if shade: a = art.shade(a, .3, .2, .35)
    art.ascii_art(a, OUT + name, cols=cols, col=col)

# щит с замком
im = Image.new('L', (N, N), 0); d = ImageDraw.Draw(im)
pts = [(400, 60), (680, 150), (680, 400), (400, 740), (120, 400), (120, 150)]
d.polygon(pts, fill=255); d.polygon([(400, 130), (610, 200), (610, 385), (400, 640), (190, 385), (190, 200)], fill=90)
d.rounded_rectangle((305, 330, 495, 500), 24, fill=255); d.arc((335, 230, 465, 380), 180, 360, fill=255, width=26)
d.ellipse((380, 390, 420, 430), fill=40); d.rectangle((393, 420, 407, 465), fill=40)
save(im, 'ascii_shield.png', INKC)

# геометка с кольцами
im = Image.new('L', (N, N), 0); d = ImageDraw.Draw(im)
for r in (330, 250):
    d.ellipse((400 - r, 560 - r * .38, 400 + r, 560 + r * .38), outline=200, width=10)
cx, cy, r = 400, 280, 170
d.polygon([(cx - r * .86, cy + r * .5), (cx, cy + 2.35 * r), (cx + r * .86, cy + r * .5)], fill=255); d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=255)
d.ellipse((cx - 70, cy - 70, cx + 70, cy + 70), fill=40)
save(im, 'ascii_pin.png', INKC)

# рубль ₽ из шрифта
f = ImageFont.truetype('/usr/share/fonts/TTF/DejaVuSansMono-Bold.ttf', 760) if False else None
for path in ('/usr/share/fonts/TTF/DejaVuSans-Bold.ttf', '/usr/share/fonts/noto/NotoSans-Bold.ttf'):
    try: f = ImageFont.truetype(path, 700); break
    except Exception: pass
im = Image.new('L', (N, N), 0); d = ImageDraw.Draw(im); w = d.textbbox((0, 0), '₽', font=f)
d.text(((N - (w[2] - w[0])) / 2 - w[0], (N - (w[3] - w[1])) / 2 - w[1]), '₽', font=f, fill=255)
save(im, 'ascii_ruble.png', LIGHTC)
save(im, 'ascii_ruble_d.png', INKC)

# шестерёнка
im = Image.new('L', (N, N), 0); d = ImageDraw.Draw(im); cx = cy = 400
pts = []
for k in range(12 * 2):
    for t, rr in ((0, 330), (.5, 330), (.5001, 260), (1, 260)):
        a = (k * 2 + t * 2) * math.pi / 12 if False else None
poly = []
for k in range(12):
    a0 = k * 2 * math.pi / 12
    for da, rr in ((-.13, 255), (-.09, 330), (.09, 330), (.13, 255)): poly.append((cx + rr * math.cos(a0 + da), cy + rr * math.sin(a0 + da)))
d.polygon(poly, fill=255); d.ellipse((cx - 130, cy - 130, cx + 130, cy + 130), fill=40)
save(im, 'ascii_gear.png', INKC)

# сервер: три блока
im = Image.new('L', (N, N), 0); d = ImageDraw.Draw(im)
for k in range(4):
    y = 90 + k * 170; d.rounded_rectangle((120, y, 680, y + 130), 20, fill=255); d.rounded_rectangle((150, y + 25, 650, y + 105), 12, fill=70)
    for j in range(3): d.ellipse((170 + j * 46, y + 50, 194 + j * 46, y + 74), fill=255)
    d.rectangle((420, y + 48, 620, y + 58), fill=200); d.rectangle((420, y + 70, 560, y + 80), fill=200)
save(im, 'ascii_server.png', INKC, shade=False)
print('ok')
