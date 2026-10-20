# Финал: взлетающий самолёт из ASCII-символов на весь экран (светлый фон слайда).
# Фото: Sergey Korovkin 84, «Aeroflot Airbus A320-200 VP-BLR taking off SVO», Wikimedia Commons, CC BY-SA 4.0.
# Вырезка GrabCut'ом, яркость → символ рампы (плотнее = темнее); синяя ливрея — акцентным цветом.
# Нужен opencv (pip install opencv-python-headless); готовый assets/bg_takeoff.png лежит в репозитории.
import os, cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
W, H = 1920, 1080
CW, CH, FS = 9, 15, 15
im = cv2.imread('photos/a320_takeoff_svo.jpg'); h, w = im.shape[:2]
sm = cv2.resize(im, (1280, int(1280 * h / w))); sh, sw = sm.shape[:2]
gc = np.zeros((sh, sw), np.uint8)
cv2.grabCut(sm, gc, (int(sw * .02), int(sh * .04), int(sw * .96), int(sh * .80)), np.zeros((1, 65)), np.zeros((1, 65)), 10, cv2.GC_INIT_WITH_RECT)
m = np.where((gc == 1) | (gc == 3), 255, 0).astype(np.uint8)
n, lab, st, _ = cv2.connectedComponentsWithStats(m); m = np.where(lab == 1 + np.argmax(st[1:, 4]), 255, 0).astype(np.uint8)

PW = 1450; k = PW / sw                                   # самолёт крупно, нос вверх-вправо; правая колонка свободна под авторов
M = np.float32([[k, 0, 60], [0, k, 130]])
place = lambda a, f: cv2.warpAffine(a, M, (W, H), flags=f, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
big, mk = place(sm, cv2.INTER_AREA), place(m, cv2.INTER_AREA)
GW, GH = W // CW, H // CH
g = cv2.resize(cv2.cvtColor(big, cv2.COLOR_BGR2GRAY), (GW, GH), interpolation=cv2.INTER_AREA).astype(float) / 255
rgb = cv2.resize(big, (GW, GH), interpolation=cv2.INTER_AREA).astype(float)
cov = cv2.resize(mk, (GW, GH), interpolation=cv2.INTER_AREA).astype(float) / 255
g = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8)).apply((g * 255).astype(np.uint8)).astype(float) / 255
lo, hi = np.percentile(g[cov > .5], (2, 98)); g = np.clip((g - lo) / (hi - lo), 0, 1)
ink = np.clip(.26 + (1 - g) ** 1.1 * .75, 0, 1)
blue = (rgb[..., 0] > rgb[..., 2] + 18) & (g < .6)

RAMP = " .:-=+*#%@"
font = ImageFont.truetype(os.path.join('xi_skill', 'fonts', 'JetBrainsMono[wght].ttf'), FS)
out = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(out)
hard = cov > .45
edge = hard & ~cv2.erode(hard.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)      # контур — плотными знаками
for r in range(GH):
    for c in range(GW):
        if cov[r, c] < .45: continue
        v = ink[r, c]; ch = RAMP[min(len(RAMP) - 1, int(v * len(RAMP)))]
        if ch == ' ': ch = RAMP[1]
        if edge[r, c]: ch, v = '#', 1.0
        col = (75, 85, 214) if blue[r, c] else (10, 10, 16)
        d.text((c * CW, r * CH), ch, font=font, fill=(*col, int(50 + 125 * v)))
out.save('assets/bg_takeoff.png')
print('ok', GW, 'x', GH)
