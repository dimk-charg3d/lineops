/**
 * ============================================================================
 * ГЕНЕРАТОР ОПЕРАТИВНОЙ СМЕНЫ ПЕРРОНА (SHIFT SPAWNER)
 * ----------------------------------------------------------------------------
 * Формирует реалистичный состав дежурной смены авиатехников и спецтехники
 * для обслуживания воздушных судов на перроне аэропорта Шереметьево (SVO)
 * или пользовательского полигона (CUSTOM).
 * 
 * Логика распределения персонала:
 * 1. Квалификационный состав:
 *    - B1 (Силовые установки и планер): основная масса инженеров для дефектов AMM/MEL
 *    - B2 (Авионика и приборное оборудование): специалисты по радиоэлектронике и бортсетям
 *    - Cat A (Линейные техники): предполетное обслуживание, осмотры, колеса, жидкости
 * 
 * 2. Организационная привязка к базам:
 *    - Базы ПТО (ПТО-1 Север, ПТО-2 Юг): оперативное дежурство у терминальных стоянок
 *    - Ангарные комплексы (АК-1, АК-4): базирование для углубленного техобслуживания
 *    - Стоянки спецтехники (PARKING): стоянки мобильных мастерских и спецавтомобилей
 * 
 * 3. Режимы дежурства:
 *    - Стационарное дежурство (FREE_STATIONARY): на опорной базе или назначенной стоянке
 *    - Локальное патрулирование (FREE_PATROLLING): круговое движение по дорожному графу сектора,
 *      что сокращает ETA к удаленным бортам в часы пик
 * 
 * 4. Спецавтотранспорт:
 *    - Лимитированный парк автомобилей ПТО (vehiclesCount). Персонал с авто получает
 *      статус APRON_VEHICLE (скорость 20 км/ч), остальные — пеший ход WALK (4.5 км/ч).
 * ============================================================================
 */

import { configureVehiclePool, personalVehicleShare } from './vehiclePool';
import { Worker, Stand, Facility, CategoryCode, Category, WorkerStatus, AirportElement, AirportConnection } from '../types/index';
import { TECHNICIAN_NAMES, SVO_STANDS, REAL_SVO_FACILITIES, SVO_FACILITIES, SVO_BASE_POSTS } from '../constants/index';
import { VDNKH_CREW_PRESET } from '../constants/vdnkh';
import { extractCustomFacilities, extractCustomStands, getCustomPatrolWaypoints } from './airfieldGraph';
import { getSvoPatrolWaypoints } from './dijkstra';
import { demoRatingsFor, demoAuthorizationsFor } from '../core/qualification';
import { computeStandHeat, heatWeight } from './standHeat';
import { phoneFor } from '../utils/contact';

/** Параметры конфигурации генерации смены ИТП */
export interface ShiftSpawnerConfig {
  /** Количество инженеров категории B1 (планер и двигатели) */
  b1Count: number;
  /** Количество инженеров категории B2 (авионика) */
  b2Count: number;
  /** Количество линейных авиатехников категории A */
  catACount: number;
  /** Количество доступных спецавтомобилей ПТО */
  vehiclesCount: number;
  /** Элементы пользовательского полигона (для режима CUSTOM) */
  customElements?: AirportElement[];
  /** Дорожные соединения пользовательского полигона (для режима CUSTOM) */
  customConnections?: AirportConnection[];
  /** Пользовательские базы */
  customFacilities?: Facility[];
  /** Пользовательские стоянки */
  customStands?: Stand[];
  /** Флаг режима пользовательского полигона */
  isCustomMode?: boolean;
  /**
   * Выдать сотрудникам демонстрационные допуски на типы ВС со сроком действия
   * (детерминированно, см. `demoRatingsFor`). По умолчанию выключено: без допусков
   * ограничений по типам ВС нет.
   */
  withRatings?: boolean;
  /**
   * Чья смена: у каждого аэропорта свои люди (engine/airports.ts). 'SVO' или не
   * задано — смена Шереметьево (TECHNICIAN_NAMES), иначе фамилии выбираются по
   * отпечатку аэропорта и не совпадают со сменой Шереметьево.
   */
  crewSeed?: string;
}

/** Фамилии смен других аэропортов: ни одна не совпадает со сменой Шереметьево */
const OTHER_SURNAMES = [
  'Белов', 'Голубев', 'Тарасов', 'Беляев', 'Комаров', 'Виноградов', 'Богданов', 'Филиппов', 'Марков', 'Герасимов',
  'Баранов', 'Медведев', 'Антонов', 'Жуков', 'Ковалев', 'Ершов', 'Мельников', 'Щербаков', 'Тимофеев', 'Осипов',
  'Калинин', 'Афанасьев', 'Абрамов', 'Гаврилов', 'Пономарев', 'Белоусов', 'Медведков', 'Титов', 'Кудрявцев', 'Быков',
  'Шубин', 'Карпов', 'Власов', 'Ефимов', 'Логинов', 'Широков', 'Субботин', 'Денисов', 'Громов', 'Фомин',
  'Давыдов', 'Мартынов', 'Журавлев', 'Панов', 'Носков', 'Зуев', 'Блинов', 'Колесников', 'Карасев', 'Суханов',
  'Миронов', 'Ширяев', 'Лазарев', 'Чернов', 'Гордеев', 'Рябов', 'Жданов', 'Третьяков', 'Савин', 'Котов'
];
const INITIALS = 'АБВГДЕИКЛМНОПРСТФЮЯ';

/** Детерминированный ГПСЧ по строке: одна и та же смена у одного аэропорта при каждом запуске */
function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  return () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Фамилии смены аэропорта: «Белов А. К.», без повторов */
export function crewNames(seed: string | undefined, count: number): string[] {
  if (!seed || seed === 'SVO') {
    return Array.from({ length: count }, (_, i) => TECHNICIAN_NAMES[i % TECHNICIAN_NAMES.length]
      + (i >= TECHNICIAN_NAMES.length ? ` (${Math.floor(i / TECHNICIAN_NAMES.length) + 1})` : ''));
  }
  const rnd = seeded(seed);
  const pick = <T,>(xs: readonly T[] | string) => xs[Math.floor(rnd() * xs.length)];
  const names: string[] = [];
  const used = new Set<string>();
  for (let i = 0; names.length < count; i++) {
    let name = `${pick(OTHER_SURNAMES)} ${pick(INITIALS)}. ${pick(INITIALS)}.`;
    if (i > count * 20) name += ` (${names.length + 1})`;
    if (used.has(name)) continue;
    used.add(name);
    names.push(name);
  }
  return names;
}

/**
 * Создает полный массив сотрудников смены с назначенными базами, транспортом и маршрутами патрулирования.
 * 
 * @param config Конфигурация численности и параметров перрона
 * @returns Массив инициализированных сотрудников Worker[]
 */
export function spawnAirfieldShift(config: ShiftSpawnerConfig): Worker[] {
  const {
    b1Count,
    b2Count,
    catACount,
    vehiclesCount,
    customElements = [],
    customConnections = [],
    customFacilities,
    customStands,
    isCustomMode = false,
    withRatings = false,
    crewSeed
  } = config;

  const workers: Worker[] = [];
  let nameIdx = 0;
  const names = crewNames(crewSeed, b1Count + b2Count + catACount);

  // Определение актуального перечня баз инфраструктуры
  const bases: Facility[] = (customFacilities && customFacilities.length > 0)
    ? customFacilities
    : (isCustomMode || customElements.length > 0 ? extractCustomFacilities(customElements) : REAL_SVO_FACILITIES);

  // Определение актуального перечня стоянок воздушных судов
  const standsList: Stand[] = (customStands && customStands.length > 0)
    ? customStands
    : (isCustomMode || customElements.length > 0 ? extractCustomStands(customElements) : SVO_STANDS);

  // Резервная база по умолчанию, если список пуст
  const safeBases = bases.length > 0 ? bases : [{
    id: 'BASE_DEFAULT',
    name: 'Главная база полигона',
    code: 'ПТО-1',
    complex: 'NORTH' as const,
    x: 50,
    y: 50,
    type: 'DUTY_STATION' as const
  }];

  let vehicleAllocated = 0;

  // Кластеризация баз по функциональному назначению
  const ptoBases = safeBases.filter(b => b.type === 'DUTY_STATION');
  const parkBases = safeBases.filter(b => b.type === 'PARKING');
  const hangarBases = safeBases.filter(b => b.type === 'HANGAR' || b.type === 'HANGAR_BASE');

  // Парк спецтранспорта: машины стоят на автопарках и выдаются по вызову (см. vehiclePool.ts).
  // На Шереметьево автопарки в списке баз смены не числятся, но они есть (SVO_FACILITIES)
  const personalVehicles = personalVehicleShare(vehiclesCount, parkBases.length > 0 || bases === REAL_SVO_FACILITIES);

  // Официальный состав смены полигона ВДНХ (4 B1, 1 B2, 2 A, 3 машины)
  if (crewSeed === 'VDNKH' && b1Count === 4 && b2Count === 1 && catACount === 2) {
    const parkings = parkBases.map(b => ({ id: b.id, label: b.code || b.name, x: b.x, y: b.y }));
    configureVehiclePool(parkings, Math.max(0, vehiclesCount - 2));

    return VDNKH_CREW_PRESET.map((p, idx) => {
      const isPatrol = p.vehicle === 'APRON_VEHICLE';
      const w: Worker = {
        id: p.id,
        employeeNumber: p.employeeNumber,
        name: p.name,
        category: p.category,
        categoryCode: p.categoryCode,
        status: isPatrol ? 'FREE_PATROLLING' : 'FREE_STATIONARY',
        x: p.x,
        y: p.y,
        baseId: p.baseId,
        vehicle: p.vehicle,
        isPatrolPreference: isPatrol,
        dispatchedCount: 0,
        phone: p.phone,
        authorizations: demoAuthorizationsFor(idx, p.categoryCode),
        ratings: demoRatingsFor(idx)
      };
      if (isPatrol && customElements.length > 0) {
        w.pathWaypoints = getCustomPatrolWaypoints(w, customElements, customConnections);
        w.currentSegmentIndex = 0;
      }
      return w;
    });
  }

  /**
   * Подбирает оптимальную базу в зависимости от специальности сотрудника
   */
  const getBaseForRole = (catCode: CategoryCode, roleIdx: number): Facility => {
    if (catCode === 'A' && parkBases.length > 0) {
      return parkBases[roleIdx % parkBases.length];
    }
    // Техники A ходят пешком: без своего техника в комплексе вызов уезжает на другой край
    // через тоннель. Поэтому они поровну на север и юг (базы в списке идут по комплексам).
    if (catCode === 'A' && ptoBases.length > 1) {
      const north = ptoBases.filter(b => b.complex === 'NORTH'), south = ptoBases.filter(b => b.complex !== 'NORTH');
      if (north.length && south.length) {
        const half = roleIdx % 2 === 0 ? north : south;
        return half[Math.floor(roleIdx / 2) % half.length];
      }
    }
    if ((catCode === 'B1' || catCode === 'B2') && hangarBases.length > 0 && roleIdx % 3 === 2) {
      return hangarBases[roleIdx % hangarBases.length];
    }
    if (ptoBases.length > 0) {
      return ptoBases[roleIdx % ptoBases.length];
    }
    return safeBases[roleIdx % safeBases.length];
  };

  /** Расстояние на карте в метрах: 1 ед. по X — 40 м, по Y — 28 м */
  const metres = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot((a.x - b.x) * 40, (a.y - b.y) * 28);
  /** Ближайшая к точке база из списка */
  const nearestOf = (pool: Facility[], p: { x: number; y: number }) => pool.reduce((best, b) => (metres(b, p) < metres(best, p) ? b : best), pool[0]);
  /** Зона базы: стоянки, к которым она ближе остальных баз того же списка */
  const zoneOf = (pool: Facility[], base: Facility) => standsList.filter(st => nearestOf(pool, st) === base);
  /** Жар стоянок: горячая зона получает больше людей, а посты встают ближе к горячим стоянкам */
  const heat = computeStandHeat(standsList, [], 0, 0).byStand;
  const zoneLoad = (pool: Facility[], base: Facility) => zoneOf(pool, base).reduce((sum, st) => sum + heatWeight(heat[st.id] ?? 0), 0);
  const poolOf = (base: Facility) => (base.type === 'PARKING' ? parkBases : ptoBases.includes(base) ? ptoBases : [base]);

  /**
   * Посты дежурства: шесть стоянок на базу. У Шереметьево они посчитаны при сборке,
   * у своего полигона — здесь: id баз совпадают («PTO_1»), и посты SVO увели бы техника
   * на стоянку Шереметьево посреди чужой карты. Посты разнесены по всей зоне базы (самая дальняя
   * от базы и уже выбранных постов стоянка — следующий пост), а не собраны у её дверей
   */
  const standIds = new Set(standsList.map(s => s.id));
  const postsOf = (base: Facility): string[] => {
    if (!isCustomMode && SVO_BASE_POSTS[base.id]?.every(id => standIds.has(id))) return SVO_BASE_POSTS[base.id];
    const zone = zoneOf(poolOf(base), base);
    const picked: Stand[] = [];
    while (picked.length < Math.min(6, zone.length)) {
      // самая дальняя от базы и постов стоянка, но горячим стоянкам зачёт: пост лучше у них, чем на отшибе
      const gap = (st: Stand) => Math.min(metres(st, base), ...picked.map(p => metres(st, p))) * (0.6 + 0.8 * (heat[st.id] ?? 0));
      picked.push(zone.filter(st => !picked.includes(st)).reduce((best, st) => (gap(st) > gap(best) ? st : best)));
    }
    return picked.map(st => st.id);
  };

  /**
   * Свой полигон: смена делится между базами по числу стоянок в зоне каждой (плавный взвешенный
   * круговой выбор). Пара «патрульный + дежурный» идёт на одну базу, а машины раздаются по базам
   * поровну: при общем чередовании индексов патрульные на машинах собирались у одной базы,
   * и база с вдвое большим числом стоянок получала втрое меньше людей
   */
  const customPlan = isCustomMode && ptoBases.length > 0;
  const roundRobin = (pool: Facility[]) => {
    const weight = new Map(pool.map(b => [b, zoneLoad(pool, b) || (standsList.length ? 0 : 1)]));
    const total = [...weight.values()].reduce((a, b) => a + b, 0) || 1;
    const current = new Map(pool.map(b => [b, 0]));
    return () => {
      let pick = pool[0];
      for (const b of pool) {
        current.set(b, current.get(b)! + weight.get(b)!);
        if (current.get(b)! > current.get(pick)!) pick = b;
      }
      current.set(pick, current.get(pick)! - total);
      return pick;
    };
  };
  const nextBase: Partial<Record<CategoryCode, () => Facility>> = customPlan
    ? { B1: roundRobin(ptoBases), B2: roundRobin(ptoBases), A: roundRobin(parkBases.length > 0 ? parkBases : ptoBases) }
    : {};
  const pairBase: Partial<Record<CategoryCode, Facility>> = {};
  const patrolsAtBase = new Map<string, number>();
  /** База пары: ангару — каждая шестая пара B1/B2 (тяжёлое ТО), остальным — по зонам стоянок */
  const customBaseFor = (catCode: CategoryCode, num: number): Facility => {
    const pairIdx = Math.floor((num - 1) / 2);
    if (num % 2 === 1 || !pairBase[catCode]) {
      pairBase[catCode] = (catCode !== 'A' && hangarBases.length > 0 && pairIdx % 6 === 5)
        ? hangarBases[Math.floor(pairIdx / 6) % hangarBases.length]
        : nextBase[catCode]!();
    }
    return pairBase[catCode]!;
  };

  let stationIdx = 0;
  let patrolIdx = 0;
  const stationPerBase: Record<string, number> = {};

  /**
   * Создает отдельного сотрудника с заданными параметрами
   */
  const createWorker = (
    catCode: CategoryCode,
    category: Category,
    prefix: string,
    num: number
  ): Worker => {
    // Чередование: половина сотрудников патрулирует перрон, половина на базе
    const isPatrol = num % 2 === 1;
    if (isPatrol) patrolIdx++;
    else stationIdx++;

    const roleIdx = isPatrol ? patrolIdx : stationIdx;
    const baseObj = customPlan ? customBaseFor(catCode, num) : getBaseForRole(catCode, catCode === 'A' ? num : roleIdx);

    // Распределение спецавтомобилей
    // Закрепленные машины раздаются патрульным (им нужнее мобильность),
    // затем остальным — пока не кончится персональная часть парка.
    // На своём полигоне — через одного патрульного каждой базы, чтобы машины были у всех баз
    const patrolNo = isPatrol ? (customPlan ? (patrolsAtBase.set(baseObj.id, (patrolsAtBase.get(baseObj.id) ?? 0) + 1).get(baseObj.id)!) : patrolIdx) : 0;
    const hasVehicle = (parkBases.length === 0 || (isPatrol && patrolNo % 2 === 1))
      && vehicleAllocated < personalVehicles;
    if (hasVehicle) vehicleAllocated++;

    // Стационарные техники частично выставляются на дежурные стоянки у терминалов
    const posts = postsOf(baseObj);
    let dutyStandId: string | undefined = undefined;
    if (!isPatrol) {
      const atBase = (stationPerBase[baseObj.id] = (stationPerBase[baseObj.id] || 0) + 1);
      if (atBase % 3 === 0 && posts.length > 0) {
        dutyStandId = posts[Math.floor(atBase / 3) % posts.length];
      }
    }

    const dutyStand = dutyStandId ? standsList.find(s => s.id === dutyStandId) : undefined;
    const initX = dutyStand ? dutyStand.x : baseObj.x;
    const initY = dutyStand ? dutyStand.y : baseObj.y;

    const name = names[nameIdx++];

    const tempWorker: Worker = {
      id: `w-${prefix}-${num.toString().padStart(2, '0')}`,
      name,
      category,
      categoryCode: catCode,
      status: isPatrol ? 'FREE_PATROLLING' : 'FREE_STATIONARY',
      x: initX,
      y: initY,
      baseId: baseObj.id,
      dutyStandId,
      vehicle: hasVehicle ? 'APRON_VEHICLE' : 'WALK',
      isPatrolPreference: isPatrol,
      dispatchedCount: 0,
      // Номер по табельному у Шереметьево; у смены другого аэропорта — свои номера
      ...(crewSeed && crewSeed !== 'SVO' ? { phone: phoneFor(`${crewSeed}:${prefix}-${num}`) } : {}),
      ...(crewSeed === 'VDNKH' ? { employeeNumber: `AT-${nameIdx.toString().padStart(4, '0')}` } : {})
    };

    // Построение маршрута для патрулирующих специалистов
    if (isPatrol) {
      if (isCustomMode && customElements.length > 0) {
        tempWorker.pathWaypoints = getCustomPatrolWaypoints(tempWorker, customElements, customConnections);
        if (tempWorker.pathWaypoints.length >= 2) {
          tempWorker.x = tempWorker.pathWaypoints[0].x;
          tempWorker.y = tempWorker.pathWaypoints[0].y;
        } else {
          tempWorker.status = 'FREE_STATIONARY';
          tempWorker.isPatrolPreference = false;
          tempWorker.pathWaypoints = undefined;
        }
      } else {
        tempWorker.pathWaypoints = getSvoPatrolWaypoints({ x: initX, y: initY }, baseObj.id);
        if (tempWorker.pathWaypoints.length > 0) {
          tempWorker.x = tempWorker.pathWaypoints[0].x;
          tempWorker.y = tempWorker.pathWaypoints[0].y;
        }
      }
      tempWorker.currentSegmentIndex = 0;
    }

    return tempWorker;
  };

  // 1. Создание инженеров B1 (силовые установки и планер)
  for (let i = 1; i <= b1Count; i++) {
    workers.push(createWorker('B1', 'ENGINES_AIRFRAME', 'b1', i));
  }

  // 2. Создание инженеров B2 (авионика и приборы)
  for (let i = 1; i <= b2Count; i++) {
    workers.push(createWorker('B2', 'AVIONICS', 'b2', i));
  }

  // 3. Создание авиатехников Cat A (линейные механики)
  for (let i = 1; i <= catACount; i++) {
    workers.push(createWorker('A', 'GENERAL_MECHANIC', 'a', i));
  }

  if (withRatings) {
    workers.forEach((w, i) => {
      w.ratings = demoRatingsFor(i);
      w.authorizations = demoAuthorizationsFor(i, w.categoryCode);
    });
  }

  // Все незакреплённые машины встают на автопарки. В REAL_SVO_FACILITIES автопарков
  // среди баз нет, поэтому служебные машины и спецтехника встают на настоящие автопарки Шереметьево.
  const svoGseOnly = parkBases.length === 0 && bases === REAL_SVO_FACILITIES;
  const poolParkings = svoGseOnly
    ? SVO_FACILITIES.filter(f => f.type === 'PARKING').map(f => ({ id: f.id, label: f.code, x: f.x, y: f.y }))
    : parkBases.map(b => ({ id: b.id, label: b.code || b.name, x: b.x, y: b.y }));
  configureVehiclePool(poolParkings, vehiclesCount - vehicleAllocated);

  return workers;
}
