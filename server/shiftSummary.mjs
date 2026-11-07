/**
 * ============================================================================
 * ИТОГИ СМЕНЫ ДЛЯ АРХИВА
 * ----------------------------------------------------------------------------
 * Короткая сводка закрытой смены: сколько вызовов, сколько AOG и отмен, как
 * укладывались в норматив, сколько минут простоя сэкономил алгоритм против
 * «на глаз», кто был за пультом. Считается один раз при закрытии и хранится
 * рядом со сменой, поэтому список архива открывается без чтения журналов.
 * Чистая функция от состояния ядра: без сети и базы, покрыта тестами.
 * ============================================================================
 */

const round1 = v => Math.round(v * 10) / 10;
const avg = list => (list.length ? round1(list.reduce((a, b) => a + b, 0) / list.length) : null);

/**
 * @param {any} state  engine.getState()
 * @param {{ createdAt: number, closedAt: number, reason: string, desks?: string[], engineers?: number }} meta
 */
export function summarizeShift(state, meta) {
  // Один и тот же вызов бывает в активных и в истории: берём запись «свежее» (из активных)
  const byId = new Map();
  for (const t of [...(state.archivedTasks ?? []), ...(state.allHistoricalTasks ?? []), ...(state.tasks ?? [])]) byId.set(t.id, t);
  const all = [...byId.values()];
  const cancelled = all.filter(t => t.cancelledAtSimSec != null);
  const live = all.filter(t => t.cancelledAtSimSec == null);
  const completed = live.filter(t => t.status === 'COMPLETED');

  const arrivals = live.filter(t => t.arrivedAtSimSec != null && t.createdAtSimSec != null)
    .map(t => ({ min: (t.arrivedAtSimSec - t.createdAtSimSec) / 60, limit: t.slaLimitMinutes || 15 }));
  const within = arrivals.filter(a => a.min <= a.limit).length;

  const stats = state.dispatchStats ?? [];
  const defects = new Map();
  for (const t of live) { const k = t.defectLabel || t.categoryLabel; if (k) defects.set(k, (defects.get(k) ?? 0) + 1); }

  // ЧС смены: завершённые и действующая к закрытию
  const ems = [...(state.emergencyLog ?? []), ...(state.emergency ? [state.emergency] : [])];
  const emergencyItem = e => {
    const sheltered = e.roll.filter(r => r.state === 'SHELTERED').length;
    return {
      kind: e.kind, label: e.label, zone: e.zone.kind === 'CIRCLE' ? `радиус ${Math.round(e.zone.radiusM)} м` : e.zone.kind,
      ...(e.reason ? { reason: e.reason } : {}),
      durationMin: round1(((e.clearedSimSec ?? state.simClockSec ?? e.declaredSimSec) - e.declaredSimSec) / 60),
      people: e.roll.length, sheltered,
      allShelteredMin: e.allShelteredSimSec != null ? round1((e.allShelteredSimSec - e.declaredSimSec) / 60) : null,
      heldCalls: e.heldTasks ?? 0,
      cleared: e.clearedSimSec != null
    };
  };
  const paused = live.filter(t => (t.emergencyPauseSec ?? 0) > 0);

  // Решение MCC: какие решения, кто решал (на месте, начальник смены, нет решения), отложенные по MEL
  const reviewed = live.filter(t => t.mcc?.decision);
  const decided = d => reviewed.filter(t => t.mcc.decision === d).length;
  const deferredDefects = state.deferredDefects ?? [];

  const workers = state.workers ?? [];
  const byCat = c => workers.filter(w => w.categoryCode === c).length;

  return {
    version: 1,
    durationMin: Math.max(0, Math.round((meta.closedAt - meta.createdAt) / 60_000)),
    simMin: Math.round((state.simClockSec ?? 0) / 60),
    airfield: { mode: state.airfieldMode ?? 'SVO', stands: new Set(all.map(t => t.standId)).size },
    tasks: {
      total: all.length,
      completed: completed.length,
      cancelled: cancelled.length,
      /** Не закончены к закрытию смены: ждали, ехали или работали */
      open: live.length - completed.length,
      aog: live.filter(t => t.priority === 'AOG').length,
      urgent: live.filter(t => t.priority === 'URGENT').length,
      routine: live.filter(t => t.priority === 'ROUTINE').length
    },
    sla: {
      arrived: arrivals.length,
      within: within,
      pct: arrivals.length ? Math.round((within / arrivals.length) * 100) : null,
      avgArrivalMin: avg(arrivals.map(a => a.min)),
      maxArrivalMin: arrivals.length ? round1(Math.max(...arrivals.map(a => a.min))) : null
    },
    algorithm: {
      decisions: stats.length,
      avgSystemEtaMin: avg(stats.map(s => s.systemEtaMinutes)),
      avgIntuitiveEtaMin: avg(stats.map(s => s.intuitiveEtaMinutes)),
      savedMin: round1(stats.reduce((a, s) => a + (s.savedMinutes ?? 0), 0))
    },
    emergencies: {
      count: ems.length,
      /** Вызовов, простоявших на паузе ЧС, и сколько минут всего: в норматив не входят */
      pausedCalls: paused.length,
      pausedMin: round1(paused.reduce((a, t) => a + t.emergencyPauseSec, 0) / 60),
      list: ems.map(emergencyItem)
    },
    mcc: {
      reviewed: reviewed.length,
      rectified: decided('RECTIFY'),
      deferred: decided('DEFER'),
      aog: decided('AOG'),
      noFault: decided('NO_FAULT'),
      /** Решил начальник смены как дежурный инженер MCC; не успел — устранили по таймауту */
      byLead: reviewed.filter(t => !['engineer', 'timeout', 'regulation'].includes(t.mcc.decidedBy)).length,
      byTimeout: reviewed.filter(t => t.mcc.decidedBy === 'timeout').length,
      deferredList: deferredDefects.slice(-20).map(d => ({
        id: d.id, stand: d.standLabel, ...(d.tailNumber ? { tail: d.tailNumber } : {}), fault: d.defectLabel, mel: d.mel, melRef: d.melRef, dueAt: new Date(d.dueAtMs).toISOString(), by: d.decidedBy
      }))
    },
    topDefects: [...defects.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, count]) => ({ name, count })),
    crew: { b1: byCat('B1'), b2: byCat('B2'), a: byCat('A'), total: workers.length },
    people: { desks: meta.desks ?? [], engineers: meta.engineers ?? 0 },
    closedReason: meta.reason
  };
}

/**
 * Можно ли продолжить закрытую смену по умолчанию: её не завершили кнопкой (прервали:
 * закрыли вкладку, выключили сервер, вытеснили), прошло немного времени и в ней что-то было.
 */
export function isResumable(room, nowMs, maxAgeMs = 24 * 60 * 60_000) {
  if (!room || room.closedAt == null) return false;
  if (room.closeReason === 'closed_by_desk') return false;
  if (nowMs - room.closedAt > maxAgeMs) return false;
  return (room.summary?.tasks?.total ?? 0) > 0;
}
