# Эмблема Лицея №27 в оригинальных цветах, зашумлённая (licey27.ru/wp-content/uploads/2017/12/logo.png, 150 px).
import numpy as np
from PIL import Image, ImageFilter
rng = np.random.default_rng(27)
im = Image.open('photos/licey27_logo.png').convert('RGBA').resize((900, 900), Image.LANCZOS)
a = np.asarray(im, float) / 255; al = a[..., 3]; rgb = a[..., :3]
# монохромная версия: оригинальная эмблема целиком в оттенках серого, затем зернистая белая печать по яркости (всё, что на оригинале, остаётся на месте)
from PIL import ImageOps
gray = np.asarray(ImageOps.autocontrast(ImageOps.grayscale(Image.fromarray((rgb * 255).astype(np.uint8))), cutoff=1), float) / 255
halo = np.asarray(Image.fromarray((al * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(20)), float) / 255
tone = np.clip(gray * 1.05, 0, 1) ** 1.1                                       # яркость оригинала: светлое = плотнее
tone = np.where(al > .5, .08 + .92 * tone, 0)
gs_ = np.asarray(Image.fromarray((tone * 255).astype(np.uint8)).filter(ImageFilter.UnsharpMask(radius=3, percent=180, threshold=2)), float) / 255
dot = ((gs_ ** 1.2) + (rng.random(al.shape) - .5) * .55 > .56) & (al > .5)
blk = np.kron(rng.random((450, 450)) < .95, np.ones((2, 2), bool))
dust = rng.random(al.shape) < halo * .10 * (al < .5)
out = np.zeros((900, 900, 4), np.uint8)
out[dot & blk] = (236, 236, 242, 255); out[dust] = (200, 205, 235, 200)
Image.fromarray(out).save('assets/logo_licey27.png')
print('ok')

# знак LineOps (буква L с самолётом, docs/brand/mark-on-dark.svg): синий и белый шумной точечной печатью
import subprocess, io
png = subprocess.check_output(['rsvg-convert', '-w', '500', '../../brand/mark-on-dark.svg'])
mk = np.asarray(Image.open(io.BytesIO(png)).convert('RGBA'), float) / 255
lum = mk[..., :3].mean(axis=2); mal = mk[..., 3]
bg = lum < .08                                                          # тёмный фон знака → прозрачно
al = np.where(bg, 0, mal)
rng2 = np.random.default_rng(5)
halo = np.asarray(Image.fromarray((al * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(16)), float) / 255
blue = (mk[..., 2] > mk[..., 0] + .3) & (al > .3)
p = np.clip(al * (.72 + .28 * rng2.random(al.shape)), 0, 1) + halo * .08 * (al < .5)
dot = p > rng2.random(al.shape)
o = np.zeros((*al.shape, 4), np.uint8)
o[dot & blue] = (47, 107, 255, 255); o[dot & ~blue] = (236, 236, 242, 255)
Image.fromarray(o).resize((al.shape[1] * 2, al.shape[0] * 2), Image.NEAREST).save('assets/logo_lineops_mark.png')
print('ok mark')

# Спутник-1 (NSSDC/NASA, общественное достояние): шумная точечная печать — шар с лучами антенн
from PIL import ImageOps
sp = Image.open('photos/sputnik.jpg').convert('RGB'); W0, H0 = sp.size
sp = sp.resize((1000, int(1000 * H0 / W0)), Image.LANCZOS)
g = np.asarray(ImageOps.autocontrast(ImageOps.grayscale(sp), cutoff=1), float) / 255
rg = np.random.default_rng(57)
a = np.clip(g * 1.25, 0, 1) ** 1.25
hl = np.asarray(Image.fromarray((np.clip(g * 1.4, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(6)), float) / 255
bgm = np.asarray(Image.fromarray(((g > .10) * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(3)), float) / 255
dot = ((a + (rg.random(a.shape) - .5) * .30) > rg.random(a.shape) * .85) & (bgm > .5)
o = np.zeros((*a.shape, 4), np.uint8); o[dot] = (236, 236, 242, 255)
gl = dot & (hl > .72) & (rg.random(a.shape) < .35); o[gl] = (139, 156, 255, 255)
im_sp = Image.fromarray(o).resize((a.shape[1] * 2, a.shape[0] * 2), Image.NEAREST); yy_, xx_ = np.mgrid[0:a.shape[0], 0:a.shape[1]]
fade = np.clip((1 - yy_ / a.shape[0]) / .30, 0, 1) * np.clip(xx_ / (a.shape[1] * .16), 0, 1)       # антенны растворяются, а не обрезаются
keep = rg.random(a.shape) < fade ** 1.3
o[~keep] = 0
im_sp = Image.fromarray(o).resize((a.shape[1] * 2, a.shape[0] * 2), Image.NEAREST)
im_sp.crop(im_sp.getbbox()).save('assets/art_sputnik.png')
print('ok sputnik')
