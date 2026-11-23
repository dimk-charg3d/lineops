import { describe, it, expect, beforeEach } from 'vitest';
import {
  DEFAULT_REGULATION, getRegulation, resetRegulation, setRegulation, simulatedWorkSec, REGULATION_LIMITS, REGULATION_PARAMS,
  normalizeRegulation, describeRegulationChanges, regulationDiff, withRegulation
} from '../regulation';
import { getTuning, withTuning } from '../../core/dispatchTuning';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { VEHICLE_BOARDING_MIN } from '../vehiclePool';
import { PART_PICKUP_MIN, partPickupMin } from '../partsLogistics';
import { autoAckDelaySec } from '../crewNotifications';
import { taskLaborCost } from '../../core/dayPart';
import { buildCallTask } from '../callFactory';
import { replyTimeoutSec } from '../../core/replyTimeouts';
import { SVO_STANDS, getFaultById } from '../../constants';

describe('Регламент смены', () => {
  beforeEach(() => { resetRegulation(); });

  it('по умолчанию: 15 минут и ремонт в 4 раза быстрее справочника', () => {
    expect(getRegulation()).toEqual(DEFAULT_REGULATION);
    expect(simulatedWorkSec(1800)).toBe(450);
  });

  it('значения ограничиваются допустимыми пределами', () => {
    setRegulation({ slaMinutes: 1, repairSpeedup: 500 });
    expect(getRegulation().slaMinutes).toBe(REGULATION_LIMITS.slaMinutes.min);
    expect(getRegulation().repairSpeedup).toBe(REGULATION_LIMITS.repairSpeedup.max);
    setRegulation({ slaMinutes: Number.NaN });
    expect(getRegulation().slaMinutes).toBe(DEFAULT_REGULATION.slaMinutes);
  });

  it('новый вызов получает норматив и длительность ремонта из настроек', () => {
    const fault = getFaultById('fault_chip_detector')!;
    setRegulation({ slaMinutes: 20, repairSpeedup: 2 });
    const t = buildCallTask({ id: 'T1', stand: SVO_STANDS[0], faultId: fault.id })!;
    expect(t.slaLimitMinutes).toBe(20);
    expect(t.targetWorkSec).toBe(fault.workSec / 2);
  });

  it('приоритет по умолчанию — AOG, неизвестное значение сводится к нему', () => {
    expect(getRegulation().priorityMode).toBe('AOG_FIRST');
    setRegulation({ priorityMode: 'SLA_FIRST' });
    expect(getRegulation().priorityMode).toBe('SLA_FIRST');
    setRegulation({ priorityMode: 'что-то' as never });
    expect(getRegulation().priorityMode).toBe('AOG_FIRST');
  });

  it('время ожидания ответа берётся из настроек и ограничено пределами', () => {
    expect(replyTimeoutSec('AOG')).toBe(60);
    expect(replyTimeoutSec('URGENT')).toBe(180);
    setRegulation({ replySec: 120, aogReplySec: 15 });
    expect(replyTimeoutSec('AOG')).toBe(15);
    expect(replyTimeoutSec('ROUTINE')).toBe(120);
    setRegulation({ replySec: 99999, aogReplySec: 1 });
    expect(getRegulation().replySec).toBe(REGULATION_LIMITS.replySec.max);
    expect(getRegulation().aogReplySec).toBe(REGULATION_LIMITS.aogReplySec.min);
  });
});

describe('Параметры смены: реестр и ядро', () => {
  beforeEach(() => { resetRegulation(); });

  it('у каждого параметра реестра есть значение по умолчанию в пределах, неизвестное отбрасывается', () => {
    for (const p of REGULATION_PARAMS) {
      expect(DEFAULT_REGULATION[p.key], p.key).not.toBeUndefined();
      if (p.kind === 'number') {
        expect(DEFAULT_REGULATION[p.key] as number).toBeGreaterThanOrEqual(p.min);
        expect(DEFAULT_REGULATION[p.key] as number).toBeLessThanOrEqual(p.max);
      }
    }
    const r = normalizeRegulation({ reassignGainMin: 2.74, reassign: 'да' as never, hack: 1 } as never);
    expect(r.reassignGainMin).toBe(2.5);
    expect(r.reassign).toBe(true);
    expect((r as unknown as Record<string, unknown>).hack).toBeUndefined();
  });

  it('правила назначения из регламента попадают в ядро назначения; замер withTuning — поверх', () => {
    setRegulation({ reassign: false, repositionGainMin: 9 });
    expect(getTuning()).toMatchObject({ reassign: false, repositionGainMin: 9 });
    withTuning({ reassign: true }, () => {
      // Ядро смены включает свой регламент — замер при этом не теряется
      new ShiftEngine({ now: () => 0, rand: () => 0.5 }).getState();
      expect(getTuning().reassign).toBe(true);
    });
    expect(getTuning().reassign).toBe(false);
  });

  it('изменения описываются по-русски', () => {
    const next = normalizeRegulation({ ...DEFAULT_REGULATION, slaMinutes: 20, priorityMode: 'SLA_FIRST', cascade: false });
    expect(describeRegulationChanges(DEFAULT_REGULATION, next)).toEqual([
      'Норматив прибытия бригады: 15 → 20 мин',
      'Что важнее при нехватке людей: Сначала AOG → Сначала норматив',
      'Критичный вызов снимает с плановой работы: вкл. → выкл.'
    ]);
    expect(regulationDiff(DEFAULT_REGULATION, next)).toEqual({ slaMinutes: 20, priorityMode: 'SLA_FIRST', cascade: false });
  });

  it('регламент у ядра смены: две смены — два регламента, снимок его хранит, очередь пересматривается', () => {
    const a = new ShiftEngine({ now: () => 0, rand: () => 0.5 });
    const b = new ShiftEngine({ now: () => 0, rand: () => 0.5 });
    const toasts: string[] = [];
    a.on(e => { if (e.type === 'toast') toasts.push(e.message); });
    a.dispatch({ type: 'SET_REGULATION', regulation: { slaMinutes: 25, declineCooldownMin: 0 } });
    expect(toasts.at(-1)).toMatch(/Норматив прибытия бригады: 15 → 25 мин/);
    expect(a.getState().regulation.slaMinutes).toBe(25);
    expect(b.getState().regulation.slaMinutes).toBe(15);
    // Обращение к ядру делает его регламент действующим: новый вызов получает его норматив
    expect(getRegulation().slaMinutes).toBe(15);
    a.getState();
    expect(getRegulation().slaMinutes).toBe(25);
    const restored = ShiftEngine.restore(a.snapshot());
    b.getState();
    expect(restored.getState().regulation).toMatchObject({ slaMinutes: 25, declineCooldownMin: 0 });
    // Повтор того же — без уведомления
    const n = toasts.length;
    a.dispatch({ type: 'SET_REGULATION', regulation: { slaMinutes: 25 } });
    expect(toasts).toHaveLength(n);
  });

  it('по умолчанию пересадка и получение детали — прежние справочные значения; действующие — из регламента', () => {
    expect(DEFAULT_REGULATION.vehicleBoardingMin).toBe(VEHICLE_BOARDING_MIN);
    expect(DEFAULT_REGULATION.partPickupMin).toBe(PART_PICKUP_MIN);
    setRegulation({ vehicleBoardingMin: 3, partPickupMin: 4 });
    expect(partPickupMin()).toBe(4);
  });

  it('контрольные тесты идут по регламенту задания, после — снова выбранный', () => {
    setRegulation({ slaMinutes: 30, cascade: false });
    const seen = withRegulation(DEFAULT_REGULATION, () => [getRegulation().slaMinutes, getTuning().cascade]);
    expect(seen).toEqual([15, true]);
    expect(getRegulation().slaMinutes).toBe(30);
    expect(getTuning().cascade).toBe(false);
  });
});

describe('Параметры смены: скорости, ответы, экономика', () => {
  beforeEach(() => { resetRegulation(); });

  it('значения по умолчанию проходят проверку без изменений (шаги и пределы согласованы)', () => {
    expect(normalizeRegulation(DEFAULT_REGULATION)).toEqual(DEFAULT_REGULATION);
  });

  it('«ответ не позже» не меньше «не раньше»; задержка симулированного ответа в этих пределах', () => {
    expect(normalizeRegulation({ autoAckMinSec: 30, autoAckMaxSec: 10 }).autoAckMaxSec).toBe(30);
    setRegulation({ autoAckMinSec: 20, autoAckMaxSec: 25 });
    for (const id of ['T1', 'T2', 'T3', 'T4']) {
      const d = autoAckDelaySec(id, 'w-b1-01');
      expect(d).toBeGreaterThanOrEqual(20);
      expect(d).toBeLessThanOrEqual(25);
    }
  });

  it('скорость пешком и на машине из регламента — для ясного дня; ночь и погода меняют её в той же пропорции', () => {
    const e = new ShiftEngine({ now: () => 0, rand: () => 0.5 });
    expect(e.getState().weatherSpeeds.pedestrianKmH).toBe(5.0);
    e.dispatch({ type: 'SET_REGULATION', regulation: { walkKmH: 5.4, vehicleKmH: 30 } });
    expect(e.getState().weatherSpeeds).toMatchObject({ pedestrianKmH: 5.4, vehicleKmH: 30, tunnelVehicleKmH: 60 });
    e.dispatch({ type: 'SET_WEATHER', mode: 'ICE' });
    expect(e.getState().weatherSpeeds.pedestrianKmH).toBe(3.6);
  });

  it('стоимость труда по ставкам и ночной надбавке регламента', () => {
    const task = { crew: [{ categoryCode: 'B1' }], paidSec: 3600, nightPaidSec: 3600, dayPart: 'NIGHT' } as Parameters<typeof taskLaborCost>[0];
    expect(taskLaborCost(task)).toMatchObject({ dayRub: 1100, rub: 1320 });
    setRegulation({ rateB1Rub: 2000, nightSurchargePct: 50 });
    expect(taskLaborCost(task)).toMatchObject({ dayRub: 2000, rub: 3000 });
  });
});

describe('Алгоритм назначения', () => {
  beforeEach(() => { resetRegulation(); });

  it('по умолчанию — LineOps; неизвестное значение сводится к нему', () => {
    expect(getRegulation().algorithm).toBe('GLOBAL');
    setRegulation({ algorithm: 'FIFO' });
    expect(getRegulation().algorithm).toBe('FIFO');
    setRegulation({ algorithm: 'что-то' as never });
    expect(getRegulation().algorithm).toBe('GLOBAL');
  });

  it('каждый алгоритм раздаёт без повторов; оптимальный не хуже жадного по сумме', async () => {
    const { solveAssignment } = await import('../../core/assignment');
    // Жадный отдаёт первому вызову ближайшего (1) и оставляет второму 10; оптимум — 2 + 2
    const cost = [[1, 2], [2, 10]];
    const sum = (a: number[]) => a.reduce((t, c, r) => t + cost[r][c], 0);
    const greedy = solveAssignment(cost, 'GREEDY');
    const best = solveAssignment(cost, 'GLOBAL');
    expect(new Set(greedy).size).toBe(2);
    expect(sum(best)).toBeLessThan(sum(greedy));
    // FIFO: порядок раздачи задаётся вызывающим
    expect(solveAssignment(cost, 'FIFO', [1, 0])).toEqual([1, 0]);
  });

  it('живая смена работает под любым алгоритмом: вызов назначен допущенному свободному', () => {
    for (const algorithm of ['GLOBAL', 'GREEDY', 'DIRECT', 'ZONE', 'FIFO'] as const) {
      const e = new ShiftEngine({ now: () => 0, rand: () => 0.5 });
      e.dispatch({ type: 'SET_REGULATION', regulation: { algorithm, dispatchMode: 'AUTO' } });
      const stand = e.getStands()[3];
      const t = buildCallTask({ id: `T-${algorithm}`, stand, faultId: getFaultById('fault_chip_detector')!.id })!;
      e.dispatch({ type: 'CREATE_CALL', task: t });
      const task = e.getState().tasks.find(x => x.id === t.id)!;
      expect(task.status, algorithm).toBe('DISPATCHED');
      expect(task.crew.length, algorithm).toBeGreaterThan(0);
    }
  });
});
