#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Compiler for LineOps 500 Defense Handbook PDF.
Stitches data_s1 through data_s10, verifies question counts,
generates a publication-quality HTML document, and compiles it via Chromium headless.
"""

import sys
import os
import subprocess
import html

# Import all 10 data modules
from data_s1 import QUESTIONS as S1, SECTION_TITLE as T1, SECTION_DESC as D1
from data_s2 import QUESTIONS as S2, SECTION_TITLE as T2, SECTION_DESC as D2
from data_s3 import QUESTIONS as S3, SECTION_TITLE as T3, SECTION_DESC as D3
from data_s4 import QUESTIONS as S4, SECTION_TITLE as T4, SECTION_DESC as D4
from data_s5 import QUESTIONS as S5, SECTION_TITLE as T5, SECTION_DESC as D5
from data_s6 import QUESTIONS as S6, SECTION_TITLE as T6, SECTION_DESC as D6
from data_s7 import QUESTIONS as S7, SECTION_TITLE as T7, SECTION_DESC as D7
from data_s8 import QUESTIONS as S8, SECTION_TITLE as T8, SECTION_DESC as D8
from data_s9 import QUESTIONS as S9, SECTION_TITLE as T9, SECTION_DESC as D9
from data_s10 import QUESTIONS as S10, SECTION_TITLE as T10, SECTION_DESC as D10

SECTIONS = [
    (T1, D1, S1),
    (T2, D2, S2),
    (T3, D3, S3),
    (T4, D4, S4),
    (T5, D5, S5),
    (T6, D6, S6),
    (T7, D7, S7),
    (T8, D8, S8),
    (T9, D9, S9),
    (T10, D10, S10),
]

def main():
    total_q = sum(len(s[2]) for s in SECTIONS)
    print(f"Total questions collected: {total_q}")
    if total_q != 500:
        print(f"Error: expected 500 questions, got {total_q}")
        sys.exit(1)

    # Build TOC HTML
    toc_lines = []
    for i, (title, desc, qs) in enumerate(SECTIONS, 1):
        first_id = qs[0]["id"]
        last_id = qs[-1]["id"]
        toc_lines.append(f"""
        <div class="toc-item">
          <div><span class="toc-num">Раздел {i}.</span> <b>{html.escape(title)}</b></div>
          <div class="toc-range">Вопросы {first_id}–{last_id} ({len(qs)} вопр.)</div>
        </div>
        """)
    toc_html = "\n".join(toc_lines)

    # Build Content Sections HTML
    content_lines = []
    for i, (title, desc, qs) in enumerate(SECTIONS, 1):
        first_id = qs[0]["id"]
        last_id = qs[-1]["id"]
        content_lines.append(f"""
        <div class="section-header" id="sec_{i}">
          <h2>{html.escape(title)}</h2>
          <div class="section-desc">{html.escape(desc)}</div>
          <div style="font-size: 8pt; color: #2563eb; font-weight: bold; margin-top: 4px;">Блок вопросов {first_id}–{last_id}</div>
        </div>
        <div class="qa-container">
        """)

        for item in qs:
            q_id = item["id"]
            q_text = html.escape(item["q"])
            a_text = html.escape(item["a"])
            ex_text = html.escape(item.get("ex", ""))

            content_lines.append(f"""
            <div class="qa-card" id="q_{q_id}">
              <div class="q-row">
                <span class="q-badge">#{q_id} ВОПРОС ЭКСПЕРТА</span>
                <span class="q-text">{q_text}</span>
              </div>
              <div class="a-row">
                <span class="a-prefix">ОТВЕТ:</span> {a_text}
              </div>
              <div class="ex-box">
                <span class="ex-label">КЕЙС / ПРИМЕР:</span> {ex_text}
              </div>
            </div>
            """)

        content_lines.append("</div>\n")

    content_html = "\n".join(content_lines)

    # Read base template from generate_all.py or construct directly
    full_html = f"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<title>LineOps: 500 Вопросов и Ответов для Экспертной Защиты</title>
<style>
  @page {{
    size: A4;
    margin: 16mm 12mm 16mm 12mm;
    @bottom-right {{
      content: counter(page);
      font-family: 'Helvetica Neue', Arial, sans-serif;
      font-size: 8pt;
      color: #64748b;
    }}
    @bottom-left {{
      content: "LineOps · 500 стресс-вопросов экспертной защиты · charg3d";
      font-family: 'Helvetica Neue', Arial, sans-serif;
      font-size: 7.5pt;
      color: #94a3b8;
    }}
  }}
  body {{
    font-family: 'DejaVu Sans', 'Liberation Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    color: #0f172a;
    line-height: 1.45;
    font-size: 8.5pt;
    margin: 0;
    padding: 0;
    background: #ffffff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }}
  .cover {{
    page-break-after: always;
    text-align: center;
    padding-top: 100px;
    height: 90vh;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }}
  .cover-badge {{
    display: inline-block;
    padding: 5px 14px;
    background: #0f172a;
    color: #38bdf8;
    border-radius: 4px;
    font-size: 9.5pt;
    font-weight: 800;
    letter-spacing: 1.5px;
    text-transform: uppercase;
    margin-bottom: 24px;
  }}
  .cover h1 {{
    font-size: 32pt;
    font-weight: 900;
    margin: 0 0 16px 0;
    color: #0f172a;
    letter-spacing: -0.5px;
    line-height: 1.1;
  }}
  .cover h2 {{
    font-size: 15pt;
    font-weight: 500;
    color: #334155;
    margin: 0 0 24px 0;
    line-height: 1.4;
  }}
  .cover-sub {{
    font-size: 11.5pt;
    color: #2563eb;
    font-weight: 700;
    margin-bottom: 40px;
  }}
  .cover-summary {{
    background: #f8fafc;
    border: 1px solid #cbd5e1;
    border-radius: 8px;
    padding: 16px 20px;
    max-width: 600px;
    margin: 0 auto;
    text-align: left;
    font-size: 8.5pt;
    color: #475569;
    line-height: 1.5;
  }}
  .cover-meta {{
    border-top: 2px solid #e2e8f0;
    padding-top: 20px;
    font-size: 9pt;
    color: #64748b;
    display: flex;
    justify-content: space-between;
    text-align: left;
    margin-top: 40px;
  }}
  .meta-col {{
    flex: 1;
    margin: 0 10px;
  }}
  .meta-title {{
    font-weight: 800;
    color: #0f172a;
    margin-bottom: 4px;
    text-transform: uppercase;
    font-size: 7.5pt;
    letter-spacing: 0.5px;
  }}
  .toc {{
    page-break-after: always;
    padding: 10px 0;
  }}
  .toc h2 {{
    font-size: 18pt;
    border-bottom: 3px solid #0f172a;
    padding-bottom: 8px;
    margin-bottom: 20px;
    color: #0f172a;
  }}
  .toc-item {{
    display: flex;
    justify-content: space-between;
    padding: 7px 0;
    border-bottom: 1px dotted #cbd5e1;
    font-size: 8.5pt;
  }}
  .toc-num {{
    font-weight: 800;
    color: #2563eb;
    margin-right: 6px;
  }}
  .toc-range {{
    color: #64748b;
    font-weight: 600;
    white-space: nowrap;
  }}
  .section-header {{
    page-break-before: always;
    background: #f1f5f9;
    border-left: 6px solid #2563eb;
    padding: 14px 18px;
    margin: 0 0 18px 0;
    border-radius: 0 6px 6px 0;
  }}
  .section-header h2 {{
    font-size: 13pt;
    margin: 0 0 6px 0;
    color: #0f172a;
  }}
  .section-desc {{
    font-size: 8pt;
    color: #475569;
    margin: 0;
    line-height: 1.4;
  }}
  .qa-card {{
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    padding: 9px 12px;
    margin-bottom: 10px;
    page-break-inside: avoid;
    background: #ffffff;
  }}
  .q-row {{
    display: flex;
    align-items: flex-start;
    margin-bottom: 5px;
  }}
  .q-badge {{
    background: #dc2626;
    color: #ffffff;
    font-size: 7pt;
    font-weight: 800;
    padding: 2px 6px;
    border-radius: 3px;
    margin-right: 8px;
    white-space: nowrap;
    line-height: 1.2;
    margin-top: 1px;
    letter-spacing: 0.5px;
  }}
  .q-text {{
    font-weight: 800;
    color: #0f172a;
    font-size: 8.5pt;
    line-height: 1.35;
  }}
  .a-row {{
    margin-top: 5px;
    padding-left: 1px;
    font-size: 8pt;
    color: #1e293b;
    line-height: 1.4;
  }}
  .a-prefix {{
    font-weight: 800;
    color: #16a34a;
    margin-right: 4px;
    font-size: 7.5pt;
  }}
  .ex-box {{
    margin-top: 5px;
    background: #f8fafc;
    border-left: 3px solid #64748b;
    padding: 4px 8px;
    font-size: 7.5pt;
    color: #334155;
    border-radius: 0 4px 4px 0;
    line-height: 1.35;
  }}
  .ex-label {{
    font-weight: 800;
    color: #475569;
    margin-right: 4px;
    text-transform: uppercase;
    font-size: 6.5pt;
    letter-spacing: 0.5px;
  }}
</style>
</head>
<body>

<div class="cover">
  <div>
    <div class="cover-badge">Инженеры Транспорта · Федеральный Финал · Очная Защита</div>
    <h1>LineOps Copilot & Dispatch</h1>
    <h2>Энциклопедический справочник экспертной защиты:<br>500 стресс-вопросов комиссии с техническими ответами и кейсами</h2>
    <div class="cover-sub">
      ПАО «Аэрофлот» · Базовый хаб Шереметьево (SVO) · Линейное ТО воздушных судов
    </div>
    <div class="cover-summary">
      <b>Назначение документа:</b> Полное исчерпывающее руководство для подготовки к очной защите перед государственной комиссией, техническими экспертами Минтранса РФ, авиакомпании «Аэрофлот» и АО «МАШ». Охватывает все 10 критических доменов проекта: алгоритмы Куна-Манкреса и Дейкстры, авиационные регламенты ФАП-145/147, каталог дефектов ATA-100, логистику ЗИП и MEL, архитектуру dual-core Go/TS, безопасность КИИ по 187-ФЗ, голосовой ассистент whisper.cpp, мобильные клиенты PWA/APK, сценарии ЧС и экономический возврат инвестиций (ROI).
    </div>
  </div>
  
  <div class="cover-meta">
    <div class="meta-col">
      <div class="meta-title">Объект защиты:</div>
      Программно-аппаратный комплекс LineOps<br>
      Ядра на Go и TypeScript, PWA, Android APK, whisper.cpp
    </div>
    <div class="meta-col">
      <div class="meta-title">Стандарты и регламенты:</div>
      ФАП-145, ФАП-147, 187-ФЗ (КИИ), ATA Spec 100,<br>
      Схема МАШ № 4-02, Регламент прибытия 15 минут
    </div>
    <div class="meta-col">
      <div class="meta-title">Автор / Разработка:</div>
      charg3d (Дмитрий Фастовец)<br>
      Команда LineOps · Ноябрь 2026
    </div>
  </div>
</div>

<div class="toc">
  <h2>Оглавление разделов</h2>
  {toc_html}
</div>

{content_html}

</body>
</html>
"""

    html_out = "/tmp/LineOps_500_Questions.html"
    with open(html_out, "w", encoding="utf-8") as f:
        f.write(full_html)
    print(f"HTML generated successfully: {html_out} ({os.path.getsize(html_out)} bytes)")

    # Render to PDF using Chromium headless
    pdf_out = "/home/dmitrij/Downloads/LineOps_500_Expert_Defense_Questions.pdf"
    os.makedirs(os.path.dirname(pdf_out), exist_ok=True)
    
    cmd = [
        "chromium",
        "--headless",
        "--no-sandbox",
        "--disable-gpu",
        "--run-all-compositor-stages-before-draw",
        f"--print-to-pdf={pdf_out}",
        html_out
    ]
    print(f"Executing: {' '.join(cmd)}")
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode != 0:
        print(f"Chromium error: {res.stderr}")
        sys.exit(1)

    if os.path.exists(pdf_out):
        size_mb = os.path.getsize(pdf_out) / (1024 * 1024)
        print(f"SUCCESS! PDF rendered to {pdf_out} (Size: {size_mb:.2f} MB)")
    else:
        print("Error: output PDF file was not created!")
        sys.exit(1)

if __name__ == "__main__":
    main()
