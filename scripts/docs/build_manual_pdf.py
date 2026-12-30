"""PDF инструкции по эксплуатации: docs/guide/Инструкция_по_эксплуатации_LineOps.md → .pdf рядом.

    python3 scripts/docs/build_manual_pdf.py

Нужны пакет markdown (pip install markdown) и Chromium (путь — в CHROMIUM,
по умолчанию chromium). Картинки берутся из docs/img/manual. Издатель: Фастовец Дмитрий.
"""
import os
import subprocess
import tempfile

import markdown
from markdown.extensions.toc import slugify_unicode

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DOCS = os.path.join(ROOT, 'docs')
SRC = os.path.join(DOCS, 'guide', 'Инструкция_по_эксплуатации_LineOps.md')
OUT = os.path.join(DOCS, 'guide', 'Инструкция_по_эксплуатации_LineOps.pdf')

CSS = """
@page { size: A4; margin: 16mm 15mm 18mm; }
body { font-family: 'Golos Text', 'Segoe UI', Arial, sans-serif; font-size: 10.5pt; line-height: 1.45; color: #14181f; }
h1 { font-size: 21pt; margin: 0 0 4mm; color: #0b1220; }
h2 { font-size: 14.5pt; margin: 8mm 0 3mm; padding-bottom: 1.5mm; border-bottom: 1.5px solid #3b6cf6; page-break-after: avoid; }
h3 { font-size: 12pt; margin: 5mm 0 2mm; page-break-after: avoid; }
p, li { margin: 1.5mm 0; }
a { color: #2a56d6; text-decoration: none; }
code { font-family: 'JetBrains Mono', Consolas, monospace; font-size: 9pt; background: #eef2f8; padding: 0 1mm; border-radius: 2px; }
pre { background: #0f1724; color: #e6edf6; padding: 3mm; border-radius: 4px; font-size: 8.5pt; page-break-inside: avoid; }
pre code { background: none; color: inherit; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 2mm 0 3mm; font-size: 9.5pt; page-break-inside: avoid; }
th, td { border: 1px solid #cdd5e1; padding: 1.4mm 2mm; text-align: left; vertical-align: top; }
th { background: #eef2f8; }
img { max-width: 100%; border: 1px solid #cdd5e1; border-radius: 4px; margin: 2mm 0 1mm; page-break-inside: avoid; }
blockquote { margin: 3mm 0; padding: 2mm 4mm; background: #fff7e0; border-left: 3px solid #e0a100; }
hr { border: 0; border-top: 1px solid #cdd5e1; margin: 5mm 0; }
.cover { font-size: 9pt; color: #5b6578; }
img[src*="engineer_app"] { max-width: 42%; }  /* снимок телефона — узкий */
"""

text = open(SRC, encoding='utf-8').read()
body = markdown.markdown(text, extensions=['tables', 'fenced_code', 'toc'],
                         extension_configs={'toc': {'slugify': slugify_unicode}})
html = f"""<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="author" content="Фастовец Дмитрий"><title>LineOps — инструкция по эксплуатации</title>
<base href="file://{os.path.dirname(SRC)}/"><style>{CSS}</style></head><body>{body}</body></html>"""

with tempfile.NamedTemporaryFile('w', suffix='.html', delete=False, encoding='utf-8') as f:
    f.write(html)
    tmp = f.name
try:
    subprocess.run([os.environ.get('CHROMIUM', 'chromium'), '--headless=new', '--no-sandbox', '--disable-gpu',
                    '--no-pdf-header-footer', f'--print-to-pdf={OUT}', f'file://{tmp}'],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
finally:
    os.unlink(tmp)
print(os.path.relpath(OUT, ROOT), f'{os.path.getsize(OUT) // 1024} КБ')
