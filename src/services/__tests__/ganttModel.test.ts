import { describe, it, expect } from 'vitest';
import type { OtoTask } from '../../types';
import { buildBar, buildBars, buildRows, summarize, toCsv } from '../ganttModel';

/** Вызов с метками времени; всё, что модель не читает, опущено */
const task = (over: Partial<OtoTask>): OtoTask => ({
  id: 'T1', standId: 'S1', priority: 'ROUTINE', status: 'COMPLETED', crew: [], slaLimitMinutes: 15,
  maxEtaMinutes: 4, targetWorkSec: 600, elapsedWorkSec: 0, ...over
} as OtoTask);

const crew = (id: string) => ({ workerId: id, workerName: `Инженер ${id}`, categoryCode: 'B1' }) as OtoTask['crew'][number];
const phases = (t: OtoTask, now: number) => buildBar(t, now).segments.map(s => `${s.phase}${s.planned ? '*' : ''}`);

describe('ganttModel: фазы вызова', () => {
  it('завершённый вызов: очередь, путь, ожидание на борту и работы по фактическим меткам', () => {
    const t = task({ createdAtSimSec: 0, startedAtSimSec: 60, arrivedAtSimSec: 300, workStartedAtSimSec: 360, completedAtSimSec: 960 });
    const b = buildBar(t, 2000);
    expect(b.segments.map(s => [s.phase, s.start, s.end])).toEqual([
      ['QUEUE', 0, 60], ['TRANSIT', 60, 300], ['WAIT', 300, 360], ['WORK', 360, 960]
    ]);
    expect(b.segments.every(s => !s.planned)).toBe(true);
    expect(b.arrivalSec).toBe(300);
    expect(b.breached).toBe(false);
  });

  it('ожидание на борту короче 10 секунд не рисуется', () => {
    const t = task({ createdAtSimSec: 0, startedAtSimSec: 0, arrivedAtSimSec: 300, workStartedAtSimSec: 305, completedAtSimSec: 900 });
    expect(phases(t, 1000)).toEqual(['TRANSIT', 'WORK']);
  });

  it('бригада в пути: пройденное фактом, остаток пути и работы планом', () => {
    const t = task({ status: 'DISPATCHED', createdAtSimSec: 0, startedAtSimSec: 0, maxEtaMinutes: 5 });
    const b = buildBar(t, 120);
    expect(phases(t, 120)).toEqual(['TRANSIT', 'TRANSIT*', 'WORK*']);
    expect(b.arrivalSec).toBe(300);
    expect(b.arrivalPlanned).toBe(true);
  });

  it('работы идут: сделанное фактом, остаток по нормативу планом', () => {
    const t = task({ status: 'WORKING', createdAtSimSec: 0, startedAtSimSec: 0, arrivedAtSimSec: 240, workStartedAtSimSec: 240, elapsedWorkSec: 100, targetWorkSec: 600 });
    const b = buildBar(t, 340);
    const work = b.segments.filter(s => s.phase === 'WORK');
    expect(work).toEqual([
      { phase: 'WORK', start: 240, end: 340, planned: false },
      { phase: 'WORK', start: 340, end: 840, planned: true }
    ]);
  });

  it('вызов в очереди: ожидание растёт до текущего момента, норматив нарушается без бригады', () => {
    const t = task({ status: 'QUEUED', createdAtSimSec: 100 });
    expect(buildBar(t, 600).breached).toBe(false);
    const late = buildBar(t, 100 + 16 * 60);
    expect(late.breached).toBe(true);
    expect(late.arrivalSec).toBeNull();
    expect(late.segments).toEqual([{ phase: 'QUEUE', start: 100, end: 100 + 16 * 60, planned: false }]);
  });

  it('норматив нарушен, когда бригада прибыла позже срока', () => {
    const t = task({ createdAtSimSec: 0, startedAtSimSec: 0, arrivedAtSimSec: 16 * 60, workStartedAtSimSec: 16 * 60, completedAtSimSec: 1500 });
    const b = buildBar(t, 2000);
    expect(b.deadlineSec).toBe(900);
    expect(b.breached).toBe(true);
  });
});

describe('ganttModel: строки, сводка и выгрузка', () => {
  const a = task({ id: 'A', standId: 'S1', createdAtSimSec: 0, startedAtSimSec: 0, arrivedAtSimSec: 200, workStartedAtSimSec: 200, completedAtSimSec: 800, crew: [crew('w1')] });
  const b2 = task({ id: 'B', standId: 'S1', createdAtSimSec: 300, startedAtSimSec: 300, arrivedAtSimSec: 500, workStartedAtSimSec: 500, completedAtSimSec: 900, crew: [crew('w1'), crew('w2')] });
  const c = task({ id: 'C', standId: 'S2', status: 'QUEUED', createdAtSimSec: 400 });
  const bars = buildBars([c, b2, a], 1000);
  const label = (id: string) => id.replace('S', '№');

  it('вызовы идут по времени создания', () => {
    expect(bars.map(x => x.task.id)).toEqual(['A', 'B', 'C']);
  });

  it('вид «Стоянки»: пересекающиеся вызовы на одной стоянке уходят на разные дорожки', () => {
    const rows = buildRows(bars, 'STANDS', label);
    const s1 = rows.find(r => r.key === 'S1')!;
    expect(s1.lanes).toBe(2);
    expect(new Set(s1.items.map(i => i.lane)).size).toBe(2);
  });

  it('вид «Сотрудники»: очередь не считается занятостью, занятые идут первыми', () => {
    const rows = buildRows(bars, 'CREW', label);
    expect(rows.map(r => r.key)).toEqual(['w1', 'w2']);
    expect(rows[0].busySec).toBeGreaterThan(rows[1].busySec);
    expect(rows.flatMap(r => r.items).every(i => i.segments.every(s => s.phase !== 'QUEUE'))).toBe(true);
  });

  it('сводка считает среднее и максимум прибытия только по фактическим', () => {
    const s = summarize(bars);
    expect(s.total).toBe(3);
    expect(s.completed).toBe(2);
    expect(s.queued).toBe(1);
    expect(s.avgArrivalMin).toBeCloseTo((200 / 60 + 200 / 60) / 2, 5);
    expect(s.maxArrivalMin).toBeCloseTo(200 / 60, 5);
  });

  it('CSV: BOM, разделитель «;», по строке на вызов', () => {
    const csv = toCsv(bars, label, sec => `t${sec}`);
    const lines = csv.split('\r\n');
    expect(csv.startsWith('﻿')).toBe(true);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('Вызов;Стоянка');
    expect(lines[1].split(';')[0]).toBe('A');
  });
});

describe('ganttModel: отменённый вызов', () => {
  it('фазы обрываются на моменте отмены, прогноза нет, норматив не нарушен, причина сохранена', () => {
    const t = task({ status: 'DISPATCHED', createdAtSimSec: 0, startedAtSimSec: 0, maxEtaMinutes: 5, cancelledAtSimSec: 120, cancelReason: 'ложный вызов' });
    const b = buildBar(t, 5000); // «сейчас» сильно позже отмены
    expect(b.segments.map(s => [s.phase, s.start, s.end, s.planned])).toEqual([['TRANSIT', 0, 120, false]]);
    expect(b.cancelled).toEqual({ atSec: 120, reason: 'ложный вызов' });
    expect(b.arrivalSec).toBeNull();
    expect(b.breached).toBe(false);
    expect(b.endSec).toBe(120);
  });

  it('в очереди: ожидание до отмены, а не до текущего момента', () => {
    const b = buildBar(task({ status: 'QUEUED', createdAtSimSec: 100, cancelledAtSimSec: 400 }), 9000);
    expect(b.segments).toEqual([{ phase: 'QUEUE', start: 100, end: 400, planned: false }]);
    expect(b.breached).toBe(false);
  });

  it('сводка и CSV: отменённый не считается ни активным, ни открытым', () => {
    const done = task({ id: 'D', createdAtSimSec: 0, startedAtSimSec: 0, arrivedAtSimSec: 200, workStartedAtSimSec: 200, completedAtSimSec: 800 });
    const gone = task({ id: 'G', status: 'WORKING', createdAtSimSec: 0, startedAtSimSec: 0, arrivedAtSimSec: 200, workStartedAtSimSec: 200, cancelledAtSimSec: 400, cancelReason: 'устранено экипажем' });
    const bars = buildBars([done, gone], 1000);
    expect(summarize(bars)).toMatchObject({ total: 2, completed: 1, active: 0, queued: 0, cancelled: 1, breached: 0 });
    const csv = toCsv(bars, id => id, sec => `t${sec}`);
    expect(csv).toContain('Отмена');
    expect(csv).toContain('CANCELLED');
    expect(csv).toContain('t400: устранено экипажем');
  });
});
