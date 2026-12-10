import { describe, it, expect } from 'vitest';
import { crc32, createZipArchive, buildOdsContentXml, generateOdsBlob, buildClientAuditRows, type OdsCell, type OdsSheet } from '../odsExport';
import { AUDIT_EVENT_RU } from '../../domain/auditLog';
import type { OtoTask } from '../../types';

describe('ODF/ODS Export (ГОСТ Р ИСО/МЭК 26300)', () => {
  it('вычисляет корректную контрольную сумму CRC-32', () => {
    const enc = new TextEncoder();
    const data = enc.encode('123456789');
    // Стандартное контрольное значение CRC32 для строки "123456789" = 0xcbf43926 (3421780262)
    expect(crc32(data)).toBe(0xcbf43926);
  });

  it('собирает валидный ZIP-архив с записями и сигнатурой EOCD', () => {
    const enc = new TextEncoder();
    const files = [
      { name: 'mimetype', data: enc.encode('application/vnd.oasis.opendocument.spreadsheet') },
      { name: 'content.xml', data: enc.encode('<test>LineOps</test>') }
    ];
    const zip = createZipArchive(files);
    expect(zip.length).toBeGreaterThan(60);

    // Сигнатура первого локального заголовка: 0x04034b50 ("PK\x03\x04")
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);
  });

  it('генерирует content.xml с ячейками и стилями', () => {
    const rows: OdsCell[][] = [
      [{ value: 'Борт', style: 'header' }, { value: 'Статус', style: 'header' }],
      [{ value: 'RA-73001', style: 'aog' }, { value: 'AOG', style: 'aog' }],
      [{ value: 'RA-89012' }, { value: 'Выполнено', style: 'ok' }]
    ];
    const xml = buildOdsContentXml('Журнал', rows);
    expect(xml).toContain('<table:table table:name="Журнал">');
    expect(xml).toContain('office:value-type="string"');
    expect(xml).toContain('table:style-name="aog"');
    expect(xml).toContain('RA-73001');
    expect(xml).toContain('AOG');
  });

  it('пустая числовая ячейка не становится float без office:value', () => {
    const xml = buildOdsContentXml('Сводка', [[{ value: '', type: 'float', style: 'num' }, { value: 7, type: 'float' }]]);
    // Пустое значение — строка, иначе ODF невалиден и таблица посчитает его нулём
    expect(xml).not.toMatch(/office:value-type="float"[^>]*>\s*<text:p><\/text:p>/);
    expect(xml).toContain('office:value-type="string"');
    expect(xml).toContain('office:value="7"');
  });

  it('генерирует бинарный Blob со спецификацией OpenDocument Spreadsheet', () => {
    const rows: OdsCell[][] = [
      [{ value: '№', style: 'header' }, { value: 'Значение', style: 'header' }],
      [{ value: 1, type: 'float' }, { value: 100.5, type: 'float' }]
    ];
    const blob = generateOdsBlob('Тест', rows);
    expect(blob.type).toBe('application/vnd.oasis.opendocument.spreadsheet');
    expect(blob.size).toBeGreaterThan(200);
  });

  it('поддерживает многостраничные книги, формулы OpenFormula и ширину колонок', () => {
    const sheets: OdsSheet[] = [
      {
        name: 'Сводка',
        columns: [{ widthCm: 8.5 }, { widthCm: 4.0 }],
        rows: [
          [{ value: 'Итого', style: 'header' }, { value: 42, type: 'float', formula: 'of:=SUM([.B2:.B10])' }]
        ]
      },
      {
        name: 'Реестр',
        rows: [
          [{ value: 'ID' }, { value: 'TASK-1' }]
        ]
      }
    ];
    const xml = buildOdsContentXml(sheets);
    expect(xml).toContain('style:column-width="8.5cm"');
    expect(xml).toContain('<table:table table:name="Сводка">');
    expect(xml).toContain('<table:table table:name="Реестр">');
    expect(xml).toContain('table:formula="of:=SUM([.B2:.B10])"');
  });

  it('формирует строки аудита для маршрута через 2 точки и рассогласований 6.2.1 с русской локализацией', () => {
    const task: OtoTask = {
      id: 'TASK-VIA-1',
      standId: 'MS-04',
      standLabel: 'MS-04',
      aircraftType: 'Superjet 100',
      categoryCode: 'B1',
      categoryLabel: 'Механика',
      status: 'DISPATCHED',
      priority: 'AOG',
      defectLabel: 'Замена колеса',
      createdAtSimSec: 0,
      startedAtSimSec: 60,
      crew: [{
        workerId: 'w-1',
        workerName: 'Иванов И.И.',
        categoryCode: 'B1',
        etaMinutes: 14,
        distanceMeters: 400,
        startLocationText: 'База ПТО',
        vehicle: 'WALK',
        vehicleLabel: 'Пешком',
        waypoints: [],
        viaParkingId: 'PARK_APRON'
      }],
      partPlan: {
        mode: 'VIA_STORE',
        partName: 'колесо',
        storeId: 'AK_4',
        storeLabel: 'АК-СЗ',
        carrierWorkerId: 'w-1',
        carrierName: 'Иванов И.И.',
        partEtaMin: 14,
        crewEtaMin: 14,
        readyEtaMin: 14,
        alternativeEtaMin: null,
        delivered: false,
        plannedAtSimSec: 60,
        explanation: 'маршрут через 2 точки'
      }
    } as unknown as OtoTask;

    const alerts = [
      {
        id: 'alt-disc',
        type: 'DISCREPANCY_FLIGHT_STAND' as const,
        category: 'DISCREPANCY' as const,
        severity: 'CRITICAL' as const,
        badge: 'РАССОГЛАСОВАНИЕ ДАННЫХ',
        title: 'Несовпадение рейса',
        message: 'SU-1492 vs SU-1984',
        recommendedAction: 'Проверить рейс',
        spokenPrompt: 'Внимание',
        taskId: task.id,
        detectedAtSimSec: 75
      },
      {
        id: 'alt-anom',
        type: 'ANOMALY_ROUTE_DEVIATION' as const,
        category: 'ANOMALY' as const,
        severity: 'WARNING' as const,
        badge: 'НЕКОРРЕКТНОЕ ТЕЧЕНИЕ',
        title: 'Отклонение от маршрута',
        message: 'Отклонение 65 м',
        recommendedAction: 'Запросить инженера',
        spokenPrompt: 'Отклонение',
        taskId: task.id,
        detectedAtSimSec: 90
      }
    ];

    const rows = buildClientAuditRows([task], [], alerts);

    const viaRow = rows.find(r => r.type === 'route_via_stops');
    expect(viaRow).toBeDefined();
    expect(viaRow?.summary).toContain('Маршрут через 2 точки');
    expect(AUDIT_EVENT_RU[viaRow!.type!]).toBe('Маршрут через промежуточные точки (2 точки)');

    const discRow = rows.find(r => r.type === 'data_discrepancy');
    expect(discRow).toBeDefined();
    expect(discRow?.summary).toContain('РАССОГЛАСОВАНИЕ ДАННЫХ');
    expect(AUDIT_EVENT_RU[discRow!.type!]).toBe('Рассогласование данных (п. 6.2.1)');

    const anomRow = rows.find(r => r.type === 'process_anomaly');
    expect(anomRow).toBeDefined();
    expect(anomRow?.summary).toContain('НЕКОРРЕКТНОЕ ТЕЧЕНИЕ');
    expect(AUDIT_EVENT_RU[anomRow!.type!]).toBe('Аномалия процесса (п. 6.2.1)');
  });
});
