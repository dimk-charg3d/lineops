# Десятая партия: «Мыслитель» Родена (гипс, музей MAMC Страсбург, общественное достояние) — белая зашумлённая
# точечная печать вместо эмодзи 🤯 на слайде 10. Вырезка GrabCut'ом, упорядоченный дизеринг как у космонавта из XI FFINAL.
# Нужен opencv (pip install opencv-python-headless); результат assets/art_thinker.png коммитится, скрипт — только для пересборки.
import cv2, numpy as np
im = cv2.imread('photos/thinker_plaster.jpg'); h, w = im.shape[:2]
sc = 960 / w; sm = cv2.resize(im, None, fx=sc, fy=sc, interpolation=cv2.INTER_AREA); H, W = sm.shape[:2]
mask = np.zeros((H, W), np.uint8)
cv2.grabCut(sm, mask, (int(W*.15), int(H*.12), int(W*.70), int(H*.68)), np.zeros((1,65)), np.zeros((1,65)), 8, cv2.GC_INIT_WITH_RECT)
m = np.where((mask == 1) | (mask == 3), 255, 0).astype(np.uint8)
m[892:] = 0; m[690:, 575:] = 0; m[700:790, 536:] = 0; m[790:835, 556:] = 0                                            # постамент и пол справа
yy, xx = np.mgrid[0:H, 0:W]; m[(xx > 440) & (yy > 845 + (575 - xx) * .33)] = 0      # нижний срез по кромке основания
hsv = cv2.cvtColor(sm, cv2.COLOR_BGR2HSV); m[(np.arange(H)[:, None] > 770) & (hsv[..., 1] < 62) & (hsv[..., 2] > 175)] = 0   # белая крышка постамента под ногами
n, lab, st, _ = cv2.connectedComponentsWithStats(m); m = np.where(lab == 1 + np.argmax(st[1:, 4]), 255, 0).astype(np.uint8)
m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
x, y, bw, bh = cv2.boundingRect(m); pad = 6
sm, m = sm[y-pad:y+bh+pad, x-pad:x+bw+pad], m[y-pad:y+bh+pad, x-pad:x+bw+pad]
TW = 330; k = TW / m.shape[1]                                              # ширина в «точках»; потом ×3 без сглаживания
g = cv2.cvtColor(cv2.resize(sm, None, fx=k, fy=k, interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
mk = cv2.resize(m, (g.shape[1], g.shape[0]), interpolation=cv2.INTER_AREA) > 127
g = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(6, 6)).apply(g).astype(float) / 255
lo, hi = np.percentile(g[mk], (2, 99.5)); v = np.clip((g - lo) / (hi - lo), 0, 1) ** 1.35     # гипс светлый; тени — разреженные точки
B = np.array([[0,32,8,40,2,34,10,42],[48,16,56,24,50,18,58,26],[12,44,4,36,14,46,6,38],[60,28,52,20,62,30,54,22],
              [3,35,11,43,1,33,9,41],[51,19,59,27,49,17,57,25],[15,47,7,39,13,45,5,37],[63,31,55,23,61,29,53,21]]) / 64
thr = np.tile(B, (g.shape[0] // 8 + 1, g.shape[1] // 8 + 1))[:g.shape[0], :g.shape[1]]
rng = np.random.default_rng(10); thr = np.clip(thr + rng.normal(0, .09, thr.shape), 0, 1)        # шум
dot = (v > thr) & mk
edge = mk & ~cv2.erode(mk.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)             # тонкий контур, чтобы силуэт читался
dot |= edge & (rng.random(dot.shape) < .6)
o = np.zeros((*dot.shape, 4), np.uint8); o[dot] = (236, 236, 242, 255)
cv2.imwrite('assets/art_thinker.png', cv2.resize(cv2.cvtColor(o, cv2.COLOR_RGBA2BGRA), None, fx=3, fy=3, interpolation=cv2.INTER_NEAREST))
print('ok', dot.shape)
