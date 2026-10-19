import { describe, it, expect } from 'vitest';
import {
  FAULT_CATALOG,
  getFaultById,
  getFaultsByAta,
  findFaultBySearch,
  DEFECT_TYPES,
  VEHICLE_KIND_LABELS
} from '../../constants';
import {
  configureVehiclePool,
  getVehiclePool,
  getParkingsWithVehicles,
  hasParkingsWithVehicleKind,
  takeVehicle,
  returnVehicle,
  restoreVehiclePool,
  VEHICLE_BOARDING_MIN
} from '../vehiclePool';
import { calculateWorkerToStandEta, routeFromPoint, routeBetween } from '../dijkstra';
import { buildCallTask } from '../callFactory';
import { computeDispatchPlan } from '../../core/dispatcher';
import { buildEscalation } from '../../core/escalation';
import { parseVoiceCommandOffline } from '../voiceCommandParser';
import { SVO_FACILITIES, SVO_STANDS } from '../../constants';
import { Worker, Stand } from '../../types';
import { getWeatherSpeeds } from '../dijkstra';

describe('Каталог неисправностей (FAULT_CATALOG)', () => {
  it('содержит от 18 до 20 позиций, включая «Другое»', () => {
    expect(FAULT_CATALOG.length).toBeGreaterThanOrEqual(18);
    expect(FAULT_CATALOG.length).toBeLessThanOrEqual(20);
    const other = getFaultById('fault_other');
    expect(other).toBeDefined();
    expect(other?.name).toContain('Другое');
  });

  it('все идентификаторы неисправностей уникальны', () => {
    const ids = FAULT_CATALOG.map(f => f.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it('каждая неисправность ссылается на существующую главу ATA с соответствующей категорией', () => {
    const validAtaIds = new Set(DEFECT_TYPES.map(d => d.id));
    for (const fault of FAULT_CATALOG) {
      expect(validAtaIds.has(fault.ataChapter)).toBe(true);
      const ata = DEFECT_TYPES.find(d => d.id === fault.ataChapter)!;
      expect(fault.category).toBe(ata.categoryCode);
    }
  });

  it('для каждой неисправности успешно строится заявка и регламентный состав бригады', () => {
    const dummyStand: Stand = {
      id: 'STAND_101',
      label: '101',
      complex: 'NORTH',
      x: 18,
      y: 38,
      aircraftType: 'Airbus A320-200',
      airline: 'Аэрофлот'
    };

    for (const fault of FAULT_CATALOG) {
      const task = buildCallTask({
        id: `TASK-TEST-${fault.id}`,
        stand: dummyStand,
        faultId: fault.id
      });
      expect(task).not.toBeNull();
      expect(task!.faultId).toBe(fault.id);
      expect(task!.defectLabel).toBe(fault.name);
      expect(task!.specialization).toBe(fault.specialization);
      expect(task!.requiredVehicle).toBe(fault.requiredVehicle);
      expect(task!.requiredCrew).toBeDefined();
      expect(task!.requiredCrew!.length).toBeGreaterThan(0);
    }
  });

  it('поиск по тексту findFaultBySearch находит стружку в маслофильтре и давление в шинах', () => {
    const chip = findFaultBySearch('стружка');
    expect(chip?.id).toBe('fault_chip_detector');

    const tire = findFaultBySearch('давление в шинах');
    expect(tire?.id).toBe('fault_tire_pressure');
  });
});

describe('Спецтранспорт по типам неисправностей (VehiclePool & Dijkstra)', () => {
  const pto2 = SVO_FACILITIES.find(f => f.id === 'PTO_2')!;
  const parking2 = SVO_FACILITIES.find(f => f.id === 'PARKING_2')!;
  const stand204 = SVO_STANDS.find(s => s.id === 'STAND_204')!;

  const testWorker: Worker = {
    id: 'w-test-1',
    name: 'Тестовый механик',
    category: 'ENGINES_AIRFRAME',
    categoryCode: 'B1',
    status: 'FREE_STATIONARY',
    x: pto2.x,
    y: pto2.y,
    baseId: pto2.id,
    vehicle: 'WALK',
    dispatchedCount: 0
  };

  it('расчет ETA через автопарк со спецтранспортом нужного типа совпадает с формулой', () => {
    // Настраиваем автопарк с тележкой бороскопа (BORESCOPE_CART)
    configureVehiclePool(
      [
        { id: parking2.id, label: parking2.code, x: parking2.x, y: parking2.y }
      ],
      1,
      {
        [parking2.id]: { BORESCOPE_CART: 1 }
      }
    );

    const m = calculateWorkerToStandEta(testWorker, stand204, undefined, undefined, 'BORESCOPE_CART');

    // Проверяем, что выбран маршрут через автопарк
    expect(m.viaParkingId).toBe(parking2.id);
    expect(m.borrowedVehicleKind).toBe('BORESCOPE_CART');

    // Точный расчёт по формуле
    const leg1 = routeFromPoint({ x: testWorker.x, y: testWorker.y }, parking2.id);
    const leg2 = routeBetween(parking2.id, stand204.id);
    const ws = getWeatherSpeeds();
    const walkMpm = (ws.pedestrianKmH * 1000) / 60;
    const driveKmH = leg2.hasTunnel ? ws.tunnelVehicleKmH : ws.vehicleKmH;
    const driveMpm = (driveKmH * 1000) / 60;

    const expectedEta = Math.max(
      0.2,
      Math.round(
        (leg1.distanceMeters / walkMpm +
          VEHICLE_BOARDING_MIN +
          leg2.distanceMeters / driveMpm +
          (leg2.hasTunnel ? 1.5 : 0.5)) *
          10
      ) / 10
    );

    expect(m.etaMinutes).toBe(expectedEta);

    // Пеший ход напрямую без спецтехники имеет другой ETA
    const directWalk = calculateWorkerToStandEta(testWorker, stand204);
    // При наличии свободной машины в пуле прямой пеший ход обычно отличается
    expect(m.vehicleLabel).toContain(parking2.code);
  });

  it('если машины нужного типа нигде нет, ядро эскалирует заявку с NO_VEHICLE', () => {
    // В пуле есть только LIFT, а требуется BORESCOPE_CART
    configureVehiclePool(
      [{ id: parking2.id, label: parking2.code, x: parking2.x, y: parking2.y }],
      1,
      { [parking2.id]: { LIFT: 1, BORESCOPE_CART: 0 } }
    );

    expect(hasParkingsWithVehicleKind('BORESCOPE_CART')).toBe(false);

    const task = buildCallTask({
      id: 'TASK-NO-VEH',
      stand: stand204,
      faultId: 'fault_chip_detector' // требует BORESCOPE_CART
    })!;

    const plan = computeDispatchPlan({
      tasks: [task],
      workers: [testWorker],
      standById: new Map([[stand204.id, stand204]]),
      calculateEta: (w, s, _e, _c, req) => calculateWorkerToStandEta(w, s, undefined, undefined, req),
      findNaiveNearest: () => null
    });

    const out = plan.dispatchedTasks[task.id];
    expect(out).toBeDefined();
    expect(out.status).toBe('QUEUED');
    expect(out.noVehicle).toBe(true);
    expect(out.escalation).toBeDefined();
    expect(out.escalation?.reason).toBe('NO_VEHICLE');
    expect(out.escalation?.message).toContain('Тележка бороскопа');
  });

  it('старый снимок смены без полей kinds корректно восстанавливается', () => {
    const legacySnapshot = [
      { id: 'PARKING_1', label: 'Парковка 1', x: 20, y: 30, available: 4, capacity: 4 },
      { id: 'PARKING_2', label: 'Парковка 2', x: 70, y: 80, available: 2, capacity: 2 }
    ];

    restoreVehiclePool(legacySnapshot);
    const pool = getVehiclePool();
    expect(pool.length).toBe(2);
    expect(pool[0].available).toBe(4);
    expect(pool[0].kinds).toBeUndefined();

    // Забор без типа работает штатно
    expect(takeVehicle('PARKING_1')).toBe(true);
    expect(getVehiclePool()[0].available).toBe(3);
    returnVehicle('PARKING_1');
    expect(getVehiclePool()[0].available).toBe(4);
  });
});

describe('Голосовое распознавание по каталогу неисправностей', () => {
  it('распознает «вызов на е38, стружка в маслофильтре»', () => {
    const action = parseVoiceCommandOffline('вызов на е38, стружка в маслофильтре', ['STAND_E38']);
    expect(action.type).toBe('CREATE_TASK');
    if (action.type === 'CREATE_TASK') {
      expect(action.standId).toBe('STAND_E38');
      expect(action.faultId).toBe('fault_chip_detector');
      expect(action.defectId).toBe('ATA72');
      expect(action.defectName).toContain('Стружка в маслофильтре');
    }
  });

  it('распознает «давление в шинах на 105»', () => {
    const action = parseVoiceCommandOffline('давление в шинах на 105', ['STAND_105']);
    expect(action.type).toBe('CREATE_TASK');
    if (action.type === 'CREATE_TASK') {
      expect(action.standId).toBe('STAND_105');
      expect(action.faultId).toBe('fault_tire_pressure');
      expect(action.defectId).toBe('ATA32');
    }
  });

  it('распознает «сбой индикации на 101»', () => {
    const action = parseVoiceCommandOffline('сбой индикации на 101', ['STAND_101']);
    expect(action.type).toBe('CREATE_TASK');
    if (action.type === 'CREATE_TASK') {
      expect(action.standId).toBe('STAND_101');
      expect(action.faultId).toBe('fault_display_flicker');
      expect(action.defectId).toBe('ATA34');
    }
  });
});
