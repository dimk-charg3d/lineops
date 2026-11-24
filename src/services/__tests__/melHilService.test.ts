import { describe, it, expect } from 'vitest';
import { buildShiftMelHil } from '../melHilService';
import type { OtoTask } from '../../types';

describe('Служба сводной ведомости MEL (HIL) на смену (Критерий 14)', () => {
  it('формирует общесменный перечень HIL со всеми категориями MEL A, B, C, D', () => {
    const report = buildShiftMelHil([], [], 0, 8, 'Тестовый Начальник Смены');

    expect(report.station).toContain('SVO');
    expect(report.summary.total).toBeGreaterThanOrEqual(4);
    expect(report.summary.catA).toBeGreaterThanOrEqual(1);
    expect(report.summary.catB).toBeGreaterThanOrEqual(1);
    expect(report.summary.catC).toBeGreaterThanOrEqual(1);
    expect(report.summary.catD).toBeGreaterThanOrEqual(1);

    // Проверка интервалов устранения
    const catA = report.entries.find(e => e.category === 'A');
    expect(catA?.intervalText).toContain('24');
    expect(catA?.procedureM).toBe(true);
    expect(catA?.placard).toBe(true);

    const catB = report.entries.find(e => e.category === 'B');
    expect(catB?.intervalText).toContain('3 суток');
    expect(catB?.procedureM).toBe(true);

    const catC = report.entries.find(e => e.category === 'C');
    expect(catC?.intervalText).toContain('10 суток');

    const catD = report.entries.find(e => e.category === 'D');
    expect(catD?.intervalText).toContain('120');
  });

  it('включает в сменный HIL динамические заявки, отложенные диспетчером/MCC в ходе смены', () => {
    const mockTasks: OtoTask[] = [
      {
        id: 'task-dyn-1',
        tailNumber: 'RA-73099',
        aircraftType: 'A320neo',
        standId: '114',
        standLabel: '114',
        flight: 'SU-2024',
        defectLabel: 'ATA 21: Отказ датчика температуры',
        ata: 21,
        mel: 'B',
        closure: 'DEFERRED',
        mcc: {
          decision: 'DEFER',
          reason: 'Деталь через 45 мин, разрешена отсрочка',
          melRef: 'MEL 21-30-02',
          procedures: { m: true, o: false },
          placard: true
        },
        priority: 'ROUTINE',
        status: 'COMPLETED',
        crew: []
      } as unknown as OtoTask
    ];

    const report = buildShiftMelHil(mockTasks, [], 3600, 9);
    const dynamicEntry = report.entries.find(e => e.registration === 'RA-73099');

    expect(dynamicEntry).toBeDefined();
    expect(dynamicEntry?.melRef).toBe('MEL 21-30-02');
    expect(dynamicEntry?.category).toBe('B');
    expect(dynamicEntry?.stand).toBe('114');
    expect(dynamicEntry?.procedureM).toBe(true);
    expect(dynamicEntry?.placard).toBe(true);
  });
});
