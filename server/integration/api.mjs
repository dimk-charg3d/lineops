/**
 * Интеграционный API /api/v1: то же, что умеет пульт, для внешних систем — центра управления
 * полётами, системы ТОиР, склада, трекеров GPS, планшета экипажа. Все изменения идут теми же
 * командами ядра, с теми же проверками и записью в журнал (кто — api:<имя ключа>), что и из интерфейса.
 *
 * Ключ доступа выпускает начальник смены и задаёт его права (scopes). В базе — только хэш.
 * AOG через API объявить нельзя без права override: по регламенту его ставит инженер после осмотра.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { EventFeed } from './feed.mjs';
import { isPrivateAddress, sign, WebhookSender, WEBHOOK_EVENTS } from './webhooks.mjs';

export { EventFeed, isPrivateAddress, sign, WEBHOOK_EVENTS };

export const SCOPES = ['read', 'calls:write', 'requests:write', 'workers:write', 'parts:write', 'webhooks', 'override'];
const DISPATCHER_SCOPES = new Set(['read', 'calls:write', 'requests:write', 'workers:write', 'parts:write']);
const MAX_KEYS = 20;
const MAX_HOOKS = 10;
const IDEM_KEEP = 2000;
const IDEM_TTL_MS = 24 * 3600_000;
const LARGE_BODY = 256 * 1024;
const COMMAND_STATUS = { unknown_task: 404, unknown_request: 404, forbidden: 403, shift_lead_only: 403 };

const round1 = v => (v == null ? null : Math.round(v * 10) / 10);
const hash = v => createHash('sha256').update(v).digest();
const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

/** Что вызов значит для внешней системы: без внутренних полей ядра и маршрутов */
export function callView(t, sim, risk) {
  const p = t.partPlan;
  const arrived = t.crew.length > 0 && t.arrivedCount >= t.crew.length;
  return {
    id: t.id,
    ...(t.externalRef ? { externalRef: t.externalRef } : {}),
    ...(t.requestId ? { requestId: t.requestId } : {}),
    status: t.status,
    priority: t.priority,
    stand: { id: t.standId, label: t.standLabel },
    aircraft: { type: t.aircraftType, ...(t.tailNumber ? { tail: t.tailNumber } : {}) },
    fault: { ...(t.faultId ? { id: t.faultId } : {}), name: t.defectLabel ?? t.categoryLabel, ...(t.ata ? { ata: t.ata } : {}), category: t.categoryCode },
    requiredCrew: t.requiredCrew ?? [],
    crew: t.crew.map(m => ({ workerId: m.workerId, name: m.workerName, category: m.categoryCode, etaMin: m.etaMinutes, distanceM: m.distanceMeters, transport: m.vehicleLabel })),
    sla: {
      limitMin: t.slaLimitMinutes,
      leftMin: t.createdAtSimSec == null || arrived ? null : round1(t.slaLimitMinutes - (sim - t.createdAtSimSec) / 60),
      met: arrived && t.arrivedAtSimSec != null && t.createdAtSimSec != null ? (t.arrivedAtSimSec - t.createdAtSimSec) / 60 <= t.slaLimitMinutes : null,
      risk: risk ? { etaLeftMin: round1(risk.etaLeftMin), lateMin: round1(risk.lateMin) } : null
    },
    ...(t.part ? { part: { name: t.part.name, ...(p ? { mode: p.mode, storeId: p.storeId, storeLabel: p.storeLabel, courierId: p.courierId, carrierWorkerId: p.carrierWorkerId, etaMin: p.partEtaMin, readyEtaMin: p.readyEtaMin, delivered: p.delivered, explanation: p.explanation } : { mode: null }) } } : {}),
    ...(t.waitingReason ? { waitingReason: t.waitingReason } : {}),
    createdAtSimSec: t.createdAtSimSec ?? null,
    ...(t.cancelledAtSimSec != null ? { cancelledAtSimSec: t.cancelledAtSimSec } : {})
  };
}

const workerView = w => ({
  id: w.id, name: w.fullName ?? w.name, category: w.categoryCode, status: w.status, offShift: !!w.offShift, currentCallId: w.currentTaskId ?? null,
  baseId: w.baseId, vehicle: w.vehicle, x: round3(w.x), y: round3(w.y), ...(w.gps ? { gps: { live: !!w.gps.live, accuracyM: w.gps.accuracyM } } : {})
});
const round3 = v => Math.round(v * 1000) / 1000;

export function createIntegration({ store, rooms, now, log, metrics, HttpError, readJson, slidingLimit, intParam, commandText, fetchImpl, allowPrivateWebhooks }) {
  // Ключи и вебхуки живут в служебной таблице: переживают перезапуск сервера и повторное открытие смены
  const loadList = key => { try { return JSON.parse(store.getMeta(key) || '[]'); } catch { return []; } };
  const keys = loadList('integration_keys');
  const saveKeys = () => store.setMeta('integration_keys', JSON.stringify(keys));
  const hooks = loadList('integration_webhooks');
  const saveHooks = () => store.setMeta('integration_webhooks', JSON.stringify(hooks));
  const keyLimit = slidingLimit({ windowMs: 60_000, max: 600 });
  const badKeyLimit = slidingLimit({ windowMs: 60_000, max: 30 });
  const idem = new Map();
  const sender = new WebhookSender({ now, log, metrics, fetchImpl, allowPrivate: allowPrivateWebhooks, onChange: saveHooks });

  rooms.onEvent = (code, event) => {
    for (const h of hooks) {
      if (h.room !== code || h.disabled) continue;
      if (h.events.includes(event.type) || h.events.includes('*')) sender.deliver(h, { ...event, room: code });
    }
  };

  /** Ключ, разобранный из заголовка; неверный — 401 с ограничением перебора */
  const keyFrom = ctx => {
    const raw = (ctx.req.headers.authorization || '').slice(7);
    if (!raw.startsWith('lops_')) return null;
    if (badKeyLimit.over(ctx.ip)) throw new HttpError(429, 'too_many_requests');
    const [id, secret] = raw.slice(5).split('.');
    const k = keys.find(x => x.id === id);
    const given = hash(secret ?? '');
    if (!k || !timingSafeEqual(Buffer.from(k.hash, 'hex'), given)) {
      badKeyLimit.hit(ctx.ip);
      throw new HttpError(401, 'unauthorized');
    }
    if (keyLimit.hit(k.id)) throw new HttpError(429, 'too_many_requests');
    // Отметка об использовании — не чаще раза в минуту: это запись в базу
    if (now() - (k.lastUsedAt ?? 0) > 60_000) { k.lastUsedAt = now(); saveKeys(); }
    return k;
  };

  /** Кто вызывает: ключ интеграции или токен диспетчерской своей смены. Роль определяет те же проверки, что на пульте */
  const authorize = (ctx, scope, tokenPayload) => {
    const k = keyFrom(ctx);
    if (k) {
      if (scope === 'manage') throw new HttpError(403, 'shift_lead_only');
      if (!k.scopes.includes(scope)) throw new HttpError(403, 'insufficient_scope', scope);
      return { login: `api:${k.name}`, role: k.scopes.includes('override') ? 'SHIFT_LEAD' : 'DISPATCHER', room: k.room, keyId: k.id };
    }
    const w = tokenPayload;
    if (!w?.room || (w.role !== 'DISPATCHER' && w.role !== 'SHIFT_LEAD')) throw new HttpError(401, 'unauthorized');
    if (w.role !== 'SHIFT_LEAD' && !DISPATCHER_SCOPES.has(scope)) throw new HttpError(403, 'shift_lead_only');
    return w;
  };

  const roomOf = w => {
    const room = rooms.get(w.room);
    if (!room) throw new HttpError(410, 'room_closed');
    // Интеграция работает — смена не закрывается по простою, даже если пульт никто не держит открытым
    room.lastDeskAt = now();
    return room;
  };

  const exec = (room, w, cmd) => {
    const err = room.host.execute(w, cmd);
    if (err) throw new HttpError(COMMAND_STATUS[err] ?? 400, err, commandText[err]);
  };

  const risksFor = room => new Map(room.host.engine.slaRisks().map(r => [r.taskId, r]));
  const findCall = (state, id) => state.tasks.find(t => t.id === id) ?? state.allHistoricalTasks?.find(t => t.id === id);

  /** Обёртка POST: повтор с тем же Idempotency-Key возвращает первый ответ, а не создаёт вызов второй раз (слабая связь на перроне) */
  const idempotent = fn => async (ctx, w) => {
    const raw = ctx.req.headers['idempotency-key'];
    if (raw === undefined) return fn(ctx, w);
    if (typeof raw !== 'string' || !/^[\w.:-]{6,80}$/.test(raw)) throw new HttpError(400, 'bad_idempotency_key');
    const key = `${w.room}|${w.keyId ?? w.login}|${ctx.route.path}|${ctx.params?.id ?? ''}|${raw}`;
    const seen = idem.get(key);
    if (seen && now() - seen.at < IDEM_TTL_MS) {
      ctx.res.setHeader('idempotency-replayed', 'true');
      return seen.result;
    }
    // В таблице лежит обещание: повтор, пришедший раньше ответа на первый запрос, ждёт его, а не создаёт второй вызов.
    // Отказ не запоминается: исправленный запрос с тем же ключом выполняется
    const result = fn(ctx, w);
    idem.set(key, { at: now(), result });
    if (idem.size > IDEM_KEEP) idem.delete(idem.keys().next().value);
    try { return await result; } catch (e) { idem.delete(key); throw e; }
  };

  const json = (ctx, max) => readJson(ctx.req, max);

  /** Вызов из запроса: стоянка, неисправность из каталога или своими словами, борт. Сборка — та же, что у формы */
  const draftOf = (room, w, body, id) => {
    const stand = room.host.engine.getStands().find(s => s.id === body?.standId || s.label === body?.standLabel);
    if (!stand) throw new HttpError(400, 'unknown_stand');
    if (body.aog === true) throw new HttpError(400, 'aog_by_engineer');
    const built = room.host.engine.buildExternalCall({
      id, stand,
      faultId: typeof body.faultId === 'string' ? body.faultId : undefined,
      text: cleanText(body.text, 300) || undefined,
      ata: typeof body.ata === 'string' ? body.ata : undefined,
      category: typeof body.category === 'string' ? body.category : undefined,
      tailNumber: cleanText(body.tailNumber, 12) || undefined,
      aircraftType: cleanText(body.aircraftType, 60) || undefined,
      needPart: typeof body.needPart === 'boolean' ? body.needPart : undefined,
      partName: cleanText(body.partName, 200) || undefined
    });
    if (built.error) throw new HttpError(422, built.error, built.suggestions ? { suggestions: built.suggestions } : undefined);
    return built.task;
  };

  const R = (method, path, scope, handler) => ({ method, path, auth: `api:${scope}`, handler });

  const routes = [
    R('GET', '/api/v1/shift', 'read', (_, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const open = s.tasks.filter(t => t.status !== 'COMPLETED');
      return {
        room: room.code, mode: s.airfieldMode, scenario: s.activeScenarioName, paused: s.isPaused, simSpeed: s.simSpeed, simClockSec: s.simClockSec,
        shiftStartHour: s.shiftStartHour, weather: s.weatherMode, slaMinutes: s.regulation.slaMinutes,
        calls: { open: open.length, queued: open.filter(t => t.status === 'QUEUED').length, dispatched: open.filter(t => t.status === 'DISPATCHED').length, working: open.filter(t => t.status === 'WORKING').length, aog: open.filter(t => t.priority === 'AOG').length },
        workers: { total: s.workers.length, free: s.workers.filter(x => !x.offShift && (x.status === 'FREE_STATIONARY' || x.status === 'FREE_PATROLLING')).length, offShift: s.workers.filter(x => x.offShift).length },
        shuttles: { total: s.couriers.length, free: s.couriers.filter(c => c.status === 'IDLE' || c.status === 'RETURNING').length }
      };
    }),

    R('GET', '/api/v1/calls', 'read', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const filter = ctx.url.searchParams.get('status') || 'open';
      if (!['open', 'all', 'QUEUED', 'DISPATCHED', 'WORKING', 'COMPLETED'].includes(filter)) throw new HttpError(400, 'bad_query', 'status');
      const limit = intParam(ctx.url, 'limit', { min: 1, max: 1000, fallback: 200 });
      const risks = risksFor(room);
      const pool = filter === 'all' || filter === 'COMPLETED' ? [...new Map([...s.allHistoricalTasks, ...s.tasks].map(t => [t.id, t])).values()] : s.tasks;
      const picked = pool.filter(t => (filter === 'open' ? t.status !== 'COMPLETED' : filter === 'all' || t.status === filter));
      return { calls: picked.slice(0, limit).map(t => callView(t, s.simClockSec, risks.get(t.id))) };
    }),

    R('POST', '/api/v1/calls', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const externalRef = cleanText(body?.externalRef, 80);
      const requestId = typeof body?.requestId === 'string' ? body.requestId : undefined;
      const task = draftOf(room, w, body, `EXT-${now().toString(36).toUpperCase()}-${randomBytes(2).toString('hex')}`);
      exec(room, w, { type: 'CREATE_CALL', task: { ...task, ...(externalRef ? { externalRef } : {}), ...(requestId ? { requestId } : {}) } });
      const s = room.host.engine.getState();
      return { status: 201, body: callView(s.tasks.find(t => t.id === task.id), s.simClockSec, risksFor(room).get(task.id)) };
    })),

    R('POST', '/api/v1/calls/preview', 'read', async (ctx, w) => {
      const room = roomOf(w);
      const task = draftOf(room, w, await json(ctx), 'PREVIEW');
      const p = room.host.engine.previewDispatch(task);
      const eta = p.crew.length ? Math.max(...p.crew.map(m => m.etaMinutes)) : null;
      return {
        wouldAssign: p.crew.map(m => ({ workerId: m.workerId, name: m.workerName, category: m.categoryCode, etaMin: m.etaMinutes, transport: m.vehicleLabel })),
        etaMin: eta, withinSla: eta == null ? null : eta <= task.slaLimitMinutes, slaMinutes: task.slaLimitMinutes,
        ...(p.waitingReason ? { waitingReason: p.waitingReason } : {}),
        ...(p.partPlan ? { part: { name: p.partPlan.partName, mode: p.partPlan.mode, storeId: p.partPlan.storeId, etaMin: p.partPlan.partEtaMin, readyEtaMin: p.partPlan.readyEtaMin, explanation: p.partPlan.explanation } } : {}),
        fault: { ...(task.faultId ? { id: task.faultId } : {}), name: task.defectLabel, ...(task.ata ? { ata: task.ata } : {}), category: task.categoryCode }
      };
    }),

    R('GET', '/api/v1/calls/{id}', 'read', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const t = findCall(s, ctx.params.id);
      if (!t) throw new HttpError(404, 'unknown_task');
      return callView(t, s.simClockSec, risksFor(room).get(t.id));
    }),

    R('GET', '/api/v1/calls/{id}/decision', 'read', (ctx, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const t = findCall(s, ctx.params.id);
      if (!t) throw new HttpError(404, 'unknown_task');
      const stat = s.dispatchStats.find(x => x.taskId === t.id);
      return {
        callId: t.id, priority: t.priority,
        assigned: t.crew.map(m => ({ workerId: m.workerId, name: m.workerName, etaMin: m.etaMinutes, transport: m.vehicleLabel })),
        ...(t.overrideReason ? { manualOverride: t.overrideReason } : {}),
        ...(t.waitingReason ? { waitingReason: t.waitingReason } : {}),
        removed: t.removedWorkers ?? [],
        ...(stat ? { audit: {
          candidates: stat.candidateCount ?? null, fastestAvailableEtaMin: stat.fastestAvailableEta ?? null, auditOk: stat.auditOk ?? null,
          systemEtaMin: stat.systemEtaMinutes, intuitiveEtaMin: stat.intuitiveEtaMinutes, savedMin: stat.savedMinutes, withinSla: stat.within15
        } } : {}),
        ...(t.partPlan ? { partDecision: t.partPlan.explanation } : {}),
        // Кто свободен и с допуском прямо сейчас, по времени прибытия
        availableNow: t.status === 'QUEUED' || t.status === 'DISPATCHED' ? (room.host.engine.previewDispatch({ ...t, id: 'PREVIEW', crew: [], status: 'QUEUED' }).candidates ?? []).map(c => ({ workerId: c.workerId, name: c.workerName, category: c.categoryCode, etaMin: c.etaMinutes, transport: c.vehicleLabel })) : []
      };
    }),

    R('POST', '/api/v1/calls/{id}/cancel', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      exec(room, w, { type: 'CANCEL_CALL', taskId: ctx.params.id, reason: cleanText(body?.reason, 120) || 'отмена внешней системой' });
      return { ok: true };
    })),

    R('POST', '/api/v1/calls/{id}/priority', 'calls:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      if (body?.priority === 'AOG' && w.role !== 'SHIFT_LEAD') throw new HttpError(403, 'aog_by_engineer');
      exec(room, w, { type: 'SET_PRIORITY', taskId: ctx.params.id, priority: body?.priority });
      return { ok: true };
    })),

    R('POST', '/api/v1/calls/{id}/assign', 'override', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const reason = cleanText(body?.reason, 200);
      if (typeof body?.workerId !== 'string' || reason.length < 3) throw new HttpError(400, 'bad_assignment');
      exec(room, { ...w, role: 'SHIFT_LEAD' }, { type: 'MANUAL_ASSIGN', taskId: ctx.params.id, workerId: body.workerId, reason });
      return { ok: true };
    })),

    R('GET', '/api/v1/workers', 'read', (_, w) => ({ workers: roomOf(w).host.engine.getState().workers.map(workerView) })),

    R('PATCH', '/api/v1/workers/{id}', 'workers:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      const updates = {};
      if (body?.category !== undefined) updates.categoryCode = body.category;
      if (body?.baseId !== undefined) updates.baseId = body.baseId;
      if (body?.vehicle !== undefined) updates.vehicle = body.vehicle;
      if (body?.offShift !== undefined) updates.offShift = body.offShift;
      if (body?.phone !== undefined) updates.phone = body.phone;
      if (Object.keys(updates).length === 0) throw new HttpError(400, 'bad_worker_update');
      exec(room, w, { type: 'UPDATE_WORKER', workerId: ctx.params.id, updates });
      return workerView(room.host.engine.getState().workers.find(x => x.id === ctx.params.id));
    }),

    R('POST', '/api/v1/workers/positions', 'workers:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx, LARGE_BODY);
      if (!Array.isArray(body?.positions) || body.positions.length === 0 || body.positions.length > 500) throw new HttpError(400, 'bad_positions');
      const rejected = [];
      let accepted = 0;
      for (const p of body.positions) {
        const err = room.host.positionFix(p);
        if (err) rejected.push({ workerId: p?.workerId ?? null, error: err }); else accepted++;
      }
      return { accepted, rejected };
    }),

    R('GET', '/api/v1/stands', 'read', (_, w) => {
      const room = roomOf(w);
      const open = new Map(room.host.engine.getState().tasks.filter(t => t.status !== 'COMPLETED').map(t => [t.standId, t.id]));
      return { stands: room.host.engine.getStands().map(s => ({ id: s.id, label: s.label, aircraftType: s.aircraftType ?? null, x: s.x, y: s.y, openCallId: open.get(s.id) ?? null })) };
    }),

    R('GET', '/api/v1/faults', 'read', (ctx, w) => {
      const limit = intParam(ctx.url, 'limit', { min: 1, max: 500, fallback: 50 });
      return { faults: roomOf(w).host.engine.searchFaults(cleanText(ctx.url.searchParams.get('q'), 200), limit) };
    }),

    R('POST', '/api/v1/faults', 'calls:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      exec(room, w, { type: 'ADD_FAULT_TYPE', name: cleanText(body?.name, 200), ata: body?.ata, category: body?.category });
      return { status: 201, body: { ok: true } };
    }),

    R('GET', '/api/v1/requests', 'read', (_, w) => ({ requests: roomOf(w).host.engine.getState().requests })),

    R('POST', '/api/v1/requests', 'requests:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const result = room.host.submitRequest(await json(ctx));
      if (result.error) throw new HttpError(400, result.error);
      return { status: 201, body: result };
    })),

    R('GET', '/api/v1/requests/{id}', 'read', (ctx, w) => {
      const status = roomOf(w).host.requestStatus(ctx.params.id);
      if (!status) throw new HttpError(404, 'unknown_request');
      return status;
    }),

    R('POST', '/api/v1/requests/{id}/reject', 'requests:write', idempotent(async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx);
      exec(room, w, { type: 'REJECT_REQUEST', requestId: ctx.params.id, reason: cleanText(body?.reason, 200) });
      return { ok: true };
    })),

    R('GET', '/api/v1/parts', 'read', (ctx, w) => roomOf(w).host.engine.partsOverview(cleanText(ctx.url.searchParams.get('q'), 200))),

    R('PUT', '/api/v1/parts/stock', 'parts:write', async (ctx, w) => {
      const room = roomOf(w);
      const body = await json(ctx, LARGE_BODY);
      exec(room, w, { type: 'SET_PARTS_STOCK', items: body?.items });
      return { ok: true };
    }),

    R('GET', '/api/v1/alerts', 'read', (_, w) => {
      const room = roomOf(w);
      const s = room.host.engine.getState();
      const sla = room.host.engine.slaRisks().map(r => ({
        kind: r.slaLeftMin < 0 ? 'SLA_BREACHED' : r.lateMin > 0 ? 'SLA_RISK' : 'SLA_NO_CREW', severity: r.slaLeftMin < 0 || r.lateMin > 0 ? 'red' : 'amber',
        callId: r.taskId, standLabel: r.standLabel, priority: r.priority, slaLeftMin: round1(r.slaLeftMin), etaLeftMin: round1(r.etaLeftMin), lateMin: round1(r.lateMin)
      }));
      const parts = s.tasks.filter(t => t.partPlan && !t.partPlan.delivered && (t.partPlan.mode === 'ORDER' || t.partPlan.mode === 'QUEUED')).map(t => ({
        kind: t.partPlan.mode === 'ORDER' ? 'PART_NOT_IN_STOCK' : 'PART_WAITS_SHUTTLE', severity: t.priority === 'AOG' ? 'red' : 'amber',
        callId: t.id, standLabel: t.standLabel, priority: t.priority, part: t.partPlan.partName, etaMin: t.partPlan.partEtaMin
      }));
      return { alerts: [...sla, ...parts] };
    }),

    R('GET', '/api/v1/events', 'read', (ctx, w) => {
      const room = roomOf(w);
      const after = intParam(ctx.url, 'after', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      const limit = intParam(ctx.url, 'limit', { min: 1, max: 500, fallback: 100 });
      const events = room.host.feed.since(after, limit);
      return { events, cursor: events.at(-1)?.id ?? after };
    }),

    R('GET', '/api/v1/webhooks', 'webhooks', (_, w) => ({
      webhooks: hooks.filter(h => h.room === w.room).map(({ secret, ...h }) => h), events: WEBHOOK_EVENTS
    })),

    R('POST', '/api/v1/webhooks', 'webhooks', async (ctx, w) => {
      const body = await json(ctx);
      roomOf(w);
      if (hooks.filter(h => h.room === w.room).length >= MAX_HOOKS) throw new HttpError(409, 'too_many_webhooks');
      const url = typeof body?.url === 'string' ? body.url.trim().slice(0, 500) : '';
      const blocked = await sender.checkUrl(url);
      if (blocked) throw new HttpError(400, blocked);
      const events = Array.isArray(body?.events) && body.events.length ? body.events : ['*'];
      if (!events.every(e => e === '*' || WEBHOOK_EVENTS.includes(e))) throw new HttpError(400, 'bad_webhook_events');
      const hook = { id: randomBytes(6).toString('hex'), room: w.room, url, events, secret: randomBytes(24).toString('hex'), createdAt: now(), failures: 0 };
      hooks.push(hook);
      saveHooks();
      // Секрет показывается один раз
      return { status: 201, body: { id: hook.id, url, events, secret: hook.secret } };
    }),

    R('DELETE', '/api/v1/webhooks/{id}', 'webhooks', (ctx, w) => {
      const i = hooks.findIndex(h => h.id === ctx.params.id && h.room === w.room);
      if (i < 0) throw new HttpError(404, 'unknown_webhook');
      hooks.splice(i, 1);
      saveHooks();
      return { ok: true };
    }),

    R('POST', '/api/v1/webhooks/{id}/test', 'webhooks', async (ctx, w) => {
      const hook = hooks.find(h => h.id === ctx.params.id && h.room === w.room);
      if (!hook) throw new HttpError(404, 'unknown_webhook');
      hook.disabled = false;
      await sender.deliver(hook, { id: now() * 1000, type: 'ping', at: new Date(now()).toISOString(), room: w.room, data: {} }, RETRY_RUN_ONCE);
      return { delivered: !hook.lastError, status: hook.lastStatus ?? null, error: hook.lastError ?? null };
    }),

    R('GET', '/api/v1/keys', 'manage', (_, w) => ({
      keys: keys.filter(k => k.room === w.room).map(({ hash: _h, ...k }) => k), scopes: SCOPES
    })),

    R('POST', '/api/v1/keys', 'manage', async (ctx, w) => {
      const body = await json(ctx);
      roomOf(w);
      const name = cleanText(body?.name, 60);
      if (name.length < 2) throw new HttpError(400, 'bad_key_name');
      const scopes = Array.isArray(body?.scopes) && body.scopes.length ? [...new Set(['read', ...body.scopes])] : ['read'];
      if (!scopes.every(s => SCOPES.includes(s))) throw new HttpError(400, 'bad_scope');
      if (keys.filter(k => k.room === w.room).length >= MAX_KEYS) throw new HttpError(409, 'too_many_keys');
      const id = randomBytes(6).toString('hex');
      const secret = randomBytes(24).toString('base64url');
      keys.push({ id, name, room: w.room, scopes, hash: hash(secret).toString('hex'), createdAt: now(), createdBy: w.login });
      saveKeys();
      store.addEvent(now(), w.login, 'api_key_created', { id, name, scopes }, w.room);
      // Сам ключ показывается один раз: в базе только хэш
      return { status: 201, body: { id, name, scopes, key: `lops_${id}.${secret}` } };
    }),

    R('DELETE', '/api/v1/keys/{id}', 'manage', (ctx, w) => {
      const i = keys.findIndex(k => k.id === ctx.params.id && k.room === w.room);
      if (i < 0) throw new HttpError(404, 'unknown_key');
      const [k] = keys.splice(i, 1);
      saveKeys();
      store.addEvent(now(), w.login, 'api_key_revoked', { id: k.id, name: k.name }, w.room);
      return { ok: true };
    })
  ];

  return { routes, authorize, close: () => sender.close() };
}

/** Проверка вебхука — одна попытка: ответ нужен сразу, повторов не ждём */
const RETRY_RUN_ONCE = Number.MAX_SAFE_INTEGER;
