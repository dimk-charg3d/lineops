/** Решение MCC в журнале ТО и на диаграмме Ганта */
import { describe, expect, it } from 'vitest';
import { buildTechLog, techLogToCsv } from '../techLog';
import { buildBar } from '../ganttModel';
import type { OtoTask } from '../../types';

const base = (over: Partial<OtoTask> = {}): OtoTask => ({
  id: 'T-1', standId: 'STAND_104', standLabel: 'Стоянка 104', aircraftType: 'Airbus A320neo', tailNumber: 'RA-73001',
  categoryCode: 'B2', categoryLabel: 'ОТО · Авионика', defectLabel: 'Отказ ADIRU', priority: 'URGENT', ata: '34', mel: 'C',
  status: 'COMPLETED', crew: [{ workerId: 'w-b2-01', workerName: 'Фролов Г. В.', categoryCode: 'B2', etaMinutes: 4, distanceMeters: 300, vehicleLabel: 'Пешком' }],
  arrivedCount: 1, maxEtaMinutes: 4, slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 40, targetWorkSec: 40,
  createdAtSimSec: 0, startedAtSimSec: 30, arrivedAtSimSec: 270, workStartedAtSimSec: 270, completedAtSimSec: 600,
  ...over
} as OtoTask);

const deferred = base({
  closure: 'DEFERRED',
  mcc: {
    phase: 'DECIDED', inspectSec: 8, waitSec: 0, finding: 'CONFIRMED', findingBy: 'auto', findingAtSimSec: 330,
    proposal: { decision: 'DEFER', reason: 'Деталь через 60 мин, заказ' }, decision: 'DEFER', decidedBy: 'chief', decidedAtSimSec: 560,
    melRef: '34-11-01', procedures: { m: true, o: true }, placard: true, dueAtMs: Date.UTC(2026, 10, 17)
  }
});

describe('журнал ТО: решение MCC', () => {
  it('отсрочка по MEL: CRS с отложенным дефектом, пункт и срок, решение в хронологии, колонки в CSV', () => {
    const [e] = buildTechLog([deferred]);
    expect(e.closure).toBe('DEFERRED');
    expect(e.crs?.text).toMatch(/отложенным дефектом по MEL 34-11-01, кат\. C/);
    expect(e.action).toMatch(/плакард INOP установлен/);
    expect(e.deferral).toMatchObject({ melRef: '34-11-01', mel: 'C', placard: true, decidedBy: 'chief' });
    expect(e.events.map(x => x.text).join('\n')).toMatch(/Предложено отложить по MEL[\s\S]*Решение: отложить по MEL \(MCC: chief\)/);
    const csv = techLogToCsv([e]);
    expect(csv).toMatch(/Отложено по MEL/);
    expect(csv).toMatch(/34-11-01, кат\. C/);
  });

  it('дефект не подтвердился: свой текст CRS и работ', () => {
    const [e] = buildTechLog([base({ closure: 'NO_FAULT', mcc: { phase: 'DECIDED', inspectSec: 8, waitSec: 0, finding: 'NOT_CONFIRMED', findingBy: 'w-b2-01', findingNote: 'Ложное срабатывание', findingAtSimSec: 300, decision: 'NO_FAULT', decidedBy: 'engineer', decidedAtSimSec: 300 } })]);
    expect(e.crs?.text).toMatch(/не подтвердился/);
    expect(e.action).toMatch(/Ложное срабатывание/);
    expect(e.deferral).toBeNull();
  });
});

describe('Гант: осмотр и решение MCC', () => {
  it('отсрочка: осмотр и ожидание решения, устранения нет', () => {
    const phases = buildBar(deferred, 700).segments.map(s => s.phase);
    expect(phases).toEqual(['QUEUE', 'TRANSIT', 'INSPECT', 'MCC']);
  });

  it('идёт осмотр: факт до сейчас, работы — прогноз', () => {
    const t = base({ status: 'WORKING', completedAtSimSec: undefined, elapsedWorkSec: 4, mcc: { phase: 'INSPECTING', inspectSec: 8, waitSec: 0 } });
    const segs = buildBar(t, 300).segments;
    expect(segs.find(s => s.phase === 'INSPECT')).toMatchObject({ start: 270, end: 300, planned: false });
    expect(segs.at(-1)).toMatchObject({ phase: 'WORK', planned: true });
  });
});
