import { describe, it, expect, beforeEach } from 'vitest';
import { buildTechLog, techLogSummary, techLogToCsv, registrationFor, logClock } from '../techLog';
import { buildCallTask } from '../callFactory';
import type { CrewNotification, OtoTask, TaskCrewMember } from '../../types';
import { saveStoredOperatorProfile, type OperatorProfile } from '../operatorProfile';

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

  it('бортовой номер стабилен для стоянки, часы — ЧЧ:ММ:СС.мс', () => {
    expect(registrationFor('STAND_101', 'Airbus A320-200')).toBe(registrationFor('STAND_101', 'Airbus A320-200'));
    expect(registrationFor('STAND_101', 'Airbus A320-200')).toMatch(/^RA-73\d{3}$/);
    expect(logClock(3725)).toBe('01:02:05.000');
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

describe('Валидация CRS по ФАП-147 и динамические подписанты', () => {
  let store: Record<string, string> = {};

  beforeEach(() => {
    store = {};
    const mockStorage = {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, val: string) => { store[key] = String(val); },
      removeItem: (key: string) => { delete store[key]; },
      clear: () => { store = {}; }
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      writable: true,
      configurable: true
    });
  });

  it('по ФАП-147 специалист категории A не имеет права единолично подписывать CRS на работы B1/B2 без флага подтверждения', () => {
    const task: OtoTask = {
      ...closedFanTask(),
      // Задача категории B1 (забоина лопатки вентилятора двигателя)
      categoryCode: 'B1',
      crew: [
        member('a-sole', 'Слесарь Сидоров С.С.', 'A')
      ]
    };

    const [e] = buildTechLog([task]);
    expect(e.crs).not.toBeNull();
    // Подписывающее лицо — единственный специалист в бригаде (кат. A)
    expect(e.crs?.category).toBe('A');
    expect(e.crs?.name).toBe('Слесарь Сидоров С.С.');
    // Выставлен флаг требования подтверждения B1/B2
    expect(e.crs?.requiresB1B2Confirmation).toBe(true);
    expect(e.crs?.requiresConfirmation).toBe(true);
    expect(e.requiresB1B2Confirmation).toBe(true);
    expect(e.crs?.text).toContain('Требуется подтверждение B1/B2');
    expect(e.events.some(ev => ev.text.includes('ТРЕБУЕТСЯ ПОДТВЕРЖДЕНИЕ B1/B2 (ФАП-147)'))).toBe(true);
  });

  it('при наличии специалиста B1/B2 в бригаде для задачи B1/B2 подписывающим выбирается он и подтверждение не требуется', () => {
    const task: OtoTask = {
      ...closedFanTask(),
      categoryCode: 'B1',
      crew: [
        member('a-1', 'Техник А. А.', 'A'),
        member('b1-lead', 'Инженер Механиков М.М.', 'B1')
      ]
    };

    const [e] = buildTechLog([task]);
    expect(e.crs).not.toBeNull();
    expect(e.crs?.category).toBe('B1');
    expect(e.crs?.name).toBe('Инженер Механиков М.М.');
    expect(e.crs?.requiresB1B2Confirmation).toBe(false);
    expect(e.requiresB1B2Confirmation).toBe(false);
    expect(e.crs?.text).not.toContain('Требуется подтверждение');
  });

  it('для простой задачи категории A специалист категории A подписывает CRS единолично без требования подтверждения', () => {
    const task: OtoTask = {
      ...closedFanTask(),
      categoryCode: 'A',
      defectLabel: 'Проверка давления в шинах',
      crew: [
        member('a-1', 'Техник А. А.', 'A')
      ]
    };

    const [e] = buildTechLog([task]);
    expect(e.crs).not.toBeNull();
    expect(e.crs?.category).toBe('A');
    expect(e.crs?.requiresB1B2Confirmation).toBe(false);
  });

  it('устранение хардкода: при сохранении профиля оператора данные в CRS подставляются из него', () => {
    const leadProfile: OperatorProfile = {
      fullName: 'Фастовец Дмитрий Николаевич',
      shortName: 'Фастовец Д.Н.',
      tabNo: '0001',
      role: 'SHIFT_LEAD'
    };
    const dispProfile: OperatorProfile = {
      fullName: 'Козлова Мария Игоревна',
      shortName: 'Козлова М.И.',
      tabNo: '0118',
      role: 'DISPATCHER'
    };
    saveStoredOperatorProfile(leadProfile);
    saveStoredOperatorProfile(dispProfile);

    const [e] = buildTechLog([closedFanTask()]);
    expect(e.crs?.shiftLead.name).toBe('Фастовец Д.Н.');
    expect(e.crs?.shiftLead.tabNo).toBe('0001');
    expect(e.crs?.dispatcher.name).toBe('Козлова М.И.');
    expect(e.crs?.dispatcher.tabNo).toBe('0118');
    expect(e.crs?.shiftLead.name).not.toBe('Громов В.С.');
    expect(e.crs?.dispatcher.name).not.toBe('Соколов Д.А.');
  });

  it('устранение хардкода: если профиль не задан, подписи формируются из реальных данных инженеров бригады', () => {
    const task: OtoTask = {
      ...closedFanTask(),
      crew: [
        member('w-real-1', 'Ильин И.И.', 'B1'),
        member('w-real-2', 'Васильев В.В.', 'B2')
      ]
    };

    const [e] = buildTechLog([task]);
    // Без фиктивных чужих фамилий: данные берутся из реальной бригады
    expect(e.crs?.shiftLead.name).toBe('Ильин И.И.');
    expect(e.crs?.shiftLead.tabNo).toBe('w-real-1');
    expect(e.crs?.dispatcher.name).toBe('Васильев В.В.');
    expect(e.crs?.dispatcher.tabNo).toBe('w-real-2');
    expect(e.crs?.shiftLead.name).not.toBe('Громов В.С.');
    expect(e.crs?.dispatcher.name).not.toBe('Соколов Д.А.');
  });

  it('маршрут через 2 точки и подсказки 6.2.1 попадают в хронологию событий Журнала ТО', () => {
    const task: OtoTask = {
      ...closedFanTask(),
      crew: [
        {
          ...member('w-1', 'Иванов И.И.', 'B1'),
          viaParkingId: 'PARK_APRON'
        }
      ],
      partPlan: {
        mode: 'VIA_STORE',
        partName: 'колесо в сборе с тормозом',
        storeId: 'AK_4',
        storeLabel: 'АК-СЗ',
        carrierWorkerId: 'w-1',
        carrierName: 'Иванов И.И.',
        partEtaMin: 14,
        crewEtaMin: 14,
        readyEtaMin: 14,
        alternativeEtaMin: null,
        delivered: false,
        plannedAtSimSec: 100,
        explanation: 'маршрут через 2 точки'
      }
    };

    const alerts = [
      {
        id: 'alt-1',
        type: 'DISCREPANCY_FLIGHT_STAND' as const,
        category: 'DISCREPANCY' as const,
        severity: 'CRITICAL' as const,
        badge: 'РАССОГЛАСОВАНИЕ ДАННЫХ',
        title: 'Несовпадение рейса на стоянке',
        message: 'SU-1492 vs SU-1984',
        recommendedAction: 'Уточнить рейс',
        spokenPrompt: 'Внимание',
        taskId: task.id,
        detectedAtSimSec: 120
      }
    ];

    const [e] = buildTechLog([task], [], undefined, { dispatcherAlerts: alerts });
    const hasViaRoute = e.events.some(ev => ev.text.includes('Маршрут через 2 точки') && ev.text.includes('PARK_APRON'));
    const hasAlert = e.events.some(ev => ev.text.includes('РАССОГЛАСОВАНИЕ ДАННЫХ') && ev.text.includes('SU-1492'));

    expect(hasViaRoute).toBe(true);
    expect(hasAlert).toBe(true);
  });
});

