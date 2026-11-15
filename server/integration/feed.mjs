/**
 * Лента событий смены для внешних систем: что изменилось в вызовах, норме прибытия, ЗИП и заявках.
 * Ядро не знает о ленте: она сравнивает соседние состояния смены, поэтому событие появляется,
 * откуда бы ни пришло изменение (диспетчер, инженер, сценарий, сама логистика).
 *
 * Номер события растёт и между перезапусками сервера (основан на времени). Лента живёт в памяти:
 * после перезапуска клиент сверяется через GET /api/v1/calls.
 */
const KEEP = 2000;
/** Риск по норме считается раз в секунду реального времени: на каждом такте он не нужен */
const RISK_EVERY_MS = 1000;
import { buildCrs } from './crs.mjs';

export class EventFeed {
  /** @param {{ now: () => number, onEvent?: (e: object) => void }} deps */
  constructor({ now, onEvent }) {
    this.now = now;
    this.onEvent = onEvent;
    this.seq = now() * 1000;
    this.startSeq = this.seq;
    this.events = [];
    this.calls = null;
    this.requests = new Map();
    this.responses = new Map();
    this.anomalies = new Map();
    this.riskAt = -Infinity;
    this.riskState = new Map();
    this.emergencySeen = new Map();
    this.deferredSeen = new Set();
  }

  #emit(type, data) {
    const e = { id: ++this.seq, type, at: new Date(this.now()).toISOString(), data };
    this.events.push(e);
    if (this.events.length > KEEP) this.events.splice(0, this.events.length - KEEP);
    this.onEvent?.(e);
  }

  /** Сравнить с прошлым состоянием. Первый вызов только запоминает: прошлое не рассылается как новости */
  observe(state, risksOf, anomaliesOf) {
    const first = this.calls === null;
    this.#observeEmergency(state, first);
    this.#observeDeferred(state, first);
    const prev = this.calls ?? new Map();
    const next = new Map();

    for (const t of state.tasks) {
      const plan = t.partPlan;
      const seen = { externalRef: t.externalRef, standLabel: t.standLabel, status: t.status, priority: t.priority, crew: t.crew.map(m => m.workerId).join(), arrived: t.arrivedCount >= t.crew.length && t.crew.length > 0, partMode: plan?.mode, delivered: !!plan?.delivered, finding: t.mcc?.finding, mccPhase: t.mcc?.phase, decision: t.mcc?.decision };
      next.set(t.id, seen);
      if (first) continue;
      const p = prev.get(t.id);
      const ref = { callId: t.id, externalRef: t.externalRef, stand: shortStand(t.standLabel), standId: t.standId, tail: t.tailNumber, flight: t.flight, priority: t.priority };
      if (!p) this.#emit('call.created', { ...ref, fault: t.defectLabel ?? t.categoryLabel });
      if (seen.crew && seen.crew !== p?.crew) this.#emit('call.assigned', { ...ref, crew: t.crew.map(m => ({ workerId: m.workerId, name: m.workerName, etaMin: m.etaMinutes })), etaMin: t.maxEtaMinutes });
      if (seen.arrived && !p?.arrived) this.#emit('call.crew_arrived', ref);
      if (t.status === 'WORKING' && p?.status !== 'WORKING') this.#emit('call.work_started', ref);
      // Осмотр и решение MCC: что нашли, нужно решение, что решили
      if (t.mcc?.finding && t.mcc.finding !== p?.finding) this.#emit('call.inspected', { ...ref, finding: t.mcc.finding, by: findingBy(t.mcc.findingBy), ...(t.mcc.findingNote ? { note: t.mcc.findingNote } : {}) });
      if (t.mcc?.phase === 'PENDING' && p?.mccPhase !== 'PENDING') this.#emit('call.mcc_pending', { ...ref, proposal: t.mcc.proposal?.decision, reason: t.mcc.proposal?.reason, mel: t.mel ?? null });
      if (t.mcc?.decision && t.mcc.decision !== p?.decision) this.#emit('call.mcc_decided', { ...ref, decision: t.mcc.decision, by: decidedBy(t.mcc.decidedBy), ...(t.mcc.comment ? { comment: t.mcc.comment } : {}), ...(t.mcc.proposal ? { proposal: t.mcc.proposal.decision } : {}) });
      if (t.status === 'COMPLETED' && p?.status !== 'COMPLETED') {
        const crs = buildCrs(t, state);
        this.#emit('call.completed', { ...ref, ...(t.closure ? { closure: t.closure } : {}), ...(crs ? { crs: { code: crs.code, hash: crs.hash, releasedAt: crs.releasedAt, certifier: crs.certifier } } : {}) });
      }
      if (p && p.priority !== t.priority) this.#emit('call.priority_changed', { ...ref, from: p.priority, to: t.priority });
      if (plan && plan.mode !== p?.partMode) this.#emit('part.planned', { ...ref, part: plan.partName, delivery: plan.mode, store: plan.storeLabel, etaMin: plan.partEtaMin, explanation: plan.explanation });
      if (plan?.delivered && !p?.delivered && plan.mode !== 'NONE') this.#emit('part.delivered', { ...ref, part: plan.partName });
    }
    if (!first) for (const [id, p] of prev) if (!next.has(id) && p.status !== 'COMPLETED') this.#emit('call.cancelled', { callId: id, externalRef: p.externalRef, stand: shortStand(p.standLabel) });
    this.calls = next;

    const responses = new Map();
    for (const n of state.notifications ?? []) {
      responses.set(n.id, n.status);
      if (first || this.responses.get(n.id) === n.status) continue;
      const type = n.status === 'ACCEPTED' ? 'call.crew_accepted' : n.status === 'DECLINED' ? 'call.crew_declined' : null;
      if (type) this.#emit(type, { callId: n.taskId, stand: shortStand(n.standLabel), workerId: n.workerId, name: n.workerName });
    }
    this.responses = responses;

    for (const r of state.requests ?? []) {
      const was = this.requests.get(r.id);
      this.requests.set(r.id, r.status);
      if (first || was === r.status) continue;
      const ref = { requestId: r.id, stand: shortStand(r.standLabel), standId: r.standId };
      if (was === undefined) this.#emit('request.created', { ...ref, source: r.source, text: r.text });
      if (r.status === 'ACCEPTED') this.#emit('request.accepted', { ...ref, callId: r.taskId });
      if (r.status === 'REJECTED') this.#emit('request.rejected', { ...ref, reason: r.rejectReason });
    }

    if (risksOf && this.now() - this.riskAt >= RISK_EVERY_MS) {
      this.riskAt = this.now();
      const active = new Map();
      for (const r of risksOf()) {
        const level = r.slaLeftMin < 0 ? 'sla.breached' : r.lateMin > 0 ? 'sla.risk' : null;
        if (!level) continue;
        active.set(r.taskId, level);
        if (!first && this.riskState.get(r.taskId) !== level) {
          this.#emit(level, { callId: r.taskId, stand: shortStand(r.standLabel), standId: r.standId, priority: r.priority, leftMin: round1(r.slaLeftMin), etaLeftMin: r.etaLeftMin == null ? null : round1(r.etaLeftMin), lateMin: round1(r.lateMin) });
        }
      }
      this.riskState = active;

      if (anomaliesOf) {
        const open = new Map();
        for (const a of anomaliesOf()) {
          const was = this.anomalies.get(a.id);
          open.set(a.id, was ?? { at: this.now(), kind: a.kind, callId: a.taskId, workerId: a.workerId });
          if (!first && !was) this.#emit('anomaly.raised', { id: a.id, kind: a.kind, severity: a.tone === 'danger' ? 'red' : 'amber', callId: a.taskId, workerId: a.workerId, title: a.title, message: a.detail, action: a.action });
        }
        for (const [id, a] of this.anomalies) if (!open.has(id)) this.#emit('anomaly.resolved', { id, kind: a.kind, callId: a.callId, workerId: a.workerId });
        this.anomalies = open;
      }
    }
  }

  /**
   * ЧС: объявлена, все в укрытии, отбой. Учёт по номерам, а не по соседним состояниям: ЧС,
   * объявленная и снятая между двумя сверками, всё равно даёт оба события. Первая сверка только запоминает
   */
  #observeEmergency(state, first) {
    const seen = this.emergencySeen;
    const ref = x => ({ id: x.id, kind: x.kind, label: x.label, zone: x.zone.kind === 'CIRCLE' ? { kind: 'CIRCLE', x: x.zone.x, y: x.zone.y, radiusM: x.zone.radiusM } : { kind: x.zone.kind }, ...(x.reason ? { reason: x.reason } : {}) });
    const all = [...(state.emergencyLog ?? []), ...(state.emergency ? [state.emergency] : [])];
    for (const e of all) {
      const k = seen.get(e.id) ?? { declared: false, sheltered: false, cleared: false };
      if (first) { seen.set(e.id, { declared: true, sheltered: e.allShelteredSimSec != null, cleared: e.clearedSimSec != null }); continue; }
      if (!k.declared) { k.declared = true; this.#emit('emergency.declared', { ...ref(e), people: e.roll.length, heldCalls: e.heldTasks ?? 0 }); }
      if (!k.sheltered && e.allShelteredSimSec != null) { k.sheltered = true; this.#emit('emergency.all_sheltered', { ...ref(e), people: e.roll.length, minutes: round1((e.allShelteredSimSec - e.declaredSimSec) / 60) }); }
      if (!k.cleared && e.clearedSimSec != null) {
        k.cleared = true;
        this.#emit('emergency.cleared', { ...ref(e), minutes: round1((e.clearedSimSec - e.declaredSimSec) / 60), sheltered: e.roll.filter(r => r.state === 'SHELTERED').length, people: e.roll.length });
      }
      seen.set(e.id, k);
    }
  }

  /** Отложенные дефекты: по номерам записей, как ЧС — отсрочка между двумя сверками тоже даёт событие */
  #observeDeferred(state, first) {
    for (const d of state.deferredDefects ?? []) {
      if (this.deferredSeen.has(d.id)) continue;
      this.deferredSeen.add(d.id);
      if (first) continue;
      this.#emit('defect.deferred', {
        id: d.id, callId: d.taskId, stand: shortStand(d.standLabel), tail: d.tailNumber, aircraftType: d.aircraftType, fault: d.defectLabel, ata: d.ata,
        mel: d.mel, melRef: d.melRef, dueAt: new Date(d.dueAtMs).toISOString(), procedures: d.procedures, placard: d.placard, by: d.decidedBy, ...(d.comment ? { comment: d.comment } : {})
      });
    }
  }

  /** С какого момента аномалия держится; null — лента её ещё не видела */
  anomalySince(id) {
    return this.anomalies.get(id)?.at ?? null;
  }

  /** События после номера after, старые вперёд */
  since(after, limit) {
    const from = this.events.findIndex(e => e.id > after);
    return from < 0 ? [] : this.events.slice(from, from + limit);
  }

  /** Клиент отстал больше, чем хранит лента, или сервер перезапускался: часть событий потеряна, нужно сверить состояние */
  lost(after) {
    return after > 0 && (this.events.length === 0 ? after < this.startSeq : after < this.events[0].id - 1) && after !== this.seq;
  }
}

const shortStand = label => String(label ?? '').replace(/^Стоянка\s*/i, '');
/** Кто сообщил находку: инженер (id), модель, нет ответа, диспетчерская */
const findingBy = by => (by === 'auto' ? 'model' : by === 'timeout' ? 'timeout' : by === 'desk' ? 'desk' : by ? 'engineer' : null);
/** Кто решил: инженер на месте, нет решения MCC, регламент или логин начальника смены */
const decidedBy = by => (by === 'engineer' || by === 'timeout' || by === 'regulation' ? by : by ? `mcc:${by}` : null);
const round1 = v => Math.round(v * 10) / 10;
