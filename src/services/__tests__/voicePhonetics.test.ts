import { describe, it, expect } from 'vitest';
import {
  normalizeRunwayAndStandSides,
  normalizeIcaoPhonetics,
  extractAircraftRegistration,
  normalizeAviationTerminology,
  applyAviationPhonetics
} from '../voicePhonetics';

describe('Voice Phonetics & ICAO Correction', () => {
  it('преобразует стороны стоянок и полос («двадцать четыре правая» → 24R, «06 левая» → 06L)', () => {
    expect(normalizeRunwayAndStandSides('двадцать четыре правая')).toBe('24R');
    expect(normalizeRunwayAndStandSides('стоянка 114 левая')).toBe('стоянка 114L');
    expect(normalizeRunwayAndStandSides('ноль шесть левая')).toBe('06L');
    expect(normalizeRunwayAndStandSides('06 правая')).toBe('06R');
  });

  it('нормализует фонетический алфавит ICAO («браво 12» → B12, «дельта 5» → D5)', () => {
    expect(normalizeIcaoPhonetics('браво 12')).toBe('B12');
    expect(normalizeIcaoPhonetics('стоянка дельта 5')).toBe('стоянка D5');
    expect(normalizeIcaoPhonetics('эхо 7')).toBe('E7');
  });

  it('извлекает бортовой номер воздушного судна РФ (RA-XXXXX)', () => {
    const res1 = extractAircraftRegistration('борт восемьдесят девять ноль четырнадцать течь масла');
    expect(res1.reg).toBe('RA-89014');

    const res2 = extractAircraftRegistration('эр а 73125 на стоянке 42');
    expect(res2.reg).toBe('RA-73125');

    const res3 = extractAircraftRegistration('борт 89011');
    expect(res3.reg).toBe('RA-89011');
  });

  it('автоисправляет искаженные перронные термины (AOG, MEL, ATA 52, ATA 29)', () => {
    expect(normalizeAviationTerminology('статус эй-о-джи')).toContain('AOG');
    expect(normalizeAviationTerminology('борт в ауг')).toContain('AOG');
    expect(normalizeAviationTerminology('перенос по мелу')).toContain('MEL');
    expect(normalizeAviationTerminology('неисправна трап-дверь')).toContain('дверь трап (ATA 52)');
    expect(normalizeAviationTerminology('течь гидросистемы')).toContain('гидросистема (ATA 29)');
    expect(normalizeAviationTerminology('отказ всу')).toContain('ВСУ (ATA 49)');
  });

  it('полный конвейер applyAviationPhonetics связывает борт, термины и номер стоянки', () => {
    const input = 'борт восемьдесят девять ноль четырнадцать на двадцать четыре правая эйоджи течь гидросистемы';
    const { normalized, aircraftReg } = applyAviationPhonetics(input);
    expect(aircraftReg).toBe('RA-89014');
    expect(normalized).toContain('24R');
    expect(normalized).toContain('AOG');
    expect(normalized).toContain('ATA 29');
  });
});
