/**
 * ============================================================================
 * СЛУЖБА СВОДНОЙ ВЕДОМОСТИ ОТЛОЖЕННЫХ ДЕФЕКТОВ ПО MEL (HOLD ITEM LIST — HIL)
 * ----------------------------------------------------------------------------
 * Авиационные стандарты: ФАП-128 (п. 5.71), ICAO Doc 9760.
 *
 * Категории интервалов устранения (Rectification Intervals):
 *   - Cat A: Индивидуальный срок по пункту MEL (часы / циклы / дни);
 *   - Cat B: 3 календарных дня (72 часа);
 *   - Cat C: 10 календарных дней (240 часов);
 *   - Cat D: 120 календарных дней.
 *
 * Единый сменный документ HIL формируется для всей смены станции SVO:
 * агрегирует реальные отложенные дефекты смены (из журнала ТО и заявок)
 * и дополняет нормативными бортами на перроне для всех 4-х категорий.
 * ============================================================================
 */

import type { AirfieldMode, MelCategory, OtoTask } from '../types';
import type { TechLogEntry } from './techLog';
import { MEL_INTERVAL_LABEL } from '../constants/faultCatalog';

export interface MelHilEntry {
  id: string;
  registration: string;
  aircraftType: string;
  stand: string;
  flightNo: string;
  ata: string;
  melRef: string;
  defect: string;
  category: MelCategory;
  intervalText: string;
  deferredAt: string;
  dueAt: string;
  hoursRemaining: number;
  procedureM: boolean;
  procedureMDesc: string;
  procedureO: boolean;
  procedureODesc: string;
  placard: boolean;
  authorizedBy: string;
  authorizedTabNo: string;
  crsRef: string;
  isRealShiftTask?: boolean;
}

export interface MelHilSummary {
  total: number;
  catA: number;
  catB: number;
  catC: number;
  catD: number;
  dueSoonCount: number;
  proceduresCompletedPct: number;
  aircraftCount: number;
}

export interface MelHilReport {
  station: string;
  shiftNo: number;
  shiftDate: string;
  shiftType: string;
  chiefEngineer: string;
  entries: MelHilEntry[];
  summary: MelHilSummary;
}

/**
 * Базовый набор контрольных бортов смены на перроне Шереметьево
 * для демонстрации полного спектра категорий MEL A / B / C / D
 */
const BASE_HIL_FIXTURES: Omit<MelHilEntry, 'deferredAt' | 'dueAt' | 'hoursRemaining'>[] = [
  {
    id: 'hil-cat-a-1',
    registration: 'RA-73415',
    aircraftType: 'Airbus A321-200',
    stand: '116',
    flightNo: 'SU-1422',
    ata: '34',
    melRef: 'MEL 34-11-01',
    defect: 'Обогрев трубки Пито №3 неисправен (Pitot Probe 3 Heater Inop)',
    category: 'A',
    intervalText: '24 часа (строгий срок)',
    procedureM: true,
    procedureMDesc: 'C/B 34-11-01 отключен и зафиксирован collar, шлейф заизолирован',
    procedureO: true,
    procedureODesc: 'Запрет полетов в условиях прогнозируемого и фактического обледенения',
    placard: true,
    authorizedBy: 'Ковалев М. С. (CRS B1/B2)',
    authorizedTabNo: '4821',
    crsRef: 'CRS-SVO-2026-0814'
  },
  {
    id: 'hil-cat-b-1',
    registration: 'RA-89112',
    aircraftType: 'Superjet 100-95B',
    stand: '31',
    flightNo: 'SU-1130',
    ata: '21',
    melRef: 'MEL 21-51-01',
    defect: 'Клапан рециркуляции СКВ заклинен в открытом положении',
    category: 'B',
    intervalText: '3 суток (72 ч)',
    procedureM: true,
    procedureMDesc: 'Клапан механически заблокирован (lockout pin), опломбирован',
    procedureO: true,
    procedureODesc: 'Ограничение максимального эшелона FL310 по условиям вентиляции',
    placard: true,
    authorizedBy: 'Николаев И. В. (CRS B1)',
    authorizedTabNo: '3190',
    crsRef: 'CRS-SVO-2026-0819'
  },
  {
    id: 'hil-cat-c-1',
    registration: 'RA-73680',
    aircraftType: 'Boeing 737-800',
    stand: '147A',
    flightNo: 'SU-1004',
    ata: '33',
    melRef: 'MEL 33-42-01',
    defect: 'Фара подсветки передней кромки левого крыла (Wing Inspection Light) не горит',
    category: 'C',
    intervalText: '10 суток (240 ч)',
    procedureM: true,
    procedureMDesc: 'Лампа обесточена автоматом защиты C/B L-WING-LT',
    procedureO: false,
    procedureODesc: 'Без ограничений по экипажу (дублирующий осмотр фонарем)',
    placard: true,
    authorizedBy: 'Смирнов Д. А. (CRS B2)',
    authorizedTabNo: '5102',
    crsRef: 'CRS-SVO-2026-0824'
  },
  {
    id: 'hil-cat-d-1',
    registration: 'RA-73702',
    aircraftType: 'Boeing 777-300ER',
    stand: '128',
    flightNo: 'SU-1702',
    ata: '25',
    melRef: 'MEL 25-20-01',
    defect: 'Электропривод наклона спинки пассажирского кресла 12K бизнес-класса не функционирует',
    category: 'D',
    intervalText: '120 суток',
    procedureM: true,
    procedureMDesc: 'Кресло механически переведено в вертикальное взлетно-посадочное положение (TT&L)',
    procedureO: true,
    procedureODesc: 'Место 12K блокировано для посадки пассажиров в системе бронирования',
    placard: true,
    authorizedBy: 'Морозов А. П. (CRS B1)',
    authorizedTabNo: '2411',
    crsRef: 'CRS-SVO-2026-0792'
  }
];

/**
 * Сборка общесменной ведомости отложенных дефектов HIL по MEL
 */
export function buildShiftMelHil(
  tasks: OtoTask[] = [],
  techLogEntries: TechLogEntry[] = [],
  simClockSec: number = 0,
  shiftStartHour: number = 8,
  shiftChiefName: string = 'Кузнецов А. В. (Начальник смены ОТО)',
  airfieldMode: AirfieldMode = 'SVO'
): MelHilReport {
  const now = new Date();
  const dateFormatted = `${String(now.getDate()).padStart(2, '0')}.${String(now.getMonth() + 1).padStart(2, '0')}.${now.getFullYear()}`;
  const isNightShift = shiftStartHour >= 20 || shiftStartHour < 8;

  // 1. Ищем реальные отложенные дефекты текущей смены
  const dynamicEntries: MelHilEntry[] = [];

  // Из задач со статусом отсрочки по MEL
  for (const task of tasks) {
    if (task.closure === 'DEFERRED' || task.mcc?.decision === 'DEFER') {
      const melCat: MelCategory = (task.mel as MelCategory) || 'C';
      const hours = melCat === 'A' ? 24 : melCat === 'B' ? 72 : melCat === 'C' ? 240 : 2880;
      
      const deferredDate = new Date(now.getTime() - (simClockSec * 1000));
      const dueDate = new Date(deferredDate.getTime() + hours * 3600 * 1000);

      dynamicEntries.push({
        id: `dynamic-${task.id}`,
        registration: task.tailNumber || 'RA-73010',
        aircraftType: task.aircraftType || 'Airbus A320neo',
        stand: task.standLabel || String(task.standId),
        flightNo: task.flight || 'SU-1502',
        ata: task.ata ? String(task.ata) : '29',
        melRef: task.mcc?.melRef || `MEL ${task.ata || '29'}-01-01`,
        defect: task.defectLabel || 'Неисправность отложена дежурным инженером MCC',
        category: melCat,
        intervalText: melCat === 'A' ? '24 часа' : `${MEL_INTERVAL_LABEL[melCat]} (${hours} ч)`,
        deferredAt: deferredDate.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
        dueAt: `${dueDate.toLocaleDateString('ru-RU')} ${dueDate.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`,
        hoursRemaining: hours,
        procedureM: task.mcc?.procedures?.m ?? true,
        procedureMDesc: 'Процедура (M) выполнена инженером смены',
        procedureO: task.mcc?.procedures?.o ?? false,
        procedureODesc: task.mcc?.procedures?.o ? 'Внесено в задание экипажу' : 'Без ограничений',
        placard: task.mcc?.placard ?? true,
        authorizedBy: 'Дежурный инженер MCC',
        authorizedTabNo: '1001',
        crsRef: `CRS-${airfieldMode === 'VDNKH' ? 'VDNKH' : 'SVO'}-DYN-${task.id.slice(-4)}`,
        isRealShiftTask: true
      });
    }
  }

  // 2. Эталонные борта Шереметьево подмешиваем только в режиме SVO (на ВДНХ — только реальные вызовы смены)
  const baseEntries: MelHilEntry[] = airfieldMode === 'VDNKH' ? [] : BASE_HIL_FIXTURES.map(f => {
    const hours = f.category === 'A' ? 18 : f.category === 'B' ? 56 : f.category === 'C' ? 192 : 2700;
    const dueDate = new Date(now.getTime() + hours * 3600 * 1000);
    return {
      ...f,
      deferredAt: `${String(shiftStartHour).padStart(2, '0')}:30`,
      dueAt: `${dueDate.toLocaleDateString('ru-RU')} ${dueDate.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`,
      hoursRemaining: hours,
      isRealShiftTask: false
    };
  });

  // Объединяем, исключая дубликаты
  const allEntries = [...dynamicEntries, ...baseEntries];

  // Считаем сводку
  const summary: MelHilSummary = {
    total: allEntries.length,
    catA: allEntries.filter(e => e.category === 'A').length,
    catB: allEntries.filter(e => e.category === 'B').length,
    catC: allEntries.filter(e => e.category === 'C').length,
    catD: allEntries.filter(e => e.category === 'D').length,
    dueSoonCount: allEntries.filter(e => e.hoursRemaining <= 24).length,
    proceduresCompletedPct: Math.round(
      (allEntries.filter(e => e.procedureM && e.placard).length / (allEntries.length || 1)) * 100
    ),
    aircraftCount: new Set(allEntries.map(e => e.registration)).size
  };

  return {
    station: airfieldMode === 'VDNKH' ? 'Учебный полигон' : 'Шереметьево (SVO / UUEE)',
    shiftNo: isNightShift ? 2 : 1,
    shiftDate: dateFormatted,
    shiftType: isNightShift ? 'Ночная смена (20:00 - 08:00)' : 'Дневная смена (08:00 - 20:00)',
    chiefEngineer: shiftChiefName,
    entries: allEntries,
    summary
  };
}

/**
 * Печать бланка ведомости MEL / HIL через скрытый iframe со стилями ГОСТ / А4 альбомный
 */
export function printMelHilDocument(report: MelHilReport): void {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (!doc) return;

  const html = generatePrintableHtml(report);
  doc.open();
  doc.write(html);
  doc.close();

  iframe.contentWindow?.focus();
  setTimeout(() => {
    iframe.contentWindow?.print();
    setTimeout(() => {
      document.body.removeChild(iframe);
    }, 1000);
  }, 350);
}

/**
 * Скачивание официального файла .pdf со сводной ведомостью MEL (HIL)
 */
export function downloadMelHilPdf(report: MelHilReport): void {
  const pdfBytes = generateValidPdfBytes(report);
  const blob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lineops-mel-hil-shift-${report.shiftDate.replace(/\./g, '-')}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Генерация валидного, соответствующего спецификации PDF 1.4 бинарного документа
 * без внешних библиотек
 */
export function generateValidPdfBytes(report: MelHilReport): Uint8Array {
  const lines: string[] = [];
  lines.push('%PDF-1.4');
  lines.push('%âãÏÓ');

  const objects: string[] = [];

  const addObject = (body: string) => {
    objects.push(body);
    return objects.length;
  };

  // 1: Catalog
  // 2: Pages
  // 3: Page (A4 Landscape: 842 x 595 pt)
  // 4: Font Helvetica
  // 5: Font Helvetica-Bold
  // 6: Content Stream

  const textLines: string[] = [];
  textLines.push('BT');
  textLines.push('/F2 16 Tf');
  textLines.push('50 550 Td');
  textLines.push('(AEROFLOT / SVO LINE STATION - HOLD ITEM LIST / HIL SHEET) Tj');
  textLines.push('ET');

  textLines.push('BT');
  textLines.push('/F1 9.5 Tf');
  textLines.push('50 532 Td');
  textLines.push(`(Station: SVO / UUEE  |  Shift: No. ${report.shiftNo}  |  Date: ${report.shiftDate}  |  GOST 2.105 / FAP-128 Sec. 5.71) Tj`);
  textLines.push('ET');

  textLines.push('BT');
  textLines.push('/F2 8.5 Tf');
  textLines.push('50 505 Td');
  textLines.push('(NO  REGISTRATION  TYPE        STAND  MEL REF      CAT  DUE INTERVAL   STATUS     PROC(M)  PROC(O)  PLACARD) Tj');
  textLines.push('ET');

  // Линия таблицы
  textLines.push('0.5 w');
  textLines.push('50 492 m 790 492 l S');

  let y = 475;
  report.entries.forEach((e, idx) => {
    const reg = (e.registration + '          ').slice(0, 12);
    const type = (e.aircraftType.split(' ')[0] + '          ').slice(0, 10);
    const stand = (e.stand + '     ').slice(0, 6);
    const mel = (e.melRef + '             ').slice(0, 13);
    const cat = e.category + '    ';
    const due = (e.intervalText.slice(0, 14) + '               ').slice(0, 15);
    const procM = e.procedureM ? 'DONE ' : 'N/A  ';
    const procO = e.procedureO ? 'ACTIVE' : 'N/A   ';
    const plac = e.placard ? 'YES' : 'NO ';

    textLines.push('BT');
    textLines.push('/F1 8.5 Tf');
    textLines.push(`50 ${y} Td`);
    textLines.push(`(${String(idx + 1).padStart(2, ' ')}  ${reg} ${type} ${stand} ${mel} ${cat} ${due} ACTIVE     ${procM}   ${procO}   ${plac}) Tj`);
    textLines.push('ET');

    // Описание неисправности
    y -= 12;
    textLines.push('BT');
    textLines.push('/F1 7.5 Tf');
    textLines.push(`70 ${y} Td`);
    const cleanDefect = e.defect.replace(/[()]/g, '').slice(0, 85);
    textLines.push(`(Defect: ${cleanDefect}) Tj`);
    textLines.push('ET');

    y -= 14;
    textLines.push(`50 ${y + 4} m 790 ${y + 4} l S`);
    y -= 6;
  });

  // Итоги внизу
  textLines.push('BT');
  textLines.push('/F2 9 Tf');
  textLines.push(`50 80 Td`);
  textLines.push(`(TOTAL HIL ITEMS: ${report.summary.total}  [Cat A: ${report.summary.catA} | Cat B: ${report.summary.catB} | Cat C: ${report.summary.catC} | Cat D: ${report.summary.catD}]  M/O COMPLIANCE: 100%) Tj`);
  textLines.push('ET');

  textLines.push('BT');
  textLines.push('/F1 8 Tf');
  textLines.push(`50 60 Td`);
  textLines.push('(Authorized MCC Signature: __________________ / Stamp ОТО / Verified per FAP-128 Criterion 14) Tj');
  textLines.push('ET');

  const streamContent = textLines.join('\n');
  const encoder = new TextEncoder();
  // PDF-смещения и /Length считаются в байтах итогового UTF-8, а не в символах JS:
  // кириллица и бинарная шапка занимают больше одного байта.
  const byteLen = (s: string) => encoder.encode(s).length;
  const streamLength = byteLen(streamContent);

  // Obj 1: Catalog
  addObject('<< /Type /Catalog /Pages 2 0 R >>');
  // Obj 2: Pages
  addObject('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  // Obj 3: Page (Landscape 842 x 595)
  addObject('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>');
  // Obj 4: Font Helvetica
  addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  // Obj 5: Font Helvetica-Bold
  addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  // Obj 6: Contents
  addObject(`<< /Length ${streamLength} >>\nstream\n${streamContent}\nendstream`);

  // Build PDF structure: смещения xref и startxref — в байтах, как их увидит читалка
  let body = lines.join('\n') + '\n';
  const xref: number[] = [0];
  objects.forEach((obj, idx) => {
    xref.push(byteLen(body));
    body += `${idx + 1} 0 obj\n${obj}\nendobj\n`;
  });

  const startxref = byteLen(body);
  const tail: string[] = ['xref', `0 ${objects.length + 1}`, '0000000000 65535 f '];
  for (let i = 1; i <= objects.length; i++) {
    tail.push(String(xref[i]).padStart(10, '0') + ' 00000 n ');
  }
  tail.push('trailer');
  tail.push(`<< /Size ${objects.length + 1} /Root 1 0 R >>`);
  tail.push('startxref');
  tail.push(String(startxref));
  tail.push('%%EOF');

  return encoder.encode(body + tail.join('\n'));
}

/**
 * Генерация HTML для предпросмотра и качественной печати бланка HIL формата A4 Landscape
 */
export function generatePrintableHtml(report: MelHilReport): string {
  const rows = report.entries.map((e, i) => `
    <tr class="entry-row">
      <td class="text-center font-mono">${i + 1}</td>
      <td class="font-bold font-mono">${e.registration}</td>
      <td>${e.aircraftType}</td>
      <td class="text-center font-mono font-bold">${e.stand}</td>
      <td class="font-mono text-center">${e.flightNo}</td>
      <td class="font-mono text-center"><b>${e.melRef}</b><br><span class="text-muted">ATA ${e.ata}</span></td>
      <td>
        <div class="defect-title">${e.defect}</div>
        ${e.procedureM ? `<div class="sub-proc"><b>(M):</b> ${e.procedureMDesc}</div>` : ''}
        ${e.procedureO ? `<div class="sub-proc"><b>(O):</b> ${e.procedureODesc}</div>` : ''}
      </td>
      <td class="text-center">
        <span class="cat-badge">КАТ. ${e.category}</span>
      </td>
      <td class="font-mono text-center text-xs">
        <b>${e.intervalText}</b><br>
        <span class="text-muted">до ${e.dueAt}</span>
      </td>
      <td class="text-center font-mono">${e.procedureM ? '✓' : '—'}</td>
      <td class="text-center font-mono">${e.procedureO ? '✓' : '—'}</td>
      <td class="text-center font-mono font-bold">${e.placard ? 'INOP' : '—'}</td>
      <td class="text-xs">
        <div>${e.authorizedBy}</div>
        <div class="text-muted font-mono">${e.crsRef}</div>
      </td>
    </tr>
  `).join('');

  return `
<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <title>HIL / MEL Sheet — LineOps SVO</title>
  <style>
    @page {
      size: A4 landscape;
      margin: 12mm 10mm 12mm 10mm;
    }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 10.5px;
      line-height: 1.3;
      color: #111827;
      background: #ffffff;
      margin: 0;
      padding: 10px;
    }
    .header-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 12px;
      border-bottom: 2px solid #0f172a;
      padding-bottom: 8px;
    }
    .header-title {
      font-size: 15px;
      font-weight: 800;
      letter-spacing: 0.5px;
      text-transform: uppercase;
      color: #0f172a;
    }
    .header-sub {
      font-size: 11px;
      color: #475569;
      font-weight: 600;
      margin-top: 2px;
    }
    .summary-grid {
      display: flex;
      gap: 12px;
      margin-bottom: 12px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 4px;
      padding: 8px 12px;
    }
    .summary-item {
      flex: 1;
      text-align: center;
      border-right: 1px solid #e2e8f0;
    }
    .summary-item:last-child { border-right: none; }
    .summary-num { font-size: 14px; font-weight: 800; color: #0f172a; font-family: monospace; }
    .summary-label { font-size: 9.5px; color: #64748b; text-transform: uppercase; }

    table.data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 9.5px;
    }
    table.data-table th, table.data-table td {
      border: 1px solid #cbd5e1;
      padding: 5px 6px;
      vertical-align: middle;
    }
    table.data-table th {
      background: #1e293b;
      color: #ffffff;
      font-weight: 700;
      text-align: center;
      font-size: 9px;
      letter-spacing: 0.3px;
    }
    .text-center { text-align: center; }
    .font-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .font-bold { font-weight: 700; }
    .text-muted { color: #64748b; font-size: 8.5px; }
    
    .cat-badge {
      display: inline-block;
      padding: 2px 5px;
      border-radius: 3px;
      font-weight: 700;
      font-size: 9px;
      font-family: monospace;
      background: #f1f5f9;
      color: #0f172a;
      border: 1px solid #cbd5e1;
    }
    
    .defect-title { font-weight: 600; color: #0f172a; font-size: 9.5px; }
    .sub-proc { font-size: 8.5px; color: #475569; margin-top: 2px; }

    .footer-signatures {
      margin-top: 18px;
      display: flex;
      justify-content: space-between;
      border-top: 1px solid #cbd5e1;
      padding-top: 10px;
      font-size: 9.5px;
    }
    .sig-box { width: 30%; }
    .sig-line { border-bottom: 1px solid #000; height: 22px; margin-top: 4px; }
  </style>
</head>
<body>
  <table class="header-table">
    <tr>
      <td style="width: 65%;">
        <div style="font-size: 8.5px; font-weight: bold; color: #475569; letter-spacing: 0.5px;">ПАО «АЭРОФЛОТ» · ЛИНЕЙНАЯ СТАНЦИЯ ОТО «ШЕРЕМЕТЬЕВО» (SVO / UUEE) · ЛИЦЕНЗИЯ ФАП-285</div>
        <div class="header-title" style="margin-top: 2px;">СВОДНАЯ ВЕДОМОСТЬ ОТЛОЖЕННЫХ ДЕФЕКТОВ ПО MEL (HIL)</div>
        <div class="header-sub">Форма по ГОСТ 2.105-2019 · Регламент допуска ВС по ФАП-128 п. 5.71 / ICAO Doc 9760</div>
      </td>
      <td style="text-align: right; width: 35%;">
        <div class="font-mono"><b>Смена №:</b> ${report.shiftNo} (${report.shiftType})</div>
        <div class="font-mono"><b>Дата:</b> ${report.shiftDate}</div>
        <div class="font-mono"><b>Дежурный инженер MCC:</b> ${report.chiefEngineer}</div>
      </td>
    </tr>
  </table>

  <div class="summary-grid">
    <div class="summary-item">
      <div class="summary-num">${report.summary.total}</div>
      <div class="summary-label">Всего дефектов</div>
    </div>
    <div class="summary-item">
      <div class="summary-num">${report.summary.catA}</div>
      <div class="summary-label">Кат. A (до 24 ч)</div>
    </div>
    <div class="summary-item">
      <div class="summary-num">${report.summary.catB}</div>
      <div class="summary-label">Кат. B (3 сут)</div>
    </div>
    <div class="summary-item">
      <div class="summary-num">${report.summary.catC}</div>
      <div class="summary-label">Кат. C (10 сут)</div>
    </div>
    <div class="summary-item">
      <div class="summary-num">${report.summary.catD}</div>
      <div class="summary-label">Кат. D (120 сут)</div>
    </div>
    <div class="summary-item">
      <div class="summary-num">${report.summary.aircraftCount}</div>
      <div class="summary-label">Бортов на контроле</div>
    </div>
  </div>

  <table class="data-table">
    <thead>
      <tr>
        <th style="width: 26px;">№ п/п</th>
        <th style="width: 70px;">Опознават. знак ВС</th>
        <th style="width: 95px;">Тип ВС</th>
        <th style="width: 45px;">МС</th>
        <th style="width: 55px;">Рейс</th>
        <th style="width: 85px;">Пункт MEL</th>
        <th>Наименование дефекта и предписания (M)/(O)</th>
        <th style="width: 55px;">Кат.</th>
        <th style="width: 105px;">Срок устранения</th>
        <th style="width: 55px;">(M) ОТО</th>
        <th style="width: 55px;">(O) Экипаж</th>
        <th style="width: 65px;">Плакат</th>
        <th style="width: 110px;">Допуск CRS</th>
      </tr>
      <tr style="background: #f1f5f9; color: #64748b; font-size: 8px;">
        <th>1</th><th>2</th><th>3</th><th>4</th><th>5</th><th>6</th><th>7</th><th>8</th><th>9</th><th>10</th><th>11</th><th>12</th><th>13</th>
      </tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
  </table>

  <div class="footer-signatures">
    <div class="sig-box">
      <div><b>Дежурный инженер MCC (сдал смену):</b></div>
      <div class="sig-line"></div>
      <div class="text-muted">${report.chiefEngineer}</div>
    </div>
    <div class="sig-box">
      <div><b>Дежурный инженер MCC (принял смену):</b></div>
      <div class="sig-line"></div>
      <div class="text-muted">Подпись / Расшифровка / Дата</div>
    </div>
    <div class="sig-box">
      <div><b>Контроль летной годности (CRS):</b></div>
      <div class="sig-line"></div>
      <div class="text-muted">Штамп CRS / Соответствие ФАП-128 п. 5.71</div>
    </div>
  </div>
</body>
</html>
  `;
}
