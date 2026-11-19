#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Генератор профессионального документа .docx для подготовки к финалу «Инженеров транспорта»
Проект: LineOps
"""

import os
import re
import sys
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_ALIGN_VERTICAL
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn

def set_cell_background(cell, fill_hex):
    """Установить цвет фона ячейки"""
    tcPr = cell._tc.get_or_add_tcPr()
    shd = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{fill_hex}"/>')
    tcPr.append(shd)

def set_cell_margins(cell, top=100, bottom=100, left=150, right=150):
    """Установить внутренние отступы ячейки в твипах (1 pt = 20 twips)"""
    tcPr = cell._tc.get_or_add_tcPr()
    tcMar = parse_xml(f'<w:tcMar {nsdecls("w")}>'
                      f'<w:top w:w="{top}" w:type="dxa"/>'
                      f'<w:bottom w:w="{bottom}" w:type="dxa"/>'
                      f'<w:left w:w="{left}" w:type="dxa"/>'
                      f'<w:right w:w="{right}" w:type="dxa"/>'
                      f'</w:tcMar>')
    tcPr.append(tcMar)

def set_cell_border(cell, **kwargs):
    """
    Установить границы ячейки.
    kwargs: top, bottom, left, right
    Значения: dict(sz=12, val='single', color='0F2C59')
    """
    tcPr = cell._tc.get_or_add_tcPr()
    tcBorders = parse_xml(f'<w:tcBorders {nsdecls("w")}/>')
    for edge in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        edge_data = kwargs.get(edge)
        if edge_data:
            tag = f'<w:{edge} {nsdecls("w")} w:val="{edge_data.get("val", "single")}" w:sz="{edge_data.get("sz", "4")}" w:space="0" w:color="{edge_data.get("color", "auto")}"/>'
            tcBorders.append(parse_xml(tag))
        else:
            tag = f'<w:{edge} {nsdecls("w")} w:val="none"/>'
            tcBorders.append(parse_xml(tag))
    tcPr.append(tcBorders)

def add_callout(doc, text, alert_type="NOTE"):
    """Создать стильную карточку выноски (Callout Box)"""
    colors = {
        "TIP": {"border": "10B981", "bg": "ECFDF5", "title": "СОВЕТ / КОЗЫРЬ ДЛЯ ЖЮРИ", "title_color": "065F46"},
        "IMPORTANT": {"border": "2563EB", "bg": "EFF6FF", "title": "ВАЖНО / ФУНДАМЕНТАЛЬНЫЙ ПРИНЦИП", "title_color": "1E40AF"},
        "WARNING": {"border": "F59E0B", "bg": "FFFBEB", "title": "ВНИМАНИЕ / РИСК", "title_color": "92400E"},
        "CAUTION": {"border": "DC2626", "bg": "FEF2F2", "title": "КРИТИЧЕСКАЯ ОШИБКА", "title_color": "991B1B"},
        "NOTE": {"border": "0F2C59", "bg": "F8FAFC", "title": "ОБРАТИТЕ ВНИМАНИЕ", "title_color": "0F2C59"},
    }
    cfg = colors.get(alert_type.upper(), colors["NOTE"])
    
    table = doc.add_table(rows=1, cols=1)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    table.columns[0].width = Inches(6.5)
    
    cell = table.cell(0, 0)
    set_cell_background(cell, cfg["bg"])
    set_cell_margins(cell, top=140, bottom=140, left=200, right=160)
    set_cell_border(cell, 
                    left={"val": "single", "sz": "24", "color": cfg["border"]},
                    top={"val": "single", "sz": "4", "color": "E2E8F0"},
                    bottom={"val": "single", "sz": "4", "color": "E2E8F0"},
                    right={"val": "single", "sz": "4", "color": "E2E8F0"})
    
    p = cell.paragraphs[0]
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(4)
    run_title = p.add_run(f"📌 {cfg['title']}\n")
    run_title.font.name = "Calibri"
    run_title.font.size = Pt(9.5)
    run_title.font.bold = True
    run_title.font.color.rgb = RGBColor.from_string(cfg["title_color"])
    
    # Текст выноски
    lines = text.strip().split("\n")
    for idx, line in enumerate(lines):
        line = line.strip()
        if not line:
            continue
        p_line = cell.add_paragraph() if idx > 0 else p
        p_line.paragraph_format.space_before = Pt(1)
        p_line.paragraph_format.space_after = Pt(2)
        p_line.paragraph_format.line_spacing = 1.15
        add_formatted_runs(p_line, line, font_size=Pt(10), color="1F2937")
        
    doc.add_paragraph().paragraph_format.space_after = Pt(4)

def add_code_block(doc, code_text):
    """Вставить блок кода / ASCII-схему в рамке с моноширинным шрифтом"""
    table = doc.add_table(rows=1, cols=1)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    table.columns[0].width = Inches(6.5)
    
    cell = table.cell(0, 0)
    set_cell_background(cell, "F8FAFC")
    set_cell_margins(cell, top=120, bottom=120, left=160, right=160)
    set_cell_border(cell, 
                    left={"val": "single", "sz": "12", "color": "94A3B8"},
                    top={"val": "single", "sz": "4", "color": "CBD5E1"},
                    bottom={"val": "single", "sz": "4", "color": "CBD5E1"},
                    right={"val": "single", "sz": "4", "color": "CBD5E1"})
    
    p = cell.paragraphs[0]
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.line_spacing = 1.05
    run = p.add_run(code_text.strip())
    run.font.name = "Consolas"
    run.font.size = Pt(8.5)
    run.font.color.rgb = RGBColor.from_string("0F172A")
    
    doc.add_paragraph().paragraph_format.space_after = Pt(4)

def add_formatted_runs(paragraph, text, font_size=Pt(10.5), color="1F2937"):
    """Разбор **жирного**, *курсива* и `кода` внутри строки"""
    # Паттерн для токенизации: жирный, код, курсив
    pattern = re.compile(r'(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)')
    tokens = pattern.split(text)
    
    for token in tokens:
        if not token:
            continue
        if token.startswith('**') and token.endswith('**') and len(token) >= 4:
            run = paragraph.add_run(token[2:-2])
            run.font.bold = True
            run.font.name = "Calibri"
            run.font.size = font_size
            run.font.color.rgb = RGBColor.from_string(color)
        elif token.startswith('*') and token.endswith('*') and len(token) >= 2:
            run = paragraph.add_run(token[1:-1])
            run.font.italic = True
            run.font.name = "Calibri"
            run.font.size = font_size
            run.font.color.rgb = RGBColor.from_string(color)
        elif token.startswith('`') and token.endswith('`') and len(token) >= 2:
            run = paragraph.add_run(token[1:-1])
            run.font.name = "Consolas"
            run.font.size = Pt(font_size.pt * 0.92)
            run.font.color.rgb = RGBColor.from_string("0369A1")
            # подсветка фона
        else:
            run = paragraph.add_run(token)
            run.font.name = "Calibri"
            run.font.size = font_size
            run.font.color.rgb = RGBColor.from_string(color)

def parse_markdown_to_docx(md_path, doc):
    """Парсинг markdown файла и добавление форматированных элементов в docx"""
    with open(md_path, 'r', encoding='utf-8') as f:
        content = f.read()

    lines = content.split('\n')
    i = 0
    total = len(lines)
    
    in_code_block = False
    code_lines = []
    
    in_table = False
    table_rows = []
    
    in_callout = False
    callout_lines = []
    callout_type = "NOTE"

    while i < total:
        line = lines[i]
        stripped = line.strip()
        
        # 1. Обработка блоков кода (``` ... ```)
        if stripped.startswith('```'):
            if in_code_block:
                add_code_block(doc, '\n'.join(code_lines))
                code_lines = []
                in_code_block = False
            else:
                in_code_block = True
                code_lines = []
            i += 1
            continue
        
        if in_code_block:
            code_lines.append(line)
            i += 1
            continue

        # 2. Обработка таблиц (| col | col |)
        if stripped.startswith('|') and stripped.endswith('|'):
            # Проверяем строку разделителя (|---|---|)
            if re.match(r'^\|[\s\-:|]+\|$', stripped):
                i += 1
                continue
            cells = [c.strip() for c in stripped.split('|')[1:-1]]
            table_rows.append(cells)
            in_table = True
            i += 1
            continue
        else:
            if in_table and table_rows:
                # Рендерим накопленную таблицу
                render_table(doc, table_rows)
                table_rows = []
                in_table = False

        # 3. Обработка Callout / Blockquotes (> [!TIP], > ...)
        if stripped.startswith('>'):
            callout_content = stripped[1:].strip()
            # Проверка типа alert
            m = re.match(r'^\[!(TIP|IMPORTANT|WARNING|CAUTION|NOTE)\]', callout_content)
            if m:
                callout_type = m.group(1)
                in_callout = True
                callout_lines = []
            else:
                if not in_callout:
                    in_callout = True
                    callout_type = "NOTE"
                    callout_lines = []
                callout_lines.append(callout_content)
            i += 1
            continue
        else:
            if in_callout and callout_lines:
                add_callout(doc, '\n'.join(callout_lines), alert_type=callout_type)
                callout_lines = []
                in_callout = False

        # 4. Пропуск пустых строк
        if not stripped:
            i += 1
            continue

        # 5. Горизонтальная линия ---
        if stripped in ('---', '***', '___'):
            p_div = doc.add_paragraph()
            p_div.paragraph_format.space_before = Pt(6)
            p_div.paragraph_format.space_after = Pt(6)
            r_div = p_div.add_run("―" * 55)
            r_div.font.color.rgb = RGBColor.from_string("CBD5E1")
            r_div.font.size = Pt(8)
            i += 1
            continue

        # 6. Заголовки (#, ##, ###, ####)
        if stripped.startswith('#'):
            h_match = re.match(r'^(#{1,5})\s+(.*)$', stripped)
            if h_match:
                level = len(h_match.group(1))
                h_text = h_match.group(2)
                p_h = doc.add_paragraph()
                
                if level == 1:
                    p_h.paragraph_format.space_before = Pt(18)
                    p_h.paragraph_format.space_after = Pt(8)
                    p_h.paragraph_format.keep_with_next = True
                    run = p_h.add_run(h_text)
                    run.font.name = "Calibri"
                    run.font.size = Pt(17)
                    run.font.bold = True
                    run.font.color.rgb = RGBColor.from_string("0F2C59") # Deep Navy
                elif level == 2:
                    p_h.paragraph_format.space_before = Pt(14)
                    p_h.paragraph_format.space_after = Pt(6)
                    p_h.paragraph_format.keep_with_next = True
                    run = p_h.add_run(h_text)
                    run.font.name = "Calibri"
                    run.font.size = Pt(13.5)
                    run.font.bold = True
                    run.font.color.rgb = RGBColor.from_string("1E40AF") # Royal Blue
                elif level == 3:
                    p_h.paragraph_format.space_before = Pt(10)
                    p_h.paragraph_format.space_after = Pt(4)
                    p_h.paragraph_format.keep_with_next = True
                    run = p_h.add_run(h_text)
                    run.font.name = "Calibri"
                    run.font.size = Pt(12)
                    run.font.bold = True
                    run.font.color.rgb = RGBColor.from_string("0369A1") # Sky Blue
                else:
                    p_h.paragraph_format.space_before = Pt(8)
                    p_h.paragraph_format.space_after = Pt(3)
                    p_h.paragraph_format.keep_with_next = True
                    run = p_h.add_run(h_text)
                    run.font.name = "Calibri"
                    run.font.size = Pt(11)
                    run.font.bold = True
                    run.font.color.rgb = RGBColor.from_string("334155")
                i += 1
                continue

        # 7. Списки (*, -, 1.)
        bullet_match = re.match(r'^(\*|-|\+)\s+(.*)$', stripped)
        num_match = re.match(r'^(\d+\.)\s+(.*)$', stripped)
        
        if bullet_match:
            p_list = doc.add_paragraph(style='List Bullet')
            p_list.paragraph_format.space_before = Pt(1)
            p_list.paragraph_format.space_after = Pt(2)
            p_list.paragraph_format.line_spacing = 1.15
            add_formatted_runs(p_list, bullet_match.group(2), font_size=Pt(10))
            i += 1
            continue
        elif num_match:
            p_list = doc.add_paragraph()
            p_list.paragraph_format.space_before = Pt(1)
            p_list.paragraph_format.space_after = Pt(2)
            p_list.paragraph_format.left_indent = Inches(0.25)
            p_list.paragraph_format.line_spacing = 1.15
            r_num = p_list.add_run(num_match.group(1) + " ")
            r_num.font.bold = True
            r_num.font.name = "Calibri"
            r_num.font.size = Pt(10)
            r_num.font.color.rgb = RGBColor.from_string("1E40AF")
            add_formatted_runs(p_list, num_match.group(2), font_size=Pt(10))
            i += 1
            continue

        # 8. Обычный абзац текста
        p_body = doc.add_paragraph()
        p_body.paragraph_format.space_before = Pt(2)
        p_body.paragraph_format.space_after = Pt(4)
        p_body.paragraph_format.line_spacing = 1.15
        add_formatted_runs(p_body, stripped, font_size=Pt(10.5))
        i += 1

    # Завершающие буферы
    if in_table and table_rows:
        render_table(doc, table_rows)
    if in_callout and callout_lines:
        add_callout(doc, '\n'.join(callout_lines), alert_type=callout_type)

def render_table(doc, rows_data):
    """Отрисовка красивой таблицы Word с заголовком и чередующейся заливкой"""
    if not rows_data:
        return
    num_rows = len(rows_data)
    num_cols = max(len(r) for r in rows_data)
    
    table = doc.add_table(rows=num_rows, cols=num_cols)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    
    # Стилизация шапки и строк
    for r_idx, row in enumerate(rows_data):
        is_header = (r_idx == 0)
        bg_color = "0F2C59" if is_header else ("F8FAFC" if r_idx % 2 == 1 else "FFFFFF")
        text_color = "FFFFFF" if is_header else "1F2937"
        
        for c_idx in range(num_cols):
            cell = table.cell(r_idx, c_idx)
            val = row[c_idx] if c_idx < len(row) else ""
            set_cell_background(cell, bg_color)
            set_cell_margins(cell, top=100, bottom=100, left=120, right=120)
            set_cell_border(cell,
                            top={"val": "single", "sz": "4", "color": "CBD5E1"},
                            bottom={"val": "single", "sz": "6" if is_header else "4", "color": "0F2C59" if is_header else "E2E8F0"},
                            left={"val": "single", "sz": "4", "color": "E2E8F0"},
                            right={"val": "single", "sz": "4", "color": "E2E8F0"})
            
            p = cell.paragraphs[0]
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(1)
            p.paragraph_format.line_spacing = 1.1
            
            if is_header:
                run = p.add_run(val)
                run.font.name = "Calibri"
                run.font.bold = True
                run.font.size = Pt(9.5)
                run.font.color.rgb = RGBColor.from_string(text_color)
            else:
                add_formatted_runs(p, val, font_size=Pt(9), color=text_color)
                
    doc.add_paragraph().paragraph_format.space_after = Pt(4)

def build_full_book():
    """Сборка всей книги в единый документ"""
    doc = Document()
    
    # Настройки страницы: стандарт А4, поля 2 см
    for section in doc.sections:
        section.page_width = Inches(8.27)
        section.page_height = Inches(11.69)
        section.top_margin = Inches(0.75)
        section.bottom_margin = Inches(0.75)
        section.left_margin = Inches(0.8)
        section.right_margin = Inches(0.8)
        
        # Колонтитулы
        footer = section.footer
        p_ft = footer.paragraphs[0]
        p_ft.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        r_ft = p_ft.add_run("LineOps | Всероссийский конкурс «Инженеры транспорта» | Финал 2026")
        r_ft.font.name = "Calibri"
        r_ft.font.size = Pt(8)
        r_ft.font.color.rgb = RGBColor.from_string("94A3B8")

    # ТИТУЛЬНЫЙ ЛИСТ
    p_pre = doc.add_paragraph()
    p_pre.paragraph_format.space_before = Pt(40)
    p_pre.paragraph_format.space_after = Pt(6)
    r_pre = p_pre.add_run("ВСЕРОССИЙСКИЙ КОНКУРС «ИНЖЕНЕРЫ ТРАНСПОРТА» 2026\nНАПРАВЛЕНИЕ «АВИАПЕРЕВОЗКИ» • ПАО «АЭРОФЛОТ» / ООО «АЭРОФЛОТ ТЕХНИКС»")
    r_pre.font.name = "Calibri"
    r_pre.font.size = Pt(10)
    r_pre.font.bold = True
    r_pre.font.color.rgb = RGBColor.from_string("2563EB")
    
    p_title = doc.add_paragraph()
    p_title.paragraph_format.space_before = Pt(12)
    p_title.paragraph_format.space_after = Pt(10)
    r_title = p_title.add_run("LineOps: Полный курс подготовки финалиста")
    r_title.font.name = "Calibri"
    r_title.font.size = Pt(26)
    r_title.font.bold = True
    r_title.font.color.rgb = RGBColor.from_string("0F2C59")
    
    p_sub = doc.add_paragraph()
    p_sub.paragraph_format.space_before = Pt(0)
    p_sub.paragraph_format.space_after = Pt(18)
    r_sub = p_sub.add_run("Оперативное техническое обслуживание ВС на перроне базового хаба Шереметьево (SVO):\n"
                          "Авиационные правила РФ (ФАП-147/236, ФАП-285/145), интеграция с реальными ИТ-системами,\n"
                          "математика Kuhn-Munkres O(N³), полный стек и 30 убойных ответов на каверзные вопросы жюри")
    r_sub.font.name = "Calibri"
    r_sub.font.size = Pt(12)
    r_sub.font.color.rgb = RGBColor.from_string("475569")
    
    # Линия
    p_line = doc.add_paragraph()
    r_line = p_line.add_run("―" * 50)
    r_line.font.color.rgb = RGBColor.from_string("0F2C59")
    r_line.font.size = Pt(10)
    
    p_meta = doc.add_paragraph()
    p_meta.paragraph_format.space_before = Pt(16)
    p_meta.paragraph_format.space_after = Pt(6)
    p_meta.paragraph_format.line_spacing = 1.3
    
    meta_runs = [
        ("Команда проекта: ", True, "1F2937"),
        ("Лицей № 27 имени Героя Советского Союза И. Е. Кустова г. Брянска\n", False, "1F2937"),
        ("Авторы: ", True, "1F2937"),
        ("Дмитрий Фастовец, Матвей Глушенков, Мария Козлова\n", False, "1F2937"),
        ("Статус прототипа: ", True, "1F2937"),
        ("1188 автотестов (100% pass), двойное ядро TS+Go со 100% паритетом, живой полигон SVO\n", False, "059669"),
        ("Формат освоения: ", True, "1F2937"),
        ("3 часа полезной нагрузки в поезде перед очной защитой\n", False, "2563EB"),
        ("Дата актуализации: ", True, "1F2937"),
        ("Осень 2026 г. (с учётом Приказа Минтранса № 236 и Приказа № 367 / ФАП-145)\n", False, "1F2937")
    ]
    for m_text, m_bold, m_col in meta_runs:
        r = p_meta.add_run(m_text)
        r.font.name = "Calibri"
        r.font.size = Pt(10)
        r.font.bold = m_bold
        r.font.color.rgb = RGBColor.from_string(m_col)
        
    doc.add_page_break()

    # Список глав
    guide_dir = r"C:\Users\димыч\Projects\linops\docs\train_guide"
    chapters = [
        ("Введение и план 3-часового курса в поезде", os.path.join(guide_dir, "README.md")),
        ("Глава 1. ФАПы и авиационное законодательство РФ простым языком", os.path.join(guide_dir, "01_FAP_AND_REGULATIONS.md")),
        ("Глава 2. Интеграция с реальными ИТ-системами авиации РФ", os.path.join(guide_dir, "02_SYSTEMS_AND_INTEGRATION.md")),
        ("Глава 3. Перрон Шереметьево: регламенты, логистика и физика", os.path.join(guide_dir, "03_APRON_LOGISTICS_AND_SVO.md")),
        ("Глава 4. Архитектура, алгоритмы и полная аргументация стека технологий", os.path.join(guide_dir, "04_ALGORITHMS_AND_TECH_CORE.md")),
        ("Глава 5. Шпаргалка финалиста: 30 каверзных вопросов жюри и питч", os.path.join(guide_dir, "05_JURY_QA_AND_TRAIN_READ.md")),
        ("Глава 6. Логистика ЗИП, комплекты оснастки и сценарий Live-демо", os.path.join(guide_dir, "06_PARTS_LOGISTICS_AND_LIVE_DEMO.md")),
    ]

    for title, path in chapters:
        if os.path.exists(path):
            print(f"Парсинг: {title} ({os.path.basename(path)})...")
            parse_markdown_to_docx(path, doc)
            doc.add_page_break()
        else:
            print(f"Внимание: файл {path} не найден!")

    desktop_path = r"C:\Users\димыч\Desktop\LineOps_Полный_Курс_Финалиста.docx"
    doc.save(desktop_path)
    print(f"\n[УСПЕХ] Документ успешно создан и сохранен:\n{desktop_path}")
    print(f"Размер файла: {os.path.getsize(desktop_path) / 1024:.1f} КБ")

if __name__ == "__main__":
    build_full_book()
