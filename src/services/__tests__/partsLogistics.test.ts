import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { SVO_STANDS, SVO_STAND_GROUPS as G, DEFECT_TYPES } from '../../constants/index';
import { PART_BY_DEFECT, partForTask } from '../partsLogistics';
import { resetWeatherOverrides } from '../dijkstra';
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

describe('деталь со склада ЗИП: какие вызовы её требуют', () => {
  it('замена блока — да, работа двигателя — нет', () => {
    expect(partForTask({ defectLabel: 'Навигация и авионика', categoryLabel: '' })?.name).toBe(PART_BY_DEFECT.ATA34);
    expect(partForTask({ defectLabel: 'Работа двигателя', categoryLabel: '' })).toBeUndefined();
  });
});

describe('логистика детали в ядре смены', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(6)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('на каждый вызов с деталью составляется план, выбран быстрейший вариант', () => {
    const { e } = engineAt();
    for (const [i, s] of SVO_STANDS.entries()) {
      e.dispatch({ type: 'CREATE_CALL', task: callFor(`P-${i}`, s.id, 'ATA34') });
      const t = e.getState().tasks.find(x => x.id === `P-${i}`)!;
      if (t.status !== 'DISPATCHED') continue;
      const p = t.partPlan!;
      expect(p).toBeDefined();
      expect(p.readyEtaMin).toBeGreaterThanOrEqual(p.crewEtaMin - 0.05);
      if (p.alternativeEtaMin != null) expect(p.readyEtaMin).toBeLessThanOrEqual(p.alternativeEtaMin + 0.01);
      e.dispatch({ type: 'CANCEL_CALL', taskId: t.id });
    }
  }, 40_000);

  it('один шаттл не везёт две детали сразу', () => {
    const { e } = engineAt();
    [G.B[G.B.length - 1], G.F[G.F.length - 1], G.E[2], G.F[0], G.D[3]].forEach((s, i) =>
      e.dispatch({ type: 'CREATE_CALL', task: callFor(`C-${i}`, s, 'ATA32') }));
    const st = e.getState();
    const used = st.tasks.filter(t => t.partPlan?.mode === 'COURIER').map(t => t.partPlan!.courierId);
    expect(new Set(used).size).toBe(used.length);
    for (const c of st.couriers.filter(x => x.status === 'DELIVERING')) {
      expect(st.tasks.find(t => t.id === c.taskId)?.partPlan?.courierId).toBe(c.id);
    }
  });

  it('устранение не начинается, пока шаттл не довёз деталь (до того — только осмотр); потом шаттл возвращается на склад', () => {
    const { e, run } = engineAt();
    // Ищем стоянку, где ядро выбирает шаттл
    let task: OtoTask | undefined;
    for (const [i, s] of SVO_STANDS.entries()) {
      e.dispatch({ type: 'CREATE_CALL', task: callFor(`W-${i}`, s.id, 'ATA34') });
      const t = e.getState().tasks.find(x => x.id === `W-${i}`)!;
      if (t.partPlan?.mode === 'COURIER') { task = t; break; }
      e.dispatch({ type: 'CANCEL_CALL', taskId: t.id });
    }
    expect(task).toBeDefined();
    const id = task!.id;
    let sawWaiting = false;
    for (let i = 0; i < 400; i++) {
      run(0.5);
      const t = e.getState().tasks.find(x => x.id === id)!;
      if (t.partPlan!.delivered) break;
      // Пока деталь едет, бригада только осматривает борт (решение MCC): работы до конца не идут
      sawWaiting = true;
      expect(t.status).not.toBe('COMPLETED');
      if (t.status === 'WORKING') expect(t.elapsedWorkSec).toBeLessThanOrEqual(t.mcc!.inspectSec);
    }
    expect(sawWaiting).toBe(true);
    expect(e.getState().tasks.find(x => x.id === id)!.partPlan!.delivered).toBe(true);
    // Шаттл едет обратно и встаёт на склад
    for (let i = 0; i < 400 && e.getState().couriers.some(c => c.status !== 'IDLE'); i++) run(0.5);
    expect(e.getState().couriers.every(c => c.status === 'IDLE')).toBe(true);
  });

  it('отмена вызова возвращает шаттл', () => {
    const { e } = engineAt();
    let id: string | undefined;
    for (const [i, s] of SVO_STANDS.entries()) {
      e.dispatch({ type: 'CREATE_CALL', task: callFor(`X-${i}`, s.id, 'ATA34') });
      const t = e.getState().tasks.find(x => x.id === `X-${i}`)!;
      if (t.partPlan?.mode === 'COURIER') { id = t.id; break; }
      e.dispatch({ type: 'CANCEL_CALL', taskId: t.id });
    }
    expect(id).toBeDefined();
    e.dispatch({ type: 'CANCEL_CALL', taskId: id! });
    expect(e.getState().couriers.some(c => c.taskId === id)).toBe(false);
  });

  it('шаттлы заняты — деталь несёт инженер через склад, с маршрутом и пометкой в уведомлении', () => {
    const { e, run } = engineAt();
    // Занимаем все шаттлы
    let i = 0;
    while (e.getState().couriers.some(c => c.status !== 'DELIVERING') && i < SVO_STANDS.length) {
      e.dispatch({ type: 'CREATE_CALL', task: callFor(`B-${i}`, SVO_STANDS[i].id, 'ATA32') });
      i++;
    }
    expect(e.getState().couriers.every(c => c.status === 'DELIVERING')).toBe(true);
    // Следующий вызов с деталью — шаттлов нет. Берём стоянку, откуда заход на склад не срывает норматив
    const near = SVO_STANDS.find(s => {
      const f = e.getState().workers;
      return f.length > 0 && e.previewDispatch(callFor('Q', s.id, 'ATA24')).partPlan?.mode === 'VIA_STORE';
    })!;
    e.dispatch({ type: 'CREATE_CALL', task: callFor('V-1', near.id, 'ATA24') });
    const t = e.getState().tasks.find(x => x.id === 'V-1')!;
    expect(t.partPlan?.mode).toBe('VIA_STORE');
    expect(t.partPlan?.explanation).toMatch(/Свободного шаттла нет/);
    const carrier = t.partPlan!.carrierWorkerId!;
    expect(t.crew.find(m => m.workerId === carrier)!.vehicleLabel).toMatch(/через склад ЗИП/);
    run(1);
    const n = e.getState().notifications.find(x => x.taskId === t.id && x.workerId === carrier)!;
    expect(n.partNote).toMatch(/^Заберите/);
  });

  it('освободился шаттл — план «через склад» пересматривается на ходу, если так быстрее', () => {
    // Стоянка, где при занятых шаттлах инженер идёт через склад и успевает, а шаттл выиграл бы больше всего
    const busyAll = (e: ShiftEngine) => {
      let i = 0;
      while (e.getState().couriers.some(c => c.status !== 'DELIVERING') && i < SVO_STANDS.length) {
        e.dispatch({ type: 'CREATE_CALL', task: callFor(`B-${i}`, SVO_STANDS[i].id, 'ATA32') });
        i++;
      }
    };
    const stand = SVO_STANDS.filter((_, n) => n % 3 === 0).map(s => {
      const { e: probe } = engineAt();
      busyAll(probe);
      probe.dispatch({ type: 'CREATE_CALL', task: callFor('P', s.id, 'ATA34') });
      const t = probe.getState().tasks.find(x => x.id === 'P');
      return { id: s.id, mode: t?.partPlan?.mode, ready: t?.partPlan?.readyEtaMin ?? 0 };
    }).filter(x => x.mode === 'VIA_STORE').sort((a, b) => b.ready - a.ready)[0].id;
    const { e, run } = engineAt();
    busyAll(e);
    e.dispatch({ type: 'CREATE_CALL', task: callFor('R-1', stand, 'ATA34') });
    const before = e.getState().tasks.find(x => x.id === 'R-1')!.partPlan!;
    expect(before.mode).toBe('VIA_STORE');

    // Вызов, занимавший шаттл, отменён, пока инженер ещё идёт к складу
    run(0.25);
    for (const c of e.getState().couriers) if (c.taskId) e.dispatch({ type: 'CANCEL_CALL', taskId: c.taskId });
    const after = e.getState().tasks.find(x => x.id === 'R-1')!.partPlan!;
    expect(after.mode).toBe('COURIER');
    expect(after.replanned).toBe(true);
    expect(after.explanation).toMatch(/^Перепланировано/);
    expect(after.readyEtaMin).toBeLessThan(after.alternativeEtaMin! - 0.5);
    // Инженер больше не идёт через склад, и его уведомление говорит об этом
    const t = e.getState().tasks.find(x => x.id === 'R-1')!;
    const m = t.crew.find(x => x.workerId === before.carrierWorkerId)!;
    expect(m.vehicleLabel).not.toMatch(/через склад/);
    const n = e.getState().notifications.find(x => x.taskId === 'R-1' && x.workerId === before.carrierWorkerId);
    if (n) expect(n.partNote).toMatch(/На склад не заходите/);
  });

  it('ядро заменило несущего деталь в бригаде — план доставки составляется заново', () => {
    const { e, run } = engineAt();
    let i = 0;
    while (e.getState().couriers.some(c => c.status !== 'DELIVERING') && i < SVO_STANDS.length) {
      e.dispatch({ type: 'CREATE_CALL', task: callFor(`B-${i}`, SVO_STANDS[i].id, 'ATA32') });
      i++;
    }
    e.dispatch({ type: 'CREATE_CALL', task: callFor('R-1', G.C[0], 'ATA34') });
    for (let k = 0; k < 1200; k++) {
      run(0.25);
      const t = e.getState().tasks.find(x => x.id === 'R-1')!;
      const p = t.partPlan;
      if (t.status === 'DISPATCHED' && p?.mode === 'VIA_STORE') {
        // Инвариант: деталь всегда несёт кто-то из текущей бригады
        expect(t.crew.some(m => m.workerId === p.carrierWorkerId)).toBe(true);
      }
      if (t.status === 'WORKING' || t.status === 'COMPLETED') {
        expect(p?.mode === 'COURIER' ? p.delivered : t.crew.some(m => m.workerId === p?.carrierWorkerId)).toBe(true);
        break;
      }
    }
  });

  it('снимок смены сохраняет шаттлы и планы доставки', () => {
    const { e } = engineAt();
    e.dispatch({ type: 'CREATE_CALL', task: callFor('S-1', G.D[3], 'ATA34') });
    const snap = JSON.parse(JSON.stringify(e.snapshot()));
    const r = ShiftEngine.restore(snap);
    expect(r.getState().couriers).toEqual(e.getState().couriers);
    expect(r.getState().tasks[0].partPlan).toEqual(e.getState().tasks[0].partPlan);
  });
});

describe('выигрыш против «инженер всегда заходит на склад сам»', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(11)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('ни на одной стоянке план не хуже, и на части стоянок заметно лучше', () => {
    const gains: number[] = [];
    for (const defect of ['ATA24', 'ATA32', 'ATA34']) {
      for (const s of SVO_STANDS) {
        const { e } = engineAt();
        e.dispatch({ type: 'CREATE_CALL', task: callFor('G', s.id, defect) });
        const p = e.getState().tasks[0].partPlan;
        if (!p || p.mode === 'NONE') continue;
        // Альтернатива при выборе шаттла — это и есть «через склад»
        const viaOnly = p.mode === 'COURIER' ? p.alternativeEtaMin : p.readyEtaMin;
        if (viaOnly == null) continue;
        expect(p.readyEtaMin).toBeLessThanOrEqual(viaOnly + 0.01);
        gains.push(viaOnly - p.readyEtaMin);
      }
    }
    expect(gains.length).toBeGreaterThan(30);
    expect(gains.filter(g => g > 0.5).length).toBeGreaterThan(0);
  }, 30_000);
});

describe('распределение шаттлов: глобально против «первый берёт ближайший»', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(3)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('на пачках вызовов глобальное распределение не хуже жадного и иногда лучше', async () => {
    const { planPartLogistics, spawnCouriers } = await import('../partsLogistics');
    const rand = mulberry(17);
    let better = 0;
    let worse = 0;
    for (let b = 0; b < 40; b++) {
      const e = new ShiftEngine({ rand: mulberry(b + 1), airfieldMode: 'SVO' });
      e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
      for (let k = 0; k < 4; k++) {
        const s = SVO_STANDS[Math.floor(rand() * SVO_STANDS.length)];
        // Вызов без детали: бригада назначается, а логистику считаем ниже двумя способами
        e.dispatch({ type: 'CREATE_CALL', task: { ...callFor(`B${b}-${k}`, s.id, 'ATA72'), part: undefined } });
      }
      const st = e.getState();
      const byId = new Map(st.workers.map(w => [w.id, w]));
      const inputs = st.tasks.filter(t => t.status === 'DISPATCHED').map(t => ({
        task: { ...t, part: { name: 'деталь' } },
        stand: SVO_STANDS.find(s => s.id === t.standId)!,
        crewWorkers: t.crew.map(m => byId.get(m.workerId)!).filter(Boolean)
      }));
      if (inputs.length < 3) continue;
      // Цель распределения: сначала не сорвать норматив прибытия из-за склада, потом быстрее начать работы.
      // QUEUED — случай, когда заход на склад сорвал бы норматив, поэтому в цене он идёт со штрафом
      const total = (strategy: 'global' | 'greedy') =>
        planPartLogistics(inputs, spawnCouriers(), 0, undefined, strategy)
          .reduce((a, c) => a + (c.plan.mode === 'QUEUED' ? 10_000 + (c.plan.alternativeEtaMin ?? 0) : c.plan.readyEtaMin), 0);
      const g = total('global');
      const gr = total('greedy');
      if (gr - g > 0.05) better++;
      if (g - gr > 0.05) worse++;
    }
    expect(worse).toBe(0);
    expect(better).toBeGreaterThan(0);
  });
});

describe('шаттлы ЗИП в составе смены', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(2)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('количество задаётся составом смены и делится между складами', () => {
    const { e } = engineAt();
    expect(e.getState().couriers).toHaveLength(2);
    e.dispatch({ type: 'CONFIGURE_SHIFT', b1: 22, b2: 12, catA: 6, vehicles: 20, couriers: 4 });
    const cs = e.getState().couriers;
    expect(cs).toHaveLength(4);
    expect(new Set(cs.map(c => c.storeId)).size).toBe(2);
    expect(cs.every(c => c.status === 'IDLE')).toBe(true);
  });

  it('без шаттлов деталь несёт инженер через склад', () => {
    const { e } = engineAt();
    e.dispatch({ type: 'CONFIGURE_SHIFT', b1: 22, b2: 12, catA: 6, vehicles: 20, couriers: 0 });
    e.dispatch({ type: 'CREATE_CALL', task: callFor('N-1', G.D[3], 'ATA34') });
    const p = e.getState().tasks[0].partPlan!;
    expect(p.mode).toBe('VIA_STORE');
    expect(p.explanation).toMatch(/Свободного шаттла нет/);
  });

  it('урезанная смена сценария «Кадровый дефицит» не трогает число шаттлов', () => {
    const { e } = engineAt();
    e.dispatch({ type: 'CONFIGURE_SHIFT', b1: 22, b2: 12, catA: 6, vehicles: 20, couriers: 3 });
    e.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'deficit' });
    expect(e.getState().couriers).toHaveLength(3);
  });
});

describe('сценарии показа и деталь в форме вызова', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(8)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('«Деталь со склада»: вызов с планом доставки', () => {
    const { e } = engineAt();
    e.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'part' });
    const t = e.getState().tasks[0];
    expect(t.part?.name).toBe(PART_BY_DEFECT.ATA34);
    expect(t.partPlan).toBeDefined();
  });

  it('«Шаттлов меньше, чем заявок»: четыре заявки, оба шаттла в работе', () => {
    const { e } = engineAt();
    e.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'shuttles' });
    const st = e.getState();
    expect(st.tasks.filter(t => t.part)).toHaveLength(4);
    expect(st.couriers.every(c => c.status === 'DELIVERING')).toBe(true);
    // Шаттлов два, заявок четыре: остальные идут через склад сами или ждут освободившийся шаттл
    const rest = st.tasks.filter(t => t.partPlan?.mode !== 'COURIER');
    expect(rest).toHaveLength(2);
    for (const t of rest) expect(['VIA_STORE', 'QUEUED']).toContain(t.partPlan?.mode);
  });

  it('«AOG без ответа»: через 60 с эскалация и другой исполнитель', () => {
    const { e, run } = engineAt();
    const events: string[] = [];
    e.on(ev => { if (ev.type === 'alert') events.push(ev.kind); });
    e.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogSilent' });
    const first = e.getState().tasks[0].crew[0].workerId;
    run(14);
    expect(events).toContain('AOG_NO_REPLY');
    expect(e.getState().tasks[0].crew.some(m => m.workerId === first)).toBe(false);
  });

  it('форма вызова: деталь можно включить и выключить, предпросмотр показывает план доставки', () => {
    const { e } = engineAt();
    const withPart = e.previewDispatch({ ...callFor('D-1', G.D[3], 'ATA72'), part: { name: 'сменный блок (LRU)' } });
    expect(withPart.partPlan).toBeDefined();
    const noPart = e.previewDispatch({ ...callFor('D-2', G.D[3], 'ATA34'), part: null, tool: null });
    expect(noPart.partPlan).toBeUndefined();
    // Деталь выключена, а комплект оснастки неисправности нужен: план везёт один комплект
    const toolOnly = e.previewDispatch({ ...callFor('D-3', G.D[3], 'ATA34'), part: null });
    expect(toolOnly.partPlan?.toolName).toBeTruthy();
    expect(toolOnly.partPlan?.partName).toBe(toolOnly.partPlan?.toolName);
    // Явное «деталь не нужна» и «комплект не нужен» сохраняются при отправке: работы не ждут шаттла
    e.dispatch({ type: 'CREATE_CALL', task: { ...callFor('D-4', G.D[3], 'ATA34'), part: null, tool: null } });
    expect(e.getState().tasks[0].partPlan).toBeUndefined();
    // Предпросмотр не меняет состояние: шаттлы на складах
    expect(e.getState().couriers.every(c => c.status === 'IDLE')).toBe(true);
  });
});
