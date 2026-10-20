# PDF из снимков слайдов (png/sNN.png): одинаково выглядит в любом просмотрщике. Запуск: python3 make_pdf.py [out.pdf]
import glob, os, sys
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__))
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '..', 'LineOps_XI_15.pdf')
ims = [Image.open(f).convert('RGB') for f in sorted(glob.glob(os.path.join(HERE, 'png/s*.png')))]
ims[0].save(out, save_all=True, append_images=ims[1:], resolution=96 * ims[0].width / 1920, quality=92)
print(len(ims), 'стр.', os.path.getsize(out) // 1024, 'КБ')
