import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ShiftEngine } from '../../engine/ShiftEngine';
import {
  VDNKH_ELEMENTS,
  VDNKH_CONNECTIONS,
  VDNKH_SERVICE_ZONES,
  VDNKH_STANDS,
  VDNKH_FACILITIES,
  VDNKH_PARTS_STORES,
  findVdnkhZoneContaining
} from '../../constants/vdnkh';
import { computeCustomAirfieldRoute, calculateModularWorkerEta } from '../airfieldGraph';
import { calculateWorkerViaPointEta, resetWeatherOverrides } from '../dijkstra';
import { activePartsStores } from '../partsLogistics';
import type { Worker, Stand } from '../../types';

describe('Полигон ВДНХ и маршрутизация (Критерии 4, 5, 6, 7, 8, 9)', () => {
  beforeEach(() => {
    resetWeatherOverrides();
  });

  afterEach(() => {
    resetWeatherOverrides();
  });

  it('Маршруты от PARK_APRON и DUTY_MAIN ко всем стоянкам следуют кривым дорожного графа', () => {
    const park = VDNKH_ELEMENTS.find(e => e.id === 'PARK_APRON')!;
    const duty = VDNKH_ELEMENTS.find(e => e.id === 'DUTY_MAIN')!;
    for (const stand of VDNKH_STANDS) {
      const standElem = VDNKH_ELEMENTS.find(e => e.id === stand.id)!;
      const rVeh = computeCustomAirfieldRoute(park, standElem, VDNKH_ELEMENTS, VDNKH_CONNECTIONS, { isVehicle: true });
      const rPed = computeCustomAirfieldRoute(duty, standElem, VDNKH_ELEMENTS, VDNKH_CONNECTIONS, { isVehicle: false });
      expect(rVeh.reachable).toBe(true);
      expect(rPed.reachable).toBe(true);
      // Маршруты сохраняют промежуточные точки дуг и не срезают углы по прямой
      expect(rVeh.points.length).toBeGreaterThanOrEqual(25);
      expect(rPed.points.length).toBeGreaterThanOrEqual(25);
    }
  });

  it('Критерий 4: Полигон ВДНХ содержит все 6 ключевых объектов и 10 зон обслуживания', () => {
    // 6 обязательных объектов инфраструктуры
    const objIds = VDNKH_ELEMENTS.map(e => e.id);
    expect(objIds).toContain('TERM_MAIN');    // Терминал
    expect(objIds).toContain('HANGAR_MAIN');  // Ангар
    expect(objIds).toContain('RUNWAY_MAIN');  // ВПП
    expect(objIds).toContain('PARK_APRON');   // Парковка спецтехники
    expect(objIds).toContain('STORE_1');      // Склад №1
    expect(objIds).toContain('STORE_2');      // Склад №2

    // 10 зон обслуживания (стоянки MS-01 .. MS-10)
    expect(VDNKH_SERVICE_ZONES).toHaveLength(10);
    for (let i = 1; i <= 10; i++) {
      const code = `MS-${String(i).padStart(2, '0')}`;
      expect(VDNKH_SERVICE_ZONES.some(z => z.code === code)).toBe(true);
      expect(VDNKH_STANDS.some(s => s.id === code)).toBe(true);
    }

    // Проверка геопривязки findVdnkhZoneContaining
    const z1 = VDNKH_SERVICE_ZONES[0];
    const found = findVdnkhZoneContaining(z1.lat, z1.lon);
    expect(found).not.toBeNull();
    expect(found?.code).toBe(z1.code);
  });

  it('Критерий 5: Дорожная сеть из 325 сегментов, скоростной диапазон 5-300 км/ч и запрет пешеходов на ВПП', () => {
    expect(VDNKH_CONNECTIONS).toHaveLength(325);

    const speeds = VDNKH_CONNECTIONS.map(c => c.spdKmh).filter((s): s is number => typeof s === 'number');
    expect(Math.min(...speeds)).toBe(5.0);
    expect(Math.max(...speeds)).toBe(300.0);

    // 3 сегмента ВПП
    const runwayConns = VDNKH_CONNECTIONS.filter(c => c.roadType === 'runway');
    expect(runwayConns).toHaveLength(3);
    for (const rc of runwayConns) {
      expect(rc.spdKmh).toBe(300.0);
    }

    // Проверка запрета движения по ВПП (п. 4 ТЗ):
    // Наземный маршрут по умолчанию исключает сегменты runway
    const rwStart = runwayConns[0].points![0];
    const rwEnd = runwayConns[0].points![1];

    const pedRoute = computeCustomAirfieldRoute(rwStart, rwEnd, VDNKH_ELEMENTS, VDNKH_CONNECTIONS, { isVehicle: false });
    const defaultVehRoute = computeCustomAirfieldRoute(rwStart, rwEnd, VDNKH_ELEMENTS, VDNKH_CONNECTIONS, { isVehicle: true });
    const authVehRoute = computeCustomAirfieldRoute(rwStart, rwEnd, VDNKH_ELEMENTS, VDNKH_CONNECTIONS, { isVehicle: true, allowRunway: true });

    // Со спецдопуском (буксировка/инспекция) прямой маршрут по ВПП доступен
    expect(authVehRoute.reachable).toBe(true);
    expect(authVehRoute.distanceMeters).toBeGreaterThan(0);
    expect(authVehRoute.durationMinutes).toBeDefined();

    // Маршрут без допуска не едет напрямую по ребру ВПП со скоростью 300 км/ч
    if (defaultVehRoute.reachable) {
      expect(defaultVehRoute.distanceMeters).toBeGreaterThanOrEqual(authVehRoute.distanceMeters);
    }
    if (pedRoute.reachable) {
      expect(pedRoute.distanceMeters).toBeGreaterThanOrEqual(authVehRoute.distanceMeters);
    }
  });

  it('Критерий 6: Маршрутизация через склад (Инженер -> Склад ЗИП -> Стоянка ВС)', () => {
    const engine = new ShiftEngine({ airfieldMode: 'VDNKH', now: () => 0, rand: () => 0.5 });
    
    // Проверяем, что активными складами стали склады ВДНХ
    const stores = activePartsStores();
    expect(stores.some(s => s.id === 'STORE_1')).toBe(true);
    expect(stores.some(s => s.id === 'STORE_2')).toBe(true);

    const worker: Worker = {
      id: 'w-test-1',
      name: 'Иванов И. И.',
      categoryCode: 'B1',
      category: 'ENGINES_AIRFRAME',
      baseId: 'DUTY_MAIN',
      x: 56.05,
      y: 40.83,
      vehicle: 'WALK',
      status: 'FREE_STATIONARY'
    };

    const targetStand: Stand = VDNKH_STANDS[0]; // MS-01

    // Маршрут через Склад №1
    const viaMember = calculateWorkerViaPointEta(worker, 'STORE_1', targetStand, 0.5);
    expect(viaMember).not.toBeNull();
    expect(viaMember?.waypoints.length).toBeGreaterThan(2);
    expect(viaMember?.etaMinutes).toBeGreaterThan(0);
    expect(viaMember?.vehicleLabel).toContain('склад');
  });

  it('Критерий 9: Логика выбора спецтранспорта и маршрут через стоянку техники', () => {
    const engine = new ShiftEngine({ airfieldMode: 'VDNKH', now: () => 0, rand: () => 0.5 });
    const facilities = engine.getFacilities();
    const parking = facilities.find(f => f.type === 'PARKING');
    expect(parking).toBeDefined();
    expect(parking?.id).toBe('PARK_APRON');

    // Пеший инженер на базе
    const pedestrianWorker: Worker = {
      id: 'w-ped',
      name: 'Петров П. П.',
      categoryCode: 'B2',
      category: 'AVIONICS',
      baseId: 'DUTY_MAIN',
      x: 56.05,
      y: 40.83,
      vehicle: 'WALK',
      status: 'FREE_STATIONARY'
    };

    // Дальняя стоянка MS-08
    const farStand = VDNKH_STANDS.find(s => s.id === 'MS-08') || VDNKH_STANDS[7];

    // Расчет назначения с требованием автовышки LIFT
    const etaLift = calculateModularWorkerEta(pedestrianWorker, farStand, VDNKH_ELEMENTS, VDNKH_CONNECTIONS, 'LIFT');
    expect(etaLift.borrowedVehicleKind).toBe('LIFT');
    expect(etaLift.viaParkingId).toBe('PARK_APRON');
    expect(etaLift.vehicleLabel).toContain('На машине через');
    expect(etaLift.waypoints.length).toBeGreaterThan(2);
  });

  it('Корректность работы всех сценариев на полигоне ВДНХ и отключение ЗИП-сценариев', () => {
    let clock = 1_760_000_000_000;
    const engine = new ShiftEngine({ airfieldMode: 'VDNKH', now: () => clock, rand: () => 0.5, simSpeed: 5 });
    
    // Сценарии ЗИП на ВДНХ не создают вызовов
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'walkStoreCall' });
    expect(engine.getState().tasks).toHaveLength(0);

    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'vehicleStoreCall' });
    expect(engine.getState().tasks).toHaveLength(0);

    // Все остальные сценарии штатно отрабатывают
    const scenarios = [
      'standard',
      'dataDiscrepancy',
      'faultSpecialVehicle',
      'shuttles',
      'aogSilent',
      'closure',
      'airRaid',
      'hellish',
      'series',
      'deficit',
      'aogWave',
      'night',
      'snow',
      'reset',
      'stop'
    ];

    for (const scId of scenarios) {
      expect(() => {
        engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: scId });
        for (let i = 0; i < 10; i++) {
          clock += 500;
          engine.advance(0.5);
        }
      }).not.toThrow();
    }
  });
});
