# Пиксельные «облака» для фона короткой колоды: у каждого слайда свой случайный узор (как px_cloud в Biogaz).
#   python3 make_clouds.py   → assets/px_cloud_{1,2,4}.png
import numpy as np
from PIL import Image
W, H = 240, 135
def sn(rng, k):
    return np.asarray(Image.fromarray((rng.random((max(2, H // k), max(2, W // k))) * 255).astype(np.uint8)).resize((W, H), Image.BICUBIC), float) / 255
def cloud(seed, col, thr, mix, fade, clear=None):
    rng = np.random.default_rng(seed); yy, xx = np.mgrid[0:H, 0:W]
    n = mix[0] * sn(rng, 48) + mix[1] * sn(rng, 16) + mix[2] * sn(rng, 5)
    px = np.clip((n - thr) * 2.6, 0, 1) * np.clip(np.minimum(xx, W - 1 - xx) / fade[0], 0, 1) * np.clip(np.minimum(yy, H - 1 - yy) / fade[1], 0, 1)
    if clear:  # эллипс (cx, cy, rx, ry) в пикселях слайда: внутри шума нет, наружу плотность плавно растёт
        cx, cy, rx, ry = [v / 8 for v in clear]
        d = np.hypot((xx - cx) / rx, (yy - cy) / ry)
        px = px * np.clip((d - 1) / .7, 0, 1) ** 1.2
    dots = px * .9 > rng.random(px.shape)
    a = np.zeros((H, W, 4), np.uint8); a[dots] = (*col, 255)
    Image.fromarray(a).resize((W * 8, H * 8), Image.NEAREST).save(f'assets/px_cloud_{seed}.png')
cloud(1, (139, 156, 255), .46, (.5, .35, .15), (30, 20))
cloud(2, (139, 156, 255), .50, (.35, .4, .25), (40, 25))
cloud(4, (127, 224, 181), .52, (.55, .3, .15), (20, 15), clear=(560, 270, 560, 230))
