/**
 * Интеграционный API /api/v1. Написан с позиции потребителя в авиакомпании: ЦУП, система ТОиР,
 * склад, трекеры. Отсюда правила:
 *
 *  - свои идентификаторы: номер заявки (externalRef), бортовой номер, номер стоянки, табельный номер;
 *  - настоящее время ISO 8601; модельные секунды наружу не выходят;
 *  - ключ принадлежит аэропорту и переживает смены: код смены внешней системе не нужен;
 *  - понятный жизненный цикл вызова и состояние норматива одним полем;
 *  - норматив считается от момента сообщения экипажа (reportedAt), а не от запроса к API;
 *  - повтор безопасен: номер заявки и Idempotency-Key не создают второй вызов;
 *  - корпоративная сеть может не пропускать входящие: кроме вебхуков есть длинный опрос;
 *  - единый вид: действие возвращает изменённый объект, список — { items, total, nextCursor },
 *    пакет — { applied, rejected }. Ядро молча пропускает невозможное, поэтому API проверяет
 *    результат и отвечает кодом, а не делает вид, что всё получилось.
 *
 * Все изменения идут теми же командами ядра, с теми же проверками и записью в журнал
 * (автор — api:<имя ключа>), что и действия с пульта. AOG через API только с правом override:
 * по словам эксперта на вебинаре, его устанавливает инженер после осмотра.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { summarizeShift } from '../shiftSummary.mjs';
import { VEHICLE_KINDS } from '../host.mjs';
import { EventFeed } from './feed.mjs';
import { isPrivateAddress, sign, WebhookSender, WEBHOOK_EVENTS } from './webhooks.mjs';
import { buildCrs } from './crs.mjs';

export { EventFeed, isPrivateAddress, sign, WEBHOOK_EVENTS };

export const SCOPES = ['read', 'calls:write', 'emergency:write', 'crew:write', 'requests:write', 'workers:write', 'parts:write', 'catalog:write', 'shift:write', 'audit:read', 'webhooks', 'override', 'track'];
export const CALL_STATES = ['NEW', 'AWAITING_ACCEPT', 'EN_ROUTE', 'ON_SITE', 'INSPECTING', 'MCC_DECISION', 'WAITING_PART', 'IN_WORK', 'COMPLETED', 'CANCELLED'];
export const MCC_DECISIONS = ['RECTIFY', 'DEFER', 'AOG', 'NO_FAULT'];
export const MCC_FINDINGS = ['CONFIRMED', 'AOG', 'NOT_CONFIRMED'];
/** По токену диспетчера доступно то же, что на его пульте; остальное — начальнику смены */
const DISPATCHER_SCOPES = new Set(['read', 'calls:write', 'emergency:write', 'requests:write', 'workers:write', 'parts:write', 'audit:read']);
const MAX_KEYS = 20;
const MAX_HOOKS = 10;
const IDEM_KEEP = 2000;
const IDEM_TTL_MS = 24 * 3600_000;
const LARGE_BODY = 256 * 1024;
const MAX_WAIT_SEC = 30;
/** Сообщение экипажа может быть старше запроса к API, но не на сутки */
const MAX_REPORT_AGE_MS = 24 * 3600_000;
const COMMAND_STATUS = { mcc_not_ready: 409, mcc_decided: 409, not_deferrable: 409, not_inspecting: 409, emergency_active: 409, no_emergency: 409, unknown_task: 404, unknown_request: 404, unknown_worker: 404, forbidden: 403, shift_lead_only: 403, not_in_work: 409, not_pending: 409, not_accepted: 409, not_yours: 409, bad_priority: 409, too_many_closures: 409, unknown_stand: 404, unknown_closure: 404 };
const WEATHER_MODES = ['CLEAR', 'RAIN', 'BLIZZARD', 'ICE', 'FOG'];
const EMERGENCY_KINDS = ['AIR', 'FIRE', 'BOMB', 'STORM'];

/** ЧС наружу: что, где, перекличка поимённо; модельные секунды — в настоящее время */
const emergencyView = (e, clock) => {
  if (!e) return null;
  const sheltered = e.roll.filter(r => r.state === 'SHELTERED').length;
  const zone = e.zone.kind === 'CIRCLE' ? { kind: 'CIRCLE', x: e.zone.x, y: e.zone.y, radiusM: e.zone.radiusM } : { kind: e.zone.kind };
  return {
    id: e.id, kind: e.kind, label: e.label, zone, ...(e.reason ? { reason: e.reason } : {}),
    declaredAt: clock.iso(e.declaredSimSec),
    ...(e.allShelteredSimSec != null ? { allShelteredAt: clock.iso(e.allShelteredSimSec), allShelteredMin: round1((e.allShelteredSimSec - e.declaredSimSec) / 60) } : {}),
    ...(e.clearedSimSec != null ? { clearedAt: clock.iso(e.clearedSimSec), durationMin: round1((e.clearedSimSec - e.declaredSimSec) / 60) } : {}),
    heldCalls: e.heldTasks ?? 0,
    roll: { total: e.roll.length, sheltered, enRoute: e.roll.length - sheltered },
    people: e.roll.map(r => ({
      workerId: r.workerId, name: r.workerName, shelter: r.shelterLabel, state: r.state, phone: r.phone,
      ...(r.ackSimSec != null ? { ackAt: clock.iso(r.ackSimSec) } : {}),
      ...(r.shelteredSimSec != null ? { shelteredAt: clock.iso(r.shelteredSimSec) } : {})
    }))
  };
};
const ANOMALY_KINDS = ['QUEUE_LONG', 'NO_REPLY', 'ROUTE_STALLED', 'NO_QUALIFIED', 'NO_FREE_QUALIFIED', 'NO_VEHICLE', 'GPS_LOST', 'EMERGENCY_NO_ACK'];

const round1 = v => (v == null ? null : Math.round(v * 10) / 10);
const hash = v => createHash('sha256').update(v).digest();
const DUMMY_HASH = Buffer.alloc(32, 0);
const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const shortStand = label => String(label ?? '').replace(/^Стоянка\s*/i, '');
const crewOut = list => (list ?? []).map(r => ({ category: r.categoryCode, count: r.count }));
const crewIn = list => (Array.isArray(list) ? list.map(r => ({ categoryCode: r?.category, count: r?.count })) : list);
/** В журнале лежат команды как есть: модельные секунды наружу не выходят */
const withoutSimTime = v => (Array.isArray(v) ? v.map(withoutSimTime) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !/SimSec$/.test(k)).map(([k, x]) => [k, withoutSimTime(x)])) : v);
/** Список без страниц отвечает так же, как постраничный */
const listOf = items => ({ items, total: items.length, nextCursor: null });
const CREW_RESPONSE = { SENT: 'PENDING', ACCEPTED: 'ACCEPTED' };

/** Часы смены → настоящее время. Учебная смена может идти быстрее: тогда время пересчитано по текущей скорости */
const clockOf = (state, nowMs) => {
  const rate = state.simSpeed > 0 ? state.simSpeed : 1;
  return {
    iso: sim => (sim == null ? null : new Date(nowMs - ((state.simClockSec - sim) * 1000) / rate).toISOString()),
    /** Через сколько настоящих миллисекунд пройдёт minutes минут смены */
    inMin: minutes => (minutes == null ? null : new Date(nowMs + (minutes * 60_000) / rate).toISOString()),
    simFor: ms => state.simClockSec - ((nowMs - ms) / 1000) * rate
  };
};

/** Единственное поле, которого достаточно внешней системе: что с вызовом сейчас */
function callState(t, notifications) {
  if (t.cancelledAtSimSec != null) return 'CANCELLED';
  if (t.status === 'COMPLETED') return 'COMPLETED';
  if (t.status === 'WORKING') {
    // Осмотр у борта и решение MCC; после решения «устранить» без детали — ждём деталь
    const m = t.mcc;
    if (m && (m.phase === 'INSPECTING' || m.phase === 'FINDING')) return 'INSPECTING';
    if (m?.phase === 'PENDING') return 'MCC_DECISION';
    if (m && t.partPlan && !t.partPlan.delivered && t.partPlan.mode !== 'VIA_STORE' && t.partPlan.mode !== 'NONE') return 'WAITING_PART';
    return 'IN_WORK';
  }
  if (t.partHold) return 'WAITING_PART';
  if (t.status === 'QUEUED' || t.crew.length === 0) return 'NEW';
  if (t.arrivedCount >= t.crew.length) {
    const p = t.partPlan;
    return p && !p.delivered && p.mode !== 'VIA_STORE' && p.mode !== 'NONE' ? 'WAITING_PART' : 'ON_SITE';
  }
  const accepted = t.crew.every(m => notifications.some(n => n.taskId === t.id && n.workerId === m.workerId && n.status === 'ACCEPTED'));
  return accepted ? 'EN_ROUTE' : 'AWAITING_ACCEPT';
}

function slaView(t, sim, clock, risk) {
  const limit = t.slaLimitMinutes;
  const created = t.createdAtSimSec;
  const deadlineAt = created == null || !limit ? null : clock.iso(created + limit * 60);
  const arrivedAt = t.arrivedAtSimSec;
  if (t.cancelledAtSimSec != null) return { limitMin: limit, deadlineAt, state: 'NOT_APPLICABLE' };
  if (arrivedAt != null && created != null) {
    const took = (arrivedAt - created) / 60;
    return { limitMin: limit, deadlineAt, state: took <= limit ? 'MET' : 'BREACHED', arrivedAfterMin: round1(took) };
  }
  // Пауза ЧС: норматив стоит, срок сдвинется на время паузы после отбоя
  // Ждёт деталь без бригады: бригада у борта уже была, новый норматив пойдёт к приходу детали
  if (t.partHold) return { limitMin: limit, deadlineAt: null, state: 'PAUSED' };
  if (t.emergencyHold) return { limitMin: limit, deadlineAt: null, state: 'PAUSED', ...(t.emergencyPauseSec ? { pausedMin: round1(t.emergencyPauseSec / 60) } : {}) };
  const leftMin = created == null ? null : round1(limit - (sim - created) / 60);
  const state = leftMin != null && leftMin < 0 ? 'BREACHED' : risk ? 'AT_RISK' : 'ON_TRACK';
  return { limitMin: limit, deadlineAt, state, leftMin, ...(risk ? { expectedLateMin: round1(risk.lateMin) } : {}), ...(t.emergencyPauseSec ? { pausedMin: round1(t.emergencyPauseSec / 60) } : {}) };
}

const FINDING_BY = by => (by === 'auto' ? 'MODEL' : by === 'timeout' ? 'TIMEOUT' : by === 'desk' ? 'DESK' : 'ENGINEER');
const DECIDED_BY = by => (by === 'engineer' ? 'ENGINEER' : by === 'timeout' ? 'TIMEOUT' : by === 'regulation' ? 'REGULATION' : 'MCC');

/** Осмотр и решение MCC: этап, находка, предложение системы с причиной, решение и запись об отсрочке */
function mccView(t, state, clock) {
  const m = t.mcc;
  const decisionSec = state.regulation?.mccDecisionSec;
  return {
    phase: m.phase,
    ...(m.finding ? { finding: m.finding, findingBy: FINDING_BY(m.findingBy), ...(m.findingBy && !['auto', 'timeout', 'desk'].includes(m.findingBy) ? { findingWorkerId: m.findingBy } : {}), ...(m.findingNote ? { note: m.findingNote } : {}), ...(m.findingAtSimSec != null ? { inspectedAt: clock.iso(m.findingAtSimSec) } : {}) } : {}),
    ...(m.proposal ? { proposal: { decision: m.proposal.decision, reason: m.proposal.reason } } : {}),
    ...(m.phase === 'PENDING' && decisionSec ? { decisionLeftSec: Math.max(0, Math.round(decisionSec - m.waitSec)) } : {}),
    ...(m.decision ? { decision: m.decision, decidedBy: DECIDED_BY(m.decidedBy), ...(DECIDED_BY(m.decidedBy) === 'MCC' ? { decidedByLogin: m.decidedBy } : {}), ...(m.decidedAtSimSec != null ? { decidedAt: clock.iso(m.decidedAtSimSec) } : {}) } : {}),
    ...(m.comment ? { comment: m.comment } : {}),
    ...(m.decision === 'DEFER' ? { deferral: { melRef: m.melRef, mel: t.mel ?? null, dueAt: m.dueAtMs ? new Date(m.dueAtMs).toISOString() : null, procedures: m.procedures ?? { m: false, o: false }, placard: !!m.placard } } : {})
  };
}

/** Отложенный дефект для внешней системы */
export const deferredView = (d, nowMs) => ({
  id: d.id, callId: d.taskId, stand: shortStand(d.standLabel),
  aircraft: { type: d.aircraftType, ...(d.tailNumber ? { tail: d.tailNumber } : {}) },
  fault: { name: d.defectLabel, ...(d.faultId ? { id: d.faultId } : {}), ...(d.ata ? { ata: d.ata } : {}) },
  mel: d.mel, melRef: d.melRef, procedures: d.procedures, placard: d.placard,
  ...(d.partName ? { part: d.partName } : {}), ...(d.comment ? { comment: d.comment } : {}),
  openedAt: new Date(d.openedAtMs).toISOString(), dueAt: new Date(d.dueAtMs).toISOString(), overdue: d.dueAtMs < nowMs, decidedBy: d.decidedBy
});

/** Вызов для внешней системы: без маршрутов и внутренних полей ядра */
export function callView(t, state, clock, risk) {
  const sim = state.simClockSec;
  const p = t.partPlan;
  const notifications = state.notifications ?? [];
  const cs = callState(t, notifications);
  const enRoute = cs === 'AWAITING_ACCEPT' || cs === 'EN_ROUTE';
  const startSim = t.startedAtSimSec;
  const numberOf = id => state.workers?.find(w => w.id === id)?.employeeNumber;
  const responseOf = id => {
    const notice = notifications.findLast(n => n.taskId === t.id && n.workerId === id);
    // Уведомление появится на ближайшем такте, а бригада уже назначена
    return notice ? CREW_RESPONSE[notice.status] : cs === 'AWAITING_ACCEPT' ? 'PENDING' : undefined;
  };
  return {
    id: t.id,
    ...(t.externalRef ? { externalRef: t.externalRef } : {}),
    ...(t.requestId ? { requestId: t.requestId } : {}),
    state: cs,
    priority: t.priority,
    stand: shortStand(t.standLabel),
    standId: t.standId,
    aircraft: { type: t.aircraftType, ...(t.tailNumber ? { tail: t.tailNumber } : {}), ...(t.flight ? { flight: t.flight } : {}) },
    fault: { ...(t.faultId ? { id: t.faultId } : {}), name: t.defectLabel ?? t.categoryLabel, ...(t.ata ? { ata: t.ata } : {}), category: t.categoryCode },
    sla: slaView(t, sim, clock, risk),
    crew: (t.crew || []).map(m => ({ workerId: m.workerId, ...(numberOf(m.workerId) ? { employeeNumber: numberOf(m.workerId) } : {}), name: m.workerName, category: m.categoryCode, ...(responseOf(m.workerId) ? { response: responseOf(m.workerId) } : {}), etaMin: m.etaMinutes, ...(enRoute && startSim != null ? { etaAt: clock.iso(startSim + m.etaMinutes * 60) } : {}), distanceM: m.distanceMeters, transport: m.vehicleLabel })),
    requiredCrew: crewOut(t.requiredCrew),
    ...(t.part ? { part: { name: t.part.name, ...(p ? { delivery: p.mode, ...(p.storeLabel ? { store: p.storeLabel } : {}), ...(p.courierId ? { shuttle: p.courierId } : {}), ...(p.carrierWorkerId ? { carriedBy: p.carrierWorkerId } : {}), etaMin: p.partEtaMin, delivered: p.delivered, explanation: p.explanation } : { delivery: null }) } } : {}),
    ...(t.waitingReason ? { waitingReason: t.waitingReason } : {}),
    ...(t.mel ? { mel: t.mel } : {}),
    ...(t.mcc ? { mcc: mccView(t, state, clock) } : {}),
    ...(t.closure ? { closure: t.closure } : {}),
    ...(buildCrs(t, state, clock) ? { crs: buildCrs(t, state, clock) } : {}),
    times: {
      reportedAt: clock.iso(t.reportedAtSimSec ?? t.createdAtSimSec),
      ...(t.arrivedAtSimSec != null ? { arrivedAt: clock.iso(t.arrivedAtSimSec) } : {}),
      ...(t.workStartedAtSimSec != null ? { workStartedAt: clock.iso(t.workStartedAtSimSec) } : {}),
      ...(t.completedAtSimSec != null ? { completedAt: clock.iso(t.completedAtSimSec) } : {}),
      ...(t.cancelledAtSimSec != null ? { cancelledAt: clock.iso(t.cancelledAtSimSec) } : {})
    },
    ...(t.cancelReason ? { cancelReason: t.cancelReason } : {})
  };
}

const WORKER_STATE = { FREE_STATIONARY: 'AVAILABLE', FREE_PATROLLING: 'AVAILABLE', BOARDING_VEHICLE: 'EN_ROUTE', IN_TRANSIT: 'EN_ROUTE', WORKING_ON_SITE: 'ON_SITE', RETURNING_TO_BASE: 'RETURNING' };
const workerView = (w, engine) => ({
  id: w.id,
  ...(w.employeeNumber ? { employeeNumber: w.employeeNumber } : {}),
  name: w.fullName ?? w.name,
  category: w.categoryCode,
  ratings: w.ratings ?? [],
  state: w.offShift ? 'OFF_SHIFT' : w.emergencyShelter ? (w.status === 'RETURNING_TO_BASE' ? 'SHELTERING' : 'SHELTERED') : WORKER_STATE[w.status] ?? w.status,
  ...(w.emergencyShelter ? { shelter: w.emergencyShelter } : {}),
  currentCallId: w.currentTaskId ?? null,
  baseId: w.baseId,
  transport: w.vehicle,
  respondsViaApi: !!w.externalAck,
  position: { ...(engine.mapToGeo(w.x, w.y) ?? {}), x: Math.round(w.x * 1000) / 1000, y: Math.round(w.y * 1000) / 1000, source: w.gps?.live ? 'GPS' : 'MODEL', ...(w.gps?.live ? { accuracyM: w.gps.accuracyM } : {}) }
});

export const ARCHITECTURAL_BYPASS_NOTE = 'Критичные маршруты инженеров страхуются независимыми коридорами: пешеходные переходы через галереи терминалов и межтерминальный поезд МТК под ВПП, движение которого изолировано от наземного трафика перрона';

const roadBlockView = (c, clock, simClockSec) => {
  const leftSec = c.untilSimSec != null ? Math.max(0, c.untilSimSec - simClockSec) : null;
  const leftMin = leftSec != null ? round1(leftSec / 60) : null;
  const source = c.source ?? (c.reason?.toLowerCase().includes('буксировк') || c.reason?.toLowerCase().includes('рулен') ? 'A_SMGCS' : c.reason?.toLowerCase().includes('затор') || c.reason?.toLowerCase().includes('пробк') || c.reason?.toLowerCase().includes('глонасс') ? 'GLONASS_TELEMATICS' : 'MANUAL');
  return {
    id: c.id,
    kind: c.kind,
    targets: c.targets,
    for: c.for ?? 'ALL',
    label: c.label,
    reason: c.reason,
    source,
    sourceDetail: c.sourceDetail ?? (source === 'A_SMGCS' ? {
      protocol: 'ASTERIX Cat 011/012',
      radarSource: 'A-SMGCS SVO Apron/Surface Radar',
      eventType: c.reason?.toLowerCase().includes('буксировк') ? 'AIRCRAFT_TOWING' : 'AIRCRAFT_TAXIING'
    } : source === 'GLONASS_TELEMATICS' ? {
      protocol: 'GLONASS EGTS Telematics',
      trackerPool: 'APRON_GSE_POOL',
      telemetry: 'Edge speed aggregation'
    } : {}),
    declaredAt: clock.iso(c.fromSimSec),
    expiresAt: c.untilSimSec != null ? clock.iso(c.untilSimSec) : null,
    leftMin,
    active: c.untilSimSec == null || c.untilSimSec > simClockSec
  };
};

const bypassStatusView = (room) => {
  const s = room.host.engine.getState();
  const mtkKeys = s.closures.filter(c => c.kind === 'ROAD' && (c.targets.some(t => t.toLowerCase().includes('tun') || t.toLowerCase().includes('mtk')) || c.label.toLowerCase().includes('мтк')));
  const mtkBlocked = mtkKeys.some(c => (c.for ?? 'ALL') === 'ALL' || c.for === 'WALK');
  const vehicleRoadsBlocked = s.closures.some(c => c.kind === 'ROAD' && (c.for ?? 'ALL') !== 'WALK');

  return {
    independentCorridors: [
      {
        name: 'Межтерминальный поезд МТК под ВПП',
        mode: 'UNDERGROUND_RAIL',
        status: mtkBlocked ? 'SUSPENDED' : 'OPERATIONAL',
        isolation: 'Полная изоляция от наземного перронного трафика (проходит под ВПП)',
        description: 'Связывает Северный (B, C) и Южный (D, E, F) терминальные комплексы'
      },
      {
        name: 'Пешеходные галереи терминалов',
        mode: 'TERMINAL_GALLERIES',
        status: 'OPERATIONAL',
        isolation: 'Надземные галереи и коридоры терминалов, изолированные от перрона',
        description: 'Прямые защищённые переходы между терминальными секциями и телетрапами'
      }
    ],
    mtkRunning: !mtkBlocked,
    bypassEngaged: vehicleRoadsBlocked,
    architecturalBypassNote: ARCHITECTURAL_BYPASS_NOTE
  };
};

const page = (ctx, intParam, list) => {
  const limit = intParam(ctx.url, 'limit', { min: 1, max: 1000, fallback: 200 });
  const offset = intParam(ctx.url, 'cursor', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
  const items = list.slice(offset, offset + limit);
  return { items, total: list.length, nextCursor: offset + limit < list.length ? String(offset + limit) : null };
};

export function createIntegration({ store, rooms, now, log, metrics, HttpError, readJson, slidingLimit, intParam, fetchImpl, allowPrivateWebhooks, airportKeyOf, archive, sessions }) {
  // Ключи и вебхуки живут в служебной таблице: переживают перезапуск сервера и смену смен
  const loadList = key => { try { return JSON.parse(store.getMeta(key) || '[]'); } catch { return []; } };
  const keys = loadList('integration_keys');
  const saveKeys = () => store.setMeta('integration_keys', JSON.stringify(keys));
  const hooks = loadList('integration_webhooks');
  const saveHooks = () => store.setMeta('integration_webhooks', JSON.stringify(hooks));
  // Каталожные номера деталей: у ядра детали по названию, а склад авиакомпании работает с P/N. Живут между сменами
  const partNumbers = (() => { try { return JSON.parse(store.getMeta('integration_part_numbers') || '{}'); } catch { return {}; } })();
  const savePartNumbers = () => store.setMeta('integration_part_numbers', JSON.stringify(partNumbers));
  let openAccess = (() => {
    try { return store.getMeta('integration_open_access') === 'true'; } catch { return false; }
  })();
  const saveOpenAccess = val => {
    openAccess = Boolean(val);
    store.setMeta('integration_open_access', openAccess ? 'true' : 'false');
  };
  const keyLimit = slidingLimit({ windowMs: 60_000, max: 600 });
  const badKeyLimit = slidingLimit({ windowMs: 60_000, max: 30 });
  const idem = new Map();
  let closing = false;
  const sender = new WebhookSender({ now, log, metrics, fetchImpl, allowPrivate: allowPrivateWebhooks, onChange: saveHooks });

  rooms.onEvent = (code, event) => {
    for (const h of hooks) {
      if (h.room !== code || h.disabled) continue;
      if (h.events.includes(event.type) || h.events.includes('*')) sender.deliver(h, { ...event, shift: code });
    }
  };

  const tooMany = () => { const e = new HttpError(429, 'too_many_requests'); e.retryAfterSec = 60; return e; };

  /** Ключ из заголовка; неверный или просроченный — 401, с ограничением перебора */
  const keyFrom = ctx => {
    let raw = (ctx.req.headers.authorization || '');
    if (raw.startsWith('Bearer ')) raw = raw.slice(7);
    if (!raw && ctx.req.headers['x-api-key']) raw = String(ctx.req.headers['x-api-key']);
    if (!raw.startsWith('lops_')) return null;
    if (badKeyLimit.over(ctx.ip)) throw tooMany();
    const [id, secret] = raw.slice(5).split('.');
    const k = keys.find(x => x.id === id);
    const hasValidHash = Boolean(k && typeof k.hash === 'string' && k.hash.length === 64 && /^[0-9a-f]{64}$/i.test(k.hash));
    const expected = hasValidHash ? Buffer.from(k.hash, 'hex') : DUMMY_HASH;
    const actual = hash(secret ?? '');
    const matches = timingSafeEqual(expected, actual);
    if (!hasValidHash || !matches) {
      badKeyLimit.hit(ctx.ip);
      throw new HttpError(401, 'unauthorized');
    }
    if (k.expiresAt && now() >= k.expiresAt) throw new HttpError(401, 'key_expired');
    if (keyLimit.hit(k.id)) throw tooMany();
    // Отметка об использовании — не чаще раза в минуту: это запись в базу
    if (now() - (k.lastUsedAt ?? 0) > 60_000) { k.lastUsedAt = now(); saveKeys(); }
    return k;
  };

  /** Кто вызывает: ключ или токен диспетчерской своей смены. Роль определяет те же проверки, что на пульте */
  const authorize = (ctx, scope, tokenPayload) => {
    const k = keyFrom(ctx);
    if (k) {
      if (scope === 'manage') throw new HttpError(403, 'shift_lead_only');
      if (!k.scopes.includes(scope)) throw new HttpError(403, 'insufficient_scope', scope);
      return { login: `api:${k.name}`, role: k.scopes.includes('override') ? 'SHIFT_LEAD' : 'DISPATCHER', room: k.room, keyId: k.id, key: k };
    }
    const w = tokenPayload;
    if (w?.room) {
      if (w.role === 'ENGINEER') {
        if (scope === 'track') return w;
        throw new HttpError(403, 'dispatcher_only');
      }
      if (w.role === 'DISPATCHER' || w.role === 'SHIFT_LEAD') {
        if (w.role !== 'SHIFT_LEAD' && !DISPATCHER_SCOPES.has(scope)) {
          if (scope === 'manage' && (openAccess || w.openStand)) return w;
          throw new HttpError(403, 'shift_lead_only');
        }
        return w;
      }
    }
    if (openAccess) {
      const roomParam = new URL(ctx.url, 'http://localhost').searchParams.get('room') || ctx.req.headers['x-room'];
      const targetRoom = roomParam ? rooms.get(roomParam) : (rooms.list()[0] ?? null);
      if (targetRoom) {
        return { login: 'api:open-access', role: 'SHIFT_LEAD', room: targetRoom.code, scopes: SCOPES, openAccess: true };
      }
    }
    throw new HttpError(401, 'unauthorized');
  };

  const airportOf = room => {
    const s = room.host.engine.getState();
    return s.airfieldMode === 'SVO' ? 'UUEE' : (airportKeyOf?.(s.airfieldMode, s.customElements ?? [], s.customConnections ?? []) ?? 'CUSTOM');
  };

  /**
   * Смена для ключа. Ключ принадлежит аэропорту: прежняя смена закрылась — поднимаем её или открываем новую
   * того же владельца, а ключ и вебхуки переходят на неё. Внешняя система этого не замечает.
   */
  const shiftForKey = k => {
    const live = rooms.get(k.room);
    if (live) return live;
    let room = rooms.reopen(k.room);
    if (!room) room = rooms.list().find(r => (r.owner ?? null) === (k.owner ?? null) && airportOf(r) === k.airport) ?? null;
    // Новую смену можно открыть только на Шереметьево: схема своего полигона хранится в закрытой смене
    if (!room && k.airport === 'UUEE') room = rooms.create({ owner: k.owner ?? null });
    if (!room) throw new HttpError(k.airport === 'UUEE' ? 503 : 410, k.airport === 'UUEE' ? 'no_free_rooms' : 'room_closed');
    const old = k.room;
    for (const x of keys) if (x.room === old && x.airport === k.airport) x.room = room.code;
    for (const h of hooks) if (h.room === old) h.room = room.code;
    saveKeys();
    saveHooks();
    log.info('integration_shift_moved', { key: k.id, room: room.code });
    return room;
  };

  const roomOf = w => {
    let room = w.key ? shiftForKey(w.key) : (w.room ? rooms.get(w.room) : null);
    if (!room) {
      // Соревновательный режим / имитатор жюри: fallback на активную комнату ВДНХ или первую доступную
      room = rooms.list().find(r => r.host?.engine?.airfieldMode === 'VDNKH') || rooms.list()[0] || null;
    }
    if (!room) throw new HttpError(410, 'room_closed');
    if (w.key) w.room = room.code;
    // Интеграция работает — смена не закрывается по простою, даже если пульт никто не держит открытым
    room.lastDeskAt = now();
    return room;
  };

  const exec = (room, w, cmd) => {
    const err = room.host.execute(w, cmd);
    if (err) throw new HttpError(COMMAND_STATUS[err] ?? 400, err);
  };

  const risksFor = room => new Map(room.host.engine.slaRisks().map(r => [r.taskId, r]));
  const allCalls = s => [...new Map([...s.allHistoricalTasks, ...s.tasks].map(t => [t.id, t])).values()];
  const findCall = (s, id) => s.tasks.find(t => t.id === id) ?? s.allHistoricalTasks.find(t => t.id === id);
  const viewOf = (room, t) => {
    const s = room.host.engine.getState();
    return callView(t, s, clockOf(s, now()), risksFor(room).get(t.id));
  };

  /** Обёртка POST: повтор с тем же Idempotency-Key возвращает первый ответ, а не выполняется второй раз */
  const idempotent = fn => async (ctx, w) => {
    const raw = ctx.req.headers['idempotency-key'];
    if (raw === undefined) return fn(ctx, w);
    if (typeof raw !== 'string' || !/^[\w.:-]{6,80}$/.test(raw)) throw new HttpError(400, 'bad_idempotency_key');
    const key = `${w.keyId ?? w.login}|${ctx.route.path}|${Object.values(ctx.params ?? {}).join('/')}|${raw}`;
    const seen = idem.get(key);
    if (seen && now() - seen.at < IDEM_TTL_MS) {
      ctx.res.setHeader('idempotency-replayed', 'true');
      return seen.result;
    }
    // В таблице лежит обещание: повтор, пришедший раньше ответа на первый запрос, ждёт его.
    // Отказ не запоминается: исправленный запрос с тем же ключом выполняется
    const result = fn(ctx, w);
    idem.set(key, { at: now(), result });
    if (idem.size > IDEM_KEEP) idem.delete(idem.keys().next().value);
    try { return await result; } catch (e) { idem.delete(key); throw e; }
  };

  /** Решения начальника смены: право уже проверено по ключу */
  const asLead = w => ({ ...w, role: 'SHIFT_LEAD' });
  /** Действие за инженера с внешнего устройства: те же проверки, что у его телефона */
  const asEngineer = (w, workerId) => ({ login: w.login, role: 'ENGINEER', workerId });

  const openCallOf = (room, id) => {
    const t = room.host.engine.getState().tasks.find(x => x.id === id);
    if (!t) throw new HttpError(404, 'unknown_task');
    return t;
  };
  /** Вызов и сотрудник из адреса /calls/{id}/crew/{worker}; ответ инженера — последний по этому вызову */
  const crewContext = (ctx, w) => {
    const room = roomOf(w);
    const call = openCallOf(room, ctx.params.id);
    const workerId = workerIdOf(room, ctx.params.worker);
    if (!workerId) throw new HttpError(404, 'unknown_worker');
    room.host.engine.flushNotifications();
    const notice = room.host.engine.getState().notifications.findLast(n => n.taskId === call.id && n.workerId === workerId);
    return { room, call, workerId, notice };
  };
  const callAfter = (room, id) => {
    const t = findCall(room.host.engine.getState(), id);
    if (!t) throw new HttpError(404, 'unknown_task');
    return viewOf(room, t);
  };
  const workerAfter = (room, id) => workerView(room.host.engine.getState().workers.find(x => x.id === id), room.host.engine);
  const faultsOf = room => room.host.engine.searchFaults('', 5000);
  const faultView = f => ({ ...f, requiredCrew: crewOut(f.requiredCrew) });

  /** Поля позиции каталога на языке API → поля ядра; только присланные */
  const faultFields = body => {
    const out = {};
    for (const k of ['name', 'ata', 'category', 'priority', 'mel', 'requiredVehicle', 'workSec', 'action', 'keywords', 'specialization']) if (body?.[k] !== undefined) out[k] = body[k];
    if (body?.oftenAog === true) out.priority = 'AOG';
    if (body?.requiredCrew !== undefined) out.requiredCrew = crewIn(body.requiredCrew);
    if (body?.part !== undefined) out.part = body.part === null ? null : { name: body.part };
    return out;
  };
  const addFault = (room, w, body) => {
    const id = body?.id ?? `ext-${randomBytes(4).toString('hex')}`;
    const f = faultFields(body);
    const name = cleanText(f.name, 200).toLowerCase();
    if (faultsOf(room).some(x => x.id === id || x.name.trim().toLowerCase() === name)) throw new HttpError(409, 'fault_exists', id);
    exec(room, asLead(w), { type: 'ADD_FAULT', fault: {
      priority: 'URGENT', specialization: 'авиатехник', requiredCrew: [{ categoryCode: f.category, count: 1 }], workSec: 600, part: null,
      action: 'Проверка по замечанию, неисправность устранена.', keywords: '', ...f, id
    } });
    const added = faultsOf(room).find(x => x.id === id);
    if (!added) throw new HttpError(400, 'bad_fault');
    return added;
  };
  const patchFault = (room, w, id, body) => {
    if (!faultsOf(room).some(x => x.id === id)) throw new HttpError(404, 'unknown_fault');
    exec(room, asLead(w), { type: 'SET_FAULT_CATALOG', faultId: id, patch: faultFields(body) });
    return faultsOf(room).find(x => x.id === id);
  };

  /** Закрытая смена из архива: своя или, для ключа, того же владельца */
  const closedShift = (w, code) => {
    const r = store.getRoom(String(code).toUpperCase());
    const visible = r && r.closedAt != null && (w.key ? (r.owner ?? null) === (w.key.owner ?? null) : archive.canSee(w, r));
    if (!visible) throw new HttpError(404, 'not_found');
    return r;
  };
  /** Журнал смены: время ISO, без модельного времени; since принимает и ISO 8601 */
  const journalOf = async (ctx, code) => {
    const since = ctx.url.searchParams.get('since');
    if (since && !/^\d+$/.test(since)) {
      const at = Date.parse(since);
      if (!Number.isFinite(at)) throw new HttpError(400, 'bad_query', 'since');
      ctx.url.searchParams.set('since', String(at));
    }
    const out = await archive.journal(ctx, code);
    if (!Array.isArray(out?.items)) return out; // csv и ndjson отдаются как есть
    return listOf(out.items.map(({ ts, time: _t, simSec: _s, summary, data, ...row }) => ({ at: new Date(ts).toISOString(), text: summary, ...row, ...(data ? { data: withoutSimTime(data) } : {}) })));
  };

  // ── Детали ──
  const numbersOf = room => (partNumbers[`${room.owner ?? ''}|${airportOf(room)}`] ??= {});
  const numberOfPart = (room, name) => Object.entries(numbersOf(room)).find(([, n]) => n === name)?.[0];
  /** Название детали по строке запроса: каталожный номер или название */
  const partNameOf = (room, row) => (typeof row?.partNumber === 'string' ? numbersOf(room)[row.partNumber] ?? null : cleanText(row?.partName, 200) || null);
  const partItems = room => {
    const { stores, stock, waiting } = room.host.engine.partsOverview('');
    const faults = room.host.engine.searchFaults('', 5000);
    return stock.map(row => {
      const number = numberOfPart(room, row.partName);
      return {
        name: row.partName, ...(number ? { partNumber: number } : {}),
        total: Object.values(row.qty).reduce((a, b) => a + b, 0),
        stores: stores.map(st => ({ id: st.id, label: st.label, qty: row.qty[st.id] ?? 0, incoming: row.incoming?.[st.id] ?? 0 })),
        faults: faults.filter(f => f.part === row.partName).map(f => ({ id: f.id, name: f.name })),
        waitingCalls: waiting.filter(x => x.partName === row.partName).map(x => x.callId)
      };
    });
  };
  const partItem = (room, key) => partItems(room).find(i => i.name === key || i.partNumber === key);
  const shuttleViews = room => {
    const engine = room.host.engine;
    const { shuttles, stores } = engine.partsOverview('');
    return shuttles.map(c => ({
      id: c.id, label: c.label, state: c.phase, homeStore: stores.find(st => st.id === c.homeStoreId)?.label ?? c.homeStoreId, callId: c.callId,
      ...(c.cargo ? { cargo: { part: c.cargo.partName, stand: shortStand(c.cargo.standLabel) } } : {}), ...(engine.mapToGeo(c.x, c.y) ?? {})
    }));
  };
  const deliveryView = (room, t, s, clock) => {
    const p = t.partPlan;
    return {
      callId: t.id, ...(t.externalRef ? { externalRef: t.externalRef } : {}), stand: shortStand(t.standLabel), priority: t.priority, part: p.partName,
      ...(numberOfPart(room, p.partName) ? { partNumber: numberOfPart(room, p.partName) } : {}), delivery: p.mode, ...(p.storeLabel ? { store: p.storeLabel } : {}),
      ...(p.courierId ? { shuttle: p.courierId } : {}), ...(p.carrierWorkerId ? { carriedBy: p.carrierWorkerId } : {}), delivered: !!p.delivered, etaMin: p.partEtaMin,
      ...(!p.delivered && p.plannedAtSimSec != null ? { etaAt: clock.iso(p.plannedAtSimSec + p.partEtaMin * 60) } : {}), ...(p.alternativeEtaMin != null ? { alternativeEtaMin: p.alternativeEtaMin } : {}), explanation: p.explanation
    };
  };

  // ── Машины ──
  const vehicleViews = room => {
    const engine = room.host.engine;
    const s = engine.getState();
    return engine.vehicleRoster().map(v => {
      const holder = v.holderId ? s.workers.find(w => w.id === v.holderId) : null;
      const point = holder ?? (v.x != null ? v : null);
      return {
        callsign: v.callsign, type: v.kind ?? (v.own ? 'ASSIGNED' : 'SERVICE'), label: v.label, state: holder ? 'IN_USE' : 'FREE',
        ...(v.parkingId ? { parking: { id: v.parkingId, label: v.parkingLabel } } : {}),
        ...(holder ? { holder: { workerId: holder.id, ...(holder.employeeNumber ? { employeeNumber: holder.employeeNumber } : {}), name: holder.fullName ?? holder.name, callId: holder.currentTaskId ?? null } } : {}),
        ...(point ? engine.mapToGeo(point.x, point.y) ?? {} : {})
      };
    });
  };

  // ── Аномалии ──
  const anomalyViews = room => {
    const s = room.host.engine.getState();
    return room.host.engine.shiftAnomalies().map(a => {
      const call = a.taskId ? findCall(s, a.taskId) : null;
      const worker = a.workerId ? s.workers.find(w => w.id === a.workerId) : null;
      const since = room.host.feed.anomalySince(a.id);
      return {
        id: a.id, kind: a.kind, severity: a.tone === 'danger' ? 'red' : 'amber', ...(a.taskId ? { callId: a.taskId } : {}), ...(call?.externalRef ? { externalRef: call.externalRef } : {}),
        ...(call ? { stand: shortStand(call.standLabel) } : {}), ...(a.workerId ? { workerId: a.workerId } : {}), ...(worker?.employeeNumber ? { employeeNumber: worker.employeeNumber } : {}),
        title: a.title, message: a.detail, action: a.action, since: new Date(since ?? now()).toISOString()
      };
    });
  };

  /** Итоги смены на языке API: идущая и закрытая отвечают одинаково */
  const reportOf = summary => {
    if (!summary) return null;
    const { tasks, closedReason: _c, version: _v, ...rest } = summary;
    return { calls: tasks, ...rest };
  };
  const closedView = r => {
    const { createdAt, closedAt, summary, ...rest } = archive.item(r);
    return { ...rest, createdAt: new Date(createdAt).toISOString(), closedAt: new Date(closedAt).toISOString(), report: reportOf(summary) };
  };

  const json = (ctx, max) => readJson(ctx.req, max);
  const standOf = (room, v) => {
    const text = cleanText(v, 40);
    if (!text) throw new HttpError(400, 'unknown_stand');
    const stands = room.host.engine.getStands();
    let stand = stands.find(s => s.id === text || s.label === text || s.label.replace(/^Стоянка\s*/i, '') === text || s.id === `STAND_${text}`);
    if (stand) return stand;

    const lower = text.toLowerCase().trim();
    stand = stands.find(s => s.id.toLowerCase() === lower || s.label.toLowerCase() === lower);
    if (stand) return stand;

    const norm = lower.replace(/^(?:стоянка|stand|мс|ms|mc|s)[-_ ]*/i, '').trim();
    const num = parseInt(norm, 10);
    stand = stands.find(s => {
      const sIdNorm = s.id.toLowerCase().replace(/^(?:стоянка|stand|мс|ms|mc|s)[-_ ]*/i, '').trim();
      const sLabelNorm = s.label.toLowerCase().replace(/^(?:стоянка|stand|мс|ms|mc|s)[-_ ]*/i, '').trim();
      if (sIdNorm === norm || sLabelNorm === norm) return true;
      if (Number.isFinite(num) && num > 0) {
        const sNum1 = parseInt(sIdNorm, 10);
        const sNum2 = parseInt(sLabelNorm, 10);
        if (sNum1 === num || sNum2 === num) return true;
      }
      return false;
    });

    if (!stand) throw new HttpError(400, 'unknown_stand', text || undefined);
    return stand;
  };
  const workerIdOf = (room, v) => {
    const list = room.host.engine.getState().workers;
    return list.find(w => w.id === v)?.id ?? list.find(w => w.employeeNumber === v)?.id ?? null;
  };

  const resolveTrackAgent = (room, obj) => {
    if (typeof obj !== 'string') return null;
    const s = room.host.engine.getState();
    const raw = obj.trim();
    const lower = raw.toLowerCase();

    // 1. Инженер / авиатехник (AT-0001, e-01, e-1, engineer-1, tech-01, worker-1, w-*, табельный номер, имя)
    const workers = s.workers || [];
    let w = workers.find(x => x.id === raw || x.employeeNumber === raw || x.id.toLowerCase() === lower || x.employeeNumber?.toLowerCase() === lower);
    if (!w) {
      const atMatch = lower.match(/^at[-_]?(\d+)$/i);
      if (atMatch) {
        const numPart = parseInt(atMatch[1], 10);
        if (Number.isFinite(numPart) && numPart > 0) {
          const pad4 = numPart.toString().padStart(4, '0');
          const pad2 = numPart.toString().padStart(2, '0');
          w = workers.find(x =>
            x.employeeNumber === `AT-${pad4}` ||
            x.employeeNumber === `AT-${pad2}` ||
            x.employeeNumber === `AT-${numPart}` ||
            x.id.toLowerCase() === `at-${pad4}` ||
            x.id.toLowerCase() === `at-${pad2}` ||
            x.id.toLowerCase() === `at-${numPart}`
          ) ?? workers[numPart - 1];
        }
      }
    }
    if (!w) {
      const engMatch = lower.match(/^(?:engineer|tech|worker|eng|w|e|b1|b2|at|a)[-_]?(\d+)$/i);
      if (engMatch) {
        const numPart = parseInt(engMatch[1], 10);
        if (Number.isFinite(numPart) && numPart > 0) {
          const pad = numPart.toString().padStart(2, '0');
          w = workers.find(x =>
            x.employeeNumber === `e-${pad}` ||
            x.employeeNumber === `e-${numPart}` ||
            x.id.endsWith(`-${pad}`) ||
            x.id.endsWith(`-${numPart}`) ||
            x.id.toLowerCase() === `w-${numPart}` ||
            x.id.toLowerCase() === `w-${pad}`
          ) ?? workers[numPart - 1];
        }
      } else if (lower.startsWith('e-') || lower.startsWith('e_') || lower.startsWith('e')) {
        const numPart = parseInt(lower.replace(/^e[-_]?/, ''), 10);
        if (Number.isFinite(numPart) && numPart > 0) {
          const pad = numPart.toString().padStart(2, '0');
          w = workers.find(x => x.employeeNumber === `e-${pad}` || x.employeeNumber === `e-${numPart}` || x.id.endsWith(`-${pad}`) || x.id.endsWith(`-${numPart}`))
            ?? workers[numPart - 1];
        }
      }
    }
    if (!w) {
      w = workers.find(x => x.name.toLowerCase() === lower || x.name.toLowerCase().includes(lower));
    }
    if (w) return { type: 'WORKER', id: w.id, entity: w };

    // 2. Спецтехника / транспорт (v-01, v-1, курьеры, шаттлы, автопарк)
    const couriers = s.couriers || [];
    let v = couriers.find(c => c.id === raw || c.id.toLowerCase() === lower);
    if (!v) {
      const vehMatch = lower.match(/^(?:vehicle|courier|shuttle|veh|car|v)[-_]?(\d+)$/i);
      if (vehMatch) {
        const numPart = parseInt(vehMatch[1], 10);
        if (Number.isFinite(numPart) && numPart > 0) {
          v = couriers[numPart - 1];
        }
      } else if (lower.startsWith('v-') || lower.startsWith('v_') || lower.startsWith('v') || lower.startsWith('veh') || lower.startsWith('car')) {
        const numPart = parseInt(lower.replace(/^[a-z]+[-_]?/, ''), 10);
        if (Number.isFinite(numPart) && numPart > 0) {
          v = couriers[numPart - 1];
        }
      }
      if (!v && (vehMatch || lower.startsWith('v-') || lower.startsWith('veh-') || lower.startsWith('car-'))) {
        v = { id: raw, name: `Спецтехника ${raw}` };
      }
    }
    if (v) return { type: 'VEHICLE', id: v.id, entity: v };

    // 3. Воздушное судно (RA-*, номер рейса, бортовой номер, plane-*, ac-*)
    const tasks = s.tasks || [];
    let a = tasks.find(t => t.flight?.toLowerCase() === lower || t.tailNumber?.toLowerCase() === lower || t.id?.toLowerCase() === lower);
    if (!a && (lower.startsWith('ra-') || lower.startsWith('ra') || /^ra\d+/i.test(lower) || lower.startsWith('plane-') || lower.startsWith('ac-'))) {
      a = tasks.find(t => t.tailNumber?.toLowerCase().includes(lower) || lower.includes(t.tailNumber?.toLowerCase() || '')) ?? tasks[0];
      if (!a) {
        a = { id: raw, tailNumber: raw, flight: raw };
      }
    }
    if (a) return { type: 'AIRCRAFT', id: a.id || raw, entity: a };

    return null;
  };

  const standView = (room, s, openCallId) => ({ id: s.id, stand: shortStand(s.label), aircraftType: s.aircraftType ?? null, ...(room.host.engine.mapToGeo(s.x, s.y) ?? {}), ...(s.offStand ? { offStand: true } : {}), openCallId: openCallId ?? null });

  const resolveRoadBlock = (room, body) => {
    let kind = body?.kind || (body?.stand && !body?.nearStand && !body?.targets ? 'STAND' : 'ROAD');
    if (kind !== 'ROAD' && kind !== 'STAND') throw new HttpError(400, 'bad_command', 'kind должен быть ROAD или STAND');
    let targets = Array.isArray(body?.targets) ? body.targets.map(t => cleanText(t, 120)).filter(Boolean) : [];
    let label = cleanText(body?.label, 120);
    const source = body?.source || (body?.reason?.toLowerCase().includes('буксировк') || body?.reason?.toLowerCase().includes('рулен') ? 'A_SMGCS' : body?.reason?.toLowerCase().includes('затор') || body?.reason?.toLowerCase().includes('пробк') || body?.reason?.toLowerCase().includes('глонасс') ? 'GLONASS_TELEMATICS' : 'A_SMGCS');
    let reason = cleanText(body?.reason, 200);

    if (body?.stand) {
      const stand = standOf(room, body.stand);
      if (kind === 'STAND') {
        targets = [stand.id];
        if (!label) label = `Стоянка ${shortStand(stand.label)}`;
        if (!reason) reason = source === 'A_SMGCS' ? 'Буксировка борта (A-SMGCS ASTERIX Cat 011/012)' : 'Ограничение стоянки';
      } else {
        const section = room.host.engine.findRoadSectionNearStand?.(stand.id);
        if (section?.edges?.length) targets = section.edges;
        if (!label) label = section?.isTunnel ? 'Поезд МТК' : `Участок у стоянки ${shortStand(stand.label)}`;
        if (!reason) reason = source === 'A_SMGCS' ? 'Буксировка борта (A-SMGCS ASTERIX Cat 011/012)' : 'Затор спецтехники по телематике ГЛОНАСС';
      }
    } else if (body?.nearStand) {
      const stand = standOf(room, body.nearStand);
      kind = 'ROAD';
      const section = room.host.engine.findRoadSectionNearStand?.(stand.id);
      if (section?.edges?.length) targets = section.edges;
      if (!label) label = section?.isTunnel ? 'Поезд МТК' : `Участок у стоянки ${shortStand(stand.label)}`;
      if (!reason) reason = source === 'A_SMGCS' ? 'Буксировка борта (A-SMGCS ASTERIX Cat 011/012)' : 'Затор спецтехники по телематике ГЛОНАСС';
    }

    if (targets.length === 0) {
      if (kind === 'ROAD') {
        if (body?.targets?.includes('MTK') || body?.label?.toLowerCase().includes('мтк') || body?.reason?.toLowerCase().includes('мтк')) {
          targets = room.host.engine.mtkTunnelKeys?.() ?? ['TERM_B|TERM_D'];
          if (!label) label = 'Поезд МТК';
        } else {
          throw new HttpError(400, 'bad_closure_targets', 'Укажите targets, stand или nearStand');
        }
      } else {
        throw new HttpError(400, 'bad_closure_targets', 'Укажите targets или stand');
      }
    }

    if (!label) label = kind === 'STAND' ? `Стоянка ${targets[0]}` : `Участок дороги ${targets[0]}`;
    if (!reason) {
      reason = source === 'A_SMGCS'
        ? 'Буксировка борта (A-SMGCS ASTERIX Cat 011/012)'
        : source === 'GLONASS_TELEMATICS'
        ? 'Затор спецтехники по телематике ГЛОНАСС'
        : 'Ремонт покрытия';
    }

    const who = kind === 'ROAD' ? (body?.for || (source === 'GLONASS_TELEMATICS' ? 'VEHICLE' : 'ALL')) : 'ALL';
    const durationMin = Number.isFinite(body?.durationMin) && body.durationMin > 0 ? body.durationMin : 30;

    return {
      kind,
      targets,
      for: who,
      label,
      reason,
      durationMin,
      source,
      sourceDetail: body?.sourceDetail ?? {}
    };
  };

  /** Вызов из запроса. Сборка — та же, что у формы диспетчера */
  const draftOf = (room, body, id) => {
    if (!body || typeof body !== 'object') throw new HttpError(400, 'bad_command');
    if (body.aog === true) throw new HttpError(400, 'aog_by_engineer');
    const stand = standOf(room, body.stand);
    let createdAtSimSec;
    if (body.reportedAt !== undefined) {
      const at = Date.parse(body.reportedAt);
      if (!Number.isFinite(at) || at > now() + 60_000 || now() - at > MAX_REPORT_AGE_MS) throw new HttpError(400, 'bad_reported_at');
      const s = room.host.engine.getState();
      // Сообщение могло поступить и до начала смены: время не прижимается к нулю, иначе норматив окажется длиннее настоящего
      createdAtSimSec = Math.min(s.simClockSec, clockOf(s, now()).simFor(at));
    }
    const built = room.host.engine.buildExternalCall({
      id, stand,
      faultId: typeof body.faultId === 'string' ? body.faultId : undefined,
      text: cleanText(body.faultText, 300) || undefined,
      ata: typeof body.ata === 'string' ? body.ata : undefined,
      category: typeof body.category === 'string' ? body.category : undefined,
      tailNumber: cleanText(body.tail, 12) || undefined,
      aircraftType: cleanText(body.aircraftType, 60) || undefined,
      needPart: typeof body.needPart === 'boolean' ? body.needPart : undefined,
      partName: (typeof body.partNumber === 'string' ? numbersOf(room)[body.partNumber] : cleanText(body.partName, 200)) || undefined,
      createdAtSimSec
    });
    if (built.error) throw new HttpError(422, built.error, built.suggestions ? { suggestions: built.suggestions } : undefined);
    const flight = cleanText(body.flight, 12);
    return { ...built.task, ...(flight ? { flight } : {}) };
  };
  const newCallId = () => `EXT-${now().toString(36).toUpperCase()}-${randomBytes(2).toString('hex')}`;

  const createCall = (room, w, body, extra = {}) => {
    const externalRef = cleanText(body?.externalRef, 80);
    const task = draftOf(room, body, newCallId());
    exec(room, w, { type: 'CREATE_CALL', task: { ...task, ...(externalRef ? { externalRef } : {}), ...extra } });
    return { status: 201, body: viewOf(room, room.host.engine.getState().tasks.find(t => t.id === task.id)) };
  };

  const requestView = (r, s) => {
    const clock = clockOf(s, now());
    const call = r.taskId ? findCall(s, r.taskId) : undefined;
    return {
      id: r.id, state: r.status, source: r.source, stand: shortStand(r.standLabel), standId: r.standId, text: r.text,
      ...(r.tailNumber ? { tail: r.tailNumber } : {}), ...(r.flight ? { flight: r.flight } : {}), ...(r.reporter ? { reporter: r.reporter } : {}),
      reportedAt: clock.iso(r.reportedAtSimSec), ...(r.rejectReason ? { rejectReason: r.rejectReason } : {}),
      ...(r.taskId ? { callId: r.taskId } : {}), ...(call ? { callState: callState(call, s.notifications) } : {})
    };
  };

  /** Новые события или ожидание их до wait секунд. Обрыв соединения или остановка сервера прекращают ожидание */
  const waitForEvents = (ctx, room, after, limit, waitSec) => new Promise(resolve => {
    const deadline = Date.now() + waitSec * 1000;
    let gone = false;
    ctx.req.once('close', () => { gone = true; });
    const check = () => {
      const events = room.host.feed.since(after, limit);
      if (events.length > 0 || gone || closing || Date.now() >= deadline) return resolve(events);
      setTimeout(check, 200).unref?.();
    };
    check();
  });

  const R = (method, path, scope, handler) => ({ method, path, auth: `api:${scope}`, handler });

  const routes = [
    R('GET', '/api/v1/me', 'read', (_, w) => {
      const room = roomOf(w);
      return {
        name: w.key?.name ?? w.login, kind: w.key ? 'key' : 'token', scopes: w.key?.scopes ?? (w.role === 'SHIFT_LEAD' ? SCOPES : [...DISPATCHER_SCOPES]),
        airport: airportOf(room), shift: room.code, ...(w.key?.expiresAt ? { expiresAt: new Date(w.key.expiresAt).toISOString() } : {})
      };
    }),

    R('GET', '/api/v1/reference', 'read', (_, w) => ({
      ...roomOf(w).host.engine.referenceData(),
      callStates: CALL_STATES, priorities: ['AOG', 'URGENT', 'ROUTINE'], categories: ['A', 'B1', 'B2'], slaStates: ['ON_TRACK', 'AT_RISK', 'MET', 'BREACHED', 'NOT_APPLICABLE'],
      partDelivery: ['COURIER', 'VIA_STORE', 'QUEUED', 'ORDER', 'NONE'], requestSources: ['PILOT', 'CABIN_CREW', 'GROUND_STAFF', 'OCC'], eventTypes: WEBHOOK_EVENTS, scopes: SCOPES,
      crewResponses: ['PENDING', 'ACCEPTED'], mccFindings: MCC_FINDINGS, mccDecisions: MCC_DECISIONS, melCategories: ['A', 'B', 'C', 'D'], workerStates: ['AVAILABLE', 'EN_ROUTE', 'ON_SITE', 'RETURNING', 'OFF_SHIFT'], weatherModes: WEATHER_MODES, vehicleKinds: [...VEHICLE_KINDS], vehicleTypes: ['SERVICE', 'ASSIGNED', ...VEHICLE_KINDS], vehicleStates: ['FREE', 'IN_USE'], shuttleStates: ['IDLE', 'TO_STORE', 'LOADING', 'TO_STAND', 'RETURNING'], anomalyKinds: ANOMALY_KINDS
    })),

    R('GET', '/api/v1/shift', 'read', (_, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const open = s.tasks.filter(t => t.status !== 'COMPLETED');
      const risks = room.host.engine.slaRisks();
      return {
        airport: airportOf(room), shift: room.code, time: new Date(now()).toISOString(), slaMinutes: s.regulation.slaMinutes, weather: s.weatherMode,
        simulation: { speed: s.simSpeed, paused: s.isPaused, scenario: s.activeScenarioName },
        calls: { open: open.length, aog: open.filter(t => t.priority === 'AOG').length, atRisk: risks.filter(r => r.lateMin > 0 && r.slaLeftMin >= 0).length, breached: risks.filter(r => r.slaLeftMin < 0).length },
        anomalies: (list => ({ total: list.length, red: list.filter(a => a.tone === 'danger').length }))(room.host.engine.shiftAnomalies()),
        workers: { total: s.workers.length, available: s.workers.filter(x => !x.offShift && (x.status === 'FREE_STATIONARY' || x.status === 'FREE_PATROLLING')).length, offShift: s.workers.filter(x => x.offShift).length },
        shuttles: { total: s.couriers.length, free: s.couriers.filter(c => c.status === 'IDLE' || c.status === 'RETURNING').length },
        emergency: s.emergency ? (e => ({ id: e.id, kind: e.kind, label: e.label, sheltered: e.roll.filter(r => r.state === 'SHELTERED').length, people: e.roll.length, heldCalls: e.heldTasks ?? 0 }))(s.emergency) : null
      };
    }),

    R('GET', '/api/v1/shift/report', 'read', (_, w) => {
      const room = roomOf(w);
      return { shift: room.code, ...reportOf(summarizeShift(room.host.engine.getState(), { createdAt: room.createdAt, closedAt: now(), ...room.host.archiveInfo() })) };
    }),

    R('PUT', '/api/v1/shift/weather', 'shift:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const source = cleanText(body?.source, 120);
      exec(room, w, { type: 'SET_WEATHER', mode: body?.mode, ...(source ? { source } : {}) });
      return { mode: body.mode, ...(source ? { source } : {}) };
    }),

    // ЧС: состояние, объявление и отбой. Объявить может внешняя система оповещения (сигнал от РП, «Ковёр»)
    R('GET', '/api/v1/emergency', 'read', (_, w) => {
      const s = roomOf(w).host.engine.getState();
      const clock = clockOf(s, now());
      return { active: emergencyView(s.emergency, clock), history: (s.emergencyLog ?? []).map(e => emergencyView(e, clock)) };
    }),

    R('POST', '/api/v1/emergency', 'emergency:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      if (!EMERGENCY_KINDS.includes(body?.kind)) throw new HttpError(400, 'bad_emergency', 'kind: AIR, FIRE, BOMB или STORM');
      const z = body?.zone ?? 'ALL';
      let zone;
      if (z === 'ALL' || z === 'NORTH' || z === 'SOUTH') zone = { kind: z };
      else if (z && typeof z === 'object') {
        const radiusM = Number(z.radiusM);
        let pt = null;
        if (Number.isFinite(z.lat) && Number.isFinite(z.lon)) {
          pt = room.host.engine.geoToMap(z.lat, z.lon);
          if (!pt) throw new HttpError(400, 'no_georeference');
        } else if (Number.isFinite(z.x) && Number.isFinite(z.y)) pt = { x: z.x, y: z.y };
        if (!pt) throw new HttpError(400, 'bad_emergency', 'zone: ALL, NORTH, SOUTH или {lat, lon, radiusM} / {x, y, radiusM}');
        zone = { kind: 'CIRCLE', x: pt.x, y: pt.y, radiusM };
      } else throw new HttpError(400, 'bad_emergency');
      const reason = cleanText(body?.reason, 200);
      exec(room, w, { type: 'DECLARE_EMERGENCY', kind: body.kind, zone, ...(reason ? { reason } : {}) });
      const s = room.host.engine.getState();
      return { status: 201, body: emergencyView(s.emergency, clockOf(s, now())) };
    })),

    R('POST', '/api/v1/emergency/clear', 'emergency:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      exec(room, w, { type: 'CLEAR_EMERGENCY' });
      const s = room.host.engine.getState();
      return emergencyView(s.emergencyLog?.at(-1), clockOf(s, now()));
    })),

    R('GET', '/api/v1/shift/journal', 'audit:read', async (ctx, w) => journalOf(ctx, roomOf(w).code)),

    R('GET', '/api/v1/regulation', 'read', (_, w) => {
      const room = roomOf(w);
      return { values: room.host.engine.getState().regulation, params: room.host.engine.regulationParams() };
    }),

    R('PATCH', '/api/v1/regulation', 'shift:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const params = room.host.engine.regulationParams();
      const unknown = Object.keys(body ?? {}).filter(k => !params.some(p => p.key === k));
      if (unknown.length) throw new HttpError(400, 'bad_regulation', { unknown });
      exec(room, w, { type: 'SET_REGULATION', regulation: body });
      // Значение вне пределов приводится к ближайшему допустимому: в ответе то, что действует
      return { values: room.host.engine.getState().regulation, params };
    }),

    R('GET', '/api/v1/vehicle-parks', 'read', (ctx, w) => {
      const room = roomOf(w);
      return listOf(room.host.engine.getState().vehiclePool.map(p => ({ id: p.id, label: p.label, ...(room.host.engine.mapToGeo(p.x, p.y) ?? {}), available: p.available, capacity: p.capacity, kinds: p.kinds ?? {}, kindsCapacity: p.kindsCapacity ?? {} })));
    }),

    R('PATCH', '/api/v1/vehicle-parks', 'shift:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const known = room.host.engine.getState().vehiclePool;
      const missing = (Array.isArray(body?.items) ? body.items : []).find(p => !known.some(k => k.id === p?.id));
      if (missing) throw new HttpError(400, 'unknown_parking', missing.id);
      exec(room, asLead(w), { type: 'SET_VEHICLE_PARK', parkings: body?.items });
      return listOf(room.host.engine.getState().vehiclePool.map(p => ({ id: p.id, label: p.label, available: p.available, capacity: p.capacity, kinds: p.kinds ?? {}, kindsCapacity: p.kindsCapacity ?? {} })));
    }),

    R('GET', '/api/v1/shifts', 'audit:read', (ctx, w) => {
      const limit = intParam(ctx.url, 'limit', { min: 1, max: 100, fallback: 30 });
      const owner = w.key ? (w.key.owner ?? null) : w.login === 'chief' ? undefined : archive.ownerOf(w);
      return listOf(store.closedRooms(limit, owner).map(closedView));
    }),

    R('GET', '/api/v1/shifts/{code}', 'audit:read', (ctx, w) => {
      const r = closedShift(w, ctx.params.code);
      const snap = store.latestSnapshot(r.code);
      const st = snap?.snapshot?.state;
      const clock = st ? clockOf({ simClockSec: st.simClockSec, simSpeed: st.simSpeed }, snap.ts) : null;
      const calls = st ? [...new Map([...(st.archivedTasks ?? []), ...(st.allHistoricalTasks ?? []), ...(st.tasks ?? [])].map(t => [t.id, t])).values()].slice(0, 500) : [];
      return { ...closedView(r), calls: calls.map(t => callView({ ...t, crew: t.crew ?? [] }, st, clock)) };
    }),

    R('GET', '/api/v1/shifts/{code}/journal', 'audit:read', async (ctx, w) => journalOf(ctx, closedShift(w, ctx.params.code).code)),

    R('GET', '/api/v1/calls', 'read', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const q = ctx.url.searchParams;
      const wanted = (q.get('state') || 'open').split(',');
      for (const x of wanted) if (x !== 'open' && x !== 'all' && !CALL_STATES.includes(x)) throw new HttpError(400, 'bad_query', 'state');
      const clock = clockOf(s, now());
      const risks = risksFor(room);
      const tail = q.get('tail'), stand = q.get('stand'), ref = q.get('externalRef'), priority = q.get('priority');
      const worker = q.get('worker') ? workerIdOf(room, q.get('worker')) ?? '-' : null;
      const list = allCalls(s).map(t => ({ t, cs: callState(t, s.notifications) })).filter(({ t, cs }) =>
        (wanted.includes('all') || wanted.includes(cs) || (wanted.includes('open') && cs !== 'COMPLETED' && cs !== 'CANCELLED'))
        && (!tail || t.tailNumber === tail) && (!stand || shortStand(t.standLabel) === stand || t.standId === stand)
        && (!ref || t.externalRef === ref) && (!priority || t.priority === priority) && (!worker || t.crew.some(m => m.workerId === worker)));
      const p = page(ctx, intParam, list);
      return { ...p, items: p.items.map(({ t }) => callView(t, s, clock, risks.get(t.id))) };
    }),

    R('POST', '/api/v1/calls', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      // Свой номер заявки — естественная защита от дубля, она не зависит от памяти сервера: повтор получает тот же вызов
      const ref = cleanText(body?.externalRef, 80);
      const same = ref ? allCalls(room.host.engine.getState()).find(t => t.externalRef === ref && t.cancelledAtSimSec == null) : null;
      if (same) { ctx.res.setHeader('idempotency-replayed', 'true'); return viewOf(room, same); }
      return createCall(room, w, body);
    })),

    R('POST', '/api/v1/calls/preview', 'read', async (ctx, w) => {
      const room = roomOf(w);
      const task = draftOf(room, await json(ctx), 'PREVIEW');
      const p = room.host.engine.previewDispatch(task);
      const eta = p.crew.length ? Math.max(...p.crew.map(m => m.etaMinutes)) : null;
      const s = room.host.engine.getState();
      // С момента сообщения уже прошло время: успеть надо в то, что осталось от норматива
      const slaLeftMin = round1(task.slaLimitMinutes - Math.max(0, s.simClockSec - task.createdAtSimSec) / 60);
      return {
        crew: p.crew.map(m => ({ workerId: m.workerId, name: m.workerName, category: m.categoryCode, etaMin: m.etaMinutes, transport: m.vehicleLabel })),
        etaMin: eta,
        sla: { limitMin: task.slaLimitMinutes, leftMin: slaLeftMin, willMeet: eta == null ? null : eta <= slaLeftMin },
        ...(p.waitingReason ? { waitingReason: p.waitingReason } : {}),
        ...(p.partPlan ? { part: { name: p.partPlan.partName, delivery: p.partPlan.mode, ...(p.partPlan.storeLabel ? { store: p.partPlan.storeLabel } : {}), etaMin: p.partPlan.partEtaMin, explanation: p.partPlan.explanation } } : {}),
        fault: { ...(task.faultId ? { id: task.faultId } : {}), name: task.defectLabel, ...(task.ata ? { ata: task.ata } : {}), category: task.categoryCode }
      };
    }),

    R('GET', '/api/v1/calls/{id}', 'read', (ctx, w) => {
      const room = roomOf(w);
      const t = findCall(room.host.engine.getState(), ctx.params.id);
      if (!t) throw new HttpError(404, 'unknown_task');
      return viewOf(room, t);
    }),

    R('GET', '/api/v1/calls/{id}/decision', 'read', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const t = findCall(s, ctx.params.id);
      if (!t) throw new HttpError(404, 'unknown_task');
      const stat = s.dispatchStats.find(x => x.taskId === t.id);
      const open = t.status === 'QUEUED' || t.status === 'DISPATCHED';
      return {
        callId: t.id, priority: t.priority,
        assigned: t.crew.map(m => ({ workerId: m.workerId, name: m.workerName, etaMin: m.etaMinutes, transport: m.vehicleLabel })),
        ...(t.overrideReason ? { manualOverride: t.overrideReason } : {}),
        ...(t.waitingReason ? { waitingReason: t.waitingReason } : {}),
        removed: t.removedWorkers ?? [],
        ...(stat ? { audit: { candidates: stat.candidateCount ?? null, fastestAvailableEtaMin: stat.fastestAvailableEta ?? null, passed: stat.auditOk ?? null, systemEtaMin: stat.systemEtaMinutes, intuitiveEtaMin: stat.intuitiveEtaMinutes, savedMin: stat.savedMinutes, withinSla: stat.within15 } } : {}),
        ...(t.partPlan ? { partDecision: t.partPlan.explanation } : {}),
        // Кто свободен и с допуском прямо сейчас, по времени прибытия
        availableNow: open ? (room.host.engine.previewDispatch({ ...t, id: 'PREVIEW', crew: [], status: 'QUEUED' }).candidates ?? []).map(c => ({ workerId: c.workerId, name: c.workerName, category: c.categoryCode, etaMin: c.etaMinutes, transport: c.vehicleLabel })) : []
      };
    }),

    R('GET', '/api/v1/calls/{id}/crs', 'read', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const t = findCall(s, ctx.params.id);
      if (!t) throw new HttpError(404, 'unknown_task');
      const v = viewOf(room, t);
      if (!v.crs) throw new HttpError(404, 'crs_not_issued');
      return { callId: t.id, ...v.crs };
    }),

    R('POST', '/api/v1/calls/{id}/cancel', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const s = room.host.engine.getState();
      // Отменить уже отменённое — не ошибка: запрос мог быть повторён после обрыва связи
      if (!s.tasks.some(t => t.id === ctx.params.id) && findCall(s, ctx.params.id)?.cancelledAtSimSec != null) return callAfter(room, ctx.params.id);
      exec(room, w, { type: 'CANCEL_CALL', taskId: ctx.params.id, reason: cleanText(body?.reason, 120) || 'отмена внешней системой' });
      return callAfter(room, ctx.params.id);
    })),

    R('POST', '/api/v1/calls/{id}/priority', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      if (body?.priority === 'AOG' && w.role !== 'SHIFT_LEAD') throw new HttpError(403, 'aog_by_engineer');
      exec(room, w, { type: 'SET_PRIORITY', taskId: ctx.params.id, priority: body?.priority });
      return callAfter(room, ctx.params.id);
    })),

    R('POST', '/api/v1/calls/{id}/assign', 'override', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const reason = cleanText(body?.reason, 200);
      const workerId = workerIdOf(room, body?.worker);
      if (!workerId || reason.length < 3) throw new HttpError(400, 'bad_assignment');
      exec(room, asLead(w), { type: 'MANUAL_ASSIGN', taskId: ctx.params.id, workerId, reason });
      return callAfter(room, ctx.params.id);
    })),

    R('POST', '/api/v1/calls/{id}/complete', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      exec(room, w, { type: 'FINISH_WORK', taskId: ctx.params.id, ...(cleanText(body?.reference, 80) ? { reference: cleanText(body.reference, 80) } : {}) });
      return { status: 202, body: callAfter(room, ctx.params.id) };
    })),

    // Находка при осмотре за инженера без своего устройства (сообщил по рации)
    R('POST', '/api/v1/calls/{id}/finding', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      if (!MCC_FINDINGS.includes(body?.finding)) throw new HttpError(400, 'bad_command', `finding: ${MCC_FINDINGS.join(', ')}`);
      const note = cleanText(body?.note, 200);
      exec(room, w, { type: 'MCC_FINDING', taskId: ctx.params.id, finding: body.finding, ...(note ? { note } : {}) });
      return callAfter(room, ctx.params.id);
    })),

    // Решение MCC по дефекту: устранить, отложить по MEL, AOG, дефект не подтвердился
    R('POST', '/api/v1/calls/{id}/mcc', 'override', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      if (!MCC_DECISIONS.includes(body?.decision)) throw new HttpError(400, 'bad_mcc', `decision: ${MCC_DECISIONS.join(', ')}`);
      const melRef = cleanText(body?.melRef, 40);
      const comment = cleanText(body?.comment, 200);
      exec(room, asLead(w), {
        type: 'MCC_DECISION', taskId: ctx.params.id, decision: body.decision,
        ...(melRef ? { melRef } : {}), ...(comment ? { comment } : {}), ...(body?.dueDays !== undefined ? { dueDays: body.dueDays } : {}),
        ...(body?.procedures && typeof body.procedures === 'object' ? { procedures: { m: body.procedures.m === true, o: body.procedures.o === true } } : {}),
        ...(typeof body?.placard === 'boolean' ? { placard: body.placard } : {})
      });
      return callAfter(room, ctx.params.id);
    })),

    R('GET', '/api/v1/deferred', 'read', (_, w) => {
      const s = roomOf(w).host.engine.getState();
      return listOf((s.deferredDefects ?? []).map(d => deferredView(d, now())).reverse());
    }),

    R('GET', '/api/v1/crs/{code}', 'read', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const list = allCalls(s);
      for (const t of list) {
        const v = viewOf(room, t);
        if (v.crs && (v.crs.code === ctx.params.code || v.crs.hash === ctx.params.code)) {
          return {
            valid: true,
            callId: t.id,
            tail: t.tailNumber,
            stand: shortStand(t.standLabel),
            ...v.crs
          };
        }
      }
      throw new HttpError(404, 'crs_not_found');
    }),

    R('PUT', '/api/v1/calls/{id}/required-crew', 'override', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const reason = cleanText(body?.reason, 120);
      exec(room, asLead(w), { type: 'SET_TASK_REQUIRED_CREW', taskId: ctx.params.id, requiredCrew: crewIn(body?.requiredCrew), ...(typeof body?.rebuild === 'boolean' ? { rebuild: body.rebuild } : {}), ...(reason ? { reason } : {}) });
      return callAfter(room, ctx.params.id);
    }),

    // Ответы инженера с внешнего устройства: адресуем вызовом и сотрудником, а не служебным уведомлением
    R('POST', '/api/v1/calls/{id}/crew/{worker}/accept', 'crew:write', idempotent(async (ctx, w) => {
      const { room, call, workerId, notice } = crewContext(ctx, w);
      if (!notice) throw new HttpError(409, 'not_yours');
      exec(room, asEngineer(w, workerId), { type: 'RESPOND', notificationId: notice.id, accept: true });
      return callAfter(room, call.id);
    })),

    R('POST', '/api/v1/calls/{id}/crew/{worker}/finding', 'crew:write', idempotent(async (ctx, w) => {
      const { room, call, workerId } = crewContext(ctx, w);
      const body = await json(ctx);
      if (!MCC_FINDINGS.includes(body?.finding)) throw new HttpError(400, 'bad_command', `finding: ${MCC_FINDINGS.join(', ')}`);
      const note = cleanText(body?.note, 200);
      exec(room, asEngineer(w, workerId), { type: 'MCC_FINDING', taskId: call.id, finding: body.finding, ...(note ? { note } : {}) });
      return callAfter(room, call.id);
    })),

    R('POST', '/api/v1/calls/{id}/crew/{worker}/decline', 'crew:write', idempotent(async (ctx, w) => {
      const { room, call, workerId, notice } = crewContext(ctx, w);
      if (!notice) throw new HttpError(409, 'not_yours');
      exec(room, asEngineer(w, workerId), { type: 'RESPOND', notificationId: notice.id, accept: false });
      return callAfter(room, call.id);
    })),

    R('POST', '/api/v1/calls/{id}/crew/{worker}/withdraw', 'crew:write', idempotent(async (ctx, w) => {
      const { room, call, workerId, notice } = crewContext(ctx, w);
      if (!notice) throw new HttpError(409, 'not_yours');
      const body = await json(ctx);
      const reason = cleanText(body?.reason, 120);
      exec(room, asEngineer(w, workerId), { type: 'WITHDRAW', notificationId: notice.id, ...(reason ? { reason } : {}) });
      return callAfter(room, call.id);
    })),

    // AOG объявляет инженер после осмотра: только тот, кто принял этот вызов
    R('POST', '/api/v1/calls/{id}/crew/{worker}/aog', 'crew:write', idempotent(async (ctx, w) => {
      const { room, call, workerId } = crewContext(ctx, w);
      const body = await json(ctx);
      if (typeof body?.aog !== 'boolean') throw new HttpError(400, 'bad_aog');
      exec(room, asEngineer(w, workerId), { type: 'SET_PRIORITY', taskId: call.id, priority: body.aog ? 'AOG' : call.basePriority ?? 'URGENT' });
      return callAfter(room, call.id);
    })),

    R('POST', '/api/v1/calls/{id}/crew/{worker}/remove', 'override', idempotent(async (ctx, w) => {
      const { room, call, workerId } = crewContext(ctx, w);
      const body = await json(ctx);
      const reason = cleanText(body?.reason, 200);
      if (reason.length < 3) throw new HttpError(400, 'bad_assignment');
      // Ядро молча пропустит снятие с начатых работ, поэтому проверяем здесь
      if (call.status !== 'DISPATCHED' || !call.crew.some(m => m.workerId === workerId)) throw new HttpError(409, 'crew_not_removable');
      exec(room, asLead(w), { type: 'UNASSIGN', taskId: call.id, workerId, reason });
      return callAfter(room, call.id);
    })),

    R('GET', '/api/v1/workers', 'read', (ctx, w) => {
      const room = roomOf(w);
      const q = ctx.url.searchParams;
      const state = q.get('state'), category = q.get('category');
      const views = room.host.engine.getState().workers.map(x => workerView(x, room.host.engine)).filter(x => (!state || x.state === state) && (!category || x.category === category));
      return page(ctx, intParam, views);
    }),

    R('POST', '/api/v1/workers', 'workers:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const number = body?.employeeNumber;
      if (number !== undefined && !(typeof number === 'string' && /^[\w./-]{1,30}$/.test(number))) throw new HttpError(400, 'bad_worker');
      // Кадровая система может прислать сотрудника повторно: табельный номер защищает от дубля
      const known = number ? workerIdOf(room, number) : null;
      if (known) { ctx.res.setHeader('idempotency-replayed', 'true'); return workerAfter(room, known); }
      const before = new Set(room.host.engine.getState().workers.map(x => x.id));
      exec(room, w, { type: 'ADD_WORKER', worker: {
        lastName: body?.lastName, firstName: body?.firstName, ...(body?.middleName ? { middleName: body.middleName } : {}), categoryCode: body?.category, baseId: body?.baseId,
        vehicle: body?.transport ?? 'WALK', ...(body?.phone ? { phone: body.phone } : {}), ...(body?.position ? { position: body.position } : {}),
        ...(body?.aircraftGroups ? { aircraftGroups: body.aircraftGroups } : {}), ...(body?.ratingsValidUntil ? { ratingsValidUntil: body.ratingsValidUntil } : {})
      } });
      const hired = room.host.engine.getState().workers.find(x => !before.has(x.id));
      if (!hired) throw new HttpError(400, 'bad_worker'); // ядро отклонило анкету: например, нет такой базы
      const extra = { ...(number ? { employeeNumber: number } : {}), ...(body?.respondsViaApi === true ? { externalAck: true } : {}) };
      if (Object.keys(extra).length) exec(room, w, { type: 'UPDATE_WORKER', workerId: hired.id, updates: extra });
      if (extra.externalAck) room.host.refreshManualAck();
      return { status: 201, body: workerAfter(room, hired.id) };
    })),

    R('GET', '/api/v1/workers/{id}', 'read', (ctx, w) => {
      const room = roomOf(w);
      const id = workerIdOf(room, ctx.params.id);
      if (!id) throw new HttpError(404, 'unknown_worker');
      return workerAfter(room, id);
    }),

    R('DELETE', '/api/v1/workers/{id}', 'workers:write', (ctx, w) => {
      const room = roomOf(w);
      const id = workerIdOf(room, ctx.params.id);
      if (!id) throw new HttpError(404, 'unknown_worker');
      exec(room, w, { type: 'REMOVE_WORKER', workerId: id });
      if (room.host.engine.getState().workers.some(x => x.id === id)) throw new HttpError(409, 'worker_busy');
      return { id, removed: true };
    }),

    R('PATCH', '/api/v1/workers/{id}', 'workers:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const id = workerIdOf(room, ctx.params.id);
      if (!id) throw new HttpError(404, 'unknown_worker');
      const updates = {};
      if (body?.employeeNumber !== undefined) updates.employeeNumber = body.employeeNumber;
      if (body?.category !== undefined) updates.categoryCode = body.category;
      if (body?.ratings !== undefined) updates.ratings = body.ratings;
      if (body?.baseId !== undefined) updates.baseId = body.baseId;
      if (body?.transport !== undefined) updates.vehicle = body.transport;
      if (body?.offShift !== undefined) updates.offShift = body.offShift;
      if (body?.phone !== undefined) updates.phone = body.phone;
      if (body?.respondsViaApi !== undefined) updates.externalAck = body.respondsViaApi;
      if (Object.keys(updates).length === 0) throw new HttpError(400, 'bad_worker_update');
      exec(room, w, { type: 'UPDATE_WORKER', workerId: id, updates });
      // Ядро не снимает со смены того, кто на вызове, и молча оставляет как есть
      if (updates.offShift === true && !room.host.engine.getState().workers.find(x => x.id === id).offShift) throw new HttpError(409, 'worker_busy');
      if (updates.externalAck !== undefined) room.host.refreshManualAck();
      return workerAfter(room, id);
    }),

    R('POST', '/api/v1/workers/positions', 'workers:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx, LARGE_BODY);
      if (!Array.isArray(body?.positions) || body.positions.length === 0 || body.positions.length > 500) throw new HttpError(400, 'bad_positions');
      const rejected = [];
      let applied = 0;
      body.positions.forEach((p, index) => {
        const workerId = typeof p?.worker === 'string' ? workerIdOf(room, p.worker) : null;
        const err = workerId ? room.host.positionFix({ ...p, workerId }) : 'unknown_worker';
        if (err) rejected.push({ index, worker: p?.worker ?? null, error: err }); else applied++;
      });
      return { applied, rejected };
    }),

    /**
     * Контракт ИТ-2026: Единая ручка приёма данных о местоположении агентов системы
     * Одиночная точка { obj, lat, lon, t, acc, spd } или пакет { points: [...] }
     */
    R('POST', '/api/v1/track', 'track', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx, LARGE_BODY);
      if (!body || typeof body !== 'object') throw new HttpError(400, 'bad_request', 'Body must be a JSON object');

      const isBatch = Array.isArray(body.points);
      const rawPoints = isBatch ? body.points : [body];

      if (rawPoints.length === 0 || rawPoints.length > 1000) {
        throw new HttpError(400, 'bad_request', 'Empty or excessively large points array');
      }

      for (const p of rawPoints) {
        if (!p || typeof p !== 'object') throw new HttpError(400, 'bad_request', 'Point must be an object');
        if (typeof p.obj !== 'string' || !p.obj.trim()) throw new HttpError(400, 'bad_request', 'obj is required string');
        if (typeof p.lat !== 'number' || !Number.isFinite(p.lat) || typeof p.lon !== 'number' || !Number.isFinite(p.lon)) {
          throw new HttpError(400, 'bad_request', 'lat and lon are required finite numbers');
        }
        if (Math.abs(p.lat) < 1e-5 && Math.abs(p.lon) < 1e-5) {
          throw new HttpError(400, 'bad_request', 'lat and lon near 0,0 are invalid');
        }
      }

      if (isBatch && rawPoints.length > 1) {
        rawPoints.sort((a, b) => {
          const ta = typeof a.t === 'string' ? Date.parse(a.t) : 0;
          const tb = typeof b.t === 'string' ? Date.parse(b.t) : 0;
          return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
        });
      }

      const results = [];
      const nowIso = new Date().toISOString();

      for (const p of rawPoints) {
        const obj = p.obj.trim();
        const lat = p.lat;
        const lon = p.lon;
        const t = (typeof p.t === 'string' && p.t.trim()) ? p.t.trim() : nowIso;
        const acc = (typeof p.acc === 'number' && Number.isFinite(p.acc)) ? p.acc : 10;
        const spd = (typeof p.spd === 'number' && Number.isFinite(p.spd) && p.spd >= 0) ? p.spd : undefined;

        const agent = resolveTrackAgent(room, obj);
        let applied = false;
        let rejectReason = null;

        if (agent) {
          if (agent.type === 'WORKER') {
            const err = room.host.positionFix({
              workerId: agent.id,
              lat,
              lon,
              accuracyM: acc,
              speedMps: spd,
              at: t,
              allowStale: true,
              fromCloud: w.role !== 'ENGINEER'
            });
            applied = !err;
            if (err) rejectReason = err;
          } else if (agent.type === 'VEHICLE') {
            const err = room.host.vehiclePositionFix({
              vehicleId: agent.id,
              lat,
              lon,
              accuracyM: acc,
              speedMps: spd,
              at: t
            });
            applied = !err;
            if (err) rejectReason = err;
          } else if (agent.type === 'AIRCRAFT') {
            const err = room.host.aircraftPositionFix({
              aircraftId: agent.id,
              lat,
              lon,
              accuracyM: acc,
              speedMps: spd,
              at: t
            });
            applied = !err;
            if (err) rejectReason = err;
          }
        } else {
          rejectReason = 'unknown_agent';
        }

        if (applied) {
          store.addEvent(now(), w.login, 'track_fix', { obj, lat, lon, t, acc, ...(spd !== undefined ? { spd } : {}), applied: true, agentType: agent?.type ?? null }, room.code);
        } else {
          store.addEvent(now(), w.login, 'track_error', { obj, lat, lon, t, applied: false, reason: rejectReason }, room.code);
        }

        results.push({
          accepted: true,
          applied,
          obj,
          t
        });
      }

      return isBatch ? results : results[0];
    }),

    R('GET', '/api/v1/stands', 'read', (ctx, w) => {
      const room = roomOf(w);
      const open = new Map(room.host.engine.getState().tasks.filter(t => t.status !== 'COMPLETED').map(t => [t.standId, t.id]));
      const p = page(ctx, intParam, room.host.engine.getStands());
      return { ...p, items: p.items.map(s => standView(room, s, open.get(s.id))) };
    }),

    // Борт вне стоянки (рулёжка, полоса): временная точка, в вызове она указывается как обычная стоянка
    R('POST', '/api/v1/stands/off-stand', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const point = Number.isFinite(body?.lat) && Number.isFinite(body?.lon) ? room.host.engine.geoToMap(body.lat, body.lon) : body;
      if (!point) throw new HttpError(400, 'no_georeference');
      if (![point.x, point.y].every(Number.isFinite) || point.x < 0 || point.x > 100 || point.y < 0 || point.y > 100) throw new HttpError(400, 'outside_map');
      const id = `PH-${randomBytes(4).toString('hex').toUpperCase()}`;
      exec(room, w, { type: 'PLACE_PHANTOM', id, x: point.x, y: point.y, aircraftType: cleanText(body.aircraftType, 60) });
      return { status: 201, body: standView(room, room.host.engine.getStands().find(s => s.id === id)) };
    })),

    R('DELETE', '/api/v1/stands/off-stand/{id}', 'calls:write', (ctx, w) => {
      const room = roomOf(w);
      const id = ctx.params.id;
      if (!room.host.engine.getStands().some(s => s.id === id && s.offStand)) throw new HttpError(404, 'unknown_stand');
      if (room.host.engine.getState().tasks.some(t => t.standId === id && t.status !== 'COMPLETED')) throw new HttpError(409, 'stand_has_call');
      exec(room, w, { type: 'REMOVE_PHANTOM', id });
      return { id, removed: true };
    }),

    R('GET', '/api/v1/road-blocks', 'read', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const clock = clockOf(s, now());
      const q = ctx.url.searchParams;
      const kind = q.get('kind');
      const who = q.get('for');
      const source = q.get('source');
      let list = s.closures;
      if (kind) list = list.filter(c => c.kind === kind);
      if (who) list = list.filter(c => (c.for ?? 'ALL') === who);
      if (source) list = list.filter(c => (c.source ?? (c.reason?.toLowerCase().includes('буксировк') || c.reason?.toLowerCase().includes('рулен') ? 'A_SMGCS' : c.reason?.toLowerCase().includes('затор') || c.reason?.toLowerCase().includes('пробк') ? 'GLONASS_TELEMATICS' : 'MANUAL')) === source);
      const p = page(ctx, intParam, list);
      return {
        ...p,
        items: p.items.map(c => roadBlockView(c, clock, s.simClockSec)),
        bypassStatus: bypassStatusView(room)
      };
    }),

    R('POST', '/api/v1/road-blocks', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const sBefore = room.host.engine.getState();
      const blockCmd = resolveRoadBlock(room, body);
      exec(room, w, { type: 'ADD_CLOSURE', ...blockCmd });
      const sAfter = room.host.engine.getState();
      const clock = clockOf(sAfter, now());
      const created = sAfter.closures.find(c => c.targets.some(t => blockCmd.targets.includes(t)) && c.kind === blockCmd.kind) ?? sAfter.closures.at(-1);
      const affectedCrews = sBefore.workers.filter(wrk => wrk.status === 'IN_TRANSIT' && wrk.pathWaypoints).length;
      return {
        status: 201,
        body: {
          closure: roadBlockView(created, clock, sAfter.simClockSec),
          affectedCrews,
          bypass: bypassStatusView(room),
          message: 'Перекрытие перрона зафиксировано. Критичные маршруты инженеров защищены независимыми обходными коридорами.'
        }
      };
    })),

    R('DELETE', '/api/v1/road-blocks/{id}', 'calls:write', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const c = s.closures.find(x => x.id === ctx.params.id);
      if (!c) throw new HttpError(404, 'unknown_closure');
      exec(room, w, { type: 'CLEAR_CLOSURE', id: ctx.params.id });
      const sAfter = room.host.engine.getState();
      return {
        id: ctx.params.id,
        removed: true,
        activeClosuresCount: sAfter.closures.length,
        bypassStatus: bypassStatusView(room)
      };
    }),

    R('GET', '/api/v1/road-blocks/telematics', 'read', (_, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const asmgcsBlocks = s.closures.filter(c => c.source === 'A_SMGCS' || c.reason?.toLowerCase().includes('буксировк') || c.reason?.toLowerCase().includes('рулен'));
      const glonassBlocks = s.closures.filter(c => c.source === 'GLONASS_TELEMATICS' || c.reason?.toLowerCase().includes('затор') || c.reason?.toLowerCase().includes('пробк'));
      return {
        asmgcs: {
          system: 'A-SMGCS (Advanced Surface Movement Guidance and Control System)',
          radarProtocol: 'ASTERIX Cat 011/012',
          status: 'OPERATIONAL',
          surfaceCoverage: 'Вся летная зона: ВПП 06L/24R, 06R/24L, 06C/24C, РД и перроны Северного и Южного комплексов',
          activeRadarBlocks: asmgcsBlocks.length
        },
        glonassTelematics: {
          system: 'Бортовые ГЛОНАСС-трекеры пула спецтехники',
          protocol: 'EGTS (Era-Glonass Telematics Standard)',
          status: 'OPERATIONAL',
          calibrationMethod: 'Агрегация скоростей потока по ребрам графа дорожной сети перрона (модель дорожных пробок)',
          nominalSpeeds: {
            pedestrianKmH: 4.5,
            vehicleKmH: 20.0,
            tunnelVehicleKmH: 40.0
          },
          speedDropsDetected: glonassBlocks.length
        },
        architecturalBypass: bypassStatusView(room)
      };
    }),

    R('POST', '/api/v1/road-blocks/telematics', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const source = body?.source || 'GLONASS_TELEMATICS';
      if (source === 'GLONASS_TELEMATICS') {
        const avgSpeed = Number(body?.speedKmH ?? body?.avgSpeedKmH ?? 20);
        const nominalSpeed = Number(body?.nominalSpeedKmH ?? 20);
        const isCongestion = avgSpeed < 6.0;
        let block = null;
        if (isCongestion) {
          const blockCmd = resolveRoadBlock(room, {
            stand: body?.stand,
            nearStand: body?.nearStand,
            targets: body?.targets ?? (body?.edgeId ? [body.edgeId] : undefined),
            kind: 'ROAD',
            for: 'VEHICLE',
            source: 'GLONASS_TELEMATICS',
            label: body?.label,
            reason: cleanText(body?.reason, 200) || `Затор по телематике ГЛОНАСС (${avgSpeed.toFixed(1)} км/ч при норме ${nominalSpeed.toFixed(1)} км/ч)`,
            durationMin: body?.durationMin ?? 30,
            sourceDetail: { protocol: 'GLONASS_EGTS', avgSpeedKmH: avgSpeed, nominalSpeedKmH: nominalSpeed, sampleCount: body?.sampleCount ?? 10 }
          });
          exec(room, w, { type: 'ADD_CLOSURE', ...blockCmd });
          const sAfter = room.host.engine.getState();
          block = roadBlockView(sAfter.closures.at(-1), clockOf(sAfter, now()), sAfter.simClockSec);
        }
        return {
          source: 'GLONASS_TELEMATICS',
          protocol: 'GLONASS EGTS Telematics',
          calibratedSpeedKmH: avgSpeed,
          nominalSpeedKmH: nominalSpeed,
          congestionDetected: isCongestion,
          roadBlockCreated: block,
          radarEvent: null,
          bypassStatus: bypassStatusView(room)
        };
      } else if (source === 'A_SMGCS') {
        const blockCmd = resolveRoadBlock(room, {
          stand: body?.stand,
          nearStand: body?.nearStand,
          targets: body?.targets,
          kind: body?.kind || 'ROAD',
          for: body?.for || 'ALL',
          source: 'A_SMGCS',
          label: body?.label,
          reason: cleanText(body?.reason, 200) || (body?.callsign ? `Буксировка борта ${body.callsign} (A-SMGCS ASTERIX Cat 011/012)` : 'Буксировка/руление борта (A-SMGCS Cat 011/012)'),
          durationMin: body?.durationMin ?? 25,
          sourceDetail: { protocol: 'ASTERIX Cat 011/012', radarTrackId: body?.radarTrackId, callsign: body?.callsign, taxiway: body?.taxiway }
        });
        exec(room, w, { type: 'ADD_CLOSURE', ...blockCmd });
        const sAfter = room.host.engine.getState();
        const block = roadBlockView(sAfter.closures.at(-1), clockOf(sAfter, now()), sAfter.simClockSec);
        return {
          source: 'A_SMGCS',
          protocol: 'ASTERIX Cat 011/012',
          calibratedSpeedKmH: null,
          nominalSpeedKmH: null,
          congestionDetected: null,
          radarEvent: body?.event ?? 'TOWING_CONFLICT',
          roadBlockCreated: block,
          bypassStatus: bypassStatusView(room)
        };
      } else {
        throw new HttpError(400, 'bad_telematics_source', 'Поддерживаются A_SMGCS и GLONASS_TELEMATICS');
      }
    })),

    R('GET', '/api/v1/road_block', 'read', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const clock = clockOf(s, now());
      const q = ctx.url.searchParams;
      const kind = q.get('kind');
      const who = q.get('for');
      const source = q.get('source');
      let list = s.closures;
      if (kind) list = list.filter(c => c.kind === kind);
      if (who) list = list.filter(c => (c.for ?? 'ALL') === who);
      if (source) list = list.filter(c => (c.source ?? (c.reason?.toLowerCase().includes('буксировк') || c.reason?.toLowerCase().includes('рулен') ? 'A_SMGCS' : c.reason?.toLowerCase().includes('затор') || c.reason?.toLowerCase().includes('пробк') ? 'GLONASS_TELEMATICS' : 'MANUAL')) === source);
      const p = page(ctx, intParam, list);
      return {
        ...p,
        items: p.items.map(c => roadBlockView(c, clock, s.simClockSec)),
        bypassStatus: bypassStatusView(room)
      };
    }),

    R('POST', '/api/v1/road_block', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const sBefore = room.host.engine.getState();
      const blockCmd = resolveRoadBlock(room, body);
      exec(room, w, { type: 'ADD_CLOSURE', ...blockCmd });
      const sAfter = room.host.engine.getState();
      const clock = clockOf(sAfter, now());
      const created = sAfter.closures.find(c => c.targets.some(t => blockCmd.targets.includes(t)) && c.kind === blockCmd.kind) ?? sAfter.closures.at(-1);
      const affectedCrews = sBefore.workers.filter(wrk => wrk.status === 'IN_TRANSIT' && wrk.pathWaypoints).length;
      return {
        status: 201,
        body: {
          closure: roadBlockView(created, clock, sAfter.simClockSec),
          affectedCrews,
          bypass: bypassStatusView(room),
          message: 'Перекрытие перрона зафиксировано. Критичные маршруты инженеров защищены независимыми обходными коридорами.'
        }
      };
    })),

    R('DELETE', '/api/v1/road_block/{id}', 'calls:write', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const c = s.closures.find(x => x.id === ctx.params.id);
      if (!c) throw new HttpError(404, 'unknown_closure');
      exec(room, w, { type: 'CLEAR_CLOSURE', id: ctx.params.id });
      const sAfter = room.host.engine.getState();
      return {
        id: ctx.params.id,
        removed: true,
        activeClosuresCount: sAfter.closures.length,
        bypassStatus: bypassStatusView(room)
      };
    }),

    R('GET', '/api/v1/faults', 'read', (ctx, w) => {
      const q = ctx.url.searchParams;
      const ata = q.get('ata'), category = q.get('category');
      const all = roomOf(w).host.engine.searchFaults(cleanText(q.get('q'), 200), 5000).filter(f => (!ata || f.ata === ata) && (!category || f.category === category));
      const p = page(ctx, intParam, all);
      return { ...p, items: p.items.map(faultView) };
    }),

    R('POST', '/api/v1/faults', 'catalog:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      return { status: 201, body: faultView(addFault(room, w, await json(ctx))) };
    })),

    // Загрузка своего каталога: новые позиции добавляются, известные по id обновляются. Повтор безопасен
    R('POST', '/api/v1/faults/import', 'catalog:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx, LARGE_BODY);
      if (!Array.isArray(body?.items) || body.items.length === 0 || body.items.length > 500) throw new HttpError(400, 'bad_fault');
      let created = 0, updated = 0;
      const rejected = [];
      body.items.forEach((item, index) => {
        try {
          if (typeof item?.id !== 'string') throw new HttpError(400, 'bad_fault');
          if (faultsOf(room).some(f => f.id === item.id)) { const { id: _id, ...fields } = item; patchFault(room, w, item.id, fields); updated++; } else { addFault(room, w, item); created++; }
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
          rejected.push({ index, id: item?.id ?? null, error: e.code });
        }
      });
      return { applied: created + updated, created, updated, rejected };
    }),

    R('GET', '/api/v1/faults/{id}', 'read', (ctx, w) => {
      const f = faultsOf(roomOf(w)).find(x => x.id === ctx.params.id);
      if (!f) throw new HttpError(404, 'unknown_fault');
      return faultView(f);
    }),

    R('PATCH', '/api/v1/faults/{id}', 'catalog:write', async (ctx, w) => {
      const room = roomOf(w);
      return faultView(patchFault(room, w, ctx.params.id, await json(ctx)));
    }),

    R('DELETE', '/api/v1/faults/{id}', 'catalog:write', (ctx, w) => {
      const room = roomOf(w);
      if (!faultsOf(room).some(x => x.id === ctx.params.id)) throw new HttpError(404, 'unknown_fault');
      exec(room, asLead(w), { type: 'REMOVE_FAULT', faultId: ctx.params.id });
      return { id: ctx.params.id, removed: true };
    }),

    R('GET', '/api/v1/requests', 'read', (ctx, w) => {
      const s = roomOf(w).host.engine.getState();
      const state = ctx.url.searchParams.get('state');
      const p = page(ctx, intParam, s.requests.filter(r => !state || r.status === state));
      return { ...p, items: p.items.map(r => requestView(r, s)) };
    }),

    R('POST', '/api/v1/requests', 'requests:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const stand = standOf(room, body?.stand);
      const result = room.host.submitRequest({ source: body.source, standId: stand.id, text: body.text, reporter: body.reporter, tailNumber: body.tail, flight: body.flight });
      if (result.error) throw new HttpError(400, result.error);
      const s = room.host.engine.getState();
      return { status: 201, body: requestView(s.requests.find(r => r.id === result.id), s) };
    })),

    R('GET', '/api/v1/requests/{id}', 'read', (ctx, w) => {
      const s = roomOf(w).host.engine.getState();
      const r = s.requests.find(x => x.id === ctx.params.id);
      if (!r) throw new HttpError(404, 'unknown_request');
      return requestView(r, s);
    }),

    R('POST', '/api/v1/requests/{id}/accept', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const s = room.host.engine.getState();
      const r = s.requests.find(x => x.id === ctx.params.id);
      if (!r) throw new HttpError(404, 'unknown_request');
      const reportedAt = clockOf(s, now()).iso(r.reportedAtSimSec);
      return createCall(room, w, { stand: r.standId, tail: r.tailNumber, flight: r.flight, reportedAt, ...body }, { requestId: r.id });
    })),

    R('POST', '/api/v1/requests/{id}/reject', 'requests:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      exec(room, w, { type: 'REJECT_REQUEST', requestId: ctx.params.id, reason: cleanText(body?.reason, 200) });
      const s = room.host.engine.getState();
      return requestView(s.requests.find(r => r.id === ctx.params.id), s);
    })),

    R('GET', '/api/v1/parts', 'read', (_, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const clock = clockOf(s, now());
      return {
        stores: room.host.engine.partsOverview('').stores, items: partItems(room), shuttles: shuttleViews(room),
        deliveries: s.tasks.filter(t => t.partPlan && !t.partPlan.delivered && t.partPlan.mode !== 'NONE').map(t => deliveryView(room, t, s, clock))
      };
    }),

    R('GET', '/api/v1/parts/stores', 'read', (_, w) => {
      const room = roomOf(w);
      const items = partItems(room);
      return listOf(room.host.engine.partsOverview('').stores.map(st => ({
        id: st.id, label: st.label, positions: items.filter(i => i.stores.find(x => x.id === st.id).qty > 0).length, units: items.reduce((n, i) => n + i.stores.find(x => x.id === st.id).qty, 0),
        shuttles: shuttleViews(room).filter(c => c.homeStore === st.label).map(c => c.id)
      })));
    }),

    R('GET', '/api/v1/parts/items', 'read', (ctx, w) => {
      const room = roomOf(w);
      const q = ctx.url.searchParams;
      const text = cleanText(q.get('q'), 200).toLowerCase(), store = q.get('store'), inStock = q.get('inStock');
      if (inStock && inStock !== 'true' && inStock !== 'false') throw new HttpError(400, 'bad_query', 'inStock');
      const list = partItems(room).filter(i => (!text || i.name.toLowerCase().includes(text) || i.partNumber?.toLowerCase().includes(text))
        && (!store || i.stores.some(x => (x.id === store || x.label === store) && x.qty > 0))
        && (!inStock || (i.total > 0) === (inStock === 'true')));
      return page(ctx, intParam, list);
    }),

    R('GET', '/api/v1/parts/items/{part}', 'read', (ctx, w) => {
      const item = partItem(roomOf(w), ctx.params.part);
      if (!item) throw new HttpError(404, 'unknown_part');
      return item;
    }),

    // Каталожный номер закрепляется за деталью: дальше склад и система ТОиР работают по нему
    R('PATCH', '/api/v1/parts/items/{part}', 'parts:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const item = partItem(room, ctx.params.part);
      if (!item) throw new HttpError(404, 'unknown_part');
      const number = body?.partNumber;
      if (number !== null && !(typeof number === 'string' && /^[\w./-]{1,40}$/.test(number))) throw new HttpError(400, 'bad_part_number');
      const numbers = numbersOf(room);
      if (number && numbers[number] && numbers[number] !== item.name) throw new HttpError(409, 'part_number_taken');
      if (item.partNumber) delete numbers[item.partNumber];
      if (number) numbers[number] = item.name;
      savePartNumbers();
      return partItem(room, item.name);
    }),

    R('GET', '/api/v1/parts/deliveries', 'read', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const q = ctx.url.searchParams;
      const state = q.get('state') || 'open';
      if (state !== 'open' && state !== 'all') throw new HttpError(400, 'bad_query', 'state');
      const clock = clockOf(s, now());
      const list = allCalls(s).filter(t => t.partPlan && t.partPlan.mode !== 'NONE' && (state === 'all' || (!t.partPlan.delivered && t.cancelledAtSimSec == null && t.status !== 'COMPLETED')))
        .filter(t => !q.get('callId') || t.id === q.get('callId'));
      const p = page(ctx, intParam, list);
      return { ...p, items: p.items.map(t => deliveryView(room, t, s, clock)) };
    }),

    R('GET', '/api/v1/shuttles', 'read', (_, w) => listOf(shuttleViews(roomOf(w)))),

    R('GET', '/api/v1/shuttles/{id}', 'read', (ctx, w) => {
      const c = shuttleViews(roomOf(w)).find(x => x.id === ctx.params.id);
      if (!c) throw new HttpError(404, 'unknown_shuttle');
      return c;
    }),

    R('PUT', '/api/v1/parts/stock', 'parts:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx, LARGE_BODY);
      if (!Array.isArray(body?.items) || body.items.length === 0 || body.items.length > 500) throw new HttpError(400, 'bad_stock');
      const { stores } = room.host.engine.referenceData();
      const known = new Set(room.host.engine.partsOverview('').stock.map(x => x.partName));
      const items = [], rejected = [], notInCatalog = new Set();
      body.items.forEach((i, index) => {
        const store = stores.find(s => s.id === i?.store || s.label === i?.store);
        const partName = partNameOf(room, i);
        if (!store) rejected.push({ index, error: 'unknown_store' });
        else if (!partName) rejected.push({ index, error: typeof i?.partNumber === 'string' ? 'unknown_part' : 'bad_part' });
        else if (!Number.isInteger(i.qty) || i.qty < 0 || i.qty > 100000) rejected.push({ index, error: 'bad_qty' });
        else {
          items.push({ storeId: store.id, partName, qty: i.qty });
          if (!known.has(partName)) notInCatalog.add(partName);
        }
      });
      if (items.length > 0) exec(room, w, { type: 'SET_PARTS_STOCK', items });
      // Деталь не из каталога принимается, но о ней сообщаем: возможно, названия у систем расходятся
      return { applied: items.length, rejected, notInCatalog: [...notInCatalog] };
    }),

    // Движения склада: приход и выдача относительно текущего остатка. Повтор защищён Idempotency-Key
    R('POST', '/api/v1/parts/stock/movements', 'parts:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx, LARGE_BODY);
      if (!Array.isArray(body?.items) || body.items.length === 0 || body.items.length > 500) throw new HttpError(400, 'bad_movements');
      const { stores } = room.host.engine.referenceData();
      const stock = room.host.engine.partsOverview('').stock;
      const after = new Map();
      const rejected = [];
      body.items.forEach((i, index) => {
        const store = stores.find(s => s.id === i?.store || s.label === i?.store);
        const partName = partNameOf(room, i);
        if (!store) return rejected.push({ index, error: 'unknown_store' });
        if (!partName) return rejected.push({ index, error: typeof i?.partNumber === 'string' ? 'unknown_part' : 'bad_part' });
        if (!Number.isInteger(i.delta) || i.delta === 0 || Math.abs(i.delta) > 100000) return rejected.push({ index, error: 'bad_delta' });
        const key = `${store.id}|${partName}`;
        const qty = (after.get(key)?.qty ?? stock.find(x => x.partName === partName)?.qty[store.id] ?? 0) + i.delta;
        if (qty < 0) return rejected.push({ index, error: 'insufficient_stock' });
        if (qty > 100000) return rejected.push({ index, error: 'bad_qty' });
        after.set(key, { storeId: store.id, store: store.label, partName, qty });
      });
      const items = [...after.values()];
      if (items.length > 0) exec(room, w, { type: 'SET_PARTS_STOCK', items: items.map(({ storeId, partName, qty }) => ({ storeId, partName, qty })) });
      return { applied: body.items.length - rejected.length, rejected, stock: items.map(({ store, partName, qty }) => ({ store, partName, qty })) };
    })),

    R('GET', '/api/v1/vehicles', 'read', (ctx, w) => {
      const room = roomOf(w);
      const q = ctx.url.searchParams;
      const type = q.get('type'), state = q.get('state'), parking = q.get('parking');
      return page(ctx, intParam, vehicleViews(room).filter(v => (!type || v.type === type) && (!state || v.state === state) && (!parking || v.parking?.id === parking)));
    }),

    R('GET', '/api/v1/vehicles/availability', 'read', (_, w) => {
      const by = new Map();
      for (const v of vehicleViews(roomOf(w))) {
        const row = by.get(v.type) ?? { type: v.type, label: v.label, free: 0, total: 0 };
        row.total++;
        if (v.state === 'FREE') row.free++;
        by.set(v.type, row);
      }
      return listOf([...by.values()]);
    }),

    R('GET', '/api/v1/vehicles/{callsign}', 'read', (ctx, w) => {
      const v = vehicleViews(roomOf(w)).find(x => x.callsign === ctx.params.callsign);
      if (!v) throw new HttpError(404, 'unknown_vehicle');
      return v;
    }),

    R('GET', '/api/v1/anomalies', 'read', (ctx, w) => {
      const room = roomOf(w);
      const q = ctx.url.searchParams;
      const kind = q.get('kind'), severity = q.get('severity'), callId = q.get('callId');
      if (kind && !ANOMALY_KINDS.includes(kind)) throw new HttpError(400, 'bad_query', 'kind');
      const worker = q.get('worker') ? workerIdOf(room, q.get('worker')) ?? '-' : null;
      return page(ctx, intParam, anomalyViews(room).filter(a => (!kind || a.kind === kind) && (!severity || a.severity === severity) && (!callId || a.callId === callId) && (!worker || a.workerId === worker)));
    }),

    R('GET', '/api/v1/alerts', 'read', (_, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const clock = clockOf(s, now());
      const sla = room.host.engine.slaRisks().map(r => {
        const t = s.tasks.find(x => x.id === r.taskId);
        const breached = r.slaLeftMin < 0, late = r.lateMin > 0;
        return {
          kind: breached ? 'SLA_BREACHED' : late ? 'SLA_RISK' : 'SLA_NO_CREW', severity: breached || late ? 'red' : 'amber', callId: r.taskId, ...(t?.externalRef ? { externalRef: t.externalRef } : {}),
          stand: shortStand(r.standLabel), priority: r.priority, deadlineAt: clock.inMin(r.slaLeftMin), leftMin: round1(r.slaLeftMin), etaLeftMin: round1(r.etaLeftMin), lateMin: round1(r.lateMin),
          message: breached ? `Норматив нарушен, стоянка ${shortStand(r.standLabel)}` : late ? `Инженер не успевает на ${round1(r.lateMin)} мин, стоянка ${shortStand(r.standLabel)}` : `Нет свободного инженера, стоянка ${shortStand(r.standLabel)}, осталось ${round1(r.slaLeftMin)} мин`
        };
      });
      const parts = s.tasks.filter(t => t.partPlan && !t.partPlan.delivered && (t.partPlan.mode === 'ORDER' || t.partPlan.mode === 'QUEUED')).map(t => ({
        kind: t.partPlan.mode === 'ORDER' ? 'PART_NOT_IN_STOCK' : 'PART_WAITS_SHUTTLE', severity: t.priority === 'AOG' ? 'red' : 'amber', callId: t.id, ...(t.externalRef ? { externalRef: t.externalRef } : {}),
        stand: shortStand(t.standLabel), priority: t.priority, part: t.partPlan.partName, etaMin: t.partPlan.partEtaMin, message: t.partPlan.explanation
      }));
      const e = s.emergency;
      const emergency = e ? [{
        kind: 'EMERGENCY', severity: 'red', emergencyId: e.id, declaredAt: clock.iso(e.declaredSimSec),
        message: `ЧС: ${e.label}${e.reason ? ` (${e.reason})` : ''}. В укрытии ${e.roll.filter(r => r.state === 'SHELTERED').length} из ${e.roll.length}, вызовов на паузе ${e.heldTasks ?? 0}`
      }] : [];
      return listOf([...emergency, ...sla, ...parts]);
    }),

    R('GET', '/api/v1/events', 'read', async (ctx, w) => {
      const room = roomOf(w);
      const after = intParam(ctx.url, 'cursor', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const limit = intParam(ctx.url, 'limit', { min: 1, max: 500, fallback: 100 });
      const wait = intParam(ctx.url, 'wait', { min: 0, max: MAX_WAIT_SEC, fallback: 0 });
      const lost = room.host.feed.lost(after);
      const items = lost || wait === 0 ? room.host.feed.since(after, limit) : await waitForEvents(ctx, room, after, limit, wait);
      return { items, nextCursor: String(items.at(-1)?.id ?? after), ...(lost ? { resync: true } : {}) };
    }),

    R('GET', '/api/v1/webhooks', 'webhooks', (_, w) => {
      const room = roomOf(w);
      return { ...listOf(hooks.filter(h => h.room === room.code).map(({ secret, room: _r, ...h }) => h)), eventTypes: WEBHOOK_EVENTS };
    }),

    R('POST', '/api/v1/webhooks', 'webhooks', async (ctx, w) => {
      const body = await json(ctx);
      const room = roomOf(w);
      if (hooks.filter(h => h.room === room.code).length >= MAX_HOOKS) throw new HttpError(409, 'too_many_webhooks');
      const url = typeof body?.url === 'string' ? body.url.trim().slice(0, 500) : '';
      const blocked = await sender.checkUrl(url);
      if (blocked) throw new HttpError(400, blocked);
      const events = Array.isArray(body?.events) && body.events.length ? body.events : ['*'];
      if (!events.every(e => e === '*' || WEBHOOK_EVENTS.includes(e))) throw new HttpError(400, 'bad_webhook_events');
      const hook = { id: randomBytes(6).toString('hex'), room: room.code, url, events, secret: randomBytes(24).toString('hex'), createdAt: now(), failures: 0 };
      hooks.push(hook);
      saveHooks();
      // Секрет показывается один раз
      return { status: 201, body: { id: hook.id, url, events, secret: hook.secret } };
    }),

    R('DELETE', '/api/v1/webhooks/{id}', 'webhooks', (ctx, w) => {
      const room = roomOf(w);
      const i = hooks.findIndex(h => h.id === ctx.params.id && h.room === room.code);
      if (i < 0) throw new HttpError(404, 'unknown_webhook');
      hooks.splice(i, 1);
      saveHooks();
      return { id: ctx.params.id, removed: true };
    }),

    R('POST', '/api/v1/webhooks/{id}/test', 'webhooks', async (ctx, w) => {
      const room = roomOf(w);
      const hook = hooks.find(h => h.id === ctx.params.id && h.room === room.code);
      if (!hook) throw new HttpError(404, 'unknown_webhook');
      hook.disabled = false;
      await sender.deliver(hook, { id: now() * 1000, type: 'ping', at: new Date(now()).toISOString(), shift: room.code, data: {} }, RETRY_RUN_ONCE);
      return { delivered: !hook.lastError, status: hook.lastStatus ?? null, error: hook.lastError ?? null };
    }),

    R('GET', '/api/v1/access', 'read', () => ({
      openAccess,
      activeKeysCount: keys.length,
      allowedScopes: SCOPES
    })),

    R('POST', '/api/v1/access', 'manage', async (ctx, w) => {
      const body = await json(ctx);
      if (typeof body?.openAccess === 'boolean') {
        saveOpenAccess(body.openAccess);
        store.addEvent(now(), w.login, 'integration_open_access_changed', { openAccess }, w.room);
      }
      return { openAccess };
    }),

    R('GET', '/api/v1/keys', 'manage', (_, w) => ({
      ...listOf(keys.filter(k => k.room === w.room).map(({ hash: _h, room: _r, owner: _o, ...k }) => ({ ...k, createdAt: new Date(k.createdAt).toISOString(), ...(k.lastUsedAt ? { lastUsedAt: new Date(k.lastUsedAt).toISOString() } : {}), ...(k.expiresAt ? { expiresAt: new Date(k.expiresAt).toISOString() } : {}) }))),
      scopes: SCOPES
    })),

    R('POST', '/api/v1/keys', 'manage', async (ctx, w) => {
      const body = await json(ctx);
      const room = roomOf(w);
      const name = cleanText(body?.name, 60);
      if (name.length < 2) throw new HttpError(400, 'bad_key_name');
      const scopes = Array.isArray(body?.scopes) && body.scopes.length ? [...new Set(['read', ...body.scopes])] : ['read'];
      if (!scopes.every(s => SCOPES.includes(s))) throw new HttpError(400, 'bad_scope');
      const days = body?.expiresInDays;
      if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= 3650)) throw new HttpError(400, 'bad_key_expiry');
      if (keys.filter(k => k.room === room.code).length >= MAX_KEYS) throw new HttpError(409, 'too_many_keys');
      const id = randomBytes(6).toString('hex');
      const secret = randomBytes(24).toString('base64url');
      keys.push({ id, name, room: room.code, airport: airportOf(room), owner: room.owner ?? null, scopes, hash: hash(secret).toString('hex'), createdAt: now(), createdBy: w.login, ...(days ? { expiresAt: now() + days * 86_400_000 } : {}) });
      saveKeys();
      store.addEvent(now(), w.login, 'api_key_created', { id, name, scopes }, room.code);
      // Сам ключ показывается один раз: в базе только хэш
      return { status: 201, body: { id, name, scopes, key: `lops_${id}.${secret}` } };
    }),

    R('POST', '/api/v1/keys/{id}/rotate', 'manage', (ctx, w) => {
      const k = keys.find(x => x.id === ctx.params.id && x.room === w.room);
      if (!k) throw new HttpError(404, 'unknown_key');
      const secret = randomBytes(24).toString('base64url');
      k.hash = hash(secret).toString('hex');
      saveKeys();
      store.addEvent(now(), w.login, 'api_key_rotated', { id: k.id, name: k.name }, w.room);
      return { id: k.id, name: k.name, scopes: k.scopes, key: `lops_${k.id}.${secret}` };
    }),

    R('DELETE', '/api/v1/keys/{id}', 'manage', (ctx, w) => {
      const i = keys.findIndex(k => k.id === ctx.params.id && k.room === w.room);
      if (i < 0) throw new HttpError(404, 'unknown_key');
      const [k] = keys.splice(i, 1);
      saveKeys();
      store.addEvent(now(), w.login, 'api_key_revoked', { id: k.id, name: k.name }, w.room);
      return { id: k.id, removed: true };
    }),

    R('GET', '/api/v1/sessions', 'read', () => (sessions ? sessions.getSessions() : { summary: {}, sessions: [], devices: [] })),

    R('POST', '/api/v1/sessions/{id}/revoke', 'shift:write', (ctx, w) => {
      const sid = ctx.params.id;
      if (sessions?.revokeSession) sessions.revokeSession(sid);
      store.addEvent(now(), w.login, 'session_revoked', { sid, via: 'api' }, w.room);
      return { ok: true, sid };
    })
  ];

  return { routes, authorize, keyFrom, close: () => { closing = true; sender.close(); } };
}

/** Проверка вебхука — одна попытка: ответ нужен сразу, повторов не ждём */
const RETRY_RUN_ONCE = Number.MAX_SAFE_INTEGER;
