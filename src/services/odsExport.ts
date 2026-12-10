/**
 * ============================================================================
 * ЭКСПОРТ В ФОРМАТ ODF / ODS (OpenDocument Spreadsheet, ГОСТ Р ИСО/МЭК 26300)
 * ----------------------------------------------------------------------------
 * Создание валидных электронных таблиц .ods для LibreOffice Calc, «МойОфис Таблица»,
 * «Р7-Офис» (Astra Linux, РЕД ОС) и Excel без сторонних npm-зависимостей.
 *
 * Контейнер .ods представляет собой стандартный ZIP-архив с XML-манифестом,
 * стилями и табличной частью content.xml.
 * ============================================================================
 */

import type { TechLogEntry, TechLogShiftContext } from './techLog';
import { logClock, TECH_LOG_STATUS_LABEL, buildTechLog } from './techLog';
import type { DispatcherAlert } from './dispatcherAlerts';
import { DAY_PART_PROFILES } from '../core/dayPart';
import type { GanttBar } from './ganttModel';
import type { OtoTask, Worker, CrewNotification } from '../types';
import { VEHICLE_KIND_LABELS } from '../constants';
import { buildShiftMelHil } from './melHilService';

// --- Контрольная сумма CRC-32 для генератора ZIP ---
function makeCrcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
}

const CRC_TABLE = makeCrcTable();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

// --- Упаковщик ZIP (Store / Без сжатия, совместим с любым распаковщиком) ---
export interface ZipFileEntry {
  name: string;
  data: Uint8Array;
}

export function createZipArchive(files: ZipFileEntry[]): Uint8Array {
  const enc = new TextEncoder();
  const localHeaders: Uint8Array[] = [];
  const centralHeaders: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const checksum = crc32(f.data);
    const size = f.data.length;

    // Local Header (30 байт + имя + данные)
    const local = new Uint8Array(30 + nameBytes.length + size);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression: Store
    lv.setUint16(10, 0, true); // Time
    lv.setUint16(12, 0, true); // Date
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // Extra field len
    local.set(nameBytes, 30);
    local.set(f.data, 30 + nameBytes.length);
    localHeaders.push(local);

    // Central Directory Header (46 байт + имя)
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // Made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8
    cv.setUint16(10, 0, true); // Store
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true); // Offset of local header
    central.set(nameBytes, 46);
    centralHeaders.push(central);

    offset += local.length;
  }

  const centralOffset = offset;
  let centralSize = 0;
  for (const c of centralHeaders) centralSize += c.length;

  // End of Central Directory (22 байта)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true); // Disk number
  ev.setUint16(6, 0, true); // Disk where central dir starts
  ev.setUint16(8, files.length, true); // Records on this disk
  ev.setUint16(10, files.length, true); // Total records
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true); // Comment length

  let totalSize = offset + centralSize + 22;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const l of localHeaders) {
    out.set(l, pos);
    pos += l.length;
  }
  for (const c of centralHeaders) {
    out.set(c, pos);
    pos += c.length;
  }
  out.set(eocd, pos);
  return out;
}

function escXml(v: unknown): string {
  if (v == null) return '';
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface OdsColumn {
  widthCm: number;
}

export interface OdsCell {
  value: string | number;
  type?: 'string' | 'float' | 'percentage' | 'currency' | 'date' | 'time' | 'boolean';
  style?: 'header' | 'subhead' | 'aog' | 'ok' | 'warn' | 'bold' | 'num' | 'center';
  formula?: string; // OpenFormula (ISO/IEC 26300-2), e.g. "of:=SUM([.L2:.L50])"
}

export interface OdsSheet {
  name: string;
  columns?: OdsColumn[];
  rows: OdsCell[][];
}

/** Сборка XML-содержимого content.xml (поддержка многостраничных книг по ГОСТ Р ИСО/МЭК 26300) */
export function buildOdsContentXml(input: string | OdsSheet[], legacyRows?: OdsCell[][]): string {
  const sheets: OdsSheet[] = typeof input === 'string'
    ? [{ name: input, rows: legacyRows ?? [] }]
    : input;

  // Сбор уникальных ширин колонок
  const colStyles = new Map<number, string>();
  for (const s of sheets) {
    if (!s.columns) continue;
    s.columns.forEach((c, idx) => {
      const id = `col-w-${idx}-${Math.round(c.widthCm * 10)}`;
      if (!colStyles.has(c.widthCm)) colStyles.set(c.widthCm, id);
    });
  }

  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content
  xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
  xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
  xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
  xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"
  xmlns:oooc="http://openoffice.org/2004/calc"
  office:version="1.2">
  <office:automatic-styles>
    <style:style style:name="header" style:family="table-cell">
      <style:text-properties fo:font-weight="bold" fo:color="#ffffff"/>
      <style:table-cell-properties fo:background-color="#003366" fo:border="0.5pt solid #cbd5e1" fo:padding="4pt"/>
    </style:style>
    <style:style style:name="subhead" style:family="table-cell">
      <style:text-properties fo:font-weight="bold" fo:color="#0f172a"/>
      <style:table-cell-properties fo:background-color="#f1f5f9" fo:border="0.5pt solid #cbd5e1" fo:padding="3pt"/>
    </style:style>
    <style:style style:name="aog" style:family="table-cell">
      <style:text-properties fo:font-weight="bold" fo:color="#b91c1c"/>
      <style:table-cell-properties fo:background-color="#fee2e2" fo:border="0.5pt solid #cbd5e1" fo:padding="3pt"/>
    </style:style>
    <style:style style:name="ok" style:family="table-cell">
      <style:text-properties fo:color="#15803d"/>
      <style:table-cell-properties fo:background-color="#dcfce7" fo:border="0.5pt solid #cbd5e1" fo:padding="3pt"/>
    </style:style>
    <style:style style:name="warn" style:family="table-cell">
      <style:text-properties fo:color="#b45309"/>
      <style:table-cell-properties fo:background-color="#fef3c7" fo:border="0.5pt solid #cbd5e1" fo:padding="3pt"/>
    </style:style>
    <style:style style:name="bold" style:family="table-cell">
      <style:text-properties fo:font-weight="bold"/>
      <style:table-cell-properties fo:border="0.5pt solid #cbd5e1" fo:padding="3pt"/>
    </style:style>
    <style:style style:name="num" style:family="table-cell">
      <style:table-cell-properties fo:border="0.5pt solid #cbd5e1" fo:text-align="end" fo:padding="3pt"/>
    </style:style>
    <style:style style:name="center" style:family="table-cell">
      <style:table-cell-properties fo:border="0.5pt solid #cbd5e1" fo:text-align="center" fo:padding="3pt"/>
    </style:style>`;

  for (const [wCm, styleName] of colStyles.entries()) {
    xml += `
    <style:style style:name="${styleName}" style:family="table-column">
      <style:table-column-properties style:column-width="${wCm}cm"/>
    </style:style>`;
  }

  xml += `
  </office:automatic-styles>
  <office:body>
    <office:spreadsheet>`;

  for (const sheet of sheets) {
    xml += `
      <table:table table:name="${escXml(sheet.name)}">`;
    if (sheet.columns && sheet.columns.length > 0) {
      for (const col of sheet.columns) {
        const styleName = colStyles.get(col.widthCm) ?? '';
        xml += `<table:table-column${styleName ? ` table:style-name="${styleName}"` : ''}/>`;
      }
    }

    for (const row of sheet.rows) {
      xml += '<table:table-row>';
      for (const cell of row) {
        const isNum = typeof cell.value === 'number' && Number.isFinite(cell.value);
        // Числовой тип без числа (пустая ячейка) сделал бы невалидный ODF-элемент без office:value
        const numericType = cell.type === 'float' || cell.type === 'percentage' || cell.type === 'currency';
        const cellType = !isNum && numericType ? 'string' : (cell.type ?? (isNum ? 'float' : 'string'));
        const styleAttr = cell.style ? ` table:style-name="${cell.style}"` : '';
        const valAttr = isNum ? ` office:value="${cell.value}"` : '';
        const formulaAttr = cell.formula ? ` table:formula="${escXml(cell.formula)}"` : '';
        xml += `<table:table-cell office:value-type="${cellType}"${valAttr}${formulaAttr}${styleAttr}>`;
        xml += `<text:p>${escXml(cell.value)}</text:p>`;
        xml += '</table:table-cell>';
      }
      xml += '</table:table-row>';
    }

    xml += `</table:table>`;
  }

  xml += `
    </office:spreadsheet>
  </office:body>
</office:document-content>`;
  return xml;
}

/** Создает полный бинарный файл .ods (одностраничный или многостраничный) */
export function generateOdsBlob(input: string | OdsSheet[], maybeRows?: OdsCell[][]): Blob {
  const enc = new TextEncoder();
  const mimetype = enc.encode('application/vnd.oasis.opendocument.spreadsheet');
  const manifest = enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
  <manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
  <manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`);
  const styles = enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles
  xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
  office:version="1.2">
  <office:styles/>
</office:document-styles>`);
  const content = enc.encode(buildOdsContentXml(input, maybeRows));

  const zipBytes = createZipArchive([
    { name: 'mimetype', data: mimetype },
    { name: 'META-INF/manifest.xml', data: manifest },
    { name: 'styles.xml', data: styles },
    { name: 'content.xml', data: content }
  ]);

  return new Blob([zipBytes as unknown as BlobPart], { type: 'application/vnd.oasis.opendocument.spreadsheet' });
}

/** Скачать файл ODS в браузере */
export function downloadOds(filename: string, input: string | OdsSheet[], maybeRows?: OdsCell[][]): void {
  const blob = generateOdsBlob(input, maybeRows);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.ods') ? filename : `${filename}.ods`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** Конвертер Журнала вызовов смены в ODS */
export function exportTechLogToOds(entries: TechLogEntry[]): void {
  const head: OdsCell[] = [
    '№', 'Борт', 'Тип ВС', 'Стоянка', 'ATA', 'Дефект', 'Источник', 'Приоритет', 'MEL',
    'Открыта', 'Выезд', 'Прибытие', 'Прибытие, мин', 'В регламенте', 'Начало работ',
    'Закрыта', 'Время суток', 'Чел.-часов', 'Тариф', 'Стоимость труда, ₽', 'Бригада',
    'Спецтехника', 'Деталь', 'Выполненные работы', 'CRS', 'Статус', 'Причина отмены',
    'Отложено по MEL', 'Срок устранения'
  ].map(name => ({ value: name, style: 'header' }));

  const rows: OdsCell[][] = [head];

  for (const e of entries) {
    const isAog = e.priority === 'AOG';
    const isClosed = e.status === 'CLOSED';
    const rowStyle: OdsCell['style'] = isAog ? 'aog' : isClosed ? 'ok' : undefined;

    rows.push([
      { value: e.recordNo },
      { value: e.registration, style: rowStyle },
      { value: e.aircraftType },
      { value: e.stand },
      { value: e.ata ?? '' },
      { value: e.defect },
      { value: e.source },
      { value: e.priority, style: isAog ? 'aog' : undefined },
      { value: e.melNote },
      { value: logClock(e.openedAtSimSec) },
      { value: logClock(e.dispatchedAtSimSec) },
      { value: logClock(e.arrivedAtSimSec) },
      { value: e.arrivalMin != null ? Number(e.arrivalMin) : '' },
      { value: e.withinSla == null ? '' : e.withinSla ? 'Да' : 'Нет' },
      { value: logClock(e.workStartedAtSimSec) },
      { value: logClock(e.closedAtSimSec) },
      { value: DAY_PART_PROFILES[e.dayPart]?.label ?? '' },
      { value: e.manHours },
      { value: `×${e.laborFactor}` },
      { value: e.laborCostRub },
      { value: e.crew.map(c => `${c.name} (${c.category}, таб. ${c.tabNo})`).join(', ') },
      { value: e.equipment.join(', ') },
      { value: e.part ?? '' },
      { value: e.action ?? '' },
      { value: e.crs ? `${e.crs.code} · ${e.crs.name} (${e.crs.category}) ${logClock(e.crs.atSimSec)} [нач: ${e.crs.shiftLead.name}, дисп: ${e.crs.dispatcher.name}]` : '' },
      { value: e.closure === 'DEFERRED' ? 'Закрыта, отложено по MEL' : e.closure === 'NO_FAULT' ? 'Закрыта, дефект не подтвердился' : TECH_LOG_STATUS_LABEL[e.status] },
      { value: e.cancelled?.reason ?? '' },
      { value: e.deferral ? `${e.deferral.melRef}${e.deferral.mel ? `, кат. ${e.deferral.mel}` : ''}` : '' },
      { value: e.deferral?.dueAtMs ? new Date(e.deferral.dueAtMs).toLocaleDateString('ru-RU') : '' }
    ]);
  }

  downloadOds('lineops-tech-log.ods', 'Журнал ТОиР SVO', rows);
}

/** Конвертер Графика вызовов Ганта в ODS */
export function exportGanttToOds(
  bars: GanttBar[],
  standLabel: (id: string) => string,
  clock: (sec: number) => string
): void {
  const head: OdsCell[] = [
    'Вызов', 'Стоянка', 'Неисправность', 'Приоритет', 'Статус', 'Создан', 'Выезд',
    'Прибытие', 'Начало работ', 'Конец работ', 'Ожидание в очереди, мин',
    'До прибытия, мин', 'Норматив, мин', 'Норматив нарушен', 'Бригада', 'Отмена'
  ].map(name => ({ value: name, style: 'header' }));

  const rows: OdsCell[][] = [head];

  const fmt = (sec: number | null | undefined) => (sec != null ? clock(sec) : '');

  for (const b of bars) {
    const t = b.task;
    const queue = b.segments.filter(s => s.phase === 'QUEUE').reduce((n, s) => n + (s.end - s.start), 0) / 60;
    const isAog = t.priority === 'AOG';
    const breached = b.breached;

    rows.push([
      { value: t.id },
      { value: standLabel(t.standId) },
      { value: t.defectLabel || t.categoryLabel },
      { value: t.priority, style: isAog ? 'aog' : undefined },
      { value: b.cancelled ? 'CANCELLED' : t.status },
      { value: fmt(b.createdSec) },
      { value: fmt(t.startedAtSimSec) },
      { value: fmt(b.arrivalPlanned ? null : b.arrivalSec) },
      { value: fmt(t.workStartedAtSimSec) },
      { value: fmt(t.completedAtSimSec) },
      { value: Number(queue.toFixed(1)) },
      { value: b.arrivalSec != null && !b.arrivalPlanned ? Number(((b.arrivalSec - b.createdSec) / 60).toFixed(1)) : '' },
      { value: Number(t.slaLimitMinutes) },
      { value: breached ? 'Да' : 'Нет', style: breached ? 'aog' : 'ok' },
      { value: t.crew.map(m => m.workerName).join(', ') },
      { value: b.cancelled ? `${clock(b.cancelled.atSec)}${b.cancelled.reason ? `: ${b.cancelled.reason}` : ''}` : '' }
    ]);
  }

  downloadOds('lineops-gantt-schedule.ods', 'График заявок ОТО', rows);
}

/** Конвертер и скачивание журнала ТО в CSV (с UTF-8 BOM для корректного открытия в Excel / LibreOffice) */
export function exportTechLogToCsv(entries: TechLogEntry[], filename = 'lineops-tech-log.csv'): void {
  const csvEscape = (val: unknown) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const head = [
    '№', 'Борт', 'Тип ВС', 'Стоянка', 'ATA', 'Дефект', 'Источник', 'Приоритет', 'MEL',
    'Открыта', 'Выезд', 'Прибытие', 'Прибытие, мин', 'В регламенте', 'Начало работ',
    'Закрыта', 'Время суток', 'Чел.-часов', 'Тариф', 'Стоимость труда, ₽', 'Бригада',
    'Спецтехника', 'Деталь', 'Выполненные работы', 'CRS', 'Статус', 'Причина отмены'
  ];

  const lines = [head.map(csvEscape).join(';')];
  for (const e of entries) {
    const row = [
      e.recordNo,
      e.registration,
      e.aircraftType,
      e.stand,
      e.ata ?? '',
      e.defect,
      e.source,
      e.priority,
      e.melNote,
      logClock(e.openedAtSimSec),
      logClock(e.dispatchedAtSimSec),
      logClock(e.arrivedAtSimSec),
      e.arrivalMin != null ? Number(e.arrivalMin) : '',
      e.withinSla == null ? '' : e.withinSla ? 'Да' : 'Нет',
      logClock(e.workStartedAtSimSec),
      logClock(e.closedAtSimSec),
      DAY_PART_PROFILES[e.dayPart]?.label ?? '',
      e.manHours,
      `×${e.laborFactor}`,
      e.laborCostRub,
      e.crew.map(c => `${c.name} (${c.category}, таб. ${c.tabNo})`).join(', '),
      e.equipment.join(', '),
      e.part ?? '',
      e.action ?? '',
      e.crs ? `${e.crs.code} · ${e.crs.name} (${e.crs.category})` : '',
      e.closure === 'DEFERRED' ? 'Закрыта, отложено по MEL' : e.closure === 'NO_FAULT' ? 'Закрыта, дефект не подтвердился' : TECH_LOG_STATUS_LABEL[e.status],
      e.cancelled?.reason ?? ''
    ];
    lines.push(row.map(csvEscape).join(';'));
  }

  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export interface AuditLogRow {
  time?: string;
  ts?: number;
  kind?: string;
  actor?: string;
  role?: string;
  type: string;
  simSec?: number;
  candSec?: number | string;
  summary?: string;
  data?: unknown;
}

/** Экспорт системного журнала событий в CSV с русскими заголовками и точностью до миллисекунды (Критерий 22 / п. 3.2 ТЗ) */
export function exportAuditLogToCsv(entries: AuditLogRow[], filename = 'lineops-events.csv'): void {
  const csvEscape = (val: unknown) => {
    const s = val == null ? '' : typeof val === 'string' ? val : JSON.stringify(val);
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };

  const head = [
    'Время (UTC с мс)',
    'Категория',
    'Инициатор',
    'Роль',
    'Событие',
    'Время смены (сек)',
    'Время формирования кандидатов (с)',
    'Описание',
    'Параметры'
  ];
  const lines = [head.map(csvEscape).join(';')];

  for (const e of entries) {
    const isoTime = e.time || (e.ts ? new Date(e.ts).toISOString() : new Date().toISOString());
    const row = [
      isoTime,
      e.kind ?? 'Служебное событие',
      e.actor ?? 'system',
      e.role ?? '',
      e.type,
      e.simSec != null ? Math.round(e.simSec) : '',
      e.candSec != null ? e.candSec : '',
      e.summary ?? '',
      e.data ?? ''
    ];
    lines.push(row.map(csvEscape).join(';'));
  }

  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** Синоним для выгрузки аудита смены в CSV */
export const exportShiftAuditCsv = exportAuditLogToCsv;

/** Формирование локального журнала событий по заявкам и уведомлениям для автономного режима (п. 3.2 ТЗ) */
export function buildClientAuditRows(
  tasks: OtoTask[],
  notifications: CrewNotification[] = [],
  alerts: DispatcherAlert[] = []
): AuditLogRow[] {
  const rows: AuditLogRow[] = [];
  const baseTime = Date.now() - 3600_000;

  for (const t of tasks) {
    const openedSec = t.reportedAtSimSec ?? t.createdAtSimSec ?? 0;
    const openedTs = baseTime + openedSec * 1000;
    rows.push({
      time: new Date(openedTs).toISOString(),
      kind: 'Команда',
      actor: 'dispatcher',
      role: 'Диспетчер',
      type: 'CREATE_CALL',
      simSec: openedSec,
      summary: `Вызов: ${t.standId} · ${t.priority} · ${t.defectLabel || t.categoryLabel || ''}`,
      data: { taskId: t.id, standId: t.standId, priority: t.priority }
    });

    if (t.algoDurationMs != null) {
      const algoSec = Number((t.algoDurationMs / 1000).toFixed(4));
      rows.push({
        time: new Date(openedTs + 50).toISOString(),
        kind: 'Служебное событие',
        actor: 'system',
        type: 'candidates_computed',
        simSec: openedSec,
        candSec: algoSec,
        summary: `Формирование списка кандидатов по вызову ${t.id} (${t.standId}): затраченное время ${algoSec} с (${t.algoDurationMs} мс)`,
        data: { taskId: t.id, durationMs: t.algoDurationMs, durationSec: algoSec }
      });
    }

    if (t.startedAtSimSec != null) {
      const startTs = baseTime + t.startedAtSimSec * 1000;
      rows.push({
        time: new Date(startTs).toISOString(),
        kind: 'Решение назначения',
        actor: 'system',
        role: 'Диспетчер',
        type: 'DECISION',
        simSec: t.startedAtSimSec,
        summary: `Назначение на вызов ${t.id}: бригада [${t.crew.map(c => c.workerName).join(', ')}]`,
        data: { taskId: t.id, crew: t.crew.map(c => ({ id: c.workerId, name: c.workerName })) }
      });
    }

    const viaMember = t.crew.find(m => m.viaParkingId);
    if (viaMember || (t.partPlan && t.partPlan.mode === 'VIA_STORE')) {
      const routeTs = baseTime + (t.startedAtSimSec ?? openedSec) * 1000 + 100;
      const parkingPart = viaMember?.viaParkingId ? ` (автопарк ${viaMember.viaParkingId})` : '';
      const storePart = t.partPlan?.storeLabel ? ` → ${t.partPlan.storeLabel}` : '';
      rows.push({
        time: new Date(routeTs).toISOString(),
        kind: 'Служебное событие',
        actor: 'system',
        role: 'Диспетчер',
        type: 'route_via_stops',
        simSec: t.startedAtSimSec ?? openedSec,
        summary: `Маршрут через 2 точки: база${parkingPart}${storePart} → стоянка ${t.standLabel || t.standId}`,
        data: { taskId: t.id, viaParkingId: viaMember?.viaParkingId, storeId: t.partPlan?.storeId }
      });
    }

    if (t.arrivedAtSimSec != null) {
      const arrTs = baseTime + t.arrivedAtSimSec * 1000;
      const arrMin = Math.round(((t.arrivedAtSimSec - openedSec) / 60) * 10) / 10;
      const slaLimit = t.slaLimitMinutes ?? 15;
      rows.push({
        time: new Date(arrTs).toISOString(),
        kind: 'Служебное событие',
        actor: 'engineer',
        role: 'Инженер',
        type: arrMin <= slaLimit ? 'track_fix' : 'sla_breached',
        simSec: t.arrivedAtSimSec,
        summary: `Прибытие к ВС на стоянку ${t.standId} (${arrMin} мин, норматив ${slaLimit} мин)`,
        data: { taskId: t.id, standId: t.standId, arrivalMin: arrMin, withinSla: arrMin <= slaLimit }
      });
    }

    if (t.completedAtSimSec != null) {
      const compTs = baseTime + t.completedAtSimSec * 1000;
      rows.push({
        time: new Date(compTs).toISOString(),
        kind: 'Команда',
        actor: 'dispatcher',
        role: 'Диспетчер',
        type: 'APPROVE_COMPLETION',
        simSec: t.completedAtSimSec,
        summary: `Закрытие вызова ${t.id} одобрено, оформлен допуск к эксплуатации (CRS)`,
        data: { taskId: t.id, closeApproval: t.closeApproval }
      });
    }
  }

  for (const n of notifications) {
    if (n.status === 'DECLINED' || n.status === 'CANCELLED') {
      const noteSimSec = n.respondedAtSimSec ?? n.sentAtSimSec;
      rows.push({
        time: new Date(baseTime + noteSimSec * 1000).toISOString(),
        kind: 'Команда',
        actor: 'engineer',
        role: 'Инженер',
        type: n.status === 'DECLINED' ? 'RESPOND' : 'WITHDRAW',
        simSec: noteSimSec,
        summary: `${n.workerName}: ${n.status === 'DECLINED' ? 'отказ от вызова' : 'снятие с вызова'} ${n.taskId}`,
        data: { notificationId: n.id, taskId: n.taskId, workerId: n.workerId, reason: n.closeReason }
      });
    }
  }

  for (const a of alerts) {
    const alertTs = baseTime + (a.detectedAtSimSec ?? 0) * 1000;
    rows.push({
      time: new Date(alertTs).toISOString(),
      kind: 'Служебное событие',
      actor: 'dispatcher',
      role: 'Диспетчер',
      type: a.category === 'DISCREPANCY' ? 'data_discrepancy' : 'process_anomaly',
      simSec: a.detectedAtSimSec ?? 0,
      summary: `[${a.badge}] ${a.title}: ${a.message}. Рекомендация: ${a.recommendedAction}`,
      data: { alertId: a.id, alertType: a.type, category: a.category, taskId: a.taskId, standId: a.standId, workerId: a.workerId }
    });
  }

  return rows.sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));
}

export interface ShiftOdsExportOptions {
  airportName?: string;
  tasks: OtoTask[];
  workers: Worker[];
  notifications?: CrewNotification[];
  activeTaskIds?: ReadonlySet<string>;
  shiftContext?: TechLogShiftContext;
  dispatcherAlerts?: DispatcherAlert[];
  operatorProfile?: { fullName: string; tabNo: string; role?: string };
}

/**
 * Комплексный экспорт дежурной смены в многостраничную книгу ODS (ГОСТ Р ИСО/МЭК 26300)
 * Лист 1: «Сводка смены» (KPI, сводные формулы, реквизиты)
 * Лист 2: «Реестр вызовов ОТО» (17 колонок по ТЗ, статусы, CRS, хронометраж)
 * Лист 3: «Загрузка инженеров» (12 колонок, таб. №, пройденный путь, утилизация)
 */
export function exportComprehensiveShiftToOds(opts: ShiftOdsExportOptions): void {
  const { tasks, workers, notifications = [], activeTaskIds, shiftContext, operatorProfile } = opts;
  const airportName = opts.airportName || 'Шереметьево (SVO)';

  const shiftCtx = {
    ...shiftContext,
    dispatcherAlerts: shiftContext?.dispatcherAlerts || opts.dispatcherAlerts
  };
  const techEntries = buildTechLog(tasks, notifications, activeTaskIds, shiftCtx);

  // --- ЛИСТ 1: СВОДКА СМЕНЫ ---
  const sheet1Columns: OdsColumn[] = [
    { widthCm: 9.0 },
    { widthCm: 6.0 },
    { widthCm: 7.0 }
  ];

  const totalTasks = techEntries.length;
  const closedTasks = techEntries.filter(e => e.status === 'CLOSED').length;
  const onTimeTasks = techEntries.filter(e => e.withinSla === true).length;
  const breachedTasks = techEntries.filter(e => e.withinSla === false).length;
  const aogTasks = techEntries.filter(e => e.priority === 'AOG').length;
  const urgentTasks = techEntries.filter(e => e.priority === 'URGENT').length;
  const routineTasks = techEntries.filter(e => e.priority === 'ROUTINE').length;

  const validArrivals = techEntries.filter(e => e.arrivalMin != null && typeof e.arrivalMin === 'number');
  const avgArrival = validArrivals.length > 0
    ? Math.round((validArrivals.reduce((acc, e) => acc + (e.arrivalMin as number), 0) / validArrivals.length) * 10) / 10
    : 0;

  const totalManHours = Math.round(techEntries.reduce((acc, e) => acc + (e.manHours || 0), 0) * 10) / 10;
  const totalCost = techEntries.reduce((acc, e) => acc + (e.laborCostRub || 0), 0);
  const slaPct = totalTasks > 0 ? Math.round((onTimeTasks / totalTasks) * 1000) / 10 : 100;

  const sheet1Rows: OdsCell[][] = [
    [{ value: 'Сводный отчет дежурной смены ОТО — LineOps Copilot', style: 'header' }, { value: '', style: 'header' }, { value: '', style: 'header' }],
    [{ value: '' }, { value: '' }, { value: '' }],
    [{ value: 'Параметры смены', style: 'subhead' }, { value: 'Значение', style: 'subhead' }, { value: 'Нормативная база', style: 'subhead' }],
    [{ value: 'Аэродром / полигон', style: 'bold' }, { value: airportName }, { value: 'ФАП-128 / Инструкция по ОТО' }],
    [{ value: 'Дата и время выгрузки', style: 'bold' }, { value: new Date().toLocaleString('ru-RU') }, { value: 'ГОСТ Р ИСО/МЭК 26300' }],
    [
      { value: 'Начальник смены ОТО', style: 'bold' },
      { value: `${shiftContext?.shiftLeadName || operatorProfile?.fullName || 'Начальник смены ОТО'} (таб. ${shiftContext?.shiftLeadTabNo || operatorProfile?.tabNo || '0001'})` },
      { value: 'ФАП-147 / Сертификат B1/B2' }
    ],
    [
      { value: 'Диспетчер ОТО', style: 'bold' },
      { value: `${shiftContext?.dispatcherName || 'Диспетчер ОТО'} (таб. ${shiftContext?.dispatcherTabNo || '0002'})` },
      { value: 'Должностная инструкция диспетчера' }
    ],
    [{ value: 'Регламент прибытия бригады к ВС (SLA)', style: 'bold' }, { value: '15 минут', style: 'ok' }, { value: 'ГОСТ Р 56087 / п. 3.2 ТЗ' }],
    [{ value: '' }, { value: '' }, { value: '' }],
    [{ value: 'Ключевой показатель эффективности (KPI)', style: 'subhead' }, { value: 'Фактическое значение', style: 'subhead' }, { value: 'Формула / Норматив', style: 'subhead' }],
    [{ value: 'Всего зарегистрировано вызовов ОТО' }, { value: totalTasks, type: 'float', style: 'num' }, { value: 'Учет по реестру вызовов' }],
    [{ value: 'Успешно закрыто с оформлением CRS' }, { value: closedTasks, type: 'float', style: 'num' }, { value: 'ФАП-285 (CRS оформлен)' }],
    [{ value: 'Прибытий к борту в регламенте (≤ 15 мин)' }, { value: onTimeTasks, type: 'float', style: 'num' }, { value: 'SLA норматив соблюден' }],
    [
      { value: 'Доля соблюдения норматива SLA (%)', style: 'bold' },
      { value: `${slaPct}%`, style: slaPct >= 95 ? 'ok' : 'warn' },
      { value: 'Норматив: не менее 95.0%' }
    ],
    [
      { value: 'Превышений норматива прибытия (> 15 мин)' },
      { value: breachedTasks, type: 'float', style: breachedTasks > 0 ? 'aog' : 'ok' },
      { value: 'SLA просрочен' }
    ],
    [{ value: 'Вызовов категории AOG (борт на земле)' }, { value: aogTasks, type: 'float', style: aogTasks > 0 ? 'aog' : 'num' }, { value: 'Наивысший приоритет' }],
    [{ value: 'Срочных вызовов (URGENT)' }, { value: urgentTasks, type: 'float', style: 'num' }, { value: 'Приоритет: до посадки пасс.' }],
    [{ value: 'Плановых вызовов (ROUTINE)' }, { value: routineTasks, type: 'float', style: 'num' }, { value: 'Регулярный транзитный чек' }],
    [
      { value: 'Среднее время прибытия к ВС (мин)' },
      {
        value: avgArrival,
        type: 'float',
        style: 'num',
        formula: totalTasks > 0 ? `of:=AVERAGE(['Реестр вызовов ОТО'.M2:.M${totalTasks + 1}])` : undefined
      },
      { value: 'Целевое: < 12.0 мин' }
    ],
    [{ value: 'Суммарные трудозатраты бригад (чел.-ч)' }, { value: totalManHours, type: 'float', style: 'num' }, { value: 'Тарифная сетка ТОиР' }],
    [{ value: 'Общая стоимость выполненных работ (₽)' }, { value: totalCost, type: 'float', style: 'num' }, { value: 'Расчет по коэффициентам времени суток' }],
    [{ value: 'Численность дежурной смены на перроне' }, { value: workers.length, type: 'float', style: 'num' }, { value: 'Специалисты категорий B1, B2, A' }]
  ];

  // --- ЛИСТ 2: РЕЕСТР ВЫЗОВОВ ОТО ---
  const sheet2Columns: OdsColumn[] = [
    { widthCm: 1.4 },  // №
    { widthCm: 2.2 },  // ID
    { widthCm: 2.0 },  // Стоянка
    { widthCm: 2.4 },  // Борт
    { widthCm: 2.2 },  // Тип ВС
    { widthCm: 2.8 },  // ATA
    { widthCm: 7.0 },  // Дефект
    { widthCm: 2.2 },  // Приоритет
    { widthCm: 5.5 },  // Бригада
    { widthCm: 2.2 },  // Создан
    { widthCm: 2.2 },  // Выезд
    { widthCm: 2.2 },  // Прибытие
    { widthCm: 2.4 },  // Мин
    { widthCm: 2.2 },  // Норматив
    { widthCm: 2.2 },  // SLA
    { widthCm: 2.2 },  // Закрыт
    { widthCm: 4.5 },  // CRS
    { widthCm: 2.8 }   // Статус
  ];

  const sheet2Head: OdsCell[] = [
    '№', 'ID', 'Стоянка', 'Борт', 'Тип ВС', 'Раздел ATA', 'Характер дефекта', 'Приоритет',
    'Бригада', 'Создан', 'Выезд', 'Прибытие', 'Прибытие, мин', 'Норматив, мин', 'В регламенте',
    'Закрыт', 'Сертификат CRS', 'Статус'
  ].map(name => ({ value: name, style: 'header' }));

  const sheet2Rows: OdsCell[][] = [sheet2Head];

  techEntries.forEach((e, idx) => {
    const isAog = e.priority === 'AOG';
    const isClosed = e.status === 'CLOSED';
    const rowStyle: OdsCell['style'] = isAog ? 'aog' : isClosed ? 'ok' : undefined;

    sheet2Rows.push([
      { value: idx + 1, type: 'float', style: 'center' },
      { value: e.recordNo, style: 'center' },
      { value: e.stand, style: 'center' },
      { value: e.registration, style: rowStyle },
      { value: e.aircraftType, style: 'center' },
      { value: e.ata ? `ATA ${e.ata}` : '', style: 'center' },
      { value: e.defect },
      { value: e.priority, style: isAog ? 'aog' : 'center' },
      { value: e.crew.map(c => `${c.name} (${c.category})`).join(', ') },
      { value: logClock(e.openedAtSimSec), style: 'center' },
      { value: logClock(e.dispatchedAtSimSec), style: 'center' },
      { value: logClock(e.arrivedAtSimSec), style: 'center' },
      { value: e.arrivalMin != null ? Number(e.arrivalMin) : '', type: 'float', style: 'num' },
      { value: 15, type: 'float', style: 'num' },
      { value: e.withinSla == null ? '' : e.withinSla ? 'Да' : 'Нет', style: e.withinSla ? 'ok' : e.withinSla === false ? 'aog' : undefined },
      { value: logClock(e.closedAtSimSec), style: 'center' },
      { value: e.crs ? `${e.crs.code} (${e.crs.name})` : '', style: 'center' },
      { value: e.closure === 'DEFERRED' ? 'Отложено по MEL' : TECH_LOG_STATUS_LABEL[e.status], style: 'center' }
    ]);
  });

  // --- ЛИСТ 3: ЗАГРУЗКА ИНЖЕНЕРОВ ---
  const sheet3Columns: OdsColumn[] = [
    { widthCm: 1.4 },  // №
    { widthCm: 2.2 },  // Таб. №
    { widthCm: 5.5 },  // ФИО
    { widthCm: 2.0 },  // Категория
    { widthCm: 4.5 },  // Должность
    { widthCm: 2.8 },  // Базовый ПТО
    { widthCm: 2.4 },  // Назначений
    { widthCm: 2.4 },  // Выполнено
    { widthCm: 5.0 },  // Борта
    { widthCm: 2.6 },  // Пробег, км
    { widthCm: 2.6 },  // В пути, мин
    { widthCm: 2.8 },  // У борта, мин
    { widthCm: 2.8 }   // Статус
  ];

  const sheet3Head: OdsCell[] = [
    '№', 'Таб. №', 'ФИО специалиста', 'Категория', 'Должность', 'Базовый ПТО',
    'Назначений', 'Выполнено', 'Обслуженные борта', 'Пробег, км', 'В пути, мин',
    'У борта, мин', 'Статус'
  ].map(name => ({ value: name, style: 'header' }));

  const sheet3Rows: OdsCell[][] = [sheet3Head];

  workers.forEach((w, idx) => {
    const assignedTasks = tasks.filter(t => t.crew.some(m => m.workerId === w.id));
    const completedTasks = assignedTasks.filter(t => t.status === 'COMPLETED');
    const servedPlanes = Array.from(new Set(assignedTasks.map(t => t.standId))).join(', ');

    // Расчет километража из уведомлений
    const workerNotes = notifications.filter(n => n.workerId === w.id);
    const totalDistMeters = workerNotes.reduce((sum, n) => sum + (n.distanceMeters || 0), 0);
    const totalKm = Math.round((totalDistMeters / 1000) * 10) / 10;

    // Время в пути и время у борта
    let travelMin = 0;
    let workMin = 0;
    for (const t of assignedTasks) {
      if (t.startedAtSimSec != null && t.arrivedAtSimSec != null) {
        travelMin += Math.max(0, (t.arrivedAtSimSec - t.startedAtSimSec) / 60);
      }
      if (t.workStartedAtSimSec != null && t.completedAtSimSec != null) {
        workMin += Math.max(0, (t.completedAtSimSec - t.workStartedAtSimSec) / 60);
      }
    }
    travelMin = Math.round(travelMin * 10) / 10;
    workMin = Math.round(workMin * 10) / 10;

    sheet3Rows.push([
      { value: idx + 1, type: 'float', style: 'center' },
      { value: w.id, style: 'center' },
      { value: w.fullName || w.name, style: 'bold' },
      { value: w.categoryCode, style: 'center' },
      { value: w.position || (w.categoryCode === 'B1' ? 'Авиатехник B1 (планер/ДМУ)' : w.categoryCode === 'B2' ? 'Авиатехник B2 (авионика)' : 'Авиатехник A') },
      { value: w.baseId, style: 'center' },
      { value: assignedTasks.length, type: 'float', style: 'num' },
      { value: completedTasks.length, type: 'float', style: 'num' },
      { value: servedPlanes || '—' },
      { value: totalKm, type: 'float', style: 'num' },
      { value: travelMin, type: 'float', style: 'num' },
      { value: workMin, type: 'float', style: 'num' },
      { value: w.status === 'FREE_STATIONARY' ? 'На базе' : (w.status === 'IN_TRANSIT' || w.status === 'BOARDING_VEHICLE') ? 'В пути' : w.status === 'WORKING_ON_SITE' ? 'У борта' : w.status === 'RETURNING_TO_BASE' ? 'Возврат' : 'Дежурство', style: 'center' }
    ]);
  });

  // Строка ИТОГО внизу листа 3
  if (workers.length > 0) {
    const lastRow = workers.length + 1;
    sheet3Rows.push([
      { value: 'ИТОГО', style: 'subhead' },
      { value: '', style: 'subhead' },
      { value: `Всего: ${workers.length} чел.`, style: 'subhead' },
      { value: '', style: 'subhead' },
      { value: '', style: 'subhead' },
      { value: '', style: 'subhead' },
      { value: 0, type: 'float', style: 'num', formula: `of:=SUM([.G2:.G${lastRow}])` },
      { value: 0, type: 'float', style: 'num', formula: `of:=SUM([.H2:.H${lastRow}])` },
      { value: '', style: 'subhead' },
      { value: 0, type: 'float', style: 'num', formula: `of:=SUM([.J2:.J${lastRow}])` },
      { value: 0, type: 'float', style: 'num', formula: `of:=SUM([.K2:.K${lastRow}])` },
      { value: 0, type: 'float', style: 'num', formula: `of:=SUM([.L2:.L${lastRow}])` },
      { value: '', style: 'subhead' }
    ]);
  }

  // --- ЛИСТ 4: ВЕДОМОСТЬ MEL (HIL) — ГОСТ Р 7.0.97 / ФАП-128 ---
  const melReport = buildShiftMelHil(tasks, techEntries, 0, 8, shiftContext?.shiftLeadName || operatorProfile?.fullName || 'Начальник смены ОТО');
  const sheet4Columns: OdsColumn[] = [
    { widthCm: 1.4 },  // №
    { widthCm: 2.8 },  // Борт
    { widthCm: 3.5 },  // Тип ВС
    { widthCm: 1.8 },  // МС
    { widthCm: 2.4 },  // Рейс
    { widthCm: 3.2 },  // Пункт MEL
    { widthCm: 7.5 },  // Неисправность и процедуры
    { widthCm: 1.8 },  // Кат.
    { widthCm: 3.4 },  // Срок устранения
    { widthCm: 2.2 },  // (M)/(O)
    { widthCm: 2.2 },  // Placard
    { widthCm: 3.8 }   // CRS
  ];

  const sheet4Head: OdsCell[] = [
    '№', 'Бортовой №', 'Тип ВС', 'МС', 'Рейс', 'Пункт MEL',
    'Неисправность и предписания (M)/(O)', 'Кат.', 'Срок устранения',
    'Процедуры', 'Плакат', 'Свидетельство CRS'
  ].map(name => ({ value: name, style: 'header' }));

  const sheet4Rows: OdsCell[][] = [sheet4Head];
  melReport.entries.forEach((e, idx) => {
    sheet4Rows.push([
      { value: idx + 1, type: 'float', style: 'center' },
      { value: e.registration, style: 'bold' },
      { value: e.aircraftType, style: 'center' },
      { value: e.stand, style: 'center' },
      { value: e.flightNo, style: 'center' },
      { value: e.melRef, style: 'center' },
      { value: `${e.defect}${e.procedureM ? ` | (M): ${e.procedureMDesc}` : ''}${e.procedureO ? ` | (O): ${e.procedureODesc}` : ''}` },
      { value: e.category, style: 'center' },
      { value: `${e.intervalText} (до ${e.dueAt})`, style: 'center' },
      { value: `${e.procedureM ? 'M' : ''}${e.procedureO ? ' / O' : ''}`.trim() || '—', style: 'center' },
      { value: e.placard ? 'INOP' : '—', style: 'center' },
      { value: `${e.crsRef} (${e.authorizedBy})` }
    ]);
  });

  const auditRows = buildClientAuditRows(tasks, notifications, shiftCtx.dispatcherAlerts);
  const sheet5Columns: OdsColumn[] = [
    { widthCm: 4.8 },  // Время (UTC с мс)
    { widthCm: 2.6 },  // Время смены (с)
    { widthCm: 3.4 },  // Категория
    { widthCm: 3.8 },  // Инициатор
    { widthCm: 3.0 },  // Роль
    { widthCm: 4.4 },  // Событие
    { widthCm: 2.8 },  // Подбор (с)
    { widthCm: 8.5 }   // Описание
  ];
  const sheet5Head: OdsCell[] = [
    'Время (UTC с мс)', 'Время смены (с)', 'Категория', 'Инициатор', 'Роль', 'Событие', 'Подбор (с)', 'Описание'
  ].map(name => ({ value: name, style: 'header' }));
  const sheet5Rows: OdsCell[][] = [sheet5Head];
  for (const row of auditRows) {
    const isoTime = row.time || (row.ts ? new Date(row.ts).toISOString() : '');
    sheet5Rows.push([
      { value: isoTime, style: 'center' },
      row.simSec != null ? { value: Math.round(row.simSec), type: 'float', style: 'center' } : { value: '', style: 'center' },
      { value: row.kind ?? 'Служебное событие' },
      { value: row.actor ?? 'system' },
      { value: row.role ?? '', style: 'center' },
      { value: row.type, style: 'bold' },
      row.candSec != null && row.candSec !== '' ? { value: String(row.candSec), style: 'center' } : { value: '', style: 'center' },
      { value: row.summary ?? '' }
    ]);
  }

  const sheets: OdsSheet[] = [
    { name: 'Сводка смены', columns: sheet1Columns, rows: sheet1Rows },
    { name: 'Реестр вызовов ОТО', columns: sheet2Columns, rows: sheet2Rows },
    { name: 'Загрузка инженеров', columns: sheet3Columns, rows: sheet3Rows },
    { name: 'Ведомость MEL (HIL)', columns: sheet4Columns, rows: sheet4Rows },
    { name: 'Журнал событий', columns: sheet5Columns, rows: sheet5Rows }
  ];

  const dateStr = new Date().toISOString().slice(0, 10);
  downloadOds(`lineops-shift-report-${dateStr}.ods`, sheets);
}

