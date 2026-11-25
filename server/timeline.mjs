/**
 * Единая лента смены (GET /api/timeline): команды, решения назначения и
 * служебные события из трёх таблиц журнала — одним списком по времени, с
 * короткой строкой по-русски. Хранение остаётся раздельным (у каждой таблицы
 * свой вид и свои индексы), объединяется только чтение.
 */

const WEATHER_RU = { CLEAR: 'ясно', RAIN: 'дождь', BLIZZARD: 'метель', ICE: 'гололёд', FOG: 'туман' };
const MCC_FINDING_RU = { CONFIRMED: 'дефект подтверждён', AOG: 'вылет невозможен (AOG)', NOT_CONFIRMED: 'дефект не подтвердился' };
const MCC_DECISION_RU = { RECTIFY: 'устранить', DEFER: 'отложить по MEL', AOG: 'AOG — борт на земле', NO_FAULT: 'дефект не подтвердился' };

const COMMAND_TEXT = {
  CREATE_CALL: c => `Вызов: ${c.task?.standLabel ?? c.task?.standId ?? '?'} · ${c.task?.priority ?? ''} · ${c.task?.defectLabel ?? c.task?.categoryCode ?? ''}`.replace(/ · $/, ''),
  SUBMIT_REQUEST: c => `Заявка (${c.request?.source ?? '?'}): ${c.request?.standLabel ?? '?'} · ${c.request?.text ?? ''}`,
  REJECT_REQUEST: c => `Заявка ${c.requestId} отклонена: ${c.reason ?? ''}`,
  CANCEL_CALL: c => `Отмена вызова ${c.taskId}${c.reason ? `: ${c.reason}` : ''}`,
  SET_PRIORITY: c => `Приоритет вызова ${c.taskId}: ${c.priority}${c.by === 'ENGINEER' ? ' (инженер)' : c.by === 'MCC' ? ' (MCC)' : ''}`,
  MCC_FINDING: c => `Осмотр ${c.taskId}: ${MCC_FINDING_RU[c.finding] ?? c.finding}${c.note ? ` — ${c.note}` : ''}`,
  MCC_DECISION: c => `Решение MCC по ${c.taskId}: ${MCC_DECISION_RU[c.decision] ?? c.decision}${c.decision === 'DEFER' ? `${c.melRef ? `, ${c.melRef}` : ''}${c.dueDays ? `, срок ${c.dueDays} сут` : ''}${c.placard ? ', плакард' : ''}` : ''}${c.comment ? ` (${c.comment})` : ''}`,
  PROMOTE_AOG: c => `Вызов ${c.taskId} повышен до AOG`,
  RESPOND: c => `${c.accept ? 'Принял' : 'Отказался от'} вызов${c.accept ? '' : 'а'} ${c.notificationId}`,
  WITHDRAW: c => `Снялся с вызова ${c.notificationId}${c.reason ? `: ${c.reason}` : ''}`,
  MANUAL_ASSIGN: c => `Ручное назначение ${c.workerId} на ${c.taskId}`,
  APPROVE_CREW: c => (c.workerIds?.length ? `Бригада на ${c.taskId} одобрена${c.edited ? ' с правками' : ''}: ${c.workerIds.join(', ')}` : `Вызов ${c.taskId} отдан системе`),
  UNASSIGN: c => `Снят ${c.workerId} с ${c.taskId}${c.reason ? `: ${c.reason}` : ''}`,
  ADD_CLOSURE: c => `Закрыто${c.for === 'VEHICLE' ? ' для транспорта' : c.for === 'WALK' ? ' для пеших' : ''}: ${c.label} (${c.reason})${c.durationMin ? `, на ${c.durationMin} мин` : ''}`,
  CLEAR_CLOSURE: c => `Открыто закрытие ${c.id}`,
  DECLARE_EMERGENCY: c => `ЧС объявлена: ${({ AIR: 'воздушная опасность', FIRE: 'пожар или разлив', BOMB: 'подозрительный предмет', STORM: 'гроза, шквал' })[c.kind] ?? c.kind}, ${({ ALL: 'весь аэродром', NORTH: 'северный комплекс', SOUTH: 'южный комплекс' })[c.zone?.kind] ?? `радиус ${Math.round(c.zone?.radiusM ?? 0)} м`}${c.reason ? ` (${c.reason})` : ''}`,
  CLEAR_EMERGENCY: () => 'Отбой ЧС',
  EMERGENCY_ACK: c => (c.sheltered ? 'Отметился: в укрытии' : 'Получил сигнал ЧС, идёт в укрытие'),
  CASCADE_DECISION: c => `${c.approve ? 'Подтверждено' : 'Отклонено'} снятие ${c.workerId} ради вызова ${c.taskId}`,
  UPDATE_WORKER: c => `Изменён сотрудник ${c.workerId}`,
  MOVE_WORKER: c => `Сотрудник ${c.workerId} перемещён`,
  ADD_WORKER: c => `Принят на смену: ${[c.worker?.lastName, c.worker?.firstName, c.worker?.middleName].filter(Boolean).join(' ')} (${c.worker?.categoryCode ?? '?'}${c.worker?.position ? `, ${c.worker.position}` : ''})`,
  REMOVE_WORKER: c => `Снят со смены ${c.workerId}`,
  SET_REGULATION: c => `Регламент: ${Object.entries(c.regulation ?? {}).map(([k, v]) => `${k} = ${v}`).join(', ')}`,
  SET_FAULT_CATALOG: c => `Каталог, позиция ${c.faultId}: ${Object.entries(c.patch ?? {}).map(([k, v]) => `${k} = ${Array.isArray(v) ? v.map(r => `${r.categoryCode}×${r.count}`).join('+') : v === null ? 'нет' : v && typeof v === 'object' ? (v.name ?? JSON.stringify(v)) : v}`).join(', ')}`,
  ADD_FAULT: c => `Добавлен тип неисправности: ${c.fault?.name ?? c.fault?.id ?? '?'} (ATA ${c.fault?.ata ?? '?'})`,
  REMOVE_FAULT: c => `Убрана позиция каталога ${c.faultId}`,
  RESET_FAULT_CATALOG: c => c.faultId ? `Сброшена позиция каталога ${c.faultId}` : 'Каталог сброшен к исходному',
  SET_TASK_REQUIRED_CREW: c => `Состав вызова ${c.taskId}: ${(c.requiredCrew ?? []).map(r => `${r.categoryCode}×${r.count}`).join(' + ')}${c.rebuild ? ', бригада пересобрана' : ''}`,
  PLACE_PHANTOM: c => `Борт вне стоянки: точка ${Math.round(c.x * 10) / 10}, ${Math.round(c.y * 10) / 10} (${c.aircraftType ?? '?'})`,
  REMOVE_PHANTOM: c => `Убрана точка борта вне стоянки ${c.id}`,
  CONFIGURE_SHIFT: c => `Состав смены: B1 ${c.b1}, B2 ${c.b2}, A ${c.catA}, машин ${c.vehicles}`,
  SET_VEHICLE_PARK: c => `Парк смены: ${(c.parkings ?? []).map(p => `${p.id}: машин ${p.capacity ?? '—'}${p.kinds ? `, спецтехника ${Object.entries(p.kinds).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}`).join('; ')}`,
  RUN_SCENARIO: c => `Сценарий ${c.scenarioId}`,
  SET_WEATHER: c => `Погода: ${WEATHER_RU[c.mode] ?? c.mode}${c.source ? ` (${c.source})` : ''}`,
  FINISH_WORK: c => `Бригада доложила об окончании работ по ${c.taskId}`,
  APPROVE_COMPLETION: c => `Закрытие вызова ${c.taskId} одобрено (${c.by ?? 'диспетчер'}), оформлен CRS`,
  REJECT_COMPLETION: c => `Закрытие вызова ${c.taskId} отклонено: ${c.reason}`,
  SET_SPEED: c => `Скорость ×${c.speed}`,
  SET_PAUSED: c => (c.paused ? 'Пауза' : 'Продолжить'),
  SET_AIRFIELD: c => `Схема аэродрома: ${c.mode}`
};

const EVENT_TEXT = {
  login: d => `Вход (${d.role ?? ''})${d.device ? ` с устройства #${d.device}${d.deviceName ? ` · ${d.deviceName}` : ''}` : ''}`,
  login_failed: d => `Неудачный вход${d.reason ? `: ${d.reason}` : ''}`,
  role_switched: d => `Рабочее место: ${d.from === 'SHIFT_LEAD' ? 'начальник смены' : 'диспетчер'} → ${d.to === 'SHIFT_LEAD' ? 'начальник смены' : 'диспетчер'}`,
  connect: d => `Подключился (${d.role ?? ''})`,
  disconnect: d => `Отключился (${d.role ?? ''})`,
  command_rejected: d => `Команда ${d.type ?? '?'} отклонена: ${d.code}`,
  command_failed: d => `Команда ${d.type ?? '?'} не выполнена ядром`,
  aog_no_reply: () => 'AOG: нет ответа инженера',
  track_error: d => `Ошибка приёма данных: ${d.obj ?? ''} (${d.reason ?? 'некорректная точка'})`,
  track_fix: d => `Геопозиция ${d.obj}: ${d.applied ? 'принята' : 'отклонена'}`,
  route_recalculated: d => `Пересчёт маршрута: ${d.workerName || d.workerId || 'сотрудник'} → ${d.standLabel || d.standId || 'стоянка'}${d.reason ? ` (${d.reason})` : ''}`,
  candidates_computed: d => `Формирование списка кандидатов по вызову ${d.taskId ?? ''} (${d.stand ?? ''}): ${d.candidatesCount ?? '?'} канд., затраченное время ${d.durationSec ?? (d.durationMs ? Number((d.durationMs / 1000).toFixed(4)) : 0)} с (${d.durationMs ?? '?'} мс)`,
  sla_risk_warning: d => `Предупреждение риска SLA: вызов ${d.taskId} на ${d.standLabel || d.standId} (осталось ${fmt(d.slaLeftMin)} мин)${d.alternativeWorkerName ? `, успевает резерв: ${d.alternativeWorkerName}` : ''}`,
  sla_breached: d => `Нарушение норматива SLA: вызов ${d.taskId} на ${d.standLabel || d.standId} превысил 15 мин`,
  gps_lost: d => `Потеря сигнала GPS: ${d.workerName || d.workerId || 'сотрудник'} (${d.reason || 'нет отсчетов'})`,
  gps_recovered: d => `Восстановление сигнала GPS: ${d.workerName || d.workerId || 'сотрудник'} (точность ${d.accuracyM ?? 10} м)`,
  fsm_transition_blocked: d => `Блокировка перехода FSM: вызов ${d.taskId} (${d.from} → ${d.to}): ${d.reason || 'запрещено'}`,
  priority_changed: d => `Приоритет вызова ${d.taskId}: ${d.from} → ${d.to}${d.by === 'ENGINEER' ? ` (инженер${d.workerName ? ` ${d.workerName}` : ''})` : d.by === 'MCC' ? ' (решение MCC)' : ' (диспетчер)'}`,
  shift_resumed: d => `Смена продолжена с закрытой ${d.from}`,
  room_opened: () => 'Смена открыта',
  room_closed: d => `Смена закрыта: ${d.reason ?? ''}`,
  shift_started: () => 'Смена запущена',
  shift_restored: d => `Смена восстановлена со снимка (${Math.round(d.simSec ?? 0)} с)`,
  shift_restore_failed: () => 'Снимок смены не прочитан'
};

/** Большие массивы (схема аэродрома) в ленте — числом элементов */
function compact(value, depth = 0) {
  if (Array.isArray(value)) return value.length > 20 ? `[${value.length} элементов]` : value.map(v => compact(v, depth + 1));
  if (value && typeof value === 'object' && depth < 4) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, compact(v, depth + 1)]));
  return value;
}

const fmt = n => (n == null ? '?' : Math.round(n * 10) / 10);

/** Строка ленты из записи одной из трёх таблиц */
export function toTimelineRow(kind, r) {
  const base = { kind, id: r.id, ts: r.ts, time: new Date(r.ts).toISOString() };
  if (kind === 'command') {
    const text = COMMAND_TEXT[r.type];
    const device = r.payload?.device ? { device: r.payload.device, ...(r.payload.deviceName ? { deviceName: r.payload.deviceName } : {}) } : {};
    return { ...base, simSec: r.simSec, actor: r.actor, role: r.role, type: r.type, ...device, summary: text ? text(r.payload ?? {}) : r.type, data: compact(r.payload) };
  }
  if (kind === 'decision') {
    const audit = r.auditOk === false ? ' · аудит: нарушение' : r.auditOk ? ' · аудит пройден' : '';
    const algoMs = (r.data?.stat?.algoDurationMs != null || r.data?.algoDurationMs != null)
      ? ` · алгос: ${r.data?.stat?.algoDurationMs ?? r.data?.algoDurationMs} мс`
      : '';
    return {
      ...base, simSec: r.simSec, actor: 'system', type: 'DECISION',
      summary: `Назначение ${r.taskId} (${r.stand ?? '?'}, ${r.priority ?? '?'}): ${fmt(r.etaMin)} мин, «на глаз» ${fmt(r.intuitiveEtaMin)} мин${algoMs}${audit}`,
      data: { taskId: r.taskId, stand: r.stand, priority: r.priority, etaMin: r.etaMin, intuitiveEtaMin: r.intuitiveEtaMin, auditOk: r.auditOk, algoDurationMs: r.data?.stat?.algoDurationMs ?? r.data?.algoDurationMs, crew: r.data?.crew }
    };
  }
  const text = EVENT_TEXT[r.type];
  return { ...base, actor: r.actor, type: r.type, summary: text ? text(r.data ?? {}) : r.type, data: compact(r.data) };
}

/**
 * Объединить три журнала: новые первыми; при равном времени — сначала событие,
 * потом команда, потом решение (так они и происходят).
 */
export function mergeTimeline({ commands = [], decisions = [], events = [], limit = 200, since = 0, actor = null }) {
  const order = { decision: 0, command: 1, event: 2 };
  return [
    ...commands.map(r => toTimelineRow('command', r)),
    ...decisions.map(r => toTimelineRow('decision', r)),
    ...events.map(r => toTimelineRow('event', r))
  ]
    .filter(r => r.ts > since && (!actor || r.actor === actor))
    .sort((a, b) => b.ts - a.ts || order[a.kind] - order[b.kind] || b.id - a.id)
    .slice(0, limit);
}

export const AUDIT_EVENT_RU = {
  route_recalculated: 'Пересчёт маршрута',
  route_via_stops: 'Маршрут через промежуточные точки (2 точки)',
  data_discrepancy: 'Рассогласование данных (п. 6.2.1)',
  process_anomaly: 'Аномалия процесса (п. 6.2.1)',
  sla_risk_warning: 'Предупреждение риска SLA',
  sla_breached: 'Нарушение норматива SLA',
  gps_lost: 'Потеря сигнала GPS',
  gps_recovered: 'Восстановление сигнала GPS',
  fsm_transition_blocked: 'Блокировка перехода FSM',
  track_fix: 'Приём геопозиции',
  track_error: 'Ошибка приёма данных',
  candidates_computed: 'Формирование списка кандидатов',
  candidate_list: 'Формирование списка кандидатов',
  DECISION: 'Назначение исполнителя',
  CREATE_CALL: 'Создание вызова',
  RESPOND: 'Принятие наряда',
  WITHDRAW: 'Снятие исполнителя',
  SUBMIT_REQUEST: 'Регистрация замечания',
  REJECT_REQUEST: 'Отклонение замечания',
  CANCEL_CALL: 'Отмена вызова',
  SET_PRIORITY: 'Смена приоритета',
  MANUAL_ASSIGN: 'Ручное назначение',
  APPROVE_CREW: 'Утверждение бригады',
  UNASSIGN: 'Снятие исполнителя',
  CASCADE_DECISION: 'Каскадное решение',
  MCC_DECISION: 'Решение MCC',
  MCC_FINDING: 'Результат осмотра',
  FINISH_WORK: 'Завершение работ',
  APPROVE_COMPLETION: 'Оформление CRS',
  REJECT_COMPLETION: 'Отклонение закрытия',
  DECLARE_EMERGENCY: 'Объявление ЧС',
  CLEAR_EMERGENCY: 'Отбой ЧС',
  EMERGENCY_ACK: 'Подтверждение ЧС',
  ADD_CLOSURE: 'Закрытие участка аэродрома',
  CLEAR_CLOSURE: 'Открытие участка аэродрома',
  login: 'Вход в систему',
  login_failed: 'Ошибка авторизации',
  connect: 'Подключение устройства',
  disconnect: 'Отключение устройства',
  command_rejected: 'Команда отклонена',
  command_failed: 'Сбой выполнения команды',
  shift_started: 'Запуск смены',
  shift_resumed: 'Возобновление смены',
  room_opened: 'Открытие смены',
  room_closed: 'Закрытие смены'
};

export const AUDIT_KIND_RU = {
  command: 'Команда',
  decision: 'Решение назначения',
  event: 'Служебное событие'
};

export const AUDIT_ROLE_RU = {
  DISPATCHER: 'Диспетчер',
  SHIFT_LEAD: 'Начальник смены',
  ENGINEER: 'Инженер',
  REPORTER: 'Заявитель'
};

const csvCell = v => {
  const s = v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  const cut = s.length > 2000 ? s.slice(0, 2000) + '…' : s;
  // Формулы Excel не исполняются: ячейка, начинающаяся с = + - @, экранируется апострофом
  const safe = /^[=+\-@]/.test(cut) ? `'${cut}` : cut;
  return /[",;\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV для Excel: BOM, разделитель «;», хронологический порядок, время ISO с миллисекундами, русскоязычные колонки (Критерий 22) */
export function timelineCsv(rows) {
  const head = ['Время (UTC с мс)', 'Категория', 'Инициатор', 'Роль', 'Событие', 'Время смены (сек)', 'Время формирования кандидатов (мс)', 'Описание', 'Параметры'];
  const sorted = [...rows].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0) || (a.id ?? 0) - (b.id ?? 0));
  const lines = sorted.map(r => {
    const data = r.data || {};
    const candMs = data.durationMs ?? (data.stat?.algoDurationMs != null ? Number(data.stat.algoDurationMs.toFixed(2)) : '');
    return [
      r.time,
      AUDIT_KIND_RU[r.kind] || r.kind,
      r.actor,
      r.role ? (AUDIT_ROLE_RU[r.role] || r.role) : '',
      AUDIT_EVENT_RU[r.type] || r.type,
      r.simSec == null ? '' : Math.round(r.simSec),
      candMs,
      r.summary,
      r.data
    ].map(csvCell).join(';');
  });
  return '\uFEFF' + [head.join(';'), ...lines].join('\r\n') + '\r\n';
}
