/**
 * ============================================================================
 * МОДЕЛЬ ДИАГРАММЫ ГАНТА (без React)
 * ----------------------------------------------------------------------------
 * По вызовам строит фазы с фактическими метками времени: ожидание в очереди,
 * путь бригады, ожидание на борту (подтверждение, деталь) и работы. Для идущего
 * вызова остаток показывается планом (planned) по ETA и нормативу работ.
 * Все времена — секунды часов симуляции. Вид строк: вызовы, стоянки или сотрудники.
 * ============================================================================
 */
import type { OtoTask } from '../types';

/** INSPECT — осмотр у борта, MCC — ждём решения MCC (предложено отложить по MEL) */
export type GanttPhase = 'QUEUE' | 'TRANSIT' | 'WAIT' | 'INSPECT' | 'MCC' | 'WORK';
export type GanttView = 'CALLS' | 'STANDS' | 'CREW';

export const PHASE_LABEL: Record<GanttPhase, string> = {
  QUEUE: 'Ожидание в очереди',
  TRANSIT: 'Бригада в пути',
  WAIT: 'Ожидание на борту',
  INSPECT: 'Осмотр у борта',
  MCC: 'Решение MCC',
  WORK: 'Работы на борту'
};

export interface GanttSegment {
  phase: GanttPhase;
  start: number;
  end: number;
  /** Прогноз, а не факт: рисуется штриховкой */
  planned: boolean;
}

export interface GanttBar {
  task: OtoTask;
  segments: GanttSegment[];
  createdSec: number;
  /** Срок прибытия по нормативу */
  deadlineSec: number;
  /** Когда вся бригада у борта (факт или прогноз); null — ещё не назначена */
  arrivalSec: number | null;
  arrivalPlanned: boolean;
  /** Норматив нарушен или будет нарушен */
  breached: boolean;
  startSec: number;
  endSec: number;
  /** Вызов отменён диспетчерской: на этот момент фазы обрываются, прогноза нет */
  cancelled?: { atSec: number; reason: string | null };
}

/** Работы короче этого не считаем ожиданием на борту */
const MIN_WAIT_SEC = 10;

export function buildBar(task: OtoTask, nowSecIn: number): GanttBar {
  // Отменённый вызов «живёт» до момента отмены: всё до него — факт, после ничего нет
  const cancelAt = task.cancelledAtSimSec;
  const nowSec = cancelAt != null ? cancelAt : nowSecIn;
  // Срок — от отсчёта норматива (после ЧС он сдвинут на паузу), полоса — от настоящего вызова
  const slaFrom = task.createdAtSimSec ?? task.startedAtSimSec ?? 0;
  const created = task.reportedAtSimSec ?? slaFrom;
  const deadline = slaFrom + (task.slaLimitMinutes || 15) * 60;
  const segs: GanttSegment[] = [];
  const push = (phase: GanttPhase, start: number, end: number, planned = false) => {
    if (end - start > 0.5) segs.push({ phase, start, end, planned });
  };

  const started = task.startedAtSimSec;
  const arrived = task.arrivedAtSimSec;
  const workStarted = task.workStartedAtSimSec;
  const done = task.completedAtSimSec;
  const workSec = Math.max(1, task.targetWorkSec || 40);

  // очередь
  if (started != null) push('QUEUE', created, started);
  else if (task.status === 'QUEUED') push('QUEUE', created, Math.max(nowSec, created));

  let arrivalSec: number | null = null;
  let arrivalPlanned = false;

  if (started != null) {
    // путь
    if (arrived != null) {
      push('TRANSIT', started, arrived);
      arrivalSec = arrived;
    } else {
      const plannedArrival = started + Math.max(1, task.maxEtaMinutes || 1) * 60;
      if (task.status === 'COMPLETED' && done != null) {
        push('TRANSIT', started, Math.min(plannedArrival, done));
        arrivalSec = Math.min(plannedArrival, done);
      } else {
        const factEnd = Math.min(nowSec, plannedArrival);
        push('TRANSIT', started, factEnd);
        push('TRANSIT', factEnd, plannedArrival, true);
        arrivalSec = plannedArrival;
        arrivalPlanned = plannedArrival > nowSec;
      }
    }

    // ожидание на борту и работы
    const onSite = arrivalSec ?? started;
    if (workStarted != null) {
      if (workStarted - onSite >= MIN_WAIT_SEC) push('WAIT', onSite, workStarted);
      // Решение MCC: сначала осмотр, затем (если предлагали отложить) ожидание решения
      const m = task.mcc;
      const factEnd = done ?? nowSec;
      let workFrom = workStarted;
      if (m) {
        const inspectEnd = Math.min(m.findingAtSimSec ?? factEnd, factEnd);
        push('INSPECT', workStarted, inspectEnd);
        workFrom = inspectEnd;
        if (m.findingAtSimSec != null && m.proposal?.decision === 'DEFER') {
          const decidedAt = Math.min(m.decidedAtSimSec ?? factEnd, factEnd);
          push('MCC', m.findingAtSimSec, decidedAt);
          workFrom = decidedAt;
        }
      }
      if (done != null) {
        // Отложен по MEL или не подтвердился: устранения не было
        if (!task.closure) push('WORK', workFrom, done);
      } else {
        const left = Math.max(0, workSec - (task.elapsedWorkSec || 0));
        if (!m || m.phase === 'DECIDED') push('WORK', workFrom, nowSec);
        push('WORK', nowSec, nowSec + left, true);
      }
    } else if (done != null) {
      push('WORK', onSite, done);
    } else if (arrived != null) {
      // у борта, работы ещё не начались: ждут подтверждения или деталь
      push('WAIT', arrived, Math.max(nowSec, arrived));
      push('WORK', Math.max(nowSec, arrived), Math.max(nowSec, arrived) + workSec, true);
    } else {
      // бригада ещё едет: работы запланированы после прибытия
      push('WORK', Math.max(onSite, nowSec), Math.max(onSite, nowSec) + workSec, true);
    }
  } else if (task.status === 'COMPLETED' && done != null) {
    // старая запись без меток: рисуем завершение точкой
    push('WORK', Math.max(created, done - workSec), done);
  }

  if (cancelAt != null) {
    // Прогноз после отмены не имеет смысла; прибытие, которого не было, не считается
    for (let i = segs.length - 1; i >= 0; i--) if (segs[i].planned) segs.splice(i, 1);
    if (arrivalPlanned) { arrivalSec = null; arrivalPlanned = false; }
  }

  const startSec = segs.length ? Math.min(created, segs[0].start) : created;
  const endSec = cancelAt != null ? Math.max(cancelAt, ...segs.map(s => s.end)) : segs.length ? Math.max(...segs.map(s => s.end)) : created;
  const breached = cancelAt != null ? false : arrivalSec != null ? arrivalSec > deadline : task.status === 'QUEUED' && nowSec > deadline;

  return {
    task, segments: segs, createdSec: created, deadlineSec: deadline, arrivalSec, arrivalPlanned, breached, startSec, endSec,
    ...(cancelAt != null ? { cancelled: { atSec: cancelAt, reason: task.cancelReason ?? null } } : {})
  };
}

export function buildBars(tasks: OtoTask[], nowSec: number): GanttBar[] {
  return tasks.map(t => buildBar(t, nowSec)).sort((a, b) => a.createdSec - b.createdSec || a.task.id.localeCompare(b.task.id));
}

/** Элемент строки: полоса вызова целиком или её часть для сотрудника */
export interface GanttItem {
  bar: GanttBar;
  segments: GanttSegment[];
  start: number;
  end: number;
  lane: number;
}

export interface GanttRow {
  key: string;
  label: string;
  sub?: string;
  items: GanttItem[];
  lanes: number;
  /** Занято, сим-секунд (для сотрудников и стоянок) */
  busySec: number;
}

/** Раскладывает пересекающиеся интервалы по дорожкам: жадно, по началу */
function assignLanes(items: Omit<GanttItem, 'lane'>[]): { items: GanttItem[]; lanes: number } {
  const laneEnds: number[] = [];
  const out = [...items].sort((a, b) => a.start - b.start).map(it => {
    let lane = laneEnds.findIndex(e => e <= it.start);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(0); }
    laneEnds[lane] = it.end;
    return { ...it, lane };
  });
  return { items: out, lanes: Math.max(1, laneEnds.length) };
}

const busyOf = (items: Omit<GanttItem, 'lane'>[]) => {
  const iv = items.flatMap(i => i.segments.filter(s => s.phase !== 'QUEUE' && !s.planned).map(s => [s.start, s.end] as const)).sort((a, b) => a[0] - b[0]);
  let total = 0, cur: readonly [number, number] | null = null;
  for (const s of iv) {
    if (!cur || s[0] > cur[1]) { if (cur) total += cur[1] - cur[0]; cur = s; } else cur = [cur[0], Math.max(cur[1], s[1])];
  }
  return total + (cur ? cur[1] - cur[0] : 0);
};

export function buildRows(bars: GanttBar[], view: GanttView, standLabel: (standId: string) => string): GanttRow[] {
  const whole = (b: GanttBar): Omit<GanttItem, 'lane'> => ({ bar: b, segments: b.segments, start: b.startSec, end: b.endSec });

  if (view === 'CALLS') {
    return bars.map(b => ({
      key: b.task.id,
      label: `Стоянка ${standLabel(b.task.standId)}`,
      sub: b.task.defectLabel || b.task.categoryLabel,
      items: [{ ...whole(b), lane: 0 }],
      lanes: 1,
      busySec: busyOf([whole(b)])
    }));
  }

  if (view === 'STANDS') {
    const byStand = new Map<string, GanttBar[]>();
    for (const b of bars) byStand.set(b.task.standId, [...(byStand.get(b.task.standId) ?? []), b]);
    return [...byStand.entries()].map(([standId, list]) => {
      const raw = list.map(whole);
      const { items, lanes } = assignLanes(raw);
      return { key: standId, label: `Стоянка ${standLabel(standId)}`, sub: `${list.length} выз.`, items, lanes, busySec: busyOf(raw) };
    }).sort((a, b) => a.items[0].start - b.items[0].start);
  }

  // CREW
  const byWorker = new Map<string, { name: string; cat: string; raw: Omit<GanttItem, 'lane'>[] }>();
  for (const b of bars) {
    for (const m of b.task.crew) {
      const segs = b.segments.filter(s => s.phase !== 'QUEUE');
      if (!segs.length) continue;
      const entry = byWorker.get(m.workerId) ?? { name: m.workerName, cat: m.categoryCode, raw: [] };
      entry.raw.push({ bar: b, segments: segs, start: segs[0].start, end: Math.max(...segs.map(s => s.end)) });
      byWorker.set(m.workerId, entry);
    }
  }
  return [...byWorker.entries()].map(([id, e]) => {
    const { items, lanes } = assignLanes(e.raw);
    return { key: id, label: e.name, sub: e.cat, items, lanes, busySec: busyOf(e.raw) };
  }).sort((a, b) => b.busySec - a.busySec);
}

export interface GanttSummary {
  total: number;
  active: number;
  completed: number;
  queued: number;
  /** Отменены диспетчерской: в остальные счётчики не входят */
  cancelled: number;
  breached: number;
  /** Среднее и максимум от создания до прибытия бригады, мин */
  avgArrivalMin: number | null;
  maxArrivalMin: number | null;
  /** Среднее ожидание в очереди, мин */
  avgQueueMin: number | null;
}

export function summarize(bars: GanttBar[]): GanttSummary {
  const arrivals = bars.filter(b => b.arrivalSec != null && !b.arrivalPlanned).map(b => (b.arrivalSec! - b.createdSec) / 60);
  const queues = bars.map(b => b.segments.filter(s => s.phase === 'QUEUE').reduce((n, s) => n + (s.end - s.start), 0) / 60);
  const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const live = bars.filter(b => !b.cancelled);
  return {
    total: bars.length,
    active: live.filter(b => b.task.status === 'DISPATCHED' || b.task.status === 'WORKING').length,
    completed: live.filter(b => b.task.status === 'COMPLETED').length,
    queued: live.filter(b => b.task.status === 'QUEUED').length,
    cancelled: bars.length - live.length,
    breached: bars.filter(b => b.breached).length,
    avgArrivalMin: avg(arrivals),
    maxArrivalMin: arrivals.length ? Math.max(...arrivals) : null,
    avgQueueMin: avg(queues)
  };
}

const fmt = (s: number | null | undefined, clock: (sec: number) => string) => (s == null ? '' : clock(s));

/** Расписание в CSV (разделитель «;», UTF-8 с BOM — открывается в Excel) */
export function toCsv(bars: GanttBar[], standLabel: (id: string) => string, clock: (sec: number) => string): string {
  const head = ['Вызов', 'Стоянка', 'Неисправность', 'Приоритет', 'Статус', 'Создан', 'Выезд', 'Прибытие', 'Начало работ', 'Конец работ', 'Ожидание в очереди, мин', 'До прибытия, мин', 'Норматив, мин', 'Норматив нарушен', 'Бригада', 'Отмена'];
  const rows = bars.map(b => {
    const t = b.task;
    const queue = b.segments.filter(s => s.phase === 'QUEUE').reduce((n, s) => n + (s.end - s.start), 0) / 60;
    return [
      t.id, standLabel(t.standId), t.defectLabel || t.categoryLabel, t.priority, b.cancelled ? 'CANCELLED' : t.status,
      fmt(b.createdSec, clock), fmt(t.startedAtSimSec, clock), fmt(b.arrivalPlanned ? null : b.arrivalSec, clock),
      fmt(t.workStartedAtSimSec, clock), fmt(t.completedAtSimSec, clock),
      queue.toFixed(1), b.arrivalSec != null && !b.arrivalPlanned ? ((b.arrivalSec - b.createdSec) / 60).toFixed(1) : '',
      String(t.slaLimitMinutes), b.breached ? 'да' : 'нет', t.crew.map(m => m.workerName).join(', '),
      b.cancelled ? `${clock(b.cancelled.atSec)}${b.cancelled.reason ? `: ${b.cancelled.reason}` : ''}` : ''
    ];
  });
  const esc = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return '﻿' + [head, ...rows].map(r => r.map(esc).join(';')).join('\r\n');
}
