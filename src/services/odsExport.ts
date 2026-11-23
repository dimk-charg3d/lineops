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

import type { TechLogEntry } from './techLog';
import { logClock, TECH_LOG_STATUS_LABEL } from './techLog';
import { DAY_PART_PROFILES } from '../core/dayPart';
import type { GanttBar } from './ganttModel';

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

export interface OdsCell {
  value: string | number;
  type?: 'string' | 'float';
  style?: 'header' | 'aog' | 'ok' | 'warn';
}

/** Сборка XML-содержимого content.xml */
export function buildOdsContentXml(sheetName: string, rows: OdsCell[][]): string {
  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content
  xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
  xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
  xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
  office:version="1.2">
  <office:automatic-styles>
    <style:style style:name="header" style:family="table-cell">
      <style:text-properties fo:font-weight="bold" fo:color="#ffffff"/>
      <style:table-cell-properties fo:background-color="#003366"/>
    </style:style>
    <style:style style:name="aog" style:family="table-cell">
      <style:text-properties fo:font-weight="bold" fo:color="#dc2626"/>
      <style:table-cell-properties fo:background-color="#fee2e2"/>
    </style:style>
    <style:style style:name="ok" style:family="table-cell">
      <style:table-cell-properties fo:background-color="#dcfce7"/>
    </style:style>
    <style:style style:name="warn" style:family="table-cell">
      <style:table-cell-properties fo:background-color="#fef3c7"/>
    </style:style>
  </office:automatic-styles>
  <office:body>
    <office:spreadsheet>
      <table:table table:name="${escXml(sheetName)}">`;

  for (const row of rows) {
    xml += '<table:table-row>';
    for (const cell of row) {
      const isNum = typeof cell.value === 'number';
      const cellType = cell.type ?? (isNum ? 'float' : 'string');
      const styleAttr = cell.style ? ` table:style-name="${cell.style}"` : '';
      const valAttr = isNum ? ` office:value="${cell.value}"` : '';
      xml += `<table:table-cell office:value-type="${cellType}"${valAttr}${styleAttr}>`;
      xml += `<text:p>${escXml(cell.value)}</text:p>`;
      xml += '</table:table-cell>';
    }
    xml += '</table:table-row>';
  }

  xml += `</table:table>
    </office:spreadsheet>
  </office:body>
</office:document-content>`;
  return xml;
}

/** Создает полный бинарный файл .ods */
export function generateOdsBlob(sheetName: string, rows: OdsCell[][]): Blob {
  const enc = new TextEncoder();
  const mimetype = enc.encode('application/vnd.oasis.opendocument.spreadsheet');
  const manifest = enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
  <manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
  <manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`);
  const styles = enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2">
</office:document-styles>`);
  const content = enc.encode(buildOdsContentXml(sheetName, rows));

  const zipBytes = createZipArchive([
    { name: 'mimetype', data: mimetype },
    { name: 'META-INF/manifest.xml', data: manifest },
    { name: 'styles.xml', data: styles },
    { name: 'content.xml', data: content }
  ]);

  return new Blob([zipBytes as unknown as BlobPart], { type: 'application/vnd.oasis.opendocument.spreadsheet' });
}

/** Скачать файл ODS в браузере */
export function downloadOds(filename: string, sheetName: string, rows: OdsCell[][]): void {
  const blob = generateOdsBlob(sheetName, rows);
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
  summary?: string;
  data?: unknown;
}

/** Экспорт системного журнала событий в CSV с русскими заголовками и точностью до миллисекунды (Критерий 22) */
export function exportAuditLogToCsv(entries: AuditLogRow[], filename = 'lineops-audit-log.csv'): void {
  const csvEscape = (val: unknown) => {
    const s = val == null ? '' : typeof val === 'string' ? val : JSON.stringify(val);
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };

  const head = ['Время (UTC, мс)', 'Категория', 'Инициатор', 'Роль', 'Событие', 'Время смены (сек)', 'Описание', 'Параметры'];
  const lines = [head.map(csvEscape).join(';')];

  for (const e of entries) {
    const isoTime = e.time || (e.ts ? new Date(e.ts).toISOString() : new Date().toISOString());
    const row = [
      isoTime,
      e.kind ?? 'Событие',
      e.actor ?? 'system',
      e.role ?? '',
      e.type,
      e.simSec != null ? Math.round(e.simSec) : '',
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

