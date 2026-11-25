import { EventFeed } from './integration/feed.mjs';
import { ShiftScheduler } from './scheduler.mjs';
import { silentLogger } from './log.mjs';
import { noopMetrics } from './metrics.mjs';
/**
 * Хост смены: ядро LineOps работает на сервере и является единственным
 * источником истины.
 *
 *   — часы идут здесь, независимо от того, открыта ли хоть одна вкладка;
 *   — диспетчерские и телефоны инженеров присылают команды и получают
 *     состояние (push по WebSocket, без опроса);
 *   — каждая принятая команда пишется в журнал, каждое решение назначения —
 *     в таблицу решений, раз в несколько секунд сохраняется снимок смены;
 *   — отклонённая команда тоже остаётся в журнале смены (command_rejected):
 *     кто, что пытался сделать и почему нельзя.
 *
 * Модуль не знает про сокеты и HTTP: клиент — объект с методом send, а ядро
 * передаётся снаружи (createEngine / restoreEngine). Поэтому правила доступа
 * и журналирование проверяются обычными тестами.
 */

export const ROLES = { DISPATCHER: 'DISPATCHER', SHIFT_LEAD: 'SHIFT_LEAD', ENGINEER: 'ENGINEER' };

const isDesk = role => role === ROLES.DISPATCHER || role === ROLES.SHIFT_LEAD;
/**
 * История смены (до 1000 вызовов, ~1,5 МБ) — самая тяжёлая часть снимка. Изменившаяся уходит не чаще
 * раза в HISTORY_MIN_MS (под потоком вызовов она меняется постоянно), неизменившаяся — раз в HISTORY_EVERY_MS.
 * Текущие вызовы всё равно идут в каждом снимке в tasks, поэтому экран от этого не отстаёт.
 */
const HISTORY_MIN_MS = 3000;
const HISTORY_EVERY_MS = 30_000;
/** Без подтверждения снимка дольше этого шлём следующий: потерявшийся ответ не должен остановить экран */
const ACK_WAIT_MS = 5000;
const SLOW_ACK_MS = 500;
/** Маршрут нужен только по живому уведомлению; журнал закрытых — это 120 записей по сотне точек */
const lightNote = n => (n.status === 'SENT' || n.status === 'ACCEPTED' || !n.waypoints?.length ? n : { ...n, waypoints: [] });

/**
 * Оптимизированные сигнатуры структур с кешированием через WeakMap для изоляции смен:
 * избегаем создания сотен промежуточных массивов, замыканий и JSON.stringify
 * на каждом такте при 20х ускорении симуляции.
 */
const partsStockCache = new WeakMap();
const partsStockSig = stock => {
  if (!stock) return '';
  if (partsStockCache.has(stock)) return partsStockCache.get(stock);
  const sig = JSON.stringify(stock);
  partsStockCache.set(stock, sig);
  return sig;
};

const faultCatalogCache = new WeakMap();
const memoFaultCatalogSig = (catalog, legacy) => {
  if (!catalog) return `legacy:${(legacy ?? []).length}`;
  if (faultCatalogCache.has(catalog)) return faultCatalogCache.get(catalog);
  const sig = faultCatalogSig(catalog, legacy);
  faultCatalogCache.set(catalog, sig);
  return sig;
};

const tasksSig = tasks => {
  if (!tasks || !tasks.length) return '';
  let out = '';
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (i > 0) out += '|';
    out += t.id + ':' + t.status + ':' + t.priority + ':' + t.arrivedCount + ':';
    const crew = t.crew;
    if (crew && crew.length) {
      for (let j = 0; j < crew.length; j++) {
        if (j > 0) out += ',';
        out += crew[j].workerId;
      }
    }
    out += ':';
    const req = t.requiredCrew;
    if (req && req.length) {
      for (let j = 0; j < req.length; j++) {
        if (j > 0) out += ',';
        out += req[j].categoryCode + req[j].count;
      }
    }
    out += ':' + (t.targetWorkSec ?? '') + ':' + (t.waitingReason ? t.waitingReason.length : 0) + ':' + (t.partPlan?.mode ?? '') + ':' + (t.partPlan?.delivered ?? '');
  }
  return out;
};

const workersSig = workers => {
  if (!workers || !workers.length) return '';
  let out = '';
  for (let i = 0; i < workers.length; i++) {
    const w = workers[i];
    if (i > 0) out += '|';
    out += w.status + ':' + w.vehicle + ':' + (w.currentTaskId ?? '') + ':' + (w.awaitingAck ? '1' : '0') + ':' + (w.offShift ? '1' : '0') + ':' + (w.gps ? (w.gps.live ? 'G' : 'g') : '');
  }
  return out;
};

const notificationsSig = notifications => {
  if (!notifications || !notifications.length) return '';
  let out = '';
  for (let i = 0; i < notifications.length; i++) {
    out += notifications[i].status[0];
  }
  return out;
};

const couriersSig = couriers => {
  if (!couriers || !couriers.length) return '';
  let out = '';
  for (let i = 0; i < couriers.length; i++) {
    if (i > 0) out += ',';
    out += couriers[i].status + ':' + (couriers[i].taskId ?? '');
  }
  return out;
};

const requestsSig = requests => {
  if (!requests || !requests.length) return '';
  let out = '';
  for (let i = 0; i < requests.length; i++) {
    if (i > 0) out += ',';
    out += requests[i].id + ':' + requests[i].status;
  }
  return out;
};

/**
 * Что на экране меняется не само по себе: вызовы, бригады, статусы. Пока это не изменилось, клиенту
 * хватает короткого такта {t:'tick'}: часы и координаты, ~1 КБ против ~40 КБ сжатого снимка.
 * На линии в 50 КБ/с иначе больше одного снимка в секунду не пролезает, и люди на карте идут рывками.
 */
const structureSigOf = state => [
  state.simSpeed, state.isPaused, state.weatherMode, state.dayPart, state.airfieldMode, state.activeScenarioName ?? '',
  tasksSig(state.tasks),
  workersSig(state.workers),
  notificationsSig(state.notifications),
  couriersSig(state.couriers),
  partsStockSig(state.partsStock),
  requestsSig(state.requests),
  memoFaultCatalogSig(state.faultCatalog, state.customFaults)
].join('#');
/** Правки каталога без полного JSON: смена состава бригады и скрытие тоже меняют подпись */
const faultCatalogSig = (catalog, legacy) => {
  if (!catalog) return `legacy:${(legacy ?? []).length}`;
  const overrides = Object.entries(catalog.overrides ?? {}).map(([id, p]) =>
    `${id}:${p.name ?? ''}:${p.ata ?? ''}:${p.category ?? ''}:${p.priority ?? ''}:${p.requiredVehicle === null ? '-' : p.requiredVehicle ?? ''}:${p.workSec ?? ''}:${p.part?.name ?? (p.part === null ? '-' : '')}:${p.mel ?? ''}:${p.keywords?.length ?? ''}:${p.hidden ? 1 : 0}:${(p.requiredCrew ?? []).map(r => `${r.categoryCode}${r.count}`).join('')}`).join(',');
  const custom = (catalog.custom ?? []).map(f => `${f.id}:${f.name}:${f.ata}:${f.category}:${f.priority}:${f.workSec}:${f.requiredVehicle ?? ''}:${(f.requiredCrew ?? []).map(r => `${r.categoryCode}${r.count}`).join('')}`).join(',');
  return `${overrides}|${custom}`;
};
/**
 * Путь сотрудника на вызове и путь в его уведомлении — те же точки, что у него в бригаде вызова:
 * в снимке остаётся одна копия, клиент восстанавливает остальные (useRemoteShift, restoreRoutes)
 */
function compactRoutes(light) {
  const routes = new Map();
  for (const t of (light.tasks || [])) for (const m of (t.crew || [])) if (m.waypoints?.length) routes.set(m.workerId, m.waypoints);
  const same = (a, b) => a.length === b.length && r3(a[0]?.x) === r3(b[0]?.x) && r3(a.at(-1)?.y) === r3(b.at(-1)?.y);
  return {
    ...light,
    routesCompact: true,
    tasks: (light.tasks || []).map(t => ({
      ...t,
      elapsedQueueSec: Math.round(t.elapsedQueueSec ?? 0),
      elapsedTransitSec: Math.round(t.elapsedTransitSec ?? 0),
      elapsedWorkSec: Math.round(t.elapsedWorkSec ?? 0)
    })),
    workers: (light.workers || []).map(w => {
      const r = routes.get(w.id);
      const isSame = r && w.pathWaypoints && same(r, w.pathWaypoints);
      const base = {
        ...w,
        x: r3(w.x),
        y: r3(w.y)
      };
      if (isSame) return { ...base, pathWaypoints: undefined, pathFromCrew: true };
      if (w.pathWaypoints?.length) return { ...base, pathWaypoints: w.pathWaypoints.map(p => ({ x: r3(p.x), y: r3(p.y) })) };
      return base;
    }),
    couriers: (light.couriers || []).map(c => ({
      ...c,
      x: r3(c.x),
      y: r3(c.y),
      ...(c.pathWaypoints?.length ? { pathWaypoints: c.pathWaypoints.map(p => ({ x: r3(p.x), y: r3(p.y) })) } : {}),
      ...(c.loadSecRemaining != null ? { loadSecRemaining: Math.round(c.loadSecRemaining * 10) / 10 } : {})
    })),
    notifications: (light.notifications || []).map(n => {
      const r = routes.get(n.workerId);
      return r && n.waypoints?.length && same(r, n.waypoints) ? { ...n, waypoints: [] } : n;
    })
  };
}
const r3 = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0);
export const tickOf = (state, rev) => ({
  t: 'tick', rev, sim: Math.round(state.simClockSec), speed: state.simSpeed,
  w: (state.workers || []).map(w => [w.id, r3(w.x), r3(w.y), w.currentSegmentIndex ?? null]),
  k: (state.tasks || []).filter(t => t.status !== 'COMPLETED').map(t => [t.id, Math.round(t.elapsedQueueSec ?? 0), Math.round(t.elapsedTransitSec ?? 0), Math.round(t.elapsedWorkSec ?? 0)]),
  // Номер отрезка и остаток погрузки обязательны: без них клиент считает ход от старых данных и маркер скачет назад
  c: (state.couriers || []).map(c => [c.id, r3(c.x), r3(c.y), c.currentSegmentIndex ?? null, Math.round((c.loadSecRemaining ?? 0) * 10) / 10])
});

/** Динамическая подпись координат и таймеров для подавления холостых тактов */
const tickDynamicSig = state => {
  let s = `${state.simSpeed}:`;
  const w = state.workers;
  if (w && w.length) {
    for (let i = 0; i < w.length; i++) {
      const item = w[i];
      s += `${item.id}:${r3(item.x)},${r3(item.y)},${item.currentSegmentIndex ?? ''};`;
    }
  }
  s += '|';
  const tasks = state.tasks;
  if (tasks && tasks.length) {
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      if (t.status !== 'COMPLETED') {
        s += `${t.id}:${Math.round(t.elapsedQueueSec ?? 0)},${Math.round(t.elapsedTransitSec ?? 0)},${Math.round(t.elapsedWorkSec ?? 0)};`;
      }
    }
  }
  s += '|';
  const c = state.couriers;
  if (c && c.length) {
    for (let i = 0; i < c.length; i++) {
      const item = c[i];
      s += `${item.id}:${r3(item.x)},${r3(item.y)},${item.currentSegmentIndex ?? ''},${Math.round((item.loadSecRemaining ?? 0) * 10) / 10};`;
    }
  }
  return s;
};

/** Полный снимок: при изменении — не чаще этих интервалов (обычная связь / на 20x / слабая), и в любом случае раз в FULL_EVERY_MS */
const FULL_MIN_MS = 250;
const FULL_MIN_FAST_MS = 1200;
const FULL_MIN_SLOW_MS = 1500;
const FULL_EVERY_MS = 4000;
/** Адаптивная частота тактов: для медленных клиентов и клиентов с забитым сокетом рейт снижается до 800-1200 мс */
const TICK_MIN_SLOW_MS = 1000;

const historySigCache = new WeakMap();
const historySigOf = state => {
  const tasks = state.allHistoricalTasks;
  if (!tasks || !tasks.length) return '0:0';
  if (historySigCache.has(tasks)) return historySigCache.get(tasks);
  let closed = 0;
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (t.status === 'COMPLETED' || t.cancelledAtSimSec != null) closed++;
  }
  const sig = `${tasks.length}:${closed}`;
  historySigCache.set(tasks, sig);
  return sig;
};

/** Команды диспетчерской; начальнику смены дополнительно — LEAD_ONLY */
const DESK_COMMANDS = new Set([
  'SET_SHIFT_OPERATOR',
  'CREATE_CALL', 'CANCEL_CALL', 'PROMOTE_AOG', 'SET_PRIORITY', 'RESPOND', 'WITHDRAW', 'UPDATE_WORKER', 'MOVE_WORKER', 'ADD_WORKER', 'REMOVE_WORKER',
  'RUN_SCENARIO', 'SET_WEATHER', 'SET_SPEED', 'SET_PAUSED', 'SET_MANUAL_ACK', 'SET_AIRFIELD', 'CONFIGURE_SHIFT', 'SET_REGULATION',
  'ADD_CLOSURE', 'CLEAR_CLOSURE', 'DECLARE_EMERGENCY', 'CLEAR_EMERGENCY', 'PLACE_PHANTOM', 'REMOVE_PHANTOM', 'REJECT_REQUEST', 'ADD_FAULT_TYPE', 'SET_PARTS_STOCK', 'FINISH_WORK', 'ARRIVED_ON_SITE',
  'APPROVE_COMPLETION', 'REJECT_COMPLETION', 'ADJUST_TASK_TIMER', 'TOGGLE_WORKER_MOVEMENT_PAUSE',
  // Находку за инженера без телефона отмечает диспетчерская (он сообщил по рации)
  'MCC_FINDING',
  // Полуавтомат: бригаду к новому вызову одобряет диспетчер — это его работа, не переопределение системы
  'APPROVE_CREW'
]);
/** Переопределение решения системы — только начальник смены (как core/roles) */
const LEAD_ONLY = new Set(['MANUAL_ASSIGN', 'UNASSIGN', 'CASCADE_DECISION', 'SET_FAULT_CATALOG', 'ADD_FAULT', 'REMOVE_FAULT', 'RESET_FAULT_CATALOG', 'SET_TASK_REQUIRED_CREW', 'SET_VEHICLE_PARK',
  // Решение MCC по дефекту: начальник смены как дежурный инженер MCC
  'MCC_DECISION']);
/** Служебные команды, которые не засоряют журнал */
const NOT_JOURNALED = new Set(['SET_MANUAL_ACK']);
/** Сколько последних номеров действий из очередей телефонов помнит смена */
const HANDLED_CIDS_MAX = 2000;
const GPS_MIN_INTERVAL_MS = 250;
/** Заявитель извне (пилот, бортпроводник, система авиакомпании): может только подать заявку */
export const REPORTER = 'REPORTER';
const REQUEST_SOURCES = new Set(['PILOT', 'CABIN_CREW', 'GROUND_STAFF', 'OCC']);
const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

/**
 * Текст к коду отказа команды. Код — для программы, текст — для человека: он
 * приходит в ack {ok:false, error, message} и показывается как есть, клиенту
 * не нужен свой словарь (тот же принцип, что у ошибок HTTP).
 */
export const COMMAND_ERROR_TEXT = {
  bad_command: 'Команда не распознана сервером',
  not_awaiting: 'Вызов уже не ждёт одобрения: бригаду назначили или его отменили',
  not_in_work: 'Вызов сейчас не в работе: закрыть можно только начатые работы',
  stale_fix: 'Точка устарела: старше 5 минут',
  bad_position: 'Точка: нужны workerId и координаты x, y или lat, lon',
  unknown_worker: 'Такого сотрудника нет в смене',
  no_georeference: 'У этого полигона нет привязки к широте и долготе: передайте x, y',
  outside_map: 'Точка вне карты аэродрома',
  forbidden: 'Недостаточно прав для этого действия',
  not_accepted: 'Сначала примите вызов: объявить AOG может только принявший его инженер',
  unknown_command: 'Сервер не знает такой команды',
  shift_lead_only: 'Действие доступно только начальнику смены',
  unknown_request: 'Заявка уже разобрана или её нет',
  bad_task: 'В вызове не хватает данных или они неверны',
  unknown_stand: 'Такой стоянки нет на аэродроме смены',
  duplicate_task: 'Вызов с таким номером уже есть',
  not_yours: 'Этот вызов назначен другому сотруднику',
  not_pending: 'На этот вызов уже есть ответ',
  not_accepted: 'Отказаться можно только от принятого вызова',
  unknown_task: 'Такого вызова нет или он уже завершён',
  stand_closed: 'Стоянка временно закрыта: вызов на неё создать нельзя',
  too_many_closures: 'Слишком много действующих закрытий',
  bad_emergency: 'ЧС: вид (воздушная опасность, пожар, предмет, гроза) и зона — весь аэродром, север, юг или круг 50–3000 м',
  emergency_active: 'ЧС уже объявлена: сначала отбой',
  no_emergency: 'Действующей ЧС нет',
  not_in_roll: 'Вас нет в перекличке этой ЧС',
  bad_priority: 'Инженер может объявить AOG по своему вызову или вернуть прежний приоритет',
  bad_speed: 'Скорость — от 0 до 100',
  bad_weather: 'Неизвестный вид погоды',
  bad_shift: 'Состав смены: целые числа от 0 до 200',
  bad_worker_update: 'Это поле сотрудника менять нельзя: диспетчерской доступны ФИО, должность, телефон, категория, база, транспорт и положение',
  bad_worker: 'Анкета сотрудника заполнена неверно: фамилия и имя буквами, категория B1, B2 или A, база, транспорт',
  unknown_worker: 'Такого сотрудника на смене нет',
  bad_phantom: 'Борт вне стоянки: точка внутри аэродрома, код PH-… и тип ВС',
  bad_regulation: 'Параметры регламента: имя параметра и число, да/нет или вариант из списка',
  bad_fault: 'Каталог: неверный id, глава ATA, категория, состав бригады, спецтехника или норматив работ',
  bad_task_crew: 'Состав бригады вызова: категории B1, B2, A и целое число от 1 до 20',
  not_inspecting: 'Осмотр по этому вызову не идёт: сообщить находку можно после прибытия к борту',
  mcc_not_ready: 'Решать рано: осмотр ещё не закончен',
  mcc_decided: 'По этому дефекту уже есть решение',
  not_deferrable: 'Отложить нельзя: пункт MEL не допускает отсрочку или борт AOG',
  mel_due_required: 'Категория MEL A: укажите срок устранения, 1–365 суток',
  bad_mcc: 'Решение MCC: устранить, отложить по MEL, AOG или «не подтвердился»; пункт MEL до 40 знаков, комментарий до 200',
  engine_error: 'Сервер не смог выполнить команду',
  rate_limited: 'Слишком много действий подряд, повторите через секунду'
};

const PRIORITIES = new Set(['AOG', 'URGENT', 'ROUTINE']);
const MCC_FINDINGS = new Set(['CONFIRMED', 'AOG', 'NOT_CONFIRMED']);
const MCC_DECISIONS = new Set(['RECTIFY', 'DEFER', 'AOG', 'NO_FAULT']);

/** Осмотр и решение MCC глазами инженера — те же поля, что engineerMccOf в src/services/engineerBridge.ts */
const engineerMcc = t => ({
  phase: t.mcc.phase,
  ...(t.mcc.finding ? { finding: t.mcc.finding } : {}),
  ...(t.mcc.phase === 'PENDING' && t.mcc.proposal ? { proposal: t.mcc.proposal.decision } : {}),
  ...(t.mcc.decision ? { decision: t.mcc.decision } : {}),
  ...(t.mel ? { mel: t.mel } : {}),
  ...(t.mcc.phase === 'DECIDED' && t.partPlan && !t.partPlan.delivered ? { waitingPart: true } : {})
});

const EMERGENCY_ZONE_TEXT = { ALL: 'весь аэродром', NORTH: 'северный комплекс', SOUTH: 'южный комплекс' };

/** ЧС на телефоне инженера: каждому на смене, только про него самого. Вне зоны — предупреждение без укрытия */
function engineerEmergency(e, me) {
  if (!e || !me) return {};
  const r = e.roll.find(x => x.workerId === me.id);
  if (!r && me.offShift) return {};
  const zoneText = EMERGENCY_ZONE_TEXT[e.zone.kind] ?? `радиус ${Math.round(e.zone.radiusM)} м`;
  const base = { workerId: me.id, id: e.id, kind: e.kind, label: e.label, ...(e.reason ? { reason: e.reason } : {}), declaredSimSec: e.declaredSimSec, zoneText };
  return { emergencies: [r
    ? { ...base, affected: true, shelterLabel: r.shelterLabel, state: r.state, acked: r.ackSimSec != null }
    : { ...base, affected: false, shelterLabel: '', state: 'EN_ROUTE', acked: true }] };
}

const WEATHER = new Set(['CLEAR', 'RAIN', 'BLIZZARD', 'ICE', 'FOG']);
const CATEGORIES = new Set(['B1', 'B2', 'A']);
const MEL_CATEGORIES = new Set(['A', 'B', 'C', 'D']);
export const VEHICLE_KINDS = new Set(['FUEL_TRUCK', 'OIL_TRUCK', 'LIFT', 'AVIONICS_TEST_SET', 'BORESCOPE_CART', 'GPU', 'NITROGEN_CART', 'HYDRAULIC_CART', 'OXYGEN_CART', 'WHEEL_CHANGE_TRUCK', 'AIR_START_UNIT']);
const FAULT_PATCH_KEYS = new Set(['name', 'ata', 'category', 'priority', 'mel', 'requiredCrew', 'requiredVehicle', 'workSec', 'part', 'action', 'keywords', 'specialization', 'hidden']);
/** Поля сотрудника, которые диспетчерская вправе менять (карточка и перестановка дежурных). Остальное — номер, счётчики, вызов — нет */
const PERSON_NAME = v => typeof v === 'string' && /^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё' -]{0,39}$/.test(v.trim());
/** Текст без разметки и управляющих символов: он уходит в журнал, карточки и бота */
const OPTIONAL_TEXT = max => v => v === undefined || (typeof v === 'string' && v.length <= max && !/[<>\u0000-\u001f]/.test(v));
/** Подпись и ФИО: буквы, пробелы, точки, дефисы, апостроф */
const NAME_TEXT = max => v => typeof v === 'string' && new RegExp(`^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё .'-]{0,${max - 1}}$`).test(v.trim());
const PHONE = v => v === undefined || v === '' || (typeof v === 'string' && /^\+?[\d\s()-]{6,20}$/.test(v.trim()));
const WORKER_EDITABLE = {
  employeeNumber: v => typeof v === 'string' && /^[\w./-]{1,30}$/.test(v),
  name: NAME_TEXT(60),
  fullName: v => v === undefined || NAME_TEXT(120)(v),
  position: OPTIONAL_TEXT(60),
  phone: PHONE,
  categoryCode: v => CATEGORIES.has(v),
  category: v => typeof v === 'string' && v.length <= 40,
  baseId: v => typeof v === 'string' && v.length <= 40,
  vehicle: v => ['PEDESTRIAN', 'APRON_VEHICLE', 'SHUTTLE', 'WALK'].includes(v),
  status: v => ['FREE_STATIONARY', 'FREE_PATROLLING', 'BOARDING_VEHICLE', 'IN_TRANSIT', 'WORKING_ON_SITE', 'RETURNING_TO_BASE'].includes(v),
  x: Number.isFinite,
  y: Number.isFinite,
  isPatrolPreference: v => typeof v === 'boolean',
  offShift: v => typeof v === 'boolean',
  // На вызовы отвечает внешнее устройство через API: ядро не отвечает за сотрудника само
  externalAck: v => typeof v === 'boolean',
  // Своя скорость пешком: 0 — как в регламенте
  walkKmH: v => v === 0 || (Number.isFinite(v) && v >= 2 && v <= 8),
  // Пустой список значит «ограничений нет»: так снять проверку допусков нельзя
  ratings: v => Array.isArray(v) && v.length >= 1 && v.length <= 6 && v.every(r => r && Array.isArray(r.aircraftTypes) && r.aircraftTypes.length <= 20
    && r.aircraftTypes.every(t => typeof t === 'string' && t.length <= 40) && typeof r.validUntil === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.validUntil)),
  // Пост на стоянке; null — снять (undefined по сети не доходит)
  dutyStandId: v => v === null || (typeof v === 'string' && v.length <= 40),
  pathWaypoints: v => v === undefined || (Array.isArray(v) && v.length <= 500),
  currentSegmentIndex: v => v === undefined || Number.isInteger(v),
  movementPaused: v => typeof v === 'boolean'
};
/** Схема своего полигона: разумный предел, чтобы не завалить расчёт маршрутов */
const AIRFIELD_MAX_ELEMENTS = 3000;
/** Сбой такта пишется в журнал и показывается диспетчеру не чаще раза в минуту на каждую часть такта */
const TICK_ERROR_REPORT_MS = 60_000;
const TICK_ERROR_TEXT = {
  engine: 'Сбой расчёта смены: данные на экране могут быть неточными',
  feed: 'Сбой ленты событий API: смена идёт, внешние системы могут не получить события',
  publish: 'Сбой обновления экрана: данные могут отставать',
  snapshot: 'Сбой сохранения смены: последние изменения могут не сохраниться при перезапуске'
};

export class ShiftHost {
  /**
   * @param {{
   *   store: ReturnType<typeof import('./store.mjs').openStore>,
   *   createEngine: () => any,
   *   restoreEngine: (snapshot: any) => any,
   *   now?: () => number,
   *   publishMs?: number,
   *   snapshotMs?: number,
   *   log?: ReturnType<typeof import('./log.mjs').createLogger>,
   *   metrics?: import('./metrics.mjs').Metrics
   * }} deps
   */
  /** Итоги действий с номером (cid): повтор после обрыва связи получает тот же ответ */
  handledCids = new Map();

  constructor({ roomCode, store, createEngine, restoreEngine, now = Date.now, publishMs = 150, snapshotMs = 10_000, log = silentLogger, onEvent, metrics = noopMetrics }) {
    this.roomCode = roomCode || null;
    this.store = store;
    this.createEngine = createEngine;
    this.restoreEngine = restoreEngine;
    this.log = log;
    this.metrics = metrics;
    this.now = now;
    this.publishMs = publishMs;
    this.snapshotMs = snapshotMs;
    this.clients = new Set();
    this.deskManualAck = new Set();
    // Кто побывал в смене (для итогов архива): логины диспетчерских и сотрудники-инженеры
    this.seenDesks = new Set();
    this.seenEngineers = new Set();
    // Номер версии полигона: меняется с каждым SET_AIRFIELD, по нему инженер понимает, что карту надо перезагрузить
    this.airfieldRev = 0;
    this.timers = [];
    this.scheduler = new ShiftScheduler({ host: this, now: this.now });
    /** Лента событий для внешних систем (/api/v1/events и вебхуки) */
    this.feed = new EventFeed({ now: this.now, onEvent });
    this.lastTick = now();
    this.lastPublish = 0;
    this.lastSnapshot = now();
    this.publishedVersion = -1;
    this.snapshotVersion = -1;
    this.skippedPublish = false;
    this.revision = 0;
    this.chatMessages = [];
    if (store.getChatMessages) {
      try {
        const res = store.getChatMessages(300);
        if (Array.isArray(res)) {
          this.chatMessages = res;
        } else if (res && typeof res.then === 'function') {
          res.then(msgs => {
            if (Array.isArray(msgs)) {
              const existingIds = new Set(this.chatMessages.map(m => m.id));
              const fromDb = msgs.filter(m => !existingIds.has(m.id));
              this.chatMessages = [...fromDb, ...this.chatMessages];
            }
          }).catch(err => {
            this.log.warn('chat_restore_error', { err: String(err) });
          });
        }
      } catch (err) {
        this.log.warn('chat_load_error', { err: String(err) });
      }
    }

    const saved = store?.latestSnapshot?.();
    if (saved) {
      try {
        this.engine = restoreEngine(saved.snapshot);
        this.restoredFrom = { ts: saved.ts, simSec: saved.simSec };
        store.addEvent(now(), 'system', 'shift_restored', this.restoredFrom);
        log.info('shift_restored', { simSec: Math.round(saved.simSec), snapshotAgeMs: now() - saved.ts });
      } catch (e) {
        store.addEvent(now(), 'system', 'shift_restore_failed', { error: String(e) });
        log.error('shift_restore_failed', { err: e });
      }
    }
    if (!this.engine) {
      this.engine = createEngine();
      store.addEvent(now(), 'system', 'shift_started', {});
    }

    this.#bindEngineListeners();
  }

  #bindEngineListeners() {
    this.engine.on(e => {
      if (e.type === 'toast') this.#toDesks({ t: 'toast', message: e.message, durationMs: e.durationMs });
      else if (e.type === 'decision') this.#journalDecision(e);
      else if (e.type === 'alert') {
        // Неотвеченная тревога AOG и смена приоритета — в журнал и отдельным сигналом диспетчерским
        const { type, ...data } = e;
        const name = e.kind === 'AOG_NO_REPLY' ? 'aog_no_reply' : 'priority_changed';
        this.store.addEvent(this.now(), 'system', name, data);
        this.log.warn(name, data);
        this.#toDesks({ t: 'alert', ...data });
      } else if (e.type === 'journal') {
        this.store.addEvent(this.now(), 'system', e.kind, e.data);
      }
    });
  }

  /** Запуск часов (в тестах вместо этого вызывается tick вручную) */
  start(tickMs = 100) {
    this.lastTick = this.now();
    this.timers.push(setInterval(() => this.tick(), tickMs));
    this.scheduler?.start();
  }

  stop() {
    this.scheduler?.stop();
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.scheduler = new ShiftScheduler({ host: this, now: this.now });
    this.saveSnapshot();
  }

  /** Сбой части такта: одна запись в минуту на каждую часть, иначе постоянный сбой забьёт журнал */
  #reportTickError(scope, err, now) {
    try { this.metrics.inc('lineops_tick_errors_total', 'Ошибки в такте смены', { scope }); } catch { /* метрики */ }
    this.tickFaults ??= new Map();
    const fault = this.tickFaults.get(scope) ?? { at: -Infinity, count: 0 };
    this.tickFaults.set(scope, fault);
    fault.count++;
    if (now - fault.at < TICK_ERROR_REPORT_MS) return;
    const count = fault.count;
    fault.at = now;
    fault.count = 0;
    this.log.error('shift_tick_failed', { scope, err, count });
    try { this.store.addEvent(now, 'system', 'tick_failed', { scope, error: String(err?.message ?? err), count }); } catch { /* база недоступна */ }
    try { this.#toDesks({ t: 'toast', message: TICK_ERROR_TEXT[scope], durationMs: 8000 }); } catch { /* клиенты недоступны */ }
  }

  /** Ход времени, публикация состояния и периодический снимок. Сбой одной части не роняет сервер и соседние смены */
  tick() {
    const now = this.now();
    const dt = (now - this.lastTick) / 1000;
    this.lastTick = now;

    let engineOk = true;
    try {
      this.engine.advance(dt);
    } catch (err) {
      engineOk = false;
      this.#reportTickError('engine', err, now);
    }

    // После сбоя движка состояние могло остаться недосчитанным: лента его не читает, снимок не вытесняет прежние, исправные
    if (engineOk) {
      try {
        this.feed.observe(this.engine.getState(), () => this.engine.slaRisks(), () => this.engine.shiftAnomalies());
      } catch (err) {
        this.#reportTickError('feed', err, now);
      }
    }

    try {
      // Отстающий клиент пропустил снимок: он получит свежий, как только догонит, даже если смена стоит на паузе
      if (now - this.lastPublish >= this.publishMs && (this.engine.version !== this.publishedVersion || this.skippedPublish)) this.publish();
    } catch (err) {
      this.#reportTickError('publish', err, now);
    }

    if (engineOk && now - this.lastSnapshot >= this.snapshotMs) {
      if (this.engine.version !== this.snapshotVersion) {
        try {
          this.saveSnapshot();
        } catch (err) {
          this.#reportTickError('snapshot', err, now);
        }
      } else {
        this.lastSnapshot = now;
      }
    }
  }

  saveSnapshot() {
    this.lastSnapshot = this.now();
    this.store.saveSnapshot(this.lastSnapshot, this.engine.getState().simClockSec, this.engine.snapshot());
    this.snapshotVersion = this.engine.version;
  }

  /** Разослать текущее состояние: диспетчерским — целиком, инженерам — их часть */
  publish() {
    this.lastPublish = this.now();
    this.publishedVersion = this.engine.version;
    this.revision++;
    const state = this.engine.getState();
    const sig = historySigOf(state);
    const light = { ...state, allHistoricalTasks: undefined, archivedTasks: undefined, customElements: undefined, customConnections: undefined, notifications: state.notifications.map(lightNote) };
    const at = this.lastPublish;
    const structure = this._structVer === this.engine.version && this._structSig
      ? this._structSig
      : (this._structSig = structureSigOf(state), this._structVer = this.engine.version, this._structSig);
    const dynSig = state.isPaused ? '' : tickDynamicSig(state);
    let tick = null;
    let compact = null;
    this.skippedPublish = false;
    for (const c of this.clients) {
      if (isDesk(c.role)) {
        const isCongested = Boolean(c.congested?.() || (c.bufferedAmount ?? c.ws?.bufferedAmount ?? 0) > 0);
        const slow = (c.ackMs ?? 0) > SLOW_ACK_MS || isCongested;

        // Если сокет забит или клиент всё ещё обрабатывает предыдущий тяжёлый снимок, не перегружаем его
        const isWaitingSnapshotAck = c.sentStateRev !== undefined && c.seenRev !== undefined && c.seenRev < c.sentStateRev && at - (c.sentStateAt ?? at) < ACK_WAIT_MS;
        const pendingRevs = c.seenRev !== undefined ? (c.sentRev ?? 0) - c.seenRev : 0;
        if (pendingRevs > 3 && at - (c.sentAt ?? at) < ACK_WAIT_MS) { this.skippedPublish = true; continue; }

        // Клиент без подтверждений (старая вкладка) такты не понимает: ему только полные снимки
        const sinceFull = at - (c.fullAt ?? -Infinity);
        const minInterval = slow ? FULL_MIN_SLOW_MS : (state.simSpeed >= 20 ? FULL_MIN_FAST_MS : FULL_MIN_MS);
        const full = !isCongested && (c.seenRev === undefined || c.forceFull || sinceFull >= FULL_EVERY_MS
          || (!isWaitingSnapshotAck && c.structSig !== structure && sinceFull >= minInterval));

        if (isCongested && (c.forceFull || c.structSig !== structure || sinceFull >= FULL_EVERY_MS)) {
          this.skippedPublish = true;
        }

        if (full && !isWaitingSnapshotAck) {
          c.sentRev = this.revision;
          c.sentAt = at;
          c.fullAt = at;
          c.sentStateRev = this.revision;
          c.sentStateAt = at;
          c.structSig = structure;
          c.forceFull = false;
          c.lastTickSig = dynSig;
          c.tickAt = at;
          c.sentSpeed = state.simSpeed;
          // Новый клиент восстанавливает маршруты сам: один и тот же путь лежал бы в снимке трижды
          this.#safeSend(c, { t: 'state', rev: this.revision, state: this.#deskState(c, state, c.seenRev === undefined ? light : (compact ??= compactRoutes(light)), sig, at) });
        } else {
          // Изменение скорости (SET_SPEED) передаётся мгновенно лёгким тактом без троттлинга
          const speedChanged = c.sentSpeed !== undefined && c.sentSpeed !== state.simSpeed;

          // Холостой режим: на паузе или если координаты и таймеры задач не изменились с прошлого такта — не шлём такты
          const tickNeeded = !state.isPaused && Boolean(dynSig) && (speedChanged || c.lastTickSig !== dynSig);
          if (!tickNeeded) continue;

          // Адаптивная частота тактов (Adaptive Tick Rate):
          // Для медленных клиентов или клиентов с забитым сокетом снижаем рейт тактов (не чаще раза в 800-1200 мс вместо 250 мс)
          const minTickInterval = slow ? TICK_MIN_SLOW_MS : FULL_MIN_MS;
          const sinceTick = at - (c.tickAt ?? -Infinity);
          if (!speedChanged && sinceTick < minTickInterval) {
            continue;
          }

          c.sentRev = this.revision;
          c.sentAt = at;
          c.tickAt = at;
          c.lastTickSig = dynSig;
          c.sentSpeed = state.simSpeed;
          this.#safeSend(c, tick ??= tickOf(state, this.revision));
        }
      }
      else if (c.role === ROLES.ENGINEER) {
        if (c.congested?.()) { this.skippedPublish = true; continue; }
        this.#safeSend(c, this.#engineerView(c.workerId, state));
      }
    }
  }

  /** Снимок диспетчерской: тяжёлые части — только те, что у этого клиента устарели */
  #deskState(c, state, light, sig, at) {
    const sinceHistory = at - (c.historyAt ?? -Infinity);
    const slow = (c.ackMs ?? 0) > SLOW_ACK_MS;
    // Завершённые вызовы (история): не сериализуются повторно, если клиент их уже видел (c.historySig === sig)
    const withHistory = c.forceFull || (c.historySig !== sig && sinceHistory >= (slow ? HISTORY_EVERY_MS : HISTORY_MIN_MS));
    const withScheme = c.schemeRef !== state.customElements || c.connectionsRef !== state.customConnections;
    if (!withHistory && !withScheme) return light;
    const out = { ...light };
    if (withHistory) { out.allHistoricalTasks = state.allHistoricalTasks; out.archivedTasks = state.archivedTasks; c.historySig = sig; c.historyAt = at; }
    if (withScheme) { out.customElements = state.customElements; out.customConnections = state.customConnections; c.schemeRef = state.customElements; c.connectionsRef = state.customConnections; }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Клиенты
  // ---------------------------------------------------------------------------

  hasWorker(workerId) {
    return this.engine.getState().workers.some(w => w.id === workerId);
  }

  /** Сотрудники смены для экрана входа инженера: только то, что нужно, чтобы выбрать себя */
  /** Что нужно форме заявки: стоянки смены. Открыто по коду смены, как список сотрудников */
  requestForm() {
    return { stands: this.engine.getStands().map(s => ({ id: s.id, label: s.label })) };
  }

  /**
   * Заявка извне. Попадает только в разбор диспетчерской: вызов создаёт диспетчер,
   * поэтому тело запроса не может ни назначить инженера, ни объявить AOG.
   * @returns {{id: string}|{error: string}}
   */
  submitRequest(body) {
    const text = cleanText(body?.text, 500);
    if (text.length < 3) return { error: 'bad_text' };
    if (!REQUEST_SOURCES.has(body?.source)) return { error: 'bad_source' };
    const stand = this.engine.getStands().find(s => s.id === body?.standId || s.label === body?.standId || s.id.toLowerCase() === String(body?.standId || '').toLowerCase() || s.label.toLowerCase() === String(body?.standId || '').toLowerCase());
    if (!stand) return { error: 'unknown_stand' };
    const tail = cleanText(body?.tailNumber, 12);
    if (tail && !/^[A-Za-zА-Яа-я0-9-]{2,12}$/.test(tail)) return { error: 'bad_tail' };
    const reporter = cleanText(body?.reporter, 60), flight = cleanText(body?.flight, 12);
    const id = `REQ-${this.now().toString(36)}-${(this.requestSeq = (this.requestSeq ?? 0) + 1)}`;
    const error = this.execute({ role: REPORTER, login: reporter || body.source }, {
      type: 'SUBMIT_REQUEST',
      request: { id, source: body.source, standId: stand.id, standLabel: stand.label, text, ...(reporter ? { reporter } : {}), ...(tail ? { tailNumber: tail } : {}), ...(flight ? { flight } : {}) }
    });
    return error ? { error } : { id };
  }

  /** Что видит заявитель: разбор и назначен ли инженер, без фамилий и внутренней кухни */
  requestStatus(id) {
    const state = this.engine.getState();
    const r = state.requests.find(x => x.id === id);
    if (!r) return null;
    const task = r.taskId ? [...state.tasks, ...state.allHistoricalTasks].find(t => t.id === r.taskId) : undefined;
    return {
      id: r.id, status: r.status, ...(r.rejectReason ? { rejectReason: r.rejectReason } : {}),
      ...(task ? { call: { status: task.status, engineerAssigned: task.crew.length > 0 } } : {})
    };
  }

  /**
   * Точка из внешнего трекера: {workerId, lat, lon} или {workerId, x, y} в единицах карты, at — время измерения.
   * Сигнал пропал — ядро само переводит сотрудника на расчётное движение по маршруту.
   * @returns {string|null} код ошибки
   */
  positionFix(p) {
    if (!p || typeof p.workerId !== 'string') return 'bad_position';
    if (p.fromCloud && this.hasConnectedEngineer(p.workerId)) return 'phone_connected';
    if (!this.engine.getState().workers.some(w => w.id === p.workerId)) return 'unknown_worker';
    if (p.at !== undefined) {
      const at = Date.parse(p.at);
      if (!Number.isFinite(at)) return 'bad_position';
      // В соревновательном режиме (VDNKH) или при флаге allowStale не отбрасывать предзаписанные точки
      if (!p.allowStale && this.engine.airfieldMode !== 'VDNKH' && this.now() - at > 5 * 60_000) return 'stale_fix';
    }
    const accuracyM = Number.isFinite(p.accuracyM) && p.accuracyM >= 0 ? p.accuracyM : 10;
    // Фильтрация выбросов GPS (outlier rejection): accuracy > 50 м отсекается по контракту ИТ-2026
    if (accuracyM > 50) return 'outlier_accuracy';

    const point = Number.isFinite(p.lat) && Number.isFinite(p.lon) ? this.engine.geoToMap(p.lat, p.lon) : p;
    if (!point) return 'no_georeference';
    if (Number.isFinite(point.x) && Number.isFinite(point.y)) {
      if (point.x >= -2 && point.x <= 102 && point.y >= -2 && point.y <= 102) {
        point.x = Math.max(0, Math.min(100, point.x));
        point.y = Math.max(0, Math.min(100, point.y));
      }
    }
    if (![point.x, point.y].every(Number.isFinite) || point.x < 0 || point.x > 100 || point.y < 0 || point.y > 100) return 'outside_map';

    // Фильтрация выбросов GPS: невозможные скачки координат (speed > 60 m/s; допускает ускорение x5 во внешнем трекере)
    if (Number.isFinite(p.speedMps) && p.speedMps > 60.0) {
      return 'outlier_speed';
    }
    const atMs = p.at !== undefined ? Date.parse(p.at) : this.now();
    this.lastWorkerFixes ??= new Map();
    const prev = this.lastWorkerFixes.get(p.workerId);
    if (prev && Number.isFinite(atMs) && Number.isFinite(prev.at) && atMs >= prev.at) {
      const dtSec = Math.max(0.1, (atMs - prev.at) / 1000);
      if (dtSec < 300) {
        const isVdnkh = this.engine.airfieldMode === 'VDNKH';
        const scaleX = isVdnkh ? 22.0 : 40.0;
        const scaleY = isVdnkh ? 15.4 : 28.0;
        const distM = Math.hypot((point.x - prev.x) * scaleX, (point.y - prev.y) * scaleY);
        const speedMps = distM / dtSec;
        if (speedMps > 60.0) {
          return 'outlier_speed';
        }
      }
    }
    if (!prev || !Number.isFinite(prev.at) || atMs >= prev.at) {
      this.lastWorkerFixes.set(p.workerId, { x: point.x, y: point.y, at: atMs });
    }
    this.engine.dispatch({ type: 'GPS_FIX', workerId: p.workerId, x: point.x, y: point.y, accuracyM, ...(Number.isFinite(atMs) ? { atMs } : {}) });
    return null;
  }

  /**
   * Точка трека спецтехники/шаттла: {vehicleId, lat, lon} или {vehicleId, x, y}
   */
  vehiclePositionFix(p) {
    if (!p || typeof p.vehicleId !== 'string') return 'bad_position';
    const accuracyM = Number.isFinite(p.accuracyM) && p.accuracyM >= 0 ? p.accuracyM : 10;
    if (accuracyM > 50) return 'outlier_accuracy';
    const point = Number.isFinite(p.lat) && Number.isFinite(p.lon) ? this.engine.geoToMap(p.lat, p.lon) : p;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > 100 || point.y < 0 || point.y > 100) return 'outside_map';
    this.engine.dispatch?.({ type: 'VEHICLE_GPS_FIX', vehicleId: p.vehicleId, x: point.x, y: point.y, accuracyM });
    this.publish();
    return null;
  }

  /**
   * Точка трека воздушного судна: {aircraftId, lat, lon} или {aircraftId, x, y}
   */
  aircraftPositionFix(p) {
    if (!p || typeof p.aircraftId !== 'string') return 'bad_position';
    const accuracyM = Number.isFinite(p.accuracyM) && p.accuracyM >= 0 ? p.accuracyM : 10;
    if (accuracyM > 50) return 'outlier_accuracy';
    const point = Number.isFinite(p.lat) && Number.isFinite(p.lon) ? this.engine.geoToMap(p.lat, p.lon) : p;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > 100 || point.y < 0 || point.y > 100) return 'outside_map';
    this.engine.dispatch?.({ type: 'AIRCRAFT_GPS_FIX', aircraftId: p.aircraftId, x: point.x, y: point.y, accuracyM });
    this.publish();
    return null;
  }

  workerList() {
    return this.engine.getState().workers.map(w => ({ id: w.id, name: w.name, categoryCode: w.categoryCode }));
  }

  /** Кто за пультом: логин и роль без дубликатов с числом подключений (диспетчерские видят друг друга) */
  deskList() {
    const byKey = new Map();
    for (const c of this.clients) {
      if (!isDesk(c.role)) continue;
      const k = `${c.role}:${c.login}`;
      const prev = byKey.get(k);
      const devices = [...new Set([...(prev?.devices ?? []), ...(c.dev ? [c.dev] : [])])];
      byKey.set(k, { login: c.login, role: c.role, count: (prev?.count ?? 0) + 1, devices });
    }
    return [...byKey.values()].sort((a, b) => a.role.localeCompare(b.role) || a.login.localeCompare(b.login));
  }

  /** Для итогов архива: кто за пультом бывал и сколько инженеров подключалось */
  archiveInfo() {
    return { desks: [...this.seenDesks].sort(), engineers: this.seenEngineers.size };
  }

  hasConnectedEngineer(workerId) {
    for (const c of this.clients) {
      if (c.role === ROLES.ENGINEER && c.workerId === workerId) return true;
    }
    return false;
  }

  engineerIds() {
    return [...new Set([...this.clients].filter(c => c.role === ROLES.ENGINEER).map(c => c.workerId))];
  }

  health() {
    const s = this.engine.getState();
    return {
      ok: true,
      shift: { simClockSec: Math.round(s.simClockSec), workers: s.workers.length, activeCalls: s.tasks.filter(t => t.status !== 'COMPLETED').length },
      engineers: this.engineerIds().length,
      desks: [...this.clients].filter(c => isDesk(c.role)).length
    };
  }

  #safeSend(client, msg) {
    try {
      client?.send?.(msg);
    } catch (err) {
      this.log.warn('client_send_error', { err: String(err) });
    }
  }

  addClient(client) {
    if (client.role === ROLES.ENGINEER && client.workerId) {
      // Исключаем одновременную работу двух сокетов одного и того же устройства (переподключение)
      for (const existing of [...this.clients]) {
        if (existing.role === ROLES.ENGINEER && existing.workerId === client.workerId && existing !== client) {
          const isSameDevice = (client.sid && existing.sid && client.sid === existing.sid)
            || (client.deviceId && existing.deviceId && client.deviceId === existing.deviceId)
            || (client.dev && existing.dev && client.dev === existing.dev);
          if (isSameDevice) {
            // Реконнект того же устройства (переключение Wi-Fi/соты): тихо гасим повисший старый сокет
            try { existing.kick?.('reconnected'); } catch {}
            this.removeClient(existing);
          }
          // Другие устройства: разрешена одновременная работа нескольких устройств под одним аккаунтом инженера
        }
      }
      this.seenEngineers.add(client.workerId);
      this.engine.setLiveWorker?.(client.workerId, true);
    }
    this.clients.add(client);
    if (isDesk(client.role) && !String(client.login).startsWith('tg:')) this.seenDesks.add(client.login);
    this.store.addEvent(this.now(), client.login, 'connect', { role: client.role, workerId: client.workerId ?? null });
    const state = this.engine.getState();
    if (isDesk(client.role)) {
      // Первый снимок — целиком
      Object.assign(client, {
        structSig: structureSigOf(state),
        fullAt: this.now(),
        sentStateRev: this.revision,
        sentStateAt: this.now(),
        historySig: historySigOf(state),
        historyAt: this.now(),
        schemeRef: state.customElements,
        connectionsRef: state.customConnections,
        sentRev: this.revision,
        sentAt: this.now(),
        tickAt: this.now(),
        lastTickSig: state.isPaused ? '' : tickDynamicSig(state),
        sentSpeed: state.simSpeed
      });
      this.#safeSend(client, { t: 'state', rev: this.revision, state });
      this.#safeSend(client, { t: 'presence', engineers: this.engineerIds(), desks: this.deskList() });
      this.#presenceToDesks();
    } else if (client.role === ROLES.ENGINEER) {
      this.#safeSend(client, { t: 'host', online: true });
      this.#safeSend(client, this.#engineerView(client.workerId, state));
      if (client.workerId) {
        try { this.engine.dispatch({ type: 'SET_LIVE_WORKER', workerId: client.workerId, live: true }); } catch {}
      }
      this.#syncManualAck();
      this.#presenceToDesks();
    }
  }

  /** Смена закрыта: всем клиентам — сообщение и отключение */
  closeClients(reason) {
    for (const c of [...this.clients]) {
      this.#safeSend(c, { t: 'room_closed', reason });
      try { c.kick?.(reason); } catch {}
      this.removeClient(c);
    }
  }

  removeClient(client) {
    if (!this.clients.delete(client)) return;
    this.store.addEvent(this.now(), client.login, 'disconnect', { role: client.role, workerId: client.workerId ?? null });
    if (client.role === ROLES.ENGINEER) {
      if (client.workerId) {
        const stillConnected = [...this.clients].some(c => c !== client && c.role === ROLES.ENGINEER && c.workerId === client.workerId);
        if (!stillConnected) this.engine.setLiveWorker?.(client.workerId, false);
      }
      this.#syncManualAck();
      this.#presenceToDesks();
    } else if (isDesk(client.role)) {
      this.#presenceToDesks();
    }
  }

  /** Сообщение от клиента, уже прошедшего вход */
  onMessage(client, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'seen') {
      if (Number.isFinite(msg.rev)) {
        if (msg.rev === client.sentRev) client.ackMs = this.now() - client.sentAt;
        client.seenRev = msg.rev;
      }
      return;
    }
    if (msg.t === 'easter_egg') {
      for (const c of this.clients) {
        this.#safeSend(c, { t: 'easter_egg' });
      }
      return;
    }
    if (msg.t === 'ping') {
      if (client.role === ROLES.ENGINEER) this.#safeSend(client, this.#engineerView(client.workerId, this.engine.getState()));
      return;
    }
    // Прежний протокол приложения инженера: ответ на вызов
    if (msg.t === 'respond') {
      this.#command(client, undefined, { type: 'RESPOND', notificationId: msg.notificationId, accept: msg.accept });
      return;
    }
    // Точка с телефона идёт часто и только про себя: мимо журнала и немедленной рассылки
    if (msg.t === 'gps') {
      if (client.role !== ROLES.ENGINEER || !client.workerId) return;
      if (this.now() - (client.gpsAt ?? 0) < GPS_MIN_INTERVAL_MS) return;
      const { accuracyM } = msg;
      let { x, y, relative } = msg;
      // Телефон не знает схемы своего аэропорта: координаты в точку карты переводит ядро по GPS-меткам
      if (msg.relative !== true && Number.isFinite(msg.lat) && Number.isFinite(msg.lon)) {
        try {
          const mapped = this.engine.geoToMap(msg.lat, msg.lon);
          if (mapped && mapped.x >= 0 && mapped.x <= 100 && mapped.y >= 0 && mapped.y <= 100) ({ x, y } = mapped), relative = false;
        } catch { /* geoToMap safe */ }
      }
      if (![x, y, accuracyM].every(Number.isFinite) || x < 0 || x > 100 || y < 0 || y > 100 || accuracyM < 0) return;
      const now = this.now();
      if (accuracyM > 250) {
        this.store.addEvent(now, client.login, 'track_error', { obj: client.workerId, reason: 'outlier_accuracy', accuracyM }, this.roomCode);
        return;
      }
      const prevFix = client.lastGpsFix;
      if (prevFix) {
        const dtSec = Math.max(0.1, (now - prevFix.t) / 1000);
        const scaleX = this.engine?.airfieldMode === 'VDNKH' ? 22 : 40;
        const scaleY = this.engine?.airfieldMode === 'VDNKH' ? 15.4 : 28;
        const distM = Math.hypot((x - prevFix.x) * scaleX, (y - prevFix.y) * scaleY);
        const speed = distM / dtSec;
        if (speed > 23.5 && distM > 10.0) {
          this.store.addEvent(now, client.login, 'track_error', { obj: client.workerId, reason: 'outlier_speed', speedMps: Number(speed.toFixed(1)) }, this.roomCode);
          return;
        }
      }
      client.lastGpsFix = { x, y, t: now };
      client.gpsAt = now;
      try {
        this.engine.dispatch({ type: 'GPS_FIX', workerId: client.workerId, x, y, accuracyM, relative: relative === true });
      } catch (err) {
        this.log.warn('gps_dispatch_error', { err: String(err) });
      }
      return;
    }
    if (msg.t === 'gps_clear' || (msg.t === 'gps_mode' && msg.mode === 'synthetic')) {
      if (client.role === ROLES.ENGINEER && client.workerId) {
        delete client.lastGpsFix;
        client.gpsAt = 0;
        try {
          this.engine.dispatch({ type: 'GPS_CLEAR', workerId: client.workerId });
        } catch {}
      }
      return;
    }
    if (msg.t === 'gps_state') {
      const ev = msg.state === 'LOST' ? 'gps_lost' : 'gps_recovered';
      const w = this.engine.getState().workers.find(x => x.id === client.workerId);
      this.store.addEvent(this.now(), client.login, ev, {
        workerId: client.workerId,
        workerName: w?.name,
        lastFixSecAgo: msg.lastFixSecAgo ?? 0
      }, this.roomCode);
      return;
    }
    if (msg.t === 'cmd') {
      const cid = typeof msg.cid === 'string' ? msg.cid.slice(0, 40) : undefined;
      // Действие из очереди телефона могло уже выполниться, а подтверждение потеряться: второй раз не выполняем
      let done = cid ? this.handledCids.get(cid) : undefined;
      if (!done && cid && typeof this.store?.getHandledCid === 'function') {
        try {
          done = this.store.getHandledCid(cid) ?? undefined;
          if (done) this.handledCids.set(cid, done);
        } catch (err) {
          this.log.warn('store_cid_get_error', { err: String(err) });
        }
      }
      if (done) this.#safeSend(client, { t: 'ack', id: msg.id, cid: msg.cid, ...done });
      else this.#command(client, msg.id, msg.cmd, cid);
      return;
    }
    // Мессенджер смены LineTime: текст и фото дефектов с перрона
    if (msg.t === 'chat_msg' && msg.message && typeof msg.message === 'object') {
      this.#onChatMessage(client, msg.message);
      return;
    }
    if (msg.t === 'chat_update' && msg.id && typeof msg.id === 'string') {
      this.#onChatUpdate(client, msg);
      return;
    }
    if (msg.t === 'chat_read' && msg.contactId) {
      this.#onChatMarkRead(client, msg);
      return;
    }
    if (msg.t === 'chat_history') {
      const limit = Math.min(Math.max(1, typeof msg.limit === 'number' ? msg.limit : 100), 200);
      const msgs = (Array.isArray(this.chatMessages) ? this.chatMessages : []).slice(-limit);
      this.#safeSend(client, { t: 'chat_history', messages: msgs });
      return;
    }
  }

  #onChatMessage(client, m) {
    if (!m || typeof m !== 'object') return;
    const text = typeof m.text === 'string' ? m.text.slice(0, 3000) : '';
    const photoUrl = typeof m.photoUrl === 'string' && m.photoUrl.length <= 8_000_000 ? m.photoUrl : null;
    const videoUrl = typeof m.videoUrl === 'string' && m.videoUrl.length <= 8_000_000 ? m.videoUrl : null;
    const fileUrl = typeof m.fileUrl === 'string' && m.fileUrl.length <= 8_000_000 ? m.fileUrl : null;
    const fileName = typeof m.fileName === 'string' ? m.fileName.slice(0, 255) : null;
    const fileSize = typeof m.fileSize === 'number' ? m.fileSize : null;
    const audioUrl = typeof m.audioUrl === 'string' && m.audioUrl.length <= 8_000_000 ? m.audioUrl : null;
    const audioDuration = typeof m.audioDuration === 'number' ? m.audioDuration : null;
    const transcription = typeof m.transcription === 'string' ? m.transcription.slice(0, 3000) : null;

    if (!text && !photoUrl && !videoUrl && !fileUrl && !audioUrl) return;
    const to = typeof m.recipientId === 'string' ? m.recipientId.slice(0, 80) : 'all';
    const room = (typeof m.room === 'string' && m.room) ? m.room : (this.roomCode || client.room || 'local');
    const msg = {
      id: typeof m.id === 'string' ? m.id : `msg_${this.now()}_${Math.random().toString(36).slice(2, 6)}`,
      room,
      senderId: client.workerId ? client.workerId : (isDesk(client.role) ? ((typeof m.senderId === 'string' && m.senderId) ? m.senderId.slice(0, 80) : 'desk') : (client.login || 'user')),
      senderName: typeof m.senderName === 'string' ? m.senderName.slice(0, 80) : (client.workerId || client.login || 'Пользователь'),
      senderRole: client.role,
      stand: typeof m.stand === 'string' ? m.stand.slice(0, 20) : null,
      tail: typeof m.tail === 'string' ? m.tail.slice(0, 20) : null,
      recipientId: to,
      text,
      photoUrl,
      videoUrl,
      fileUrl,
      fileName,
      fileSize,
      audioUrl,
      audioDuration,
      transcription,
      timestamp: this.now(),
      simTime: (typeof m.simTime === 'number' && Number.isFinite(m.simTime))
        ? Math.round(m.simTime)
        : (this.engine?.getState?.()?.simClockSec != null ? Math.round(this.engine.getState().simClockSec) : null),
      read: false
    };
    if (!Array.isArray(this.chatMessages)) this.chatMessages = [];
    this.chatMessages.push(msg);
    if (this.chatMessages.length > 200) this.chatMessages.shift();
    try { this.store.addChatMessage?.(msg); } catch (e) { this.log.warn('chat_db_error', { err: String(e) }); }

    for (const c of this.clients) {
      if (c === client) continue;
      const isTarget = to === 'all'
        || (to === 'desk' && isDesk(c.role))
        || (to === 'lead' && (c.role === 'SHIFT_LEAD' || isDesk(c.role)))
        || (c.workerId && c.workerId === to)
        || to.startsWith('crew_')
        || (to.startsWith('stand_') && c.workerId && to.split('_').includes(c.workerId))
        || isDesk(c.role);
      if (isTarget) c.send({ t: 'chat_msg', message: msg });
    }
  }

  #onChatUpdate(client, update) {
    if (!Array.isArray(this.chatMessages) || !update || typeof update !== 'object') return;
    const target = this.chatMessages.find(m => m.id === update.id);
    if (!target) return;
    const uid = (typeof update.senderId === 'string' && update.senderId) ? update.senderId.slice(0, 80) : (client.workerId || client.login || 'desk');

    const isOwner = target.senderId === uid;
    const isModerator = isDesk(client.role) || client.role === 'SHIFT_LEAD';
    if (!isOwner && !isModerator && (update.text !== undefined || update.deletedForEveryone)) {
      return;
    }

    // Редактирование
    if (typeof update.text === 'string') {
      target.text = update.text.slice(0, 3000);
      target.edited = true;
      target.editedAt = this.now();
    }
    // Удаление у всех
    if (update.deletedForEveryone) {
      target.deletedForEveryone = true;
      target.text = 'Сообщение удалено';
      target.photoUrl = null;
      target.videoUrl = null;
      target.fileUrl = null;
      target.fileName = null;
      target.fileSize = null;
      target.audioUrl = null;
      target.transcription = null;
    }
    // Реакции (👍, 👎, 👌) - строго 1 реакция на человека
    if (update.reaction && typeof update.reaction === 'string') {
      const emoji = update.reaction;
      const prevReactions = target.reactions || {};
      const alreadyHad = (prevReactions[emoji] || []).includes(uid);
      const newReactions = {};

      for (const [k, uids] of Object.entries(prevReactions)) {
        const cleaned = (uids || []).filter(u => u !== uid);
        if (cleaned.length > 0) newReactions[k] = cleaned;
      }

      if (!alreadyHad) {
        newReactions[emoji] = [...(newReactions[emoji] || []), uid];
      }

      target.reactions = newReactions;
      this.store.updateChatMessage?.(target);
    }

    for (const c of this.clients) {
      c.send({ t: 'chat_updated', message: target });
    }
  }

  #onChatMarkRead(client, msg) {
    if (!Array.isArray(this.chatMessages) || !msg || typeof msg !== 'object') return;
    const uid = client.workerId || client.login || 'desk';
    const contactId = String(msg.contactId);
    let changed = false;
    const updatedIds = [];

    for (const m of this.chatMessages) {
      if (m.senderId === uid) continue;
      const match = m.recipientId === uid
        || (contactId === 'all' && m.recipientId === 'all')
        || (contactId === 'desk' && (m.recipientId === 'desk' || m.senderId === uid))
        || (m.recipientId === contactId || m.senderId === contactId);
      if (match && !m.read) {
        m.read = true;
        updatedIds.push(m.id);
        changed = true;
      }
    }

    if (changed) {
      for (const c of this.clients) {
        c.send({ t: 'chat_read', contactId, readerId: uid, ids: updatedIds });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Команды
  // ---------------------------------------------------------------------------

  /**
   * Команда от имени пользователя вне сокета (например, погода по METAR из
   * HTTP-запроса). Те же права, проверки и журнал.
   * @returns {string|null} код отказа или null
   */
  execute(who, cmd) {
    if (!who || typeof who !== 'object') return 'forbidden';
    if (!cmd || typeof cmd !== 'object') return 'bad_command';
    let result = null;
    const client = { role: who.role, login: who.login, workerId: who.workerId ?? null, send: m => { if (m.t === 'ack' && !m.ok) result = m.error; } };
    this.#command(client, 0, cmd);
    return result;
  }

  #command(client, id, cmd, cid) {
    const reply = (ok, error) => {
      const body = { ok, ...(error ? { error, message: COMMAND_ERROR_TEXT[error] ?? error } : {}) };
      if (cid) {
        this.handledCids.set(cid, body);
        if (this.handledCids.size > HANDLED_CIDS_MAX) this.handledCids.delete(this.handledCids.keys().next().value);
        if (typeof this.store?.saveHandledCid === 'function') {
          try {
            this.store.saveHandledCid(cid, body, this.now());
          } catch (err) {
            this.log.warn('store_cid_save_error', { err: String(err) });
          }
        }
      }
      if (id !== undefined) this.#safeSend(client, { t: 'ack', id, ...(cid ? { cid } : {}), ...body });
    };
    const error = this.#check(client, cmd);
    if (error) {
      const type = typeof cmd?.type === 'string' ? cmd.type.slice(0, 40) : null;
      this.store.addEvent(this.now(), client.login, 'command_rejected', { type, code: error, role: client.role });
      this.metrics.inc('lineops_commands_total', 'Команды смены: принятые и отклонённые', { result: 'rejected', code: error });
      this.log.warn('command_rejected', { actor: client.login, role: client.role, type, code: error, cmdId: id });
      reply(false, error);
      if (client.role === ROLES.ENGINEER) this.#safeSend(client, { t: 'error', code: error, message: COMMAND_ERROR_TEXT[error] ?? error });
      return;
    }

    if (cmd.type === 'SET_MANUAL_ACK') {
      // Диспетчерская отмечает, за кого отвечает её «телефон»; подключённые
      // инженеры добавляются сервером сами
      this.deskManualAck = new Set(cmd.workerIds);
      this.#syncManualAck();
      reply(true);
      return;
    }

    if (cmd.type === 'SET_AIRFIELD') this.airfieldRev++;
    // Причина отмены уходит на телефоны и в журналы: ограничиваем длину и убираем управляющие символы
    if (cmd.type === 'CANCEL_CALL') cmd = { type: 'CANCEL_CALL', taskId: cmd.taskId, ...(cmd.reason ? { reason: cmd.reason.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) } : {}) };
    // Кто меняет приоритет, определяет сервер по роли, а не поле запроса
    if (cmd.type === 'EMERGENCY_ACK') cmd = { type: 'EMERGENCY_ACK', workerId: client.workerId, sheltered: cmd.sheltered === true };
    if (cmd.type === 'DECLARE_EMERGENCY') {
      cmd = { type: 'DECLARE_EMERGENCY', kind: cmd.kind, zone: cmd.zone, ...(typeof cmd.reason === 'string' && cmd.reason.trim() ? { reason: cmd.reason.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200) } : {}) };
    }
    // Одобрил бригаду — тот, кто вошёл, с того устройства, откуда отправил, а не поля запроса
    if (cmd.type === 'SET_SHIFT_OPERATOR' && cmd.profile && typeof cmd.profile === 'object') {
      const p = cmd.profile;
      cmd = {
        type: 'SET_SHIFT_OPERATOR',
        profile: {
          fullName: cleanText(p.fullName, 100),
          shortName: cleanText(p.shortName, 50),
          tabNo: cleanText(p.tabNo, 20),
          role: p.role === 'SHIFT_LEAD' ? 'SHIFT_LEAD' : 'DISPATCHER',
          ...(client.dev ? { deviceId: client.dev } : {})
        }
      };
    }
    if (cmd.type === 'APPROVE_CREW') cmd = { type: 'APPROVE_CREW', taskId: cmd.taskId, workerIds: cmd.workerIds, edited: cmd.edited === true, by: client.login, ...(client.dev ? { device: client.dev } : {}) };
    // Кто создал вызов: логин и устройство ставит сервер
    if (cmd.type === 'CREATE_CALL' && cmd.task && typeof cmd.task === 'object') cmd = { ...cmd, task: { ...cmd.task, createdBy: { login: client.login, role: client.role, ...(client.dev ? { device: client.dev } : {}) } } };
    if (cmd.type === 'SET_PRIORITY') {
      cmd = { type: 'SET_PRIORITY', taskId: cmd.taskId, priority: cmd.priority, by: isDesk(client.role) ? 'DISPATCHER' : 'ENGINEER', ...(client.workerId ? { workerId: client.workerId } : {}) };
    }
    // Кто сообщил находку и кто решил, ставит сервер по входу; тексты — без управляющих символов
    if (cmd.type === 'MCC_FINDING') {
      const note = cleanText(cmd.note, 200);
      const melCategory = ['A', 'B', 'C', 'D'].includes(cmd.melCategory) ? cmd.melCategory : undefined;
      const dueDays = Number.isInteger(cmd.dueDays) && cmd.dueDays >= 1 && cmd.dueDays <= 365 ? cmd.dueDays : undefined;
      cmd = {
        type: 'MCC_FINDING',
        taskId: cmd.taskId,
        finding: cmd.finding,
        ...(client.role === ROLES.ENGINEER ? { workerId: client.workerId } : {}),
        ...(note ? { note } : {}),
        ...(melCategory ? { melCategory } : {}),
        ...(dueDays !== undefined ? { dueDays } : {})
      };
    }
    if (cmd.type === 'FINISH_WORK') {
      const note = cleanText(cmd.note, 200);
      cmd = { type: 'FINISH_WORK', taskId: cmd.taskId, ...(cmd.reference ? { reference: cleanText(cmd.reference, 80) } : {}), ...(note ? { note } : {}) };
    }
    if (cmd.type === 'MCC_DECISION') {
      const melRef = cleanText(cmd.melRef, 40);
      const comment = cleanText(cmd.comment, 200);
      cmd = {
        type: 'MCC_DECISION', taskId: cmd.taskId, decision: cmd.decision, by: client.login,
        ...(melRef ? { melRef } : {}), ...(comment ? { comment } : {}), ...(Number.isInteger(cmd.dueDays) ? { dueDays: cmd.dueDays } : {}),
        ...(cmd.decision === 'DEFER' ? { procedures: { m: cmd.procedures?.m === true, o: cmd.procedures?.o === true }, placard: cmd.placard === true } : {})
      };
    }

    const state = this.engine.getState();
    try {
      this.engine.dispatch(cmd);
    } catch (e) {
      this.store.addEvent(this.now(), client.login, 'command_failed', { type: cmd.type, error: String(e) });
      this.metrics.inc('lineops_commands_total', 'Команды смены: принятые и отклонённые', { result: 'failed', code: 'engine_error' });
      this.log.error('command_failed', { actor: client.login, type: cmd.type, cmdId: id, err: e });
      reply(false, 'engine_error');
      return;
    }
    if (!NOT_JOURNALED.has(cmd.type)) {
      // Отпечаток устройства — в журнал рядом с командой: видно, кто и с какого места отправил
      try {
        this.store.addCommand(this.now(), state.simClockSec, client.login, client.role, cmd.type, client.dev ? { ...cmd, device: client.dev, deviceName: client.devName ?? null } : cmd);
      } catch (err) {
        this.log.warn('store_command_error', { err: String(err) });
      }
    }
    this.metrics.inc('lineops_commands_total', 'Команды смены: принятые и отклонённые', { result: 'ok', code: '' });
    this.metrics.inc('lineops_commands_by_type_total', 'Принятые команды по типам', { type: cmd.type });
    if (cmd.type === 'DECLARE_EMERGENCY') this.metrics.inc('lineops_emergencies_total', 'Объявленные ЧС', { kind: cmd.kind });
    if (cmd.type === 'MCC_DECISION') this.metrics.inc('lineops_mcc_decisions_total', 'Решения MCC по дефектам', { decision: cmd.decision, by: 'lead' });
    this.log.debug('command', { actor: client.login, role: client.role, type: cmd.type, cmdId: id });
    reply(true);
    // Команда видна всем сразу, не дожидаясь очередного тика.
    // После большинства команд — полный снимок, у отстающего он уйдёт с первым подтверждением.
    // Для SET_SPEED не форсируем полный снимок: изменение скорости передаётся мгновенно
    // лёгким тактом ({ t: 'tick', speed, ... }), исключая заторы очередей и фризы на 20x.
    if (cmd.type !== 'SET_SPEED') {
      for (const c of this.clients) c.forceFull = true;
    }
    this.publish();
  }

  /** @returns {string|null} код отказа или null, если команда допустима */
  #check(client, cmd) {
    if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string') return 'bad_command';
    const state = this.engine.getState();

    if (client.role === REPORTER) return cmd.type === 'SUBMIT_REQUEST' ? null : 'forbidden';
    if (client.role === ROLES.ENGINEER) {
      if (cmd.type === 'SET_PRIORITY') return this.#checkEngineerPriority(client, cmd, state);
      // Что нашёл при осмотре — только по своему принятому вызову
      if (cmd.type === 'MCC_FINDING') {
        const bad = this.#checkFindingShape(cmd);
        if (bad) return bad;
        const accepted = state.notifications.some(n => n.taskId === cmd.taskId && n.workerId === client.workerId && n.status === 'ACCEPTED');
        if (!accepted) return 'not_yours';
        return this.engine.checkMccFinding(cmd.taskId, client.workerId);
      }
      // Тревогу получил, в укрытии: только про себя (workerId ставит сервер)
      if (cmd.type === 'EMERGENCY_ACK') {
        if (cmd.sheltered !== undefined && typeof cmd.sheltered !== 'boolean') return 'bad_command';
        if (!state.emergency) return 'no_emergency';
        return state.emergency.roll.some(r => r.workerId === client.workerId) ? null : 'not_in_roll';
      }
      if (cmd.type === 'ARRIVED_ON_SITE') {
        if (typeof cmd.taskId !== 'string') return 'bad_command';
        const t = state.tasks.find(x => x.id === cmd.taskId);
        if (!t) return 'unknown_task';
        const inCrew = t.crew.some(m => m.workerId === client.workerId);
        if (!inCrew) return 'not_yours';
        cmd.workerId = client.workerId;
        return null;
      }
      if (cmd.type === 'FINISH_WORK') {
        if (typeof cmd.taskId !== 'string') return 'bad_command';
        if (cmd.note !== undefined && (typeof cmd.note !== 'string' || cmd.note.length > 500)) return 'bad_command';
        const t = state.tasks.find(x => x.id === cmd.taskId);
        if (!t) return 'unknown_task';
        const inCrew = t.crew.some(m => m.workerId === client.workerId);
        if (!inCrew) return 'not_yours';
        return t.status === 'WORKING' || t.status === 'AWAITING_CLOSE' ? null : 'not_in_work';
      }
      if (cmd.type !== 'RESPOND' && cmd.type !== 'WITHDRAW') return 'forbidden';
      if (typeof cmd.notificationId !== 'string') return 'bad_command';
      if (cmd.type === 'RESPOND' && typeof cmd.accept !== 'boolean') return 'bad_command';
      const n = state.notifications.find(x => x.id === cmd.notificationId);
      if (!n || n.workerId !== client.workerId) return 'not_yours';
      // Ответить можно на ожидающий вызов, отказаться после подтверждения — от принятого
      if (cmd.type === 'RESPOND' && n.status !== 'SENT') return 'not_pending';
      if (cmd.type === 'WITHDRAW' && n.status !== 'ACCEPTED') return 'not_accepted';
      return null;
    }

    if (!isDesk(client.role)) return 'forbidden';
    if (LEAD_ONLY.has(cmd.type)) return client.role === ROLES.SHIFT_LEAD ? this.#validate(cmd, state) : 'shift_lead_only';
    // Выбрать человека вместо предложения системы вправе только начальник смены
    if (cmd.type === 'CREATE_CALL' && cmd.task?.pinnedWorkerId !== undefined && client.role !== ROLES.SHIFT_LEAD) return 'shift_lead_only';
    if (!DESK_COMMANDS.has(cmd.type)) return 'unknown_command';
    return this.#validate(cmd, state);
  }

  /**
   * AOG объявляет и снимает тот, кто на вызове: инженер своего вызова (назначен
   * в бригаду или ждёт его ответа). Другие приоритеты — только диспетчерской.
   */
  #checkEngineerPriority(client, cmd, state) {
    if (typeof cmd.taskId !== 'string' || !PRIORITIES.has(cmd.priority)) return 'bad_command';
    const task = state.tasks.find(t => t.id === cmd.taskId);
    if (!task || task.status === 'COMPLETED') return 'unknown_task';
    // Приоритет меняет только тот, кто вызов принял: непринятый вызов ещё может уйти другому
    const accepted = state.notifications.some(n => n.taskId === task.id && n.workerId === client.workerId && n.status === 'ACCEPTED');
    if (!accepted) return task.crew.some(m => m.workerId === client.workerId) ? 'not_accepted' : 'not_yours';
    // Туда: любой не-AOG вызов становится AOG. Обратно: только к приоритету, который был до AOG
    if (task.priority !== 'AOG') return cmd.priority === 'AOG' ? null : 'bad_priority';
    return cmd.priority === (task.basePriority ?? 'URGENT') ? null : 'bad_priority';
  }

  #checkFindingShape(cmd) {
    if (typeof cmd.taskId !== 'string' || !MCC_FINDINGS.has(cmd.finding)) return 'bad_command';
    if (cmd.note !== undefined && (typeof cmd.note !== 'string' || cmd.note.length > 500)) return 'bad_command';
    return null;
  }

  /** Проверка содержимого: ядро не должно получать задачу на несуществующую стоянку */
  #validate(cmd, state) {
    switch (cmd.type) {
      case 'SET_SHIFT_OPERATOR': {
        const p = cmd.profile;
        if (!p || typeof p !== 'object') return 'bad_command';
        if (typeof p.fullName !== 'string' || p.fullName.length > 100) return 'bad_command';
        if (typeof p.shortName !== 'string' || p.shortName.length > 50) return 'bad_command';
        if (typeof p.tabNo !== 'string' || p.tabNo.length > 20) return 'bad_command';
        if (p.role !== 'SHIFT_LEAD' && p.role !== 'DISPATCHER') return 'bad_command';
        return null;
      }
      case 'MCC_FINDING':
        return this.#checkFindingShape(cmd) ?? this.engine.checkMccFinding(cmd.taskId);
      case 'MCC_DECISION': {
        if (typeof cmd.taskId !== 'string' || !MCC_DECISIONS.has(cmd.decision)) return 'bad_mcc';
        if (cmd.melRef !== undefined && (typeof cmd.melRef !== 'string' || cmd.melRef.length > 40)) return 'bad_mcc';
        if (cmd.comment !== undefined && (typeof cmd.comment !== 'string' || cmd.comment.length > 200)) return 'bad_mcc';
        if (cmd.dueDays !== undefined && (!Number.isInteger(cmd.dueDays) || cmd.dueDays < 1 || cmd.dueDays > 365)) return 'bad_mcc';
        if (cmd.procedures !== undefined && (typeof cmd.procedures !== 'object' || cmd.procedures === null)) return 'bad_mcc';
        if (cmd.placard !== undefined && typeof cmd.placard !== 'boolean') return 'bad_mcc';
        return this.engine.checkMccDecision(cmd.taskId, cmd);
      }
      case 'CREATE_CALL': {
        const t = cmd.task;
        if (!t || typeof t.id !== 'string' || typeof t.standId !== 'string') return 'bad_task';
        const matchedStand = this.engine.getStands().find(s => s.id === t.standId || s.label === t.standId || s.id.toLowerCase() === t.standId.toLowerCase() || s.label.toLowerCase() === t.standId.toLowerCase());
        if (!matchedStand) return 'unknown_stand';
        t.standId = matchedStand.id;
        if (state.closures.some(c => c.kind === 'STAND' && c.targets.includes(t.standId))) return 'stand_closed';
        if (!PRIORITIES.has(t.priority) || !CATEGORIES.has(t.categoryCode)) return 'bad_task';
        if (state.tasks.some(x => x.id === t.id)) return 'duplicate_task';
        if (t.requestId !== undefined && !state.requests.some(r => r.id === t.requestId && r.status === 'NEW')) return 'unknown_request';
        // Бригаду назначает система или начальник смены, а не тело запроса
        if (Array.isArray(t.crew) && t.crew.length > 0) return 'bad_task';
        if (t.status !== undefined && t.status !== 'QUEUED') return 'bad_task';
        if (t.tailNumber !== undefined && (typeof t.tailNumber !== 'string' || !/^[A-Za-zА-Яа-я0-9-]{2,12}$/.test(t.tailNumber))) return 'bad_task';
        return null;
      }
      case 'ADD_CLOSURE': {
        if (cmd.kind !== 'ROAD' && cmd.kind !== 'STAND') return 'bad_command';
        if (!Array.isArray(cmd.targets) || cmd.targets.length === 0 || cmd.targets.length > 400) return 'bad_command';
        if (!cmd.targets.every(t => typeof t === 'string' && t.length > 0 && t.length <= 120)) return 'bad_command';
        if (typeof cmd.label !== 'string' || !cmd.label.trim() || cmd.label.length > 120) return 'bad_command';
        if (typeof cmd.reason !== 'string' || !cmd.reason.trim() || cmd.reason.length > 200) return 'bad_command';
        if (cmd.durationMin !== undefined && !(Number.isFinite(cmd.durationMin) && cmd.durationMin > 0 && cmd.durationMin <= 7 * 24 * 60)) return 'bad_command';
        // Кого касается: всех, только транспорт или только пеших; стоянка закрывается для всех
        if (cmd.for !== undefined && !['ALL', 'VEHICLE', 'WALK'].includes(cmd.for)) return 'bad_command';
        if (cmd.kind === 'STAND' && cmd.for !== undefined && cmd.for !== 'ALL') return 'bad_command';
        if (cmd.source !== undefined && !['A_SMGCS', 'GLONASS_TELEMATICS', 'NOTAM', 'MANUAL'].includes(cmd.source)) return 'bad_command';
        if (cmd.sourceDetail !== undefined && (typeof cmd.sourceDetail !== 'object' || cmd.sourceDetail === null)) return 'bad_command';
        if (state.closures.length >= 100) return 'too_many_closures';
        if (cmd.kind === 'STAND' && !cmd.targets.every(id => this.engine.getStands().some(s => s.id === id))) return 'unknown_stand';
        return null;
      }
      case 'DECLARE_EMERGENCY': {
        if (state.emergency) return 'emergency_active';
        if (!['AIR', 'FIRE', 'BOMB', 'STORM'].includes(cmd.kind)) return 'bad_emergency';
        const z = cmd.zone;
        if (!z || typeof z !== 'object') return 'bad_emergency';
        if (z.kind === 'ALL') return null;
        if (z.kind === 'NORTH' || z.kind === 'SOUTH') return state.airfieldMode === 'SVO' ? null : 'bad_emergency';
        if (z.kind !== 'CIRCLE') return 'bad_emergency';
        if (![z.x, z.y, z.radiusM].every(Number.isFinite) || z.x < -10 || z.x > 110 || z.y < -10 || z.y > 110 || z.radiusM < 50 || z.radiusM > 3000) return 'bad_emergency';
        if (cmd.reason !== undefined && (typeof cmd.reason !== 'string' || cmd.reason.length > 200)) return 'bad_emergency';
        return null;
      }
      case 'PROMOTE_AOG':
        if (typeof cmd.taskId !== 'string') return 'bad_command';
        return state.tasks.some(t => t.id === cmd.taskId && t.status !== 'COMPLETED') ? null : 'unknown_task';
      case 'MANUAL_ASSIGN': {
        if (typeof cmd.taskId !== 'string' || typeof cmd.workerId !== 'string') return 'bad_command';
        if (cmd.reason !== undefined && (typeof cmd.reason !== 'string' || cmd.reason.length > 200)) return 'bad_command';
        if (!state.tasks.some(t => t.id === cmd.taskId && t.status !== 'COMPLETED')) return 'unknown_task';
        if (!state.workers.some(w => w.id === cmd.workerId)) return 'unknown_worker';
        return null;
      }
      case 'UNASSIGN': {
        if (typeof cmd.taskId !== 'string' || typeof cmd.workerId !== 'string') return 'bad_command';
        if (cmd.reason !== undefined && (typeof cmd.reason !== 'string' || cmd.reason.length > 200)) return 'bad_command';
        const t = state.tasks.find(x => x.id === cmd.taskId);
        if (!t || t.status === 'COMPLETED') return 'unknown_task';
        if (!t.crew.some(m => m.workerId === cmd.workerId)) return 'not_yours';
        return null;
      }
      case 'WITHDRAW': {
        if (typeof cmd.notificationId !== 'string') return 'bad_command';
        const n = state.notifications.find(x => x.id === cmd.notificationId);
        if (!n) return 'bad_command';
        return n.status === 'ACCEPTED' ? null : 'not_accepted';
      }
      case 'RUN_SCENARIO':
        return typeof cmd.scenarioId === 'string' && cmd.scenarioId.length > 0 && cmd.scenarioId.length <= 60 ? null : 'bad_command';
      case 'CLEAR_EMERGENCY':
        return state.emergency ? null : 'no_emergency';
      case 'CLEAR_CLOSURE':
        return typeof cmd.id === 'string' && state.closures.some(c => c.id === cmd.id) ? null : 'bad_command';
      case 'APPROVE_CREW': {
        if (typeof cmd.taskId !== 'string' || !Array.isArray(cmd.workerIds) || cmd.workerIds.length > 20) return 'bad_command';
        if (!cmd.workerIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 40)) return 'bad_command';
        const t = state.tasks.find(x => x.id === cmd.taskId);
        if (!t) return 'unknown_task';
        return t.status === 'QUEUED' && t.awaitingApproval ? null : 'not_awaiting';
      }
      case 'CASCADE_DECISION':
        return typeof cmd.taskId === 'string' && typeof cmd.workerId === 'string' && typeof cmd.approve === 'boolean' ? null : 'bad_command';
      case 'FINISH_WORK': {
        if (typeof cmd.taskId !== 'string') return 'bad_command';
        if (cmd.note !== undefined && (typeof cmd.note !== 'string' || cmd.note.length > 500)) return 'bad_command';
        const t = state.tasks.find(x => x.id === cmd.taskId);
        if (!t) return 'unknown_task';
        return t.status === 'WORKING' || t.status === 'AWAITING_CLOSE' ? null : 'not_in_work';
      }
      case 'ARRIVED_ON_SITE': {
        if (typeof cmd.taskId !== 'string') return 'bad_command';
        const t = state.tasks.find(x => x.id === cmd.taskId);
        return t ? null : 'unknown_task';
      }
      case 'APPROVE_COMPLETION': {
        if (typeof cmd.taskId !== 'string') return 'bad_command';
        const t = state.tasks.find(x => x.id === cmd.taskId);
        if (!t) return 'unknown_task';
        return t.status === 'AWAITING_CLOSE' || t.status === 'WORKING' ? null : 'not_awaiting_close';
      }
      case 'REJECT_COMPLETION': {
        if (typeof cmd.taskId !== 'string' || typeof cmd.reason !== 'string') return 'bad_command';
        const t = state.tasks.find(x => x.id === cmd.taskId);
        if (!t) return 'unknown_task';
        return t.status === 'AWAITING_CLOSE' ? null : 'not_awaiting_close';
      }
      case 'SET_PARTS_STOCK':
        if (!Array.isArray(cmd.items) || cmd.items.length === 0 || cmd.items.length > 500) return 'bad_command';
        return cmd.items.every(i => i && typeof i.storeId === 'string' && i.storeId.length <= 40 && typeof i.partName === 'string' && i.partName.trim().length > 0 && i.partName.length <= 200 && Number.isInteger(i.qty) && i.qty >= 0 && i.qty <= 100000) ? null : 'bad_command';
      case 'ADD_FAULT_TYPE':
        if (typeof cmd.name !== 'string' || cmd.name.trim().length < 3 || cmd.name.length > 200) return 'bad_command';
        return typeof cmd.ata === 'string' && /^\d{2}$/.test(cmd.ata) && CATEGORIES.has(cmd.category) ? null : 'bad_command';
      case 'REJECT_REQUEST':
        if (typeof cmd.requestId !== 'string' || typeof cmd.reason !== 'string' || !cmd.reason.trim()) return 'bad_command';
        return state.requests.some(r => r.id === cmd.requestId && r.status === 'NEW') ? null : 'unknown_request';
      case 'CANCEL_CALL':
        if (typeof cmd.taskId !== 'string' || (cmd.reason !== undefined && typeof cmd.reason !== 'string')) return 'bad_command';
        return state.tasks.some(t => t.id === cmd.taskId) ? null : 'unknown_task';
      case 'SET_PRIORITY':
        if (typeof cmd.taskId !== 'string' || !PRIORITIES.has(cmd.priority)) return 'bad_command';
        return state.tasks.some(t => t.id === cmd.taskId && t.status !== 'COMPLETED') ? null : 'unknown_task';
      case 'UPDATE_WORKER': {
        const u = cmd.updates;
        if (typeof cmd.workerId !== 'string' || !u || typeof u !== 'object' || Array.isArray(u)) return 'bad_command';
        if (!state.workers.some(w => w.id === cmd.workerId)) return 'bad_command';
        for (const [k, v] of Object.entries(u)) {
          const ok = WORKER_EDITABLE[k];
          if (!ok || !ok(v)) return 'bad_worker_update';
        }
        return null;
      }
      case 'ADJUST_TASK_TIMER': {
        if (typeof cmd.taskId !== 'string') return 'bad_command';
        if (cmd.deltaSec !== undefined && !Number.isFinite(cmd.deltaSec)) return 'bad_command';
        if (cmd.setRemainingSec !== undefined && !Number.isFinite(cmd.setRemainingSec)) return 'bad_command';
        return state.tasks.some(t => t.id === cmd.taskId) ? null : 'unknown_task';
      }
      case 'TOGGLE_WORKER_MOVEMENT_PAUSE': {
        if (typeof cmd.workerId !== 'string') return 'bad_command';
        if (cmd.paused !== undefined && typeof cmd.paused !== 'boolean') return 'bad_command';
        return state.workers.some(w => w.id === cmd.workerId) ? null : 'bad_command';
      }
      case 'SET_AIRFIELD':
        if (cmd.mode !== 'SVO' && cmd.mode !== 'CUSTOM' && cmd.mode !== 'VDNKH') return 'bad_command';
        if (!Array.isArray(cmd.customElements) || !Array.isArray(cmd.customConnections)) return 'bad_command';
        return cmd.customElements.length > AIRFIELD_MAX_ELEMENTS || cmd.customConnections.length > AIRFIELD_MAX_ELEMENTS ? 'bad_command' : null;
      case 'ADD_WORKER': {
        const w = cmd.worker;
        if (!w || typeof w !== 'object' || Array.isArray(w)) return 'bad_worker';
        const groups = w.aircraftGroups;
        const ok = PERSON_NAME(w.lastName) && PERSON_NAME(w.firstName)
          && (w.middleName === undefined || w.middleName === '' || PERSON_NAME(w.middleName))
          && CATEGORIES.has(w.categoryCode) && typeof w.baseId === 'string' && w.baseId.length <= 40
          && (w.vehicle === 'WALK' || w.vehicle === 'APRON_VEHICLE')
          && PHONE(w.phone) && OPTIONAL_TEXT(60)(w.position)
          && (groups === undefined || (Array.isArray(groups) && groups.length <= 3 && groups.every(g => ['NARROW', 'WIDE', 'REGIONAL'].includes(g))))
          && (w.ratingsValidUntil === undefined || /^\d{4}-\d{2}-\d{2}$/.test(w.ratingsValidUntil));
        return ok ? null : 'bad_worker';
      }
      case 'SET_REGULATION': {
        // Пределы и шаги ядро приводит само (normalizeRegulation); здесь — только форма
        const r = cmd.regulation;
        if (!r || typeof r !== 'object' || Array.isArray(r)) return 'bad_regulation';
        const entries = Object.entries(r);
        const ok = entries.length > 0 && entries.length <= 40 && entries.every(([k, v]) => /^[a-zA-Z]{1,40}$/.test(k)
          && ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean' || (typeof v === 'string' && /^[A-Z_]{1,20}$/.test(v))));
        return ok ? null : 'bad_regulation';
      }
      case 'SET_FAULT_CATALOG': {
        if (typeof cmd.faultId !== 'string' || !/^[A-Za-z0-9_-]{3,64}$/.test(cmd.faultId)) return 'bad_fault';
        const p = cmd.patch;
        if (!p || typeof p !== 'object' || Array.isArray(p)) return 'bad_fault';
        const entries = Object.entries(p);
        if (entries.length === 0 || entries.length > FAULT_PATCH_KEYS.size) return 'bad_fault';
        for (const [k, v] of entries) {
          if (!FAULT_PATCH_KEYS.has(k)) return 'bad_fault';
          if (k === 'name' && !(typeof v === 'string' && v.trim().length >= 3 && v.length <= 200)) return 'bad_fault';
          if (k === 'ata' && !(typeof v === 'string' && /^\d{2}$/.test(v))) return 'bad_fault';
          if (k === 'category' && !CATEGORIES.has(v)) return 'bad_fault';
          if (k === 'priority' && !PRIORITIES.has(v)) return 'bad_fault';
          if (k === 'mel' && !(v === null || MEL_CATEGORIES.has(v))) return 'bad_fault';
          if (k === 'requiredVehicle' && !(v === null || VEHICLE_KINDS.has(v))) return 'bad_fault';
          if (k === 'workSec' && !(Number.isInteger(v) && v >= 10 && v <= 8 * 3600)) return 'bad_fault';
          if (k === 'hidden' && typeof v !== 'boolean') return 'bad_fault';
          if ((k === 'action' || k === 'keywords') && !(typeof v === 'string' && v.length <= 1000 && !/[<>\u0000-\u001f]/.test(v))) return 'bad_fault';
          if (k === 'specialization' && !(typeof v === 'string' && v.length <= 80 && !/[<>\u0000-\u001f]/.test(v))) return 'bad_fault';
          if (k === 'part' && !(v === null || (v && typeof v === 'object' && typeof v.name === 'string' && v.name.trim().length > 0 && v.name.length <= 200))) return 'bad_fault';
          if (k === 'requiredCrew' && !this.#validCrew(v)) return 'bad_fault';
        }
        return null;
      }
      case 'ADD_FAULT': {
        const f = cmd.fault;
        if (!f || typeof f !== 'object' || Array.isArray(f)) return 'bad_fault';
        if (typeof f.id !== 'string' || !/^[A-Za-z0-9_-]{3,64}$/.test(f.id)) return 'bad_fault';
        if (typeof f.name !== 'string' || f.name.trim().length < 3 || f.name.length > 200) return 'bad_fault';
        if (typeof f.ata !== 'string' || !/^\d{2}$/.test(f.ata)) return 'bad_fault';
        if (!CATEGORIES.has(f.category) || !PRIORITIES.has(f.priority)) return 'bad_fault';
        if (!this.#validCrew(f.requiredCrew)) return 'bad_fault';
        if (!(Number.isInteger(f.workSec) && f.workSec >= 10 && f.workSec <= 8 * 3600)) return 'bad_fault';
        if (f.requiredVehicle !== undefined && !VEHICLE_KINDS.has(f.requiredVehicle)) return 'bad_fault';
        if (f.mel !== undefined && !MEL_CATEGORIES.has(f.mel)) return 'bad_fault';
        if (f.part != null && !(typeof f.part === 'object' && typeof f.part.name === 'string' && f.part.name.length <= 200)) return 'bad_fault';
        if (f.action !== undefined && !(typeof f.action === 'string' && f.action.length <= 1000 && !/[<>\u0000-\u001f]/.test(f.action))) return 'bad_fault';
        if (f.keywords !== undefined && !(typeof f.keywords === 'string' && f.keywords.length <= 500 && !/[<>\u0000-\u001f]/.test(f.keywords))) return 'bad_fault';
        return state.faultCatalog?.custom?.some(x => x.id === f.id) ? 'bad_fault' : null;
      }
      case 'REMOVE_FAULT':
      case 'RESET_FAULT_CATALOG':
        return cmd.faultId === undefined ? (cmd.type === 'RESET_FAULT_CATALOG' ? null : 'bad_fault')
          : (typeof cmd.faultId === 'string' && /^[A-Za-z0-9_-]{3,64}$/.test(cmd.faultId) ? null : 'bad_fault');
      case 'SET_TASK_REQUIRED_CREW':
        if (typeof cmd.taskId !== 'string' || !state.tasks.some(t => t.id === cmd.taskId && t.status !== 'COMPLETED')) return 'unknown_task';
        if (!this.#validCrew(cmd.requiredCrew)) return 'bad_task_crew';
        if (cmd.rebuild !== undefined && typeof cmd.rebuild !== 'boolean') return 'bad_task_crew';
        return cmd.reason === undefined || (typeof cmd.reason === 'string' && cmd.reason.length <= 120 && !/[<>\u0000-\u001f]/.test(cmd.reason)) ? null : 'bad_task_crew';
      case 'PLACE_PHANTOM': {
        // Борт вне стоянки: точка на поле (проценты карты), свой код и тип ВС
        const ok = typeof cmd.id === 'string' && /^PH-[A-Z0-9]{2,16}$/.test(cmd.id)
          && [cmd.x, cmd.y].every(v => Number.isFinite(v) && v >= 0 && v <= 100)
          && typeof cmd.aircraftType === 'string' && cmd.aircraftType.length > 0 && cmd.aircraftType.length <= 60 && !/[<>]/.test(cmd.aircraftType);
        if (!ok) return 'bad_phantom';
        return state.phantoms.length >= 20 && !state.phantoms.some(p => p.id === cmd.id) ? 'bad_phantom' : null;
      }
      case 'REMOVE_PHANTOM':
        return typeof cmd.id === 'string' && /^PH-[A-Z0-9]{2,16}$/.test(cmd.id) ? null : 'bad_phantom';
      case 'REMOVE_WORKER':
        if (typeof cmd.workerId !== 'string') return 'bad_command';
        return state.workers.some(w => w.id === cmd.workerId) ? null : 'unknown_worker';
      case 'MOVE_WORKER':
        return typeof cmd.workerId === 'string' && Number.isFinite(cmd.x) && Number.isFinite(cmd.y) ? null : 'bad_command';
      case 'SET_SPEED':
        return typeof cmd.speed === 'number' && cmd.speed >= 0 && cmd.speed <= 100 ? null : 'bad_speed';
      case 'SET_PAUSED':
        return typeof cmd.paused === 'boolean' ? null : 'bad_command';
      case 'SET_MANUAL_ACK':
        return Array.isArray(cmd.workerIds) && cmd.workerIds.every(x => typeof x === 'string') ? null : 'bad_command';
      case 'CONFIGURE_SHIFT': {
        const n = [cmd.b1, cmd.b2, cmd.catA, cmd.vehicles];
        if (cmd.couriers !== undefined && !(Number.isInteger(cmd.couriers) && cmd.couriers >= 0 && cmd.couriers <= 20)) return 'bad_shift';
        return n.every(x => Number.isInteger(x) && x >= 0 && x <= 200) ? null : 'bad_shift';
      }
      case 'SET_VEHICLE_PARK': {
        if (!Array.isArray(cmd.parkings) || cmd.parkings.length === 0 || cmd.parkings.length > 20) return 'bad_shift';
        for (const p of cmd.parkings) {
          if (!p || typeof p !== 'object' || typeof p.id !== 'string' || p.id.length > 40) return 'bad_shift';
          if (p.capacity !== undefined && !(Number.isInteger(p.capacity) && p.capacity >= 0 && p.capacity <= 200)) return 'bad_shift';
          if (p.kinds !== undefined) {
            if (!p.kinds || typeof p.kinds !== 'object' || Array.isArray(p.kinds)) return 'bad_shift';
            for (const [k, v] of Object.entries(p.kinds)) {
              if (!VEHICLE_KINDS.has(k) || !(Number.isInteger(v) && v >= 0 && v <= 100)) return 'bad_shift';
            }
          }
        }
        return null;
      }
      case 'RESPOND':
        return typeof cmd.notificationId === 'string' && typeof cmd.accept === 'boolean' ? null : 'bad_command';
      case 'SET_WEATHER':
        return WEATHER.has(cmd.mode) ? null : 'bad_weather';
      default:
        return null;
    }
  }

  /** Состав бригады из команды: 1–10 строк, категории известны, число целое 1–20 */
  #validCrew(v) {
    return Array.isArray(v) && v.length > 0 && v.length <= 10 && v.every(r => r && typeof r === 'object'
      && CATEGORIES.has(r.categoryCode) && Number.isInteger(r.count) && r.count >= 1 && r.count <= 20);
  }

  /** Кто отвечает на вызовы сам: телефон инженера, пульт или внешнее устройство через API */
  refreshManualAck() { this.#syncManualAck(); }

  #syncManualAck() {
    const external = this.engine.getState().workers.filter(w => w.externalAck).map(w => w.id);
    const ids = [...new Set([...this.deskManualAck, ...this.engineerIds(), ...external])];
    this.engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: ids });
  }

  #presenceToDesks() {
    this.#toDesks({ t: 'presence', engineers: this.engineerIds(), desks: this.deskList() });
  }

  broadcastAlert(msg) {
    this.#toDesks(msg);
  }

  #toDesks(msg) {
    for (const c of this.clients) if (isDesk(c.role)) this.#safeSend(c, msg);
  }

  #journalDecision(e) {
    const { stat, task, simSec } = e;
    const algoMs = Number(((stat.algoDurationMs != null) ? stat.algoDurationMs : 0.15).toFixed(2));
    const durationSec = Number((algoMs / 1000).toFixed(4));
    const candidatesCount = stat.candidateCount ?? (task.crew?.length || 1);

    this.metrics.inc('lineops_decisions_total', 'Решения назначения', { priority: task.priority, audit: stat.auditOk === false ? 'fail' : 'ok' });
    this.log.info('decision', { taskId: task.id, stand: task.standLabel, priority: task.priority, etaMin: stat.systemEtaMinutes, auditOk: stat.auditOk, crew: task.crew.length, algoDurationMs: algoMs });

    // Критерий 22 ТЗ: Явная фиксация времени формирования списка кандидатов в журнале событий
    this.store.addEvent(this.now(), 'system', 'candidates_computed', {
      taskId: task.id,
      stand: task.standLabel,
      candidatesCount,
      durationMs: algoMs,
      durationSec,
      priority: task.priority,
      fastestAvailableEtaMin: stat.fastestAvailableEta ?? null,
      systemEtaMin: stat.systemEtaMinutes
    }, this.roomCode);

    this.store.addDecision(this.now(), simSec, {
      taskId: task.id,
      stand: task.standLabel,
      priority: task.priority,
      etaMin: stat.systemEtaMinutes,
      intuitiveEtaMin: stat.intuitiveEtaMinutes,
      auditOk: stat.auditOk,
      data: { stat, algoDurationMs: algoMs, durationSec, candidatesCount, crew: task.crew.map(m => ({ workerId: m.workerId, workerName: m.workerName, categoryCode: m.categoryCode, etaMinutes: m.etaMinutes, vehicleLabel: m.vehicleLabel })) }
    });
  }

  /**
   * Что видит инженер: только себя (с текущим маршрутом), свои вызовы и задачи
   * со своим участием. Формат совместим с прежним снимком моста.
   */
  /** Полигон смены для навигатора инженера: Шереметьево строится в приложении, свой — присылается целиком по запросу */
  airfieldScene() {
    const s = this.engine.getState();
    const custom = s.airfieldMode === 'CUSTOM' || s.airfieldMode === 'VDNKH';
    return { mode: s.airfieldMode, rev: this.airfieldRev, elements: custom ? s.customElements : [], connections: custom ? s.customConnections : [] };
  }

  #engineerView(workerId, state) {
    const me = state.workers.find(w => w.id === workerId);
    return {
      t: 'snapshot',
      sentAtMs: this.now(),
      simClockSec: Math.round(state.simClockSec),
      shiftStartHour: state.shiftStartHour,
      ...(state.deferredDefects?.length ? {
        deferredDefects: state.deferredDefects.map(d => ({
          id: d.id,
          ...(d.tailNumber ? { tailNumber: d.tailNumber } : {}),
          ...(d.ata ? { ata: d.ata } : {}),
          mel: d.mel,
          ...(d.melRef ? { melRef: d.melRef } : {}),
          dueAtMs: d.dueAtMs,
          defectLabel: d.defectLabel,
          openedAtMs: d.openedAtMs
        }))
      } : {}),
      airfield: { mode: state.airfieldMode, key: `${state.airfieldMode}:${this.airfieldRev}` },
      workers: me ? [{
        id: me.id,
        name: me.name,
        ...(me.fullName ? { fullName: me.fullName } : {}),
        ...(me.position ? { position: me.position } : {}),
        categoryCode: me.categoryCode,
        status: me.status,
        x: r3(me.x),
        y: r3(me.y),
        baseId: me.baseId,
        vehicle: me.vehicle,
        dispatchedCount: me.dispatchedCount,
        ratings: me.ratings,
        ...(me.homingToBase ? { homingToBase: true } : {}),
        ...(me.pathWaypoints?.length ? {
          pathWaypoints: me.pathWaypoints.map(p => ({ x: r3(p.x), y: r3(p.y) })),
          currentSegmentIndex: me.currentSegmentIndex
        } : {})
      }] : [],
      notifications: state.notifications.filter(n => n.workerId === workerId),
      closures: state.closures ?? [],
      ...engineerEmergency(state.emergency, me),
      tasks: (state.tasks || [])
        .filter(t => t && t.status !== 'COMPLETED' && (t.crew || []).some(m => m.workerId === workerId))
        .map(t => ({
          id: t.id,
          status: t.status,
          priority: t.priority,
          basePriority: t.basePriority,
          ...(t.priority === 'AOG' && t.priorityLog?.at(-1)?.by ? { aogBy: t.priorityLog.at(-1).by } : {}),
          standLabel: t.standLabel,
          crew: (t.crew || []).map(m => ({ workerId: m.workerId })),
          createdAtSimSec: t.createdAtSimSec,
          ...(t.part ? { part: t.part } : {}),
          ...(t.partPlan ? { partPlan: t.partPlan } : {}),
          ...(t.mcc ? { mcc: engineerMcc(t) } : {}),
          ...(t.engineerNote ? { engineerNote: t.engineerNote } : {})
        }))
    };
  }
}
