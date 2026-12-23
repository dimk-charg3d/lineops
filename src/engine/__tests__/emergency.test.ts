/** ЧС на смене: укрытия, перекличка, вызовы на паузе без штрафа, отбой */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { buildCallTask } from '../../services/callFactory';
import { resetWeatherOverrides, setSvoClosedEdges } from '../../services/dijkstra';
import { SVO_RUNWAY_MID_Y, SVO_STANDS } from '../../constants/index';
import { inEmergencyZone, metersBetween, rollSummary, sheltersFor } from '../../services/emergency';
import { slaRisks } from '../../services/slaRisk';
import { buildSnapshot, engineerEmergencies } from '../../services/engineerBridge';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const makeEngine = () => {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ airfieldMode: 'SVO', now: () => clock, rand: mulberry(42), simSpeed: 5 });
  engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  const run = (realSec: number) => { for (let t = 0; t < realSec; t += 0.5) { clock += 500; engine.advance(0.5); } };
  return { engine, run };
};
const callOn = (engine: ShiftEngine, standId: string, id: string) => {
  const stand = engine.getStands().find(s => s.id === standId)!;
  const task = buildCallTask({ id, stand, defectId: 'ATA32' } as never);
  if (!task) throw new Error('вызов не собран');
  engine.dispatch({ type: 'CREATE_CALL', task });
};
const north = SVO_STANDS.filter(s => s.y < SVO_RUNWAY_MID_Y);
const south = SVO_STANDS.filter(s => s.y >= SVO_RUNWAY_MID_Y);

beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); setSvoClosedEdges([]); });
afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); setSvoClosedEdges([]); });

describe('зона ЧС и укрытия', () => {
  it('круг в метрах, север и юг по границе комплексов', () => {
    const c = { kind: 'CIRCLE' as const, x: 50, y: 50, radiusM: 100 };
    expect(inEmergencyZone(c, { x: 50, y: 50 }, 47)).toBe(true);
    expect(inEmergencyZone(c, { x: 52, y: 50 }, 47)).toBe(true); // 80 м
    expect(inEmergencyZone(c, { x: 53, y: 50 }, 47)).toBe(false); // 120 м
    expect(inEmergencyZone({ kind: 'NORTH' }, { x: 0, y: 10 }, 47)).toBe(true);
    expect(inEmergencyZone({ kind: 'SOUTH' }, { x: 0, y: 10 }, 47)).toBe(false);
  });

  it('при пожаре укрытие внутри круга не годится', () => {
    const f = [{ id: 'A', x: 50, y: 50 }, { id: 'B', x: 90, y: 90 }] as never[];
    expect(sheltersFor({ kind: 'CIRCLE', x: 50, y: 50, radiusM: 300 }, f, 47).map((x: { id: string }) => x.id)).toEqual(['B']);
    expect(sheltersFor({ kind: 'ALL' }, f, 47)).toHaveLength(2);
  });
});

describe('ЧС на смене', () => {
  it('воздушная опасность: бригады сняты, все идут в укрытие, вызовы на паузе без риска по нормативу; отбой — всё снова в работе', () => {
    const { engine, run } = makeEngine();
    callOn(engine, north[3].id, 'E1');
    callOn(engine, south[3].id, 'E2');
    run(3);
    expect(engine.getState().tasks.filter(t => t.status === 'DISPATCHED').length).toBe(2);

    engine.dispatch({ type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: { kind: 'ALL' }, reason: 'Режим «Ковёр»' });
    let st = engine.getState();
    expect(st.emergency?.label).toBe('Воздушная опасность');
    const onShift = st.workers.filter(w => !w.offShift);
    expect(st.emergency!.roll).toHaveLength(onShift.length);
    // Вызовы на паузе, никого не назначено, в рисках по нормативу их нет
    for (const id of ['E1', 'E2']) {
      const t = st.tasks.find(x => x.id === id)!;
      expect(t.status).toBe('QUEUED');
      expect(t.emergencyHold).toBe(true);
      expect(t.crew).toHaveLength(0);
    }
    expect(st.workers.some(w => w.currentTaskId)).toBe(false);
    // Новый вызов во время ЧС тоже ждёт
    callOn(engine, north[5].id, 'E3');
    expect(engine.getState().tasks.find(t => t.id === 'E3')!.emergencyHold).toBe(true);

    // Идут в укрытия и доходят; сим-часы идут, норматив — нет
    for (let i = 0; i < 200 && engine.getState().emergency!.allShelteredSimSec == null; i++) run(5);
    st = engine.getState();
    const e = st.emergency!;
    expect(e.allShelteredSimSec).toBeDefined();
    expect(rollSummary(e).sheltered).toBe(e.roll.length);
    expect(slaRisks(st.tasks, st.workers, st.simClockSec + 3600, 5).filter(r => ['E1', 'E2', 'E3'].includes(r.taskId))).toHaveLength(0);
    // Каждый — у своего укрытия
    for (const r of e.roll) {
      const w = st.workers.find(x => x.id === r.workerId)!;
      const f = engine.getFacilities().find(x => x.id === r.shelterId)!;
      expect(metersBetween(w, f)).toBeLessThan(250);
    }
    const createdBefore = st.tasks.find(t => t.id === 'E1')!.createdAtSimSec!;

    engine.dispatch({ type: 'CLEAR_EMERGENCY' });
    st = engine.getState();
    expect(st.emergency).toBeNull();
    expect(st.emergencyLog).toHaveLength(1);
    expect(st.emergencyLog[0].clearedSimSec).toBeDefined();
    const e1 = st.tasks.find(t => t.id === 'E1')!;
    expect(e1.emergencyHold).toBeFalsy();
    // Время ЧС в норматив не входит
    expect(e1.emergencyPauseSec).toBeGreaterThan(0);
    expect(e1.createdAtSimSec).toBe(createdBefore + e1.emergencyPauseSec!);
    // Настоящее время вызова сохранено, пауза записана окном — для журнала ТО и Ганта
    expect(e1.reportedAtSimSec).toBe(createdBefore);
    expect(e1.emergencyPauses).toHaveLength(1);
    expect(e1.emergencyPauses![0].toSimSec - e1.emergencyPauses![0].fromSimSec).toBeCloseTo(e1.emergencyPauseSec!, 5);
    expect(st.tasks.filter(t => ['E1', 'E2', 'E3'].includes(t.id)).every(t => t.status === 'DISPATCHED')).toBe(true);
  }, 120_000);

  it('пожар у стоянки: на паузе только то, что в круге; остальные работают', () => {
    const { engine, run } = makeEngine();
    const fire = north[2];
    const far = south[south.length - 1];
    callOn(engine, fire.id, 'F1');
    callOn(engine, far.id, 'F2');
    run(2);
    engine.dispatch({ type: 'DECLARE_EMERGENCY', kind: 'FIRE', zone: { kind: 'CIRCLE', x: fire.x, y: fire.y, radiusM: 300 } });
    const st = engine.getState();
    expect(st.tasks.find(t => t.id === 'F1')!.emergencyHold).toBe(true);
    const f2 = st.tasks.find(t => t.id === 'F2')!;
    expect(f2.emergencyHold).toBeFalsy();
    expect(f2.status).toBe('DISPATCHED');
    // В перекличке только те, кто был в круге; укрытия — вне круга
    for (const r of st.emergency!.roll) {
      expect(metersBetween({ x: r.fromX, y: r.fromY }, fire)).toBeLessThanOrEqual(300);
      const f = engine.getFacilities().find(x => x.id === r.shelterId)!;
      expect(metersBetween(f, fire)).toBeGreaterThan(300);
    }
  });

  it('с телефоном в укрытии — только по своей отметке; отметка завершает перекличку', () => {
    const { engine, run } = makeEngine();
    const someone = engine.getState().workers.find(w => !w.offShift)!;
    engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: [someone.id] });
    engine.dispatch({ type: 'DECLARE_EMERGENCY', kind: 'STORM', zone: { kind: 'ALL' } });
    for (let i = 0; i < 200; i++) run(5);
    let e = engine.getState().emergency!;
    expect(e.roll.find(r => r.workerId === someone.id)!.state).toBe('EN_ROUTE');
    expect(e.allShelteredSimSec).toBeUndefined();
    engine.dispatch({ type: 'EMERGENCY_ACK', workerId: someone.id, sheltered: true });
    e = engine.getState().emergency!;
    const me = e.roll.find(r => r.workerId === someone.id)!;
    expect(me.state).toBe('SHELTERED');
    expect(me.ackSimSec).toBeDefined();
    expect(e.allShelteredSimSec).toBeDefined();
  }, 120_000);

  it('ЧС переживает снимок; повторно не объявляется; «Сброс» снимает', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: { kind: 'NORTH' } });
    const id = engine.getState().emergency!.id;
    engine.dispatch({ type: 'DECLARE_EMERGENCY', kind: 'FIRE', zone: { kind: 'ALL' } });
    expect(engine.getState().emergency!.id).toBe(id);
    // Север: на юге никто не уходит в укрытие
    for (const r of engine.getState().emergency!.roll) expect(r.fromY).toBeLessThan(SVO_RUNWAY_MID_Y);
    const restored = ShiftEngine.restore(engine.snapshot());
    expect(restored.getState().emergency?.id).toBe(id);
    restored.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'reset' });
    expect(restored.getState().emergency).toBeNull();
  });

  it('телефоны: в зоне — укрытие и маршрут, вне зоны — предупреждение; ЧС получает каждый на смене', () => {
    const { engine } = makeEngine();
    const pathsBefore = new Map(engine.getState().workers.map(w => [w.id, w.pathWaypoints]));
    engine.dispatch({ type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: { kind: 'NORTH' } });
    const st = engine.getState();
    const list = engineerEmergencies(st.emergency, st.workers);
    expect(list).toHaveLength(st.workers.filter(w => !w.offShift).length);
    const inZone = list.filter(e => e.affected);
    expect(inZone.length).toBe(st.emergency!.roll.length);
    for (const e of inZone) expect(e.shelterLabel).not.toBe('');
    const outside = list.find(e => !e.affected)!;
    expect(outside.zoneText).toBe('северный комплекс');
    // Мост в соседнюю вкладку: маршрут до укрытия есть только у тех, кто идёт в укрытие
    const snap = buildSnapshot(st.workers, st.tasks, st.notifications, st.simClockSec, 0, 'SVO', 8, st.emergency);
    const moving = st.emergency!.roll.find(r => r.state === 'EN_ROUTE')!;
    expect(snap.workers.find(w => w.id === moving.workerId)!.pathWaypoints!.length).toBeGreaterThan(1);
    // Вне зоны маршрут не подменяется маршрутом в укрытие: остаётся прежний (например, патрульный)
    const outsideWorker = st.workers.find(w => w.id === outside.workerId)!;
    expect(outsideWorker.pathWaypoints).toEqual(pathsBefore.get(outside.workerId));
    expect(st.emergency!.roll.some(r => r.workerId === outside.workerId)).toBe(false);
  });

  it('в укрытии до отбоя: никто не уходит на обход, сдав машину в автопарке-укрытии остаётся там, вручную не назначить', () => {
    const { engine, run } = makeEngine();
    // Все любят обход; часть в работе, у кого-то машина из автопарка
    for (const w of engine.getState().workers) engine.dispatch({ type: 'UPDATE_WORKER', workerId: w.id, updates: { isPatrolPreference: true } });
    callOn(engine, north[1].id, 'P1');
    callOn(engine, south[6].id, 'P2');
    callOn(engine, north[9].id, 'P3');
    // Неисправность со спецтехникой: инженер берёт машину в автопарке, автопарк же и его укрытие
    for (const [i, st] of [north[4], south[3]].entries()) {
      const stand = engine.getStands().find(x => x.id === st.id)!;
      engine.dispatch({ type: 'CREATE_CALL', task: buildCallTask({ id: `V${i}`, stand, faultId: 'fault_chip_detector' } as never)! });
    }
    run(4);
    expect(engine.getState().workers.some(w => w.borrowedVehicleFrom)).toBe(true);
    engine.dispatch({ type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: { kind: 'ALL' } });
    const roll = engine.getState().emergency!.roll;
    const watch = (label: string) => {
      const st = engine.getState();
      for (const r of roll) {
        const w = st.workers.find(x => x.id === r.workerId)!;
        if (r.state !== 'SHELTERED') continue;
        expect(w.status, `${label}: ${w.name}`).toBe('FREE_STATIONARY');
        expect(w.emergencyShelter).toBe(r.shelterLabel);
      }
    };
    for (let i = 0; i < 120; i++) { run(5); if (i % 20 === 19) watch(`шаг ${i}`); }
    const st = engine.getState();
    expect(st.emergency!.allShelteredSimSec).toBeDefined();
    watch('конец');
    // Каждый — у своего укрытия, а не где-то на перроне
    for (const r of roll) {
      const w = st.workers.find(x => x.id === r.workerId)!;
      const f = engine.getFacilities().find(x => x.id === r.shelterId)!;
      expect(metersBetween(w, f), w.name).toBeLessThan(250);
    }
    // Начальник смены не может отправить человека из укрытия
    const someone = roll[0].workerId;
    engine.dispatch({ type: 'MANUAL_ASSIGN', taskId: 'P1', workerId: someone } as never);
    expect(engine.getState().tasks.find(t => t.id === 'P1')!.crew).toHaveLength(0);
    engine.dispatch({ type: 'CLEAR_EMERGENCY' });
    expect(engine.getState().workers.some(w => w.emergencyShelter)).toBe(false);
  }, 120_000);
});
