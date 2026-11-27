/**
 * ============================================================================
 * ТИПЫ ДАННЫХ И МОДЕЛИ СИСТЕМЫ ОТО («LINEOPS» / SVO OTO AEROFLOT)
 * ----------------------------------------------------------------------------
 * Описывает предметную область оперативного технического обслуживания (ОТО)
 * воздушных судов (ВС) на перроне международного аэропорта Шереметьево (SVO)
 * и пользовательских тестовых полигонах (CUSTOM).
 * 
 * Включает:
 * - Квалификации инженерно-технического персонала (ФАП-147 / EASA Part-66: B1, B2, A)
 * - Терминальные комплексы (Северный, Южный, Удаленные стоянки)
 * - Регламентные составы бригад под главы ATA
 * - Задачи ОТО (OtoTask), приоритеты (AOG, URGENT, ROUTINE) и SLA (15 минут)
 * - Статусы специалистов и спецавтотранспорта на перроне
 * - Статистику диспетчеризации (DispatchStat) и экономический эффект
 * ============================================================================
 */

import type { AircraftRating } from '../core/qualification';
import type { Escalation } from '../core/escalation';

/**
 * Категории специализации авиационного персонала:
 * - ENGINES_AIRFRAME: Силовые установки и планер (механические системы)
 * - AVIONICS: Радиоэлектронное, пилотажно-навигационное и электрооборудование
 * - GENERAL_MECHANIC: Линейный авиатехник оперативного обслуживания
 */
export type Category = 'ENGINES_AIRFRAME' | 'AVIONICS' | 'GENERAL_MECHANIC';

/**
 * Квалификационные коды свидетельств специалистов (ФАП-147 / Part-66):
 * - 'B1': Авиационный техник/инженер по планеру и двигателям (B1.1 — газотурбинные ВС).
 *         Имеет право выполнять и сертифицировать обслуживание систем планера,
 *         силовой установки, механических и гидравлических систем.
 * - 'B2': Авиационный техник/инженер по авионике (Avionics & Electrical).
 *         Обслуживает радиоэлектронное оборудование, радары, автопилот, приборные панели.
 * - 'A':  Линейный авиатехник (Line Maintenance Mechanic, A1 — газотурбинные ВС).
 *         Выполняет базовое оперативное ТО: предполетные осмотры, замену колес/тормозов,
 *         долив технических жидкостей и масел.
 */
export type CategoryCode = 'B1' | 'B2' | 'A';

/**
 * Внутриорганизационные допуски персонала организации по ТО (ФАП-285).
 * Выдаются организацией по ТО (ООО «Аэрофлот Техникс») сверх свидетельства ФАП-147
 * для выполнения специфических технологических операций на перроне.
 */
export type CompanyAuthorization =
  | 'ENGINE_RUN_UP'       // Опробование/гонка ГТД на режимах
  | 'BORESCOPE'           // Эндоскопический (бороскопический) контроль проточной части ГТД
  | 'NDT'                 // Неразрушающий контроль конструкций (вихретоковый, УЗК)
  | 'WHEEL_BRAKE'         // Замена и обслуживание колес и тормозных агрегатов
  | 'COMPOSITE_REPAIR';   // Ремонт силовых элементов из полимерных композитов

/**
 * Секторы / терминальные комплексы аэропорта Шереметьево:
 * - 'NORTH': Северный терминальный комплекс (Терминалы B, C, стоянки перрона СТК)
 * - 'SOUTH': Южный терминальный комплекс (Терминалы D, E, F, стоянки ЮТК)
 * - 'REMOTE': Удаленные перронные стоянки (межполосные перроны, стоянки ожидания)
 */
export type Complex = 'NORTH' | 'SOUTH' | 'REMOTE';

/**
 * Типы наземных объектов инфраструктуры ОТО:
 * - 'DUTY_STATION': Пункт технического обслуживания (ПТО) — оперативная база бригад
 * - 'HANGAR_BASE': Ангарный комплекс / база тяжелых форм ТО (АК)
 * - 'PARKING': Стоянка спецтехники (автомобили ПТО, передвижные мастерские)
 * - 'HANGAR': Ангар для закрытых инспекций
 */
export type FacilityType = 'DUTY_STATION' | 'HANGAR_BASE' | 'PARKING' | 'HANGAR';

/** Тема графического интерфейса: темная или светлая */
export type ThemeMode = 'dark' | 'light';

/**
 * Погодные условия на перроне (влияют на скорость движения техники и видимость):
 * - 'CLEAR': Ясная погода, штатные скорости (авто 20 км/ч, пешком 4.5 км/ч)
 * - 'RAIN': Дождь, мокрый перрон
 * - 'BLIZZARD': Метель/снегопад (скорость авто снижается до 12 км/ч, пешком до 3.5 км/ч)
 */
export type WeatherMode = 'CLEAR' | 'RAIN' | 'BLIZZARD' | 'ICE' | 'FOG';

/**
 * Время суток смены: независимо от погоды. Ночью (22:00–06:00) хуже освещение
 * и скорости, работы идут дольше, а труд оплачивается по повышенному тарифу.
 */
export type DayPart = 'DAY' | 'NIGHT';

/**
 * Приоритет оперативной заявки на ТО:
 * - 'AOG': Aircraft On Ground — критический сбой перед вылетом, угроза задержки рейса (наивысший приоритет)
 * - 'URGENT': Срочная заявка — дефект, требующий немедленного устранения до начала посадки
 * - 'ROUTINE': Плановое оперативное ТО — регулярный транзитный или суточный чек
 */
export type TaskPriority = 'AOG' | 'URGENT' | 'ROUTINE';

/** Кто менял приоритет вызова: диспетчерская, инженер, назначенный на вызов, или решение MCC */
export type PriorityActor = 'DISPATCHER' | 'ENGINEER' | 'MCC';

/** Строка журнала приоритета: кто, когда и с какого на какой перевёл вызов */
export interface PriorityChange {
  atSimSec: number;
  from: TaskPriority;
  to: TaskPriority;
  by: PriorityActor;
  /** Инженер, объявивший или снявший AOG */
  workerName?: string;
}

/**
 * Регламентный состав бригады:
 * Указывает количество специалистов определенной квалификации (B1, B2, A),
 * необходимых для устранения дефекта согласно регламенту авиакомпании и руководству AMM/MEL.
 */
export interface CrewRequirement {
  /** Квалификация инженера (B1, B2, A) */
  categoryCode: CategoryCode;
  /** Количество требуемых специалистов данной квалификации */
  count: number;
}

/**
 * Объект инфраструктуры аэропорта (база, ПТО, ангар, парковка)
 */
export interface Facility {
  /** Уникальный идентификатор базы */
  id: string;
  /** Человекочитаемое название (например, "База ПТО Север 1") */
  name: string;
  /** Короткий код для отображения на карте (например, "ПТО-1") */
  code: string;
  /** Терминальный комплекс расположения */
  complex: Complex;
  /** Координата X на карте перрона (0..100) */
  x: number;
  /** Координата Y на карте перрона (0..100) */
  y: number;
  /** Функциональный тип объекта */
  type: FacilityType;
}

/**
 * Стоянка воздушного судна (МС — место стоянки)
 */
export interface Stand {
  /** Уникальный код стоянки (например, "STAND_B1") */
  id: string;
  /** Отображаемый номер/маркировка стоянки (например, "101", "305") */
  label: string;
  /** Комплекс расположения (Север, Юг, Удаленная) */
  complex: Complex;
  /** Координата X (0..100) */
  x: number;
  /** Координата Y (0..100) */
  y: number;
  /** Модель обслуживаемого воздушного судна (например, "Airbus A320-200") */
  aircraftType: string;
  /** Авиакомпания-эксплуатант */
  airline?: string;
  /** Статус стоянки: IDLE — свободна, HAS_TASK — назначена заявка на ТО */
  status?: 'IDLE' | 'HAS_TASK';
  /** Номер рейса борта, находящегося на стоянке (по суточному плану) */
  flightNumber?: string;
  /** Бортовой номер ВС на стоянке */
  tailNumber?: string;
  /**
   * Фантомная стоянка: борт встал вне стоянки (полоса, рулёжка, перрон), см. services/offStand.ts.
   * Точка встраивается в аэродром без изменения графа и исчезает, когда вызов на ней закрыт.
   */
  offStand?: { zone: 'RUNWAY' | 'TAXIWAY' | 'APRON' | 'FIELD'; ref?: string; label: string; heading: number; clearance: boolean };
}

/** Режим аэродрома: VDNKH (полигон ВДНХ), SVO (Шереметьево) или CUSTOM (пользовательский полигон) */
export type AirfieldMode = 'VDNKH' | 'SVO' | 'CUSTOM';

/** Тип неисправности, добавленный диспетчерской: каталог закрытым не бывает */
export interface CustomFaultType { id: string; name: string; ata: string; category: CategoryCode }

/** Кто сообщил о неисправности снаружи диспетчерской */
export type RequestSource = 'PILOT' | 'CABIN_CREW' | 'GROUND_STAFF' | 'OCC';

export const REQUEST_SOURCE_LABEL: Record<RequestSource, string> = {
  PILOT: 'Пилот',
  CABIN_CREW: 'Бортпроводник',
  GROUND_STAFF: 'Наземная служба',
  OCC: 'Центр управления полётами'
};

/**
 * Заявка о неисправности: пилот или другой сотрудник сообщает, диспетчерская разбирает.
 * Заявка не назначает инженера: вызов из неё создаёт диспетчер, а AOG объявляет инженер после осмотра.
 */
export interface DefectRequest {
  id: string;
  source: RequestSource;
  reporter?: string;
  standId: string;
  standLabel: string;
  tailNumber?: string;
  flight?: string;
  /** Описание своими словами: закрытого списка у заявителя нет */
  text: string;
  reportedAtSimSec: number;
  status: 'NEW' | 'ACCEPTED' | 'REJECTED';
  decidedAtSimSec?: number;
  /** Вызов, созданный из заявки */
  taskId?: string;
  rejectReason?: string;
}

/** Тип графического элемента в конструкторе полигона */
export type AirportElementKind = 'TERMINAL' | 'HANGAR' | 'PARKING' | 'RUNWAY' | 'STAND' | 'DUTY_STATION' | 'WAYPOINT' | 'STORE' | 'GEO_ANCHOR';

/** Элемент аэродромного полотна в конструкторе полигона */
export interface AirportElement {
  id: string;
  kind: AirportElementKind;
  label: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  aircraftType?: string;
  code?: string;
  complex?: Complex;
  /** Склад ЗИП: сколько шаттлов на нём стоит (по умолчанию один) */
  shuttles?: number;
  /** GPS-метка: настоящие координаты этой точки схемы; двух меток хватает для привязки */
  lat?: number;
  lon?: number;
  /**
   * Контур в процентах карты. У терминала и ангара — многоугольник здания (из OSM),
   * у ВПП — два конца полосы. Без него рисуется прямоугольник width × height.
   */
  points?: { x: number; y: number }[];
}

/** Тип дорожного соединения перрона */
export type AirportConnectionKind = 'ROAD' | 'TAXIWAY' | 'TUNNEL' | 'SERVICE';

/** Ребро дорожной сети перрона между узлами */
export interface AirportConnection {
  id: string;
  from?: string;
  to?: string;
  kind: AirportConnectionKind;
  points?: { x: number; y: number }[];
  /** Дорога перекрыта (ремонт, уборка снега): маршруты строятся в объезд */
  closed?: boolean;
  /** Ограничение скорости на участке (км/ч) по регламенту аэродрома */
  spdKmh?: number;
  /** Тип дороги: 'runway' | 'taxi' | 'service' | 'pedestrian' */
  roadType?: string;
  /** Примечание / комментарий по участку */
  commentary?: string;
}

/**
 * Статусы жизненного цикла специалиста на перроне:
 * - 'FREE_STATIONARY': Свободен, находится на опорной базе ПТО
 * - 'FREE_PATROLLING': Свободен, находится в патрулировании сектора перрона
 * - 'BOARDING_VEHICLE': Подготовка, получение инструмента и посадка в спецмашину
 * - 'IN_TRANSIT': Перемещение по дорожному графу к воздушному судну
 * - 'WORKING_ON_SITE': Прибыл к борту, выполняет работы по устранению дефекта
 * - 'RETURNING_TO_BASE': Возвращается на базу приписки после завершения работ
 */
export type WorkerStatus =
  | 'FREE_STATIONARY'
  | 'FREE_PATROLLING'
  | 'BOARDING_VEHICLE'
  | 'IN_TRANSIT'
  | 'WORKING_ON_SITE'
  | 'RETURNING_TO_BASE';

/** Тип передвижения специалиста: пешком, перронный автомобиль, межтерминальный шаттл */
export type VehicleType = 'PEDESTRIAN' | 'APRON_VEHICLE' | 'SHUTTLE' | 'WALK';

/**
 * 6 регламентных специализаций инженеров линейной станции ТОиР
 */
export type EngineerSpecialization =
  | 'инспектор целостности и герметичности'
  | 'авиатехник'
  | 'заправка топливо/масло/кислород'
  | 'обработка замечаний экипажа'
  | 'техник по двигателям'
  | 'инженер по авионике';

/**
 * Типы аэродромного спецтранспорта и мобильных агрегатов (наземное
 * оборудование ТО, GSE). Первые пять — исходный набор, остальные добавлены
 * под расширенный каталог неисправностей.
 */
export type VehicleKind =
  | 'FUEL_TRUCK'
  | 'OIL_TRUCK'
  | 'LIFT'
  | 'AVIONICS_TEST_SET'
  | 'BORESCOPE_CART'
  | 'GPU'
  | 'NITROGEN_CART'
  | 'HYDRAULIC_CART'
  | 'OXYGEN_CART'
  | 'WHEEL_CHANGE_TRUCK'
  | 'AIR_START_UNIT';

/**
 * Категория отложенного дефекта по перечню минимального оборудования (MEL):
 * A — срок указан в самом пункте MEL, B — 3 суток, C — 10 суток, D — 120 суток.
 */
export type MelCategory = 'A' | 'B' | 'C' | 'D';

/**
 * Решение по дефекту после осмотра (центр управления ТО, MCC). Инженер у борта сообщает,
 * что нашёл; устранить на месте он решает сам. Отложить по MEL — только дежурный
 * инженер MCC (DCE): у нас это начальник смены. Без его решения дефект устраняют.
 */
/** Что нашёл инженер при осмотре: дефект подтверждён, борт не выпустить (AOG), дефект не подтвердился */
export type MccFinding = 'CONFIRMED' | 'AOG' | 'NOT_CONFIRMED';
/** Устранить, отложить по MEL, AOG, в допусках (дефект не подтвердился) */
export type MccDecision = 'RECTIFY' | 'DEFER' | 'AOG' | 'NO_FAULT';
/**
 * INSPECTING — осмотр (первая часть работ, деталь ещё может быть в пути);
 * FINDING — осмотр закончен, ждём, что скажет инженер с телефоном;
 * PENDING — предложено отложить по MEL, ждём решения MCC;
 * DECIDED — решение принято
 */
export type MccPhase = 'INSPECTING' | 'FINDING' | 'PENDING' | 'DECIDED';

export interface MccReview {
  phase: MccPhase;
  /** До какой отметки работ идёт осмотр, сим-секунды работ */
  inspectSec: number;
  /** Сколько реальных секунд ждём ответа (инженера или MCC): на паузе модели не идёт */
  waitSec: number;
  finding?: MccFinding;
  /** Кто сообщил: id инженера; 'auto' — инженер без телефона в модели; 'timeout' — нет ответа */
  findingBy?: string;
  findingNote?: string;
  findingAtSimSec?: number;
  /** Что предлагает система и почему */
  proposal?: { decision: MccDecision; reason: string };
  decision?: MccDecision;
  /** Логин начальника смены, 'engineer' — устраняет на месте, 'timeout' — нет решения MCC, 'regulation' — MCC выключен в регламенте */
  decidedBy?: string;
  decidedAtSimSec?: number;
  comment?: string;
  /** Отсрочка: пункт MEL, процедуры (M)/(O) выполнены, плакард INOP, срок */
  melRef?: string;
  procedures?: { m: boolean; o: boolean };
  placard?: boolean;
  dueAtMs?: number;
  /** Какую деталь не стали ждать: для записи об отсрочке */
  partName?: string;
}

/** Чем закрыт вызов, если не обычным устранением */
export type TaskClosure = 'DEFERRED' | 'NO_FAULT';

/** Отложенный дефект: открыт на борту до устранения в срок по категории MEL */
export interface DeferredDefect {
  id: string;
  taskId: string;
  tailNumber?: string;
  aircraftType: string;
  standLabel: string;
  faultId?: string;
  ata?: string;
  defectLabel: string;
  mel: MelCategory;
  melRef: string;
  procedures: { m: boolean; o: boolean };
  placard: boolean;
  partName?: string;
  comment?: string;
  openedAtSimSec: number;
  openedAtMs: number;
  dueAtMs: number;
  decidedBy: string;
}

/**
 * Модель сотрудника инженерно-технического персонала (ИТП) ОТО
 */
export interface Worker {
  /** Уникальный табельный номер / ID */
  id: string;
  /** ФИО авиатехника, коротко: «Иванов И. И.» — на карте и в списках */
  name: string;
  /** Полностью: «Иванов Иван Иванович» (у принятых через «Смену»; у сгенерированных — нет) */
  fullName?: string;
  /** Должность; не задана — по категории */
  position?: string;
  /** Рабочий телефон; не задан — показывается служебный номер демонстрации */
  phone?: string;
  /** Категория специальности */
  category: Category;
  /** Код квалификации (B1, B2, A) */
  categoryCode: CategoryCode;
  /** Текущий статус готовности/работы */
  status: WorkerStatus;
  /** База приписки (ПТО) */
  baseId: string;
  /** Текущая координата X (0..100) */
  x: number;
  /** Текущая координата Y (0..100) */
  y: number;
  /** Закрепленный тип транспорта */
  vehicle: VehicleType;
  /** ID текущей выполняемой задачи (если назначен) */
  currentTaskId?: string;
  /** Живая сессия в PWA инженера (/engineer) или реальный трекинг GPS */
  isLiveSession?: boolean;
  /** Массив путевых точек запланированного маршрута по графу */
  pathWaypoints?: { x: number; y: number }[];
  /** Геопозиция с телефона. live — точки идут; иначе позиция досчитывается по маршруту */
  gps?: { live: boolean; accuracyM: number; relative?: boolean; lastAt?: number };
  /** Скорость перемещения (% пройденного пути за 1 сим-секунду) */
  pathSpeedPctPerSimSec?: number;
  /** Индекс текущего преодолеваемого сегмента маршрута */
  currentSegmentIndex?: number;
  /** Оставшееся время сбора инструмента/посадки (в сим-секундах) */
  boardingSecRemaining?: number;
  /** Стоянка патрулирования/дежурства */
  dutyStandId?: string | null;
  /** Предпочтение находиться в патруле, а не на базе */
  isPatrolPreference?: boolean;
  /** Перетащен диспетчером и идёт на базу; пока идёт — свободен и может получить вызов */
  homingToBase?: boolean;
  /** Общее число вызовов за смену (для балансировки нагрузки/усталости) */
  dispatchedCount?: number;
  /** Движение агента поставлено на паузу (п. 3.1 ТЗ ИТ-2026: остановка без сброса маршрута) */
  movementPaused?: boolean;
  /** Флаг экстренного вызова AOG (включает проблесковый маяк на спецмашине) */
  isEmergency?: boolean;
  /** Автопарк, с которого взят спецавтомобиль из общего пула (вернуть после работ) */
  borrowedVehicleFrom?: string;
  /** Тип спецтранспорта, взятого из автопарка */
  borrowedVehicleKind?: VehicleKind;
  /** Номер взятой машины на автопарке: по нему позывной (services/vehicleRoster) */
  borrowedVehicleNo?: number;
  /** Своя служебная машина оставлена на автопарке, пока сотрудник на спецтехнике */
  ownVehicleParked?: boolean;
  /**
   * Своя машина ждёт у портала МТК (id вершины портала): сотрудник переехал на другую
   * сторону поездом, машины в тоннеле нет. Пока так — он пеший, домой едет от портала
   */
  carAtMtk?: string;
  /** Уведомление о вызове отправлено, сотрудник еще не подтвердил — движение не начато */
  awaitingAck?: boolean;
  /** Сотрудник отказался от вызова и недоступен для назначений до этого момента (сим-секунды) */
  unavailableUntilSimSec?: number;
  /**
   * Допуски на типы ВС со сроком действия отметки (type rating).
   * Не задано — ограничений по типам ВС нет.
   */
  ratings?: AircraftRating[];
  /** Допуски организации по ТО согласно ФАП-285 (гонка, бороскопия, NDT и т.д.) */
  authorizations?: CompanyAuthorization[];
  /** Табельный номер: по нему внешние системы находят сотрудника */
  employeeNumber?: string;
  /** На вызовы отвечает внешнее устройство через API, а не модель */
  externalAck?: boolean;
  /** Своя скорость пешком в ясный день, км/ч; 0 или нет — как в регламенте. Погода и ночь меняют её в той же пропорции */
  walkKmH?: number;
  /** Не на смене: на карте виден, вызовы не получает */
  offShift?: boolean;
  /** ЧС: укрытие, куда идёт или где находится сотрудник из зоны; до отбоя вызовов не получает */
  emergencyShelter?: string;
  /** Отклонение от утверждённой траектории маршрута (в метрах) — для контроля аномалий процесса (критерий 6.2.1) */
  routeDeviationMeters?: number;
  /** Состояние GPS-сигнала/телеметрии инженера: OK, LOST, OUTDATED */
  gpsState?: 'OK' | 'LOST' | 'OUTDATED';
  /** Движение заблокировано/остановлено на перроне (помеха, руление ВС) */
  isStalledOnApron?: boolean;
}

/** Статус уведомления сотруднику о вызове */
export type CrewNotificationStatus = 'SENT' | 'ACCEPTED' | 'DECLINED' | 'CANCELLED';

/**
 * Уведомление сотруднику о назначении на вызов (канал: корпоративный
 * мессенджер / мобильное приложение инженера). Формируется системой в момент
 * назначения; сотрудник подтверждает выезд («Принял») или отказывается.
 */
export interface CrewNotification {
  id: string;
  taskId: string;
  workerId: string;
  workerName: string;
  categoryCode: CategoryCode;
  standLabel: string;
  aircraftType: string;
  defectLabel: string;
  priority: TaskPriority;
  /** Расчетное время в пути, мин */
  etaMinutes: number;
  distanceMeters: number;
  /** Способ перемещения («Пешком», «Спецавтомобиль», «Через Автопарк-2») */
  vehicleLabel: string;
  /** Откуда выдвигается сотрудник */
  startLocationText: string;
  /** Маршрут по дорожному графу (координаты 0..100) */
  waypoints: { x: number; y: number }[];
  status: CrewNotificationStatus;
  /** Время отправки уведомления (сим-секунды) */
  sentAtSimSec: number;
  /** Время ответа сотрудника = время убытия при подтверждении (сим-секунды) */
  respondedAtSimSec?: number;
  /** Когда симулированный сотрудник подтвердит сам, если не ответить вручную */
  autoAckAtSimSec: number;
  /** Почему вызов снят с сотрудника: «отказ от вызова», «нет ответа…», причина диспетчера */
  closeReason?: string;
  /** Что делать с деталью: забрать на складе по пути или ждать шаттл у борта */
  partNote?: string;
  /**
   * Вызов стал AOG, когда инженер уже был на нём: когда (сим-секунды) и кто объявил.
   * Тревога звучит у остальных из бригады; у объявившего этого поля нет — сам себе он не сигналит
   */
  aogRaisedAtSimSec?: number;
  aogRaisedBy?: string;
  /** Вызов закрыт без устранения: отложен по MEL или дефект не подтвердился — инженеру «вы свободны» */
  closure?: TaskClosure;
}

/**
 * Член бригады, назначенный на выполнение конкретной задачи
 */
export interface TaskCrewMember {
  /** ID назначенного специалиста */
  workerId: string;
  /** ФИО специалиста */
  workerName: string;
  /** Квалификация (B1, B2, A) */
  categoryCode: CategoryCode;
  /** Название точки старта (база или текущая стоянка) */
  startLocationText: string;
  /** Длина маршрута по дорожному графу в метрах */
  distanceMeters: number;
  /** Способ передвижения */
  vehicle: VehicleType;
  /** Текстовое описание транспорта ("Спецавтомобиль ПТО", "Пеший ход") */
  vehicleLabel: string;
  /** Расчетное время прибытия к борту в минутах (ETA) */
  etaMinutes: number;
  /** Геометрические путевые точки траектории движения */
  waypoints: { x: number; y: number }[];
  /** Автопарк, где пеший сотрудник берет спецавтомобиль по пути к ВС */
  viaParkingId?: string;
  /** Тип спецтранспорта, взятого из автопарка */
  borrowedVehicleKind?: VehicleKind;
  /** Маршрут через МТК поездом: своя машина остаётся у этого портала (id вершины) */
  leavesCarAtMtk?: string;
  /** Маршрут забирает свою машину, ждавшую у портала МТК: дальше сотрудник за рулём */
  reclaimsCarAtMtk?: boolean;
  /** Отметка о фактическом прибытии на место стоянки */
  hasArrived?: boolean;
}

/** Деталь, без которой работы на борту не начать */
export interface TaskPart {
  /** Что нужно: «блок инерциальной навигации (ADIRU)» */
  name: string;
}

/**
 * План доставки детали к борту. Ядро выбирает быстрейший из вариантов:
 *   VIA_STORE — один из бригады заходит на склад ЗИП по пути к борту;
 *   COURIER   — бригада идёт к борту напрямую, деталь параллельно везёт шаттл ЗИП;
 *   NONE      — маршрута к складу нет, работы начинаются без ожидания детали.
 * Готовность к работам = позднейшее из «бригада у борта» и «деталь у борта».
 */
export interface PartPlan {
  /** VIA_STORE — несёт инженер; COURIER — везёт шаттл; QUEUED — ждём свободный шаттл; ORDER — нет на складах, ждём поставку; NONE — маршрута нет */
  mode: 'VIA_STORE' | 'COURIER' | 'QUEUED' | 'ORDER' | 'NONE';
  /** Позиция склада: деталь, а если вызову нужен только комплект — комплект */
  partName: string;
  /** Комплект оснастки, который едет вместе с деталью (или один) */
  toolName?: string;
  storeId?: string;
  storeLabel?: string;
  /** Кто из бригады несёт деталь (VIA_STORE) */
  carrierWorkerId?: string;
  carrierName?: string;
  /** Какой шаттл везёт деталь (COURIER) */
  courierId?: string;
  courierLabel?: string;
  /** Через сколько минут деталь у борта */
  partEtaMin: number;
  /** Через сколько минут у борта вся бригада */
  crewEtaMin: number;
  /** Готовность к работам: max(бригада, деталь), мин */
  readyEtaMin: number;
  /** Готовность при другом варианте доставки; null — другого варианта не было */
  alternativeEtaMin: number | null;
  /** Деталь у борта */
  delivered: boolean;
  /** Почему выбран этот вариант — для диспетчера и журнала */
  explanation: string;
  /** Когда план составлен (сим-секунды) */
  plannedAtSimSec: number;
  /** План пересмотрен на ходу: освободился шаттл, и он оказался быстрее */
  replanned?: boolean;
}


/**
 * Временное закрытие на смене (NOTAM, ремонт покрытия, снегоочистка, разлив, FOD, буксировка).
 * ROAD: targets — участки дорог (ключи рёбер графа Шереметьево или id соединений своей схемы);
 * STAND: targets — стоянки. Срока нет — действует, пока не откроют вручную.
 */
/** Кого касается ограничение участка: всех, только транспорт или только пеших */
export type ClosureFor = 'ALL' | 'VEHICLE' | 'WALK';

export interface Closure {
  id: string;
  kind: 'ROAD' | 'STAND';
  targets: string[];
  /** Для участка дороги: кого не пускать. Нет поля — для всех (стоянка закрывается для всех) */
  for?: ClosureFor;
  /** Что закрыто, словами: «Участок у стоянки 32», «Стоянка 105» */
  label: string;
  reason: string;
  fromSimSec: number;
  untilSimSec?: number;
  /** Источник данных: радар A-SMGCS (ASTERIX Cat 011/012), трекеры ГЛОНАСС, NOTAM или ручной ввод */
  source?: 'A_SMGCS' | 'GLONASS_TELEMATICS' | 'NOTAM' | 'MANUAL';
  /** Дополнительные параметры источника (протокол, идентификаторы треков, телематика) */
  sourceDetail?: Record<string, any>;
}

/** Вид чрезвычайной ситуации на аэродроме */
export type EmergencyKind = 'AIR' | 'FIRE' | 'BOMB' | 'STORM';

/**
 * Где действует ЧС: весь аэродром, северный или южный комплекс Шереметьево,
 * или круг вокруг точки (x, y — проценты карты, радиус в метрах)
 */
export type EmergencyZone =
  | { kind: 'ALL' }
  | { kind: 'NORTH' }
  | { kind: 'SOUTH' }
  | { kind: 'CIRCLE'; x: number; y: number; radiusM: number };

/** Перекличка: где каждый сотрудник из зоны ЧС */
export type EmergencyRollState = 'EN_ROUTE' | 'SHELTERED';

export interface EmergencyRollEntry {
  workerId: string;
  workerName: string;
  /** Укрытие: база ПТО, ангар или автопарк */
  shelterId: string;
  shelterLabel: string;
  state: EmergencyRollState;
  /** Сотрудник с телефоном: в укрытии считается, когда сам отметился или телефон на месте */
  phone: boolean;
  /** Получил тревогу на телефоне («Принял, иду в укрытие») */
  ackSimSec?: number;
  shelteredSimSec?: number;
  /** Где был, когда объявили: для поиска не отвечающих */
  fromX: number;
  fromY: number;
}

export interface Emergency {
  id: string;
  kind: EmergencyKind;
  /** «Воздушная опасность», «Пожар» … */
  label: string;
  zone: EmergencyZone;
  /** Подробности от диспетчера: «сигнал «Ковёр» от РП», «разлив у стоянки 32» */
  reason?: string;
  declaredSimSec: number;
  /** Все из зоны в укрытии */
  allShelteredSimSec?: number;
  clearedSimSec?: number;
  roll: EmergencyRollEntry[];
  /** Вызовов в зоне на паузе на момент отбоя */
  heldTasks?: number;
}

/** Кого система предлагает снять с плановой работы ради критичного вызова */
export interface CascadeProposal {
  workerId: string;
  workerName: string;
  lowTaskId: string;
  lowStandLabel: string;
  /** Сколько плановой работы уже выполнено, % */
  progressPct: number;
  /** Через сколько минут инженер будет у критичного борта */
  etaMinutes: number;
  /** Ремонт уже начат (осмотр позади): снять можно только решением начальника смены */
  repairStarted?: boolean;
}

/**
 * Заявка на оперативное техническое обслуживание (ОТО) воздушного судна
 */
/** Статус жизненного цикла вызова/заявки */
export type TaskStatus = 'QUEUED' | 'DISPATCHED' | 'WORKING' | 'AWAITING_CLOSE' | 'COMPLETED';

export interface OtoTask {
  /** Номер заявки во внешней системе (ТОиР, ЦУП): приходит через API и возвращается в событиях */
  externalRef?: string;
  /** Рейс, если его сообщила внешняя система */
  flight?: string;
  /** Заявка, из которой создан вызов */
  requestId?: string;
  /** Уникальный номер заявки (например, "TASK-1042") */
  id: string;
  /** Деталь со склада ЗИП, без которой работы не начать; null — диспетчер указал, что не нужна */
  part?: TaskPart | null;
  /** Комплект оснастки со склада ЗИП: после работ возвращается на склад, не списывается */
  tool?: TaskPart | null;
  /** Как деталь попадает к борту (составляется при назначении бригады) */
  partPlan?: PartPlan;
  /** ID стоянки ВС */
  standId: string;
  /** Номер стоянки (например, "104") */
  standLabel: string;
  /** Тип воздушного судна */
  aircraftType: string;
  /** Бортовой номер: борт не привязан к стоянке, номер и тип указываются в вызове */
  tailNumber?: string;
  /** Диспетчер выбрал не предложенного: кого при создании вызова (начальник смены) */
  pinnedWorkerId?: string;
  /** Почему система была переопределена: обязательна при ручном выборе, видна в карточке и журнале */
  overrideReason?: string;
  /** Полуавтомат: вызов создан и ждёт, пока диспетчер одобрит бригаду; ядро его не разбирает */
  awaitingApproval?: boolean;
  /** Кто одобрил бригаду в полуавтомате и как: как предложила система или со своими правками */
  approval?: { by: string; device?: string; atSimSec: number; edited: boolean; crewSize: number };
  /** Кто создал вызов: логин, роль и отпечаток устройства (ставит сервер) */
  createdBy?: { login: string; role?: string; device?: string };
  /** Время работы алгоритма назначения (мс) */
  algoDurationMs?: number;
  /** Предложение снять инженера с плановой работы, ждёт решения начальника смены */
  cascadeProposal?: CascadeProposal;
  /** Начальник подтвердил снятие этого инженера: выполняется на ближайшем подборе */
  cascadeApprovedWorkerId?: string;
  /** Кого начальник снимать отказался: повторно не предлагаются */
  cascadeDeclinedWorkerIds?: string[];
  /** Основная категория дефекта */
  categoryCode: CategoryCode;
  /** Текстовое название категории (например, "B1 — Двигатели и планер") */
  categoryLabel: string;
  /** Наименование дефекта по главе ATA (например, "ATA 32: Отказ датчика выпуска шасси") */
  defectLabel?: string;
  /** Идентификатор неисправности из каталога */
  faultId?: string;
  /** Специализация инженера по каталогу */
  specialization?: EngineerSpecialization;
  /** Требуемый тип спецтранспорта */
  requiredVehicle?: VehicleKind;
  /** Флаг отсутствия требуемого спецтранспорта в автопарках */
  noVehicle?: boolean;
  /** Флаг отсутствия проезда к стоянке из-за перекрытия дорог */
  noRoute?: boolean;
  /** Приоритет заявки: AOG, URGENT или ROUTINE */
  priority: TaskPriority;
  /** Приоритет до объявления AOG: «снять AOG» возвращает вызов к нему */
  basePriority?: TaskPriority;
  /** Журнал смены приоритета: кто и когда объявил или снял AOG */
  priorityLog?: PriorityChange[];
  /** Вызов отменён диспетчерской: когда (часы симуляции) и почему. Запись остаётся в истории смены */
  cancelledAtSimSec?: number;
  cancelReason?: string;
  /** Текущий статус заявки */
  status: TaskStatus;
  /** Время перехода в статус ожидания одобрения закрытия диспетчером */
  awaitingCloseAtSimSec?: number;
  /** Фиксация одобрения закрытия диспетчером / CRS */
  closeApproval?: { by: string; device?: string; atSimSec: number; note?: string };
  /** Запись / причина / замечания, указанные инженером у борта */
  engineerNote?: string;
  /** Регламентный состав бригады, требуемый под данную задачу */
  requiredCrew?: CrewRequirement[];
  /** Фактически назначенные члены бригады */
  crew: TaskCrewMember[];
  /** Число инженеров, уже прибывших к борту */
  arrivedCount: number;
  /** Время прибытия последнего члена бригады (критический путь ETA) */
  maxEtaMinutes: number;
  /** Прогресс транзита бригады к борту (0..100%, монотонно не убывает) */
  transitProgressPct?: number;
  /** Оценка ETA интуитивным методом диспетчера ("ближайший свободный") для сравнения */
  intuitiveEtaMinutes?: number;
  /** Дистанция по прямой интуитивного метода */
  intuitiveDistanceMeters?: number;
  /** Норматив SLA по прибытию (стандарт: 15.0 минут) */
  slaLimitMinutes: number;
  /** Укладывается ли системный ETA в SLA 15 минут */
  withinSla: boolean;
  /** Эскалация начальнику смены: регламент недостижим или нет допущенных (см. core/escalation) */
  escalation?: Escalation;
  /** Кого и почему снял с вызова диспетчерский персонал (журнал для карточки и аудита) */
  removedWorkers?: { workerId: string; workerName: string; reason: string; atSimSec: number }[];
  /** Время создания заявки в формате HH:MM */
  createdAt: string;
  /** Накопленное время ожидания в очереди в сим-секундах */
  elapsedQueueSec?: number;
  /** Накопленное время нахождения бригады в пути в сим-секундах */
  elapsedTransitSec?: number;
  /** Фактическое время проведения работ на борту в сим-секундах */
  elapsedWorkSec: number;
  /** Нормативная длительность работ в сим-секундах (по умолчанию 120 с) */
  targetWorkSec: number;
  /** ID зарезервированного инженера (механизм lookahead диспетчера) */
  reservedWorkerId?: string;
  /** Понятная причина нахождения в очереди для оператора (Explainable AI) */
  waitingReason?: string;
  /** Вызов на паузе из-за ЧС: норматив прибытия не идёт, после отбоя вызов снова в подборе */
  emergencyHold?: boolean;
  /**
   * Вызов ждёт деталь без бригады: после осмотра инженеров отпустили, к приходу детали вызов
   * снова в подборе (норматив прибытия считается заново от этого момента)
   */
  partHold?: boolean;
  /** Сколько вызов простоял на паузе ЧС, сек: в норматив не входит */
  emergencyPauseSec?: number;
  /**
   * Паузы ЧС по вызову: с какого по какой момент и почему. После отбоя createdAtSimSec — отсчёт
   * норматива (сдвинут на паузу), а настоящее время вызова — reportedAtSimSec
   */
  emergencyPauses?: { fromSimSec: number; toSimSec: number; label: string }[];
  reportedAtSimSec?: number;
  /** Время создания по часам симуляции (в секундах от старта) */
  createdAtSimSec?: number;
  /** Время выезда бригады по часам симуляции */
  startedAtSimSec?: number;
  /** Вся бригада у борта (часы симуляции) */
  arrivedAtSimSec?: number;
  /** Начало работ на борту: бригада подтвердила вызов и деталь у борта */
  workStartedAtSimSec?: number;
  /** Время завершения работ по часам симуляции */
  completedAtSimSec?: number;
  completedAtMs?: number;
  /** Глава ATA неисправности из каталога («32», «79») */
  ata?: string;
  /** Категория MEL, если дефект можно отложить; не задано — отложить нельзя */
  mel?: MelCategory;
  /** Осмотр и решение по дефекту (MCC): есть, если в регламенте включено решение MCC */
  mcc?: MccReview;
  /** Закрыт без устранения: отложен по MEL или дефект не подтвердился */
  closure?: TaskClosure;
  /** Сценарий задаёт, что найдёт при осмотре инженер без телефона (по умолчанию дефект подтверждается) */
  scriptedFinding?: MccFinding;
  /** Режим экстренной сирены AOG */
  isEmergency?: boolean;
  /** Время суток в момент создания вызова (метка для журнала) */
  dayPart?: DayPart;
  /** Оплаченное время бригады, сим-секунды: с выезда до конца работ */
  paidSec?: number;
  /** Из них отработано ночью — оплачивается по тарифу ×1.2 */
  nightPaidSec?: number;
}

/** Данные всплывающей подсказки (Tooltip) на интерактивной карте */
export interface HoverTooltipData {
  type: 'STAND' | 'FACILITY' | 'WORKER';
  title: string;
  subtitle: string;
  details: { label: string; value: string }[];
  /** Кто сейчас на этой базе; пустой список — на базе никого */
  people?: { name: string; code: string }[];
  x: number;
  y: number;
}

/**
 * Запись аналитики диспетчеризации:
 * Служит для прозрачного сравнения алгоритма LineOps с baseline («интуитивный ближайший диспетчер»)
 * на одном и том же вызове.
 */
export interface DispatchStat {
  /** ID заявки */
  taskId: string;
  /** Номер стоянки */
  standLabel: string;
  /** Квалификация дефекта */
  categoryCode: CategoryCode;
  /** Название неисправности */
  defectLabel?: string;
  /** Расчетное время прибытия интуитивного метода (минуты) */
  intuitiveEtaMinutes: number;
  /** Расчетное время прибытия алгоритма LineOps (минуты) */
  systemEtaMinutes: number;
  /** Пройденное расстояние интуитивного метода (метры) */
  intuitiveDistanceMeters: number;
  /** Пройденное расстояние по оптимизированному маршруту (метры) */
  systemDistanceMeters: number;
  /** Сэкономленные минуты простоя ВС (intuitiveEta - systemEta) */
  savedMinutes: number;
  /** Уложился ли алгоритм LineOps в норматив SLA 15 минут */
  within15: boolean;
  /** Уложился ли базовый метод в норматив SLA 15 минут */
  baselineWithin15: boolean;
  /** Размер бригады (1 — одиночный специалист) */
  crewSize?: number;
  /** Аудит: выбранный сотрудник не дольше любого другого доступного кандидата */
  auditOk?: boolean;
  /** Аудит: ETA лучшего доступного кандидата по правилу уровней квалификации */
  fastestAvailableEta?: number;
  /** Аудит: число рассмотренных доступных кандидатов */
  candidateCount?: number;
  /** Интуитивный выбор диспетчера недопустим (нет допуска на тип ВС / истек срок / не та категория) */
  intuitiveInadmissible?: boolean;
  /** Причина недопустимости интуитивного выбора */
  intuitiveInadmissibleReason?: string;
  /** Время работы алгоритма назначения (мс) */
  algoDurationMs?: number;
  /** Дата/время фиксации назначения */
  createdAt: string;
}
