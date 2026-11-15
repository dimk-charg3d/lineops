import { describe, it, expect } from 'vitest';
import { buildTechLog, techLogSummary, techLogToCsv, registrationFor, logClock } from '../techLog';
import { buildCallTask } from '../callFactory';
import type { CrewNotification, OtoTask, TaskCrewMember } from '../../types';

const stand = { id: 'STAND_101', label: '101', aircraftType: 'Superjet 100' };

const member = (workerId: string, workerName: string, categoryCode: 'B1' | 'B2' | 'A', extra: Partial<TaskCrewMember> = {}): TaskCrewMember => ({
  workerId, workerName, categoryCode, startLocationText: 'ПТО-1', distanceMeters: 500, vehicle: 'WALK',
  vehicleLabel: 'Пешком', etaMinutes: 6, waypoints: [], ...extra
});

function closedFanTask(): OtoTask {
  const t = buildCallTask({ id: 'T-1', stand, faultId: 'fault_fan_blade_nick', aog: true })!;
  return {
    ...t,
    createdAtSimSec: 600,
    startedAtSimSec: 620,
    arrivedAtSimSec: 600 + 9 * 60,
    workStartedAtSimSec: 600 + 9 * 60,
    completedAtSimSec: 600 + 30 * 60,
    status: 'COMPLETED',
    crew: [
      member('a-1', 'Техник А. А.', 'A'),
      member('b1-1', 'Инженер Б. Б.', 'B1', { borrowedVehicleKind: 'BORESCOPE_CART' }),
      member('b1-2', 'Инженер В. В.', 'B1')
    ]
  };
}

describe('Журнал ТО', () => {
  it('закрытая запись: CRS подписывает специалист категории дефекта, работы из каталога', () => {
    const [e] = buildTechLog([closedFanTask()]);
    expect(e.status).toBe('CLOSED');
    expect(e.ata).toBe('72');
    expect(e.ataName).toBe('Двигатель');
    expect(e.priority).toBe('AOG');
    expect(e.melNote).toContain('Отложить нельзя');
    expect(e.crs?.category).toBe('B1');
    expect(e.crs?.name).toBe('Инженер Б. Б.');
    expect(e.crs?.text).toContain('ВС к эксплуатации допущено');
    expect(e.action).toContain('бороскопия');
    expect(e.equipment).toEqual(['Тележка бороскопа']);
    expect(e.arrivalMin).toBe(9);
    expect(e.withinSla).toBe(true);
    expect(e.registration).toMatch(/^RA-89\d{3}$/);
  });

  it('открытая запись без бригады: нет CRS и выполненных работ', () => {
    const t = { ...buildCallTask({ id: 'T-2', stand, faultId: 'fault_adiru_drift' })!, createdAtSimSec: 100 };
    const [e] = buildTechLog([t]);
    expect(e.status).toBe('OPEN');
    expect(e.crs).toBeNull();
    expect(e.action).toBeNull();
    expect(e.withinSla).toBeNull();
    expect(e.melNote).toContain('MEL, кат. C');
  });

  it('номера записей идут по времени открытия, хронология отсортирована, отказ попадает в журнал', () => {
    const late = { ...buildCallTask({ id: 'T-late', stand, faultId: 'fault_tire_pressure' })!, createdAtSimSec: 2000 };
    const fan = closedFanTask();
    const notes: CrewNotification[] = [{
      id: 'n1', taskId: 'T-1', workerId: 'x-9', workerName: 'Отказавшийся Г. Г.', categoryCode: 'B1', standLabel: '101',
      aircraftType: 'Superjet 100', defectLabel: '', priority: 'AOG', etaMinutes: 5, distanceMeters: 300, vehicleLabel: '',
      startLocationText: '', waypoints: [], status: 'DECLINED', sentAtSimSec: 605, respondedAtSimSec: 615, autoAckAtSimSec: 640,
      closeReason: 'отказ от вызова'
    }];
    const log = buildTechLog([late, fan], notes);
    expect(log.map(e => e.taskId)).toEqual(['T-1', 'T-late']);
    expect(log.map(e => e.recordNo)).toEqual(['0001', '0002']);
    const ev = log[0].events;
    expect(ev.map(x => x.atSimSec)).toEqual([...ev.map(x => x.atSimSec)].sort((a, b) => a - b));
    expect(ev.some(x => x.text.includes('Отказавшийся Г. Г. снят с вызова: отказ от вызова'))).toBe(true);
  });

  it('прибытие позже 15 минут отмечается как нарушение регламента', () => {
    const t = { ...closedFanTask(), arrivedAtSimSec: 600 + 18 * 60 };
    const [e] = buildTechLog([t]);
    expect(e.withinSla).toBe(false);
    expect(e.events.some(x => x.text.includes('регламент 15 мин нарушен'))).toBe(true);
    expect(techLogSummary([e])).toMatchObject({ total: 1, closed: 1, withinSla: 0, arrived: 1, aog: 1 });
  });

  it('CSV: заголовок, одна строка на запись, поля с «;» в кавычках', () => {
    const csv = techLogToCsv(buildTechLog([closedFanTask()]));
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[0].startsWith('№;Борт;Тип ВС')).toBe(true);
    expect(lines[1]).toContain('Забоина лопатки вентилятора');
    expect(lines[1]).toContain('CRS-SVO-101-0001');
  });

  it('формирует тройственный сертификат CRS с бригадой, начальником смены и диспетчером', () => {
    const customContext = {
      shiftLeadName: 'Петров И.С.',
      shiftLeadTabNo: '0777',
      dispatcherName: 'Кузнецов В.А.',
      dispatcherTabNo: '0888'
    };
    const [e] = buildTechLog([closedFanTask()], [], undefined, customContext);
    expect(e.crs).not.toBeNull();
    expect(e.crs?.code).toMatch(/^CRS-SVO-101-0001-[A-F0-9]{6}$/);
    expect(e.crs?.hash).toMatch(/^[A-F0-9]{8}$/);
    expect(e.crs?.certifier.name).toBe('Инженер Б. Б.');
    expect(e.crs?.certifier.category).toBe('B1');
    expect(e.crs?.shiftLead.name).toBe('Петров И.С.');
    expect(e.crs?.shiftLead.tabNo).toBe('0777');
    expect(e.crs?.dispatcher.name).toBe('Кузнецов В.А.');
    expect(e.crs?.dispatcher.tabNo).toBe('0888');
    expect(e.crs?.crew).toHaveLength(3);
    expect(e.events.some(ev => ev.text.includes(e.crs!.code))).toBe(true);
  });

  it('логирует полный спектр событий: ручное назначение, согласование, смену приоритета и каскад', () => {
    const task: OtoTask = {
      ...closedFanTask(),
      overrideReason: 'Срочное требование начальника смены',
      approval: { by: 'chief', atSimSec: 625, edited: true, crewSize: 3 },
      priorityLog: [{ atSimSec: 630, from: 'URGENT', to: 'AOG', by: 'DISPATCHER' }],
      cascadeApprovedWorkerId: 'b1-1'
    };
    const [e] = buildTechLog([task]);
    const texts = e.events.map(x => x.text);
    expect(texts.some(t => t.includes('Ручное назначение диспетчера: Срочное требование'))).toBe(true);
    expect(texts.some(t => t.includes('Состав бригады утверждён (Начальник смены): с ручной корректировкой'))).toBe(true);
    expect(texts.some(t => t.includes('Изменение приоритета: URGENT → AOG (Диспетчер)'))).toBe(true);
    expect(texts.some(t => t.includes('Каскадное переназначение: привлечён инженер с другого борта'))).toBe(true);
  });

  it('бортовой номер стабилен для стоянки, часы — ЧЧ:ММ', () => {
    expect(registrationFor('STAND_101', 'Airbus A320-200')).toBe(registrationFor('STAND_101', 'Airbus A320-200'));
    expect(registrationFor('STAND_101', 'Airbus A320-200')).toMatch(/^RA-73\d{3}$/);
    expect(logClock(3725)).toBe('01:02');
    expect(logClock(undefined)).toBe('—');
  });
});

describe('Журнал ТО: снятые вызовы', () => {
  it('незавершённый вызов вне текущей смены — «Снята», без CRS и не считается открытым', () => {
    const t = { ...buildCallTask({ id: 'T-old', stand, faultId: 'fault_tire_cut' })!, createdAtSimSec: 10 };
    const done = closedFanTask();
    const log = buildTechLog([t, done], [], new Set(['T-new']));
    expect(log.find(e => e.taskId === 'T-old')!.status).toBe('CANCELLED');
    expect(log.find(e => e.taskId === 'T-1')!.status).toBe('CLOSED');
    expect(techLogSummary(log).open).toBe(0);
  });
});

describe('журнал ТО: отменённый вызов', () => {
  it('остаётся в журнале со статусом «Снята», причиной и одной записью об отмене', () => {
    const t = { ...closedFanTask(), status: 'WORKING' as const, completedAtSimSec: undefined, cancelledAtSimSec: 900, cancelReason: 'борт переставили' };
    const n = { id: 'N1', taskId: t.id, workerId: 'w1', workerName: 'Иванов', categoryCode: 'B1', status: 'CANCELLED', sentAtSimSec: 610, respondedAtSimSec: 900, closeReason: 'борт переставили', etaMinutes: 6 } as unknown as CrewNotification;
    // вызов нет среди активных (отменён) — раньше такой считался «снятым при смене сценария»
    const [e] = buildTechLog([t], [n], new Set());
    expect(e.status).toBe('CANCELLED');
    expect(e.cancelled).toEqual({ atSimSec: 900, reason: 'борт переставили' });
    expect(e.crs).toBeNull();
    expect(e.events.filter(x => x.text.startsWith('Вызов отменён диспетчерской')).map(x => x.text)).toEqual(['Вызов отменён диспетчерской: борт переставили']);
    // уведомление не дублируется отдельной строкой «снят с вызова»
    expect(e.events.some(x => x.text.includes('снят с вызова'))).toBe(false);
    expect(techLogToCsv([e])).toContain('борт переставили');
  });
});
