import { describe, it, expect } from 'vitest';
import { crc32, createZipArchive, buildOdsContentXml, generateOdsBlob, type OdsCell, type OdsSheet } from '../odsExport';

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
});
