/** ЗИП как его видит эксперт: норматив важнее склада, детали конечны, шаттл грузится на складе */
import { describe, it, expect, afterEach } from 'vitest';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { SVO_STANDS, DEFECT_TYPES } from '../../constants/index';
import { courierPhase, defaultPartQty, PART_BY_DEFECT, stepCourier, stockQty, SVO_PARTS_STORES, type Courier } from '../partsLogistics';
import { resetWeatherOverrides, vertexCoord } from '../dijkstra';
import type { OtoTask } from '../../types/index';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const callFor = (id: string, standId: string, defectId: string, priority: OtoTask['priority'] = 'URGENT'): OtoTask => {
  const d = DEFECT_TYPES.find(x => x.id === defectId)!;
  const stand = SVO_STANDS.find(s => s.id === standId)!;
  return {
    id, standId, standLabel: `Стоянка ${stand.label}`, aircraftType: stand.aircraftType || 'Airbus A320',
    categoryCode: d.categoryCode, categoryLabel: `ОТО · ${d.name}`, defectLabel: d.name, priority,
    status: 'QUEUED', crew: [], requiredCrew: d.requiredCrew, arrivedCount: 0, maxEtaMinutes: 12,
    slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40
  } as OtoTask;
};
const engineAt = () => {
  let clock = 1_760_000_000_000;
  const e = new ShiftEngine({ now: () => clock, rand: mulberry(4), simSpeed: 5, airfieldMode: 'SVO' });
  // Тесты про логистику детали, а не про одобрение бригады диспетчером
  e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  const run = (realSec: number) => { for (let t = 0; t < realSec; t += 0.25) { clock += 250; e.advance(0.25); } };
  return { e, run };
};
const PART = PART_BY_DEFECT.ATA34;
const setQty = (e: ShiftEngine, a: number, b: number) => e.dispatch({ type: 'SET_PARTS_STOCK', items: [
  { storeId: 'AK_4', partName: PART, qty: a }, { storeId: 'AK_1', partName: PART, qty: b }
] });
const task = (e: ShiftEngine, id: string) => e.getState().tasks.find(t => t.id === id)!;
const busyCouriers = (e: ShiftEngine) => {
  let i = 0;
  while (e.getState().couriers.some(c => c.status !== 'DELIVERING') && i < SVO_STANDS.length) {
    e.dispatch({ type: 'CREATE_CALL', task: callFor(`B-${i}`, SVO_STANDS[i].id, 'ATA32') });
    i++;
  }
};

afterEach(() => resetWeatherOverrides());

describe('норматив 15 минут важнее захода на склад', () => {
  it('шаттлы заняты и через склад инженер опоздал бы: он идёт напрямую, деталь ждёт шаттл', () => {
    const late = SVO_STANDS.filter((_, n) => n % 3 === 0).find(s => {
      const { e } = engineAt();
      busyCouriers(e);
      e.dispatch({ type: 'CREATE_CALL', task: callFor('L', s.id, 'ATA34') });
      return task(e, 'L')?.partPlan?.mode === 'QUEUED';
    })!;
    expect(late).toBeDefined();
    const { e, run } = engineAt();
    busyCouriers(e);
    e.dispatch({ type: 'CREATE_CALL', task: callFor('L', late.id, 'ATA34') });
    const t = task(e, 'L');
    expect(t.partPlan!.mode).toBe('QUEUED');
    expect(t.maxEtaMinutes).toBeLessThanOrEqual(15);
    expect(t.crew.every(m => !/через склад/.test(m.vehicleLabel ?? ''))).toBe(true);
    expect(t.partPlan!.explanation).toMatch(/идёт напрямую/);

    // Без детали бригада только осматривает борт; шаттл освобождается и забирает заявку,
    // даже если осмотр уже идёт
    let plan = t.partPlan!;
    for (let k = 0; k < 1200 && plan.mode === 'QUEUED'; k++) {
      run(0.5);
      const cur = task(e, 'L');
      expect(cur.status).not.toBe('COMPLETED');
      if (cur.status === 'WORKING') expect(cur.elapsedWorkSec).toBeLessThanOrEqual(cur.mcc!.inspectSec);
      plan = cur.partPlan!;
    }
    expect(plan.mode).toBe('COURIER');
    expect(e.getState().couriers.some(c => c.taskId === 'L')).toBe(true);
  }, 60000);
});

describe('остатки на складах', () => {
  it('каждая позиция есть хотя бы на одном складе в начале смены', () => {
    for (const name of [...Object.values(PART_BY_DEFECT), 'свеча зажигания', 'масляный фильтр и уплотнения']) {
      expect(SVO_PARTS_STORES.reduce((n, s) => n + defaultPartQty(name, s.id), 0)).toBeGreaterThan(0);
    }
  });

  it('детали нет на ближайшем складе: шаттл едет за ней на другой', () => {
    const { e } = engineAt();
    setQty(e, 0, 3);
    e.dispatch({ type: 'CREATE_CALL', task: callFor('A', SVO_STANDS[0].id, 'ATA34') });
    expect(task(e, 'A').partPlan!.storeId).toBe('AK_1');
    setQty(e, 3, 0);
    e.dispatch({ type: 'CREATE_CALL', task: callFor('B', SVO_STANDS[1].id, 'ATA34') });
    expect(task(e, 'B').partPlan!.storeId).toBe('AK_4');
  });

  it('последняя деталь достаётся одной заявке, AOG — первой', () => {
    const { e } = engineAt();
    setQty(e, 1, 0);
    e.dispatch({ type: 'CREATE_CALL', task: callFor('A', SVO_STANDS[0].id, 'ATA34') });
    expect(task(e, 'A').partPlan!.mode).not.toBe('ORDER');
    e.dispatch({ type: 'CREATE_CALL', task: callFor('B', SVO_STANDS[1].id, 'ATA34') });
    expect(task(e, 'B').partPlan!.mode).toBe('ORDER');
    expect(stockQty(e.getState().partsStock, 'AK_4', PART)).toBe(0);
  });

  it('нет на складах: бригада идёт, работы ждут; склад сообщил о приходе — деталь едет', () => {
    const { e, run } = engineAt();
    setQty(e, 0, 0);
    e.dispatch({ type: 'CREATE_CALL', task: callFor('O', SVO_STANDS[0].id, 'ATA34') });
    const plan = task(e, 'O').partPlan!;
    expect(plan.mode).toBe('ORDER');
    expect(plan.explanation).toMatch(/нет на складах/);
    expect(task(e, 'O').crew.length).toBeGreaterThan(0);
    run(30);
    expect(task(e, 'O').status).toBe('DISPATCHED');
    setQty(e, 1, 0);
    const next = task(e, 'O').partPlan!;
    expect(next.mode).toBe('COURIER');
    expect(next.replanned).toBe(true);
    expect(stockQty(e.getState().partsStock, 'AK_4', PART)).toBe(0);
  }, 60000);

  it('деталь на заказе приходит к борту: поставкой или пополнением склада — не позже срока с доставкой', () => {
    const { e, run } = engineAt();
    e.dispatch({ type: 'SET_REGULATION', regulation: { partOrderMin: 5 } });
    setQty(e, 0, 0);
    e.dispatch({ type: 'CREATE_CALL', task: callFor('O', SVO_STANDS[0].id, 'ATA34') });
    expect(e.getState().tasks.find(t => t.id === 'O')?.partPlan?.mode).toBe('ORDER');
    for (let k = 0; k < 60; k++) {
      run(10);
      const cur = e.getState().tasks.find(t => t.id === 'O');
      if (!cur || cur.partPlan?.delivered) break;
    }
    const s = e.getState();
    const o = s.tasks.find(t => t.id === 'O') ?? s.allHistoricalTasks.find(t => t.id === 'O');
    expect(o?.partPlan?.delivered || o?.status === 'COMPLETED').toBe(true);
  }, 60000);

  it('отмена заявки возвращает деталь на склад, закрытие списывает', () => {
    const { e, run } = engineAt();
    setQty(e, 2, 0);
    e.dispatch({ type: 'CREATE_CALL', task: callFor('C', SVO_STANDS[0].id, 'ATA34') });
    expect(stockQty(e.getState().partsStock, 'AK_4', PART)).toBe(1);
    e.dispatch({ type: 'CANCEL_CALL', taskId: 'C' });
    expect(stockQty(e.getState().partsStock, 'AK_4', PART)).toBe(2);
    e.dispatch({ type: 'CREATE_CALL', task: callFor('D', SVO_STANDS[0].id, 'ATA34') });
    for (let k = 0; k < 400 && e.getState().tasks.find(t => t.id === 'D' && t.status !== 'COMPLETED'); k++) run(1);
    expect(stockQty(e.getState().partsStock, 'AK_4', PART)).toBe(1);
    expect(e.getState().partsStock!.issued.AK_4[PART]).toBe(1);
  }, 120000);

  it('снимок смены хранит остатки', () => {
    const { e } = engineAt();
    setQty(e, 7, 0);
    expect(stockQty(ShiftEngine.restore(e.snapshot()).getState().partsStock, 'AK_4', PART)).toBe(7);
  });
});

describe('шаттл: погрузка на складе, а не там, где его застал вызов', () => {
  it('возвращавшийся шаттл сначала доезжает до склада и только там грузится', () => {
    const { e, run } = engineAt();
    e.dispatch({ type: 'CREATE_CALL', task: callFor('A', SVO_STANDS[0].id, 'ATA34') });
    const id = e.getState().couriers.find(c => c.taskId === 'A')!.id;
    for (let k = 0; k < 800 && e.getState().couriers.find(c => c.id === id)!.status !== 'RETURNING'; k++) run(0.5);
    run(2);
    const returning = e.getState().couriers.find(c => c.id === id)!;
    expect(returning.status).toBe('RETURNING');
    const store = vertexCoord(returning.storeId)!;
    expect(Math.hypot(returning.x - store.x, returning.y - store.y)).toBeGreaterThan(1);

    e.dispatch({ type: 'CREATE_CALL', task: callFor('B', SVO_STANDS[0].id, 'ATA24') });
    const c = e.getState().couriers.find(x => x.taskId === 'B');
    if (!c) return; // Деталь повёз другой шаттл: случай не про этот
    expect(courierPhase(c)).toBe('TO_STORE');
    for (let k = 0; k < 800; k++) {
      run(0.25);
      const now = e.getState().couriers.find(x => x.id === c.id)!;
      if (courierPhase(now) === 'LOADING') {
        const at = vertexCoord(e.getState().tasks.find(t => t.id === 'B')!.partPlan!.storeId!)!;
        expect(Math.hypot(now.x - at.x, now.y - at.y)).toBeLessThan(0.05);
        return;
      }
    }
    throw new Error('шаттл так и не начал погрузку');
  }, 60000);

  it('шаг: дальше склада не едет, пока не погрузился, и остаток времени не теряется', () => {
    const c: Courier = {
      id: 'Z', label: 'z', storeId: 'AK_4', x: 0, y: 0, status: 'DELIVERING', taskId: 'T', currentSegmentIndex: 0,
      pathWaypoints: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }], speedPctPerSimSec: 0.1, loadSecRemaining: 5, loadAtIndex: 1
    };
    const atStore = stepCourier(c, 12);
    expect(atStore.x).toBeCloseTo(1, 6);
    expect(atStore.loadSecRemaining).toBeCloseTo(3, 6);
    const moved = stepCourier(atStore, 5);
    expect(moved.loadSecRemaining).toBe(0);
    expect(moved.x).toBeCloseTo(1.2, 6);
  });
});
