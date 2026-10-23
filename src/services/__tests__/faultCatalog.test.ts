import { describe, it, expect } from 'vitest';
import {
  FAULT_CATALOG,
  FAULT_SYSTEMS,
  ATA_CHAPTER_NAMES,
  getFaultById,
  getFaultsByAta,
  getFaultsBySystem,
  matchFaultByVoice,
  findFaultBySearch,
  filterFaults,
  DEFECT_TYPES,
  VEHICLE_KIND_LABELS,
  VehicleKind
} from '../../constants';
import {
  configureVehiclePool,
  getVehiclePool,
  getParkingsWithVehicles,
  hasParkingsWithVehicleKind,
  takeVehicle,
  returnVehicle,
  restoreVehiclePool,
  gseSummary,
  DEFAULT_PARKING_GSE,
  VEHICLE_BOARDING_MIN
} from '../vehiclePool';
import { calculateWorkerToStandEta, routeFromPoint, routeBetween } from '../dijkstra';
import { buildCallTask } from '../callFactory';
import { computeDispatchPlan } from '../../core/dispatcher';
import { buildEscalation } from '../../core/escalation';
import { parseVoiceCommandOffline } from '../voiceCommandParser';
import { SVO_FACILITIES, SVO_STANDS, SVO_STAND_GROUPS } from '../../constants';
import { Worker, Stand } from '../../types';
import { getWeatherSpeeds } from '../dijkstra';

describe('Каталог неисправностей (FAULT_CATALOG)', () => {
  it('содержит не меньше 140 позиций по 20+ главам ATA, включая «Другое»', () => {
    expect(FAULT_CATALOG.length).toBeGreaterThanOrEqual(140);
    expect(new Set(FAULT_CATALOG.map(f => f.ata)).size).toBeGreaterThanOrEqual(20);
    const other = getFaultById('fault_other');
    expect(other).toBeDefined();
    expect(other?.name).toContain('Другое');
  });

  it('все идентификаторы неисправностей уникальны', () => {
    const ids = FAULT_CATALOG.map(f => f.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it('каждая неисправность: известная глава ATA, одна система, группа назначения из DEFECT_TYPES', () => {
    const groups = new Set(DEFECT_TYPES.map(d => d.id));
    for (const fault of FAULT_CATALOG) {
      expect(ATA_CHAPTER_NAMES[fault.ata], fault.id).toBeDefined();
      expect(FAULT_SYSTEMS.filter(s => s.chapters.includes(fault.ata)), fault.id).toHaveLength(1);
      expect(groups.has(fault.defectId), fault.id).toBe(true);
    }
    expect(FAULT_SYSTEMS.reduce((n, s) => n + getFaultsBySystem(s.id).length, 0)).toBe(FAULT_CATALOG.length);
    expect(getFaultsByAta('32').length).toBeGreaterThanOrEqual(5);
  });

  it('категория, подписывающая CRS, входит в состав бригады', () => {
    for (const fault of FAULT_CATALOG) {
      expect(fault.requiredCrew.some(r => r.categoryCode === fault.category), fault.id).toBe(true);
    }
  });

  it('AOG — только дефекты без MEL: отложенный дефект не держит борт на земле', () => {
    for (const fault of FAULT_CATALOG.filter(f => f.priority === 'AOG')) {
      expect(fault.mel, fault.id).toBeUndefined();
    }
    expect(FAULT_CATALOG.some(f => f.priority === 'AOG')).toBe(true);
    expect(FAULT_CATALOG.some(f => f.priority === 'ROUTINE')).toBe(true);
    expect(FAULT_CATALOG.some(f => f.mel)).toBe(true);
  });

  it('каждый вид спецтехники нужен хотя бы одной неисправности и есть в автопарках SVO', () => {
    const kinds = Object.keys(VEHICLE_KIND_LABELS) as VehicleKind[];
    const stocked = new Set(DEFAULT_PARKING_GSE.flatMap(p => Object.keys(p)));
    for (const k of kinds) {
      expect(FAULT_CATALOG.some(f => f.requiredVehicle === k), k).toBe(true);
      expect(stocked.has(k), k).toBe(true);
    }
  });

  it('приоритет и бригада берутся из неисправности, а не из группы (долив масла — не AOG и не 2×B1)', () => {
    const stand = { id: 'STAND_101', label: '101', aircraftType: 'Airbus A320-200' };
    const oil = buildCallTask({ id: 'T-OIL', stand, faultId: 'fault_engine_oil_low' })!;
    expect(oil.priority).toBe('URGENT');
    expect(oil.categoryCode).toBe('A');
    expect(oil.requiredCrew).toEqual([{ categoryCode: 'A', count: 1 }]);
    expect(oil.categoryLabel).toBe('ATA 79');

    const other = buildCallTask({ id: 'T-OTHER', stand, faultId: 'fault_other' })!;
    expect(other.priority).toBe('URGENT');
    expect(other.requiredCrew).toEqual([{ categoryCode: 'B1', count: 1 }]);

    const fan = buildCallTask({ id: 'T-FAN', stand, faultId: 'fault_fan_blade_nick' })!;
    expect(fan.priority).toBe('URGENT');
    expect(buildCallTask({ id: 'T-FAN2', stand, faultId: 'fault_fan_blade_nick', aog: true })!.priority).toBe('AOG');
    expect(fan.requiredCrew).toEqual([{ categoryCode: 'B1', count: 2 }, { categoryCode: 'A', count: 1 }]);

    // Вызов по группе без неисправности: AOG только по галочке
    const group = buildCallTask({ id: 'T-GRP', stand, defectId: 'ATA72' })!;
    expect(group.priority).toBe('URGENT');
    expect(buildCallTask({ id: 'T-GRP2', stand, defectId: 'ATA72', aog: true })!.priority).toBe('AOG');
    expect(group.requiredCrew).toEqual(DEFECT_TYPES.find(d => d.id === 'ATA72')!.requiredCrew);
  });

  it('число специалистов по голосовой команде масштабирует состав неисправности', () => {
    const stand = { id: 'STAND_101', label: '101', aircraftType: 'Airbus A320-200' };
    const t = buildCallTask({ id: 'T-N', stand, faultId: 'fault_adiru_drift', crewCount: 2 })!;
    expect(t.requiredCrew).toEqual([{ categoryCode: 'B2', count: 1 }, { categoryCode: 'A', count: 1 }]);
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

  it('фильтр каталога ищет по названию и главе ATA', () => {
    expect(filterFaults('ata 29').every(f => f.ata === '29')).toBe(true);
    expect(filterFaults('ata 29').length).toBeGreaterThan(0);
    expect(filterFaults('кислород').map(f => f.id)).toContain('fault_crew_oxygen');
    expect(filterFaults('').length).toBe(FAULT_CATALOG.length);
  });

  it('фильтр понимает бытовые слова и формы слов: «течь», «течёт», «дымит»', () => {
    const leak = filterFaults('течь').map(f => f.id);
    expect(leak).toContain('fault_oil_cooler_leak');
    expect(leak).toContain('fault_brake_hose_leak');
    expect(filterFaults('течёт бак').map(f => f.id)).toContain('fault_fuel_drain_valve');
    expect(filterFaults('дымит').map(f => f.id)).toContain('fault_cabin_burning_smell');
    expect(filterFaults('не запускается').map(f => f.id)).toContain('fault_starter_failed');
  });

  it('фильтр ищет по детали, спецтранспорту и работам, а название в выдаче выше', () => {
    expect(filterFaults('бороскоп').length).toBeGreaterThan(5);
    expect(filterFaults('огнетушитель').map(f => f.id)).toContain('fault_bottle_pressure');
    const ranked = filterFaults('масла');
    const inName = ranked.map(f => f.name.toLowerCase().includes('масл'));
    expect(inName[0]).toBe(true);
    expect(inName.join()).toBe([...inName].sort((a, c) => Number(c) - Number(a)).join());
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
  const stand204 = SVO_STANDS.find(s => s.id === SVO_STAND_GROUPS.F[SVO_STAND_GROUPS.F.length - 1])!;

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

describe('Спецтехника отдельно от служебных машин', () => {
  const list = [
    { id: 'PARKING_1', label: 'АП-1', x: 20, y: 30 },
    { id: 'PARKING_2', label: 'АП-2', x: 70, y: 80 }
  ];

  it('спецтехника есть даже без служебных машин в пуле', () => {
    configureVehiclePool(list, 0);
    expect(getParkingsWithVehicles()).toHaveLength(0);
    expect(hasParkingsWithVehicleKind('NITROGEN_CART')).toBe(true);
    expect(hasParkingsWithVehicleKind('AIR_START_UNIT')).toBe(true);
    const total = gseSummary().reduce((n, g) => n + g.total, 0);
    expect(total).toBe(DEFAULT_PARKING_GSE.reduce((n, p) => n + Object.values(p).reduce((a, b) => a + (b ?? 0), 0), 0));
  });

  it('взять и вернуть спецтехнику — служебные машины не меняются, и наоборот', () => {
    configureVehiclePool(list, 4);
    expect(takeVehicle('PARKING_2', 'OXYGEN_CART')).toBe(true);
    expect(takeVehicle('PARKING_2', 'OXYGEN_CART')).toBe(false);
    expect(hasParkingsWithVehicleKind('OXYGEN_CART')).toBe(false);
    expect(getVehiclePool()[1].available).toBe(2);

    expect(takeVehicle('PARKING_2')).toBe(true);
    expect(getVehiclePool()[1].kinds?.LIFT).toBe(1);
    expect(getVehiclePool()[1].available).toBe(1);

    returnVehicle('PARKING_2', 'OXYGEN_CART');
    returnVehicle('PARKING_2', 'OXYGEN_CART'); // лишний возврат не создаёт технику
    expect(getVehiclePool()[1].kinds?.OXYGEN_CART).toBe(1);
    returnVehicle('PARKING_2');
    expect(getVehiclePool()[1].available).toBe(2);
  });

  it('у автопарков собственного полигона тоже есть спецтехника', () => {
    configureVehiclePool([{ id: 'CUST-PARK-1', label: 'А', x: 1, y: 1 }, { id: 'CUST-PARK-2', label: 'Б', x: 9, y: 9 }], 2);
    for (const k of Object.keys(VEHICLE_KIND_LABELS) as VehicleKind[]) {
      expect(hasParkingsWithVehicleKind(k), k).toBe(true);
    }
  });
});

describe('Голосовое распознавание расширенного каталога', () => {
  it('название каждой неисправности распознаётся как она сама (шаблоны не перехватывают чужие)', () => {
    const wrong = FAULT_CATALOG
      .filter(f => f.voice)
      .map(f => ({ id: f.id, got: matchFaultByVoice(f.name.toLowerCase())?.id }))
      .filter(x => x.got !== x.id);
    expect(wrong).toEqual([]);
  });

  const cases: [string, string][] = [
    ['порез шины на 101', 'fault_tire_cut'],
    ['низкое давление кислорода экипажа на 101', 'fault_crew_oxygen'],
    ['не горит ано на 101', 'fault_nav_light'],
    ['столкновение с птицей на 101', 'fault_bird_strike'],
    ['отказ гидронасоса на 101', 'fault_hyd_pump'],
    ['дым в туалете на 101', 'fault_lav_smoke']
  ];
  it.each(cases)('«%s» → %s', (phrase, faultId) => {
    const action = parseVoiceCommandOffline(phrase, ['STAND_101']);
    expect(action.type).toBe('CREATE_TASK');
    if (action.type === 'CREATE_TASK') {
      expect(action.faultId).toBe(faultId);
      expect(action.defectId).toBe(getFaultById(faultId)!.defectId);
    }
  });
});
