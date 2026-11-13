#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Handbook Generator: 500 Expert Defense Questions for LineOps
Generates an extensive, production-grade PDF handbook for the championship finals.
"""

import os
import sys
import json
import subprocess

def make_html(questions):
    html_template = """<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<title>LineOps: 500 Вопросов и Ответов для Экспертной Защиты</title>
<style>
  @page {
    size: A4;
    margin: 18mm 14mm 18mm 14mm;
    @bottom-right {
      content: counter(page);
      font-family: 'Helvetica Neue', Arial, sans-serif;
      font-size: 8pt;
      color: #666;
    }
  }
  body {
    font-family: 'DejaVu Sans', 'Helvetica Neue', Arial, sans-serif;
    color: #1a1a1a;
    line-height: 1.45;
    font-size: 9pt;
    margin: 0;
    padding: 0;
    background: #fff;
  }
  .cover {
    page-break-after: always;
    text-align: center;
    padding-top: 140px;
  }
  .cover-badge {
    display: inline-block;
    padding: 4px 12px;
    background: #0f172a;
    color: #38bdf8;
    border-radius: 4px;
    font-size: 9pt;
    font-weight: bold;
    letter-spacing: 1.5px;
    text-transform: uppercase;
    margin-bottom: 24px;
  }
  .cover h1 {
    font-size: 28pt;
    font-weight: 800;
    margin: 0 0 12px 0;
    color: #0f172a;
    letter-spacing: -0.5px;
  }
  .cover h2 {
    font-size: 14pt;
    font-weight: 500;
    color: #475569;
    margin: 0 0 30px 0;
    line-height: 1.4;
  }
  .cover-meta {
    margin-top: 100px;
    border-top: 2px solid #e2e8f0;
    padding-top: 20px;
    font-size: 9.5pt;
    color: #64748b;
    display: flex;
    justify-content: space-around;
  }
  .meta-col {
    text-align: left;
    display: inline-block;
    margin: 0 25px;
  }
  .meta-title {
    font-weight: bold;
    color: #0f172a;
    margin-bottom: 4px;
  }
  .toc {
    page-break-after: always;
    padding: 20px 0;
  }
  .toc h2 {
    font-size: 16pt;
    border-bottom: 2px solid #0f172a;
    padding-bottom: 6px;
    margin-bottom: 16px;
    color: #0f172a;
  }
  .toc-item {
    display: flex;
    justify-content: space-between;
    padding: 6px 0;
    border-bottom: 1px dotted #cbd5e1;
    font-size: 9pt;
  }
  .toc-num {
    font-weight: bold;
    color: #2563eb;
    margin-right: 8px;
  }
  .section-header {
    page-break-before: always;
    background: #f8fafc;
    border-left: 5px solid #2563eb;
    padding: 12px 16px;
    margin: 0 0 20px 0;
  }
  .section-header h2 {
    font-size: 14pt;
    margin: 0 0 4px 0;
    color: #0f172a;
  }
  .section-desc {
    font-size: 8.5pt;
    color: #64748b;
    margin: 0;
  }
  .qa-card {
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    padding: 10px 12px;
    margin-bottom: 12px;
    page-break-inside: avoid;
    background: #ffffff;
  }
  .q-row {
    display: flex;
    align-items: flex-start;
    margin-bottom: 6px;
  }
  .q-badge {
    background: #dc2626;
    color: #ffffff;
    font-size: 7.5pt;
    font-weight: bold;
    padding: 2px 6px;
    border-radius: 3px;
    margin-right: 8px;
    white-space: nowrap;
    line-height: 1.2;
    margin-top: 1px;
  }
  .q-text {
    font-weight: 700;
    color: #0f172a;
    font-size: 9pt;
    line-height: 1.35;
  }
  .a-row {
    margin-top: 6px;
    padding-left: 2px;
    font-size: 8.5pt;
    color: #1e293b;
    line-height: 1.4;
  }
  .a-prefix {
    font-weight: 700;
    color: #16a34a;
    margin-right: 4px;
  }
  .ex-box {
    margin-top: 6px;
    background: #f1f5f9;
    border-left: 3px solid #64748b;
    padding: 5px 8px;
    font-size: 8pt;
    color: #334155;
    border-radius: 0 4px 4px 0;
  }
  .ex-label {
    font-weight: bold;
    color: #475569;
    margin-right: 4px;
    text-transform: uppercase;
    font-size: 7pt;
    letter-spacing: 0.5px;
  }
  .footer-note {
    text-align: center;
    font-size: 8pt;
    color: #94a3b8;
    margin-top: 30px;
    border-top: 1px solid #e2e8f0;
    padding-top: 10px;
  }
</style>
</head>
<body>

<div class="cover">
  <div class="cover-badge">Инженеры Транспорта · Федеральный Финал · Очная Защита</div>
  <h1>LineOps Copilot & Dispatch</h1>
  <h2>Энциклопедический справочник экспертной защиты:<br>500 стресс-вопросов комиссии с техническими ответами и кейсами</h2>
  <div style="font-size: 11pt; color: #1e293b; font-weight: 600; margin-top: 30px;">
    ПАО «Аэрофлот» · Базовый хаб Шереметьево (SVO) · Линейное ТО ВС
  </div>
  <div class="cover-meta">
    <div class="meta-col">
      <div class="meta-title">Объект защиты:</div>
      Программно-аппаратный комплекс LineOps<br>
      Ядро на Go/TS, PWA, Android APK, whisper.cpp
    </div>
    <div class="meta-col">
      <div class="meta-title">Стандарты и регламенты:</div>
      ФАП-145, ФАП-147, 187-ФЗ (КИИ), ATA-100,<br>
      Схема МАШ № 4-02, Регламент 15 минут
    </div>
    <div class="meta-col">
      <div class="meta-title">Автор / Разработка:</div>
      charg3d (Дмитрий Фастовец)<br>
      Команда LineOps
    </div>
  </div>
</div>

<div class="toc">
  <h2>Оглавление разделов</h2>
  {TOC_ITEMS}
</div>

{CONTENT_SECTIONS}

</body>
</html>"""
    return html_template

print("Base generator script ready.")
