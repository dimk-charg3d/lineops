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

export class EventFeed {
  /** @param {{ now: () => number, onEvent?: (e: object) => void }} deps */
  constructor({ now, onEvent }) {
    this.now = now;
    this.onEvent = onEvent;
    this.seq = now() * 1000;
    this.events = [];
    this.calls = null;
    this.requests = new Set();
    this.riskAt = -Infinity;
    this.riskState = new Map();
  }

  #emit(type, data, simSec) {
    const e = { id: ++this.seq, type, at: new Date(this.now()).toISOString(), simSec, data };
    this.events.push(e);
    if (this.events.length > KEEP) this.events.splice(0, this.events.length - KEEP);
    this.onEvent?.(e);
  }

  /** Сравнить с прошлым состоянием. Первый вызов только запоминает: прошлое не рассылается как новости */
  observe(state, risksOf) {
    const sim = state.simClockSec;
    const first = this.calls === null;
    const prev = this.calls ?? new Map();
    const next = new Map();

    for (const t of state.tasks) {
      const plan = t.partPlan;
      const seen = { status: t.status, priority: t.priority, crew: t.crew.map(m => m.workerId).join(), arrived: t.arrivedCount >= t.crew.length && t.crew.length > 0, partMode: plan?.mode, delivered: !!plan?.delivered };
      next.set(t.id, seen);
      if (first) continue;
      const p = prev.get(t.id);
      const ref = { callId: t.id, externalRef: t.externalRef, standId: t.standId, standLabel: t.standLabel, priority: t.priority };
      if (!p) this.#emit('call.created', { ...ref, defect: t.defectLabel ?? t.categoryLabel, status: t.status }, sim);
      if (seen.crew && seen.crew !== p?.crew) this.#emit('call.assigned', { ...ref, crew: t.crew.map(m => ({ workerId: m.workerId, name: m.workerName, etaMin: m.etaMinutes })), etaMin: t.maxEtaMinutes }, sim);
      if (seen.arrived && !p?.arrived) this.#emit('call.crew_arrived', ref, sim);
      if (t.status === 'WORKING' && p?.status !== 'WORKING') this.#emit('call.work_started', ref, sim);
      if (t.status === 'COMPLETED' && p?.status !== 'COMPLETED') this.#emit('call.completed', ref, sim);
      if (p && p.priority !== t.priority) this.#emit('call.priority_changed', { ...ref, from: p.priority, to: t.priority }, sim);
      if (plan && plan.mode !== p?.partMode) this.#emit('part.planned', { ...ref, part: plan.partName, mode: plan.mode, storeId: plan.storeId, etaMin: plan.partEtaMin, explanation: plan.explanation }, sim);
      if (plan?.delivered && !p?.delivered && plan.mode !== 'NONE') this.#emit('part.delivered', { ...ref, part: plan.partName }, sim);
    }
    if (!first) for (const [id, p] of prev) if (!next.has(id) && p.status !== 'COMPLETED') this.#emit('call.cancelled', { callId: id }, sim);
    this.calls = next;

    for (const r of state.requests ?? []) {
      if (this.requests.has(r.id)) continue;
      this.requests.add(r.id);
      if (!first) this.#emit('request.created', { requestId: r.id, source: r.source, standId: r.standId, text: r.text }, sim);
    }

    if (risksOf && this.now() - this.riskAt >= RISK_EVERY_MS) {
      this.riskAt = this.now();
      const active = new Map();
      for (const r of risksOf()) {
        const level = r.slaLeftMin < 0 ? 'sla.breached' : r.lateMin > 0 ? 'sla.risk' : null;
        if (!level) continue;
        active.set(r.taskId, level);
        if (!first && this.riskState.get(r.taskId) !== level) {
          this.#emit(level, { callId: r.taskId, standId: r.standId, standLabel: r.standLabel, priority: r.priority, slaLeftMin: round1(r.slaLeftMin), etaLeftMin: r.etaLeftMin == null ? null : round1(r.etaLeftMin), lateMin: round1(r.lateMin) }, sim);
        }
      }
      this.riskState = active;
    }
  }

  /** События после номера after, старые вперёд */
  since(after, limit) {
    const from = this.events.findIndex(e => e.id > after);
    return from < 0 ? [] : this.events.slice(from, from + limit);
  }
}

const round1 = v => Math.round(v * 10) / 10;
