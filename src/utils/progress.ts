/**
 * ============================================================================
 * УТИЛИТЫ РАСЧЕТА ФИЗИЧЕСКОГО ПРОГРЕССА И ВРЕМЕНИ РАБОТ (PROGRESS UTILS)
 * ----------------------------------------------------------------------------
 * Предоставляет функции точной синхронизации UI с физическим положением
 * специалистов на дорожном графе перрона:
 * - calculateTaskTransitProgressPct: расчет процента преодоления пути (0..100%)
 *   в строгой синхронизации с текущими координатами каждого члена бригады.
 * - formatCompletedTaskDuration: расчет и форматирование фактического общего
 *   времени от создания/отправки заявки до завершения ТО на борту ВС.
 * ============================================================================
 */

import { OtoTask, Worker } from '../types';

/**
 * Рассчитывает процент физического выполнения транзита бригады к стоянке (от 0 до 100%).
 * 
 * Учитывает фактическое положение всех назначенных специалистов:
 * если часть бригады уже прибыла к борту (WORKING_ON_SITE), их прогресс = 100%,
 * для находящихся в пути суммируются пройденные сегменты путевых точек (pathWaypoints).
 * 
 * @param task Заявка на ОТО
 * @param workers Список всех сотрудников смены
 * @returns Процент завершения пути бригады (целое число от 0 до 100)
 */
/**
 * Монотонный кэш прогресса транзита: процент ни в коем случае не уменьшается
 * даже при разворотах, дребезге GPS-приёмника или нахождении внутри ангаров.
 */
const taskProgressCache = new Map<string, number>();

const routeMetricsCache = new WeakMap<readonly { x: number; y: number }[], { totalDist: number; cumDist: number[] }>();

function getRouteMetrics(fullPts: readonly { x: number; y: number }[]): { totalDist: number; cumDist: number[] } {
  let cached = routeMetricsCache.get(fullPts);
  if (cached) return cached;
  const scaleX = 40.0;
  const scaleY = 28.0;
  let totalDist = 0;
  const cumDist: number[] = [0];
  for (let i = 0; i < fullPts.length - 1; i++) {
    const d = Math.hypot((fullPts[i + 1].x - fullPts[i].x) * scaleX, (fullPts[i + 1].y - fullPts[i].y) * scaleY);
    totalDist += d;
    cumDist.push(totalDist);
  }
  cached = { totalDist, cumDist };
  routeMetricsCache.set(fullPts, cached);
  return cached;
}

export function resetTaskTransitProgress(taskId?: string): void {
  if (taskId) {
    taskProgressCache.delete(taskId);
  } else {
    taskProgressCache.clear();
  }
}

/**
 * Рассчитывает процент физического выполнения транзита бригады к стоянке (от 0 до 100%).
 * 
 * Точно проецирует фактические координаты специалистов на плановую траекторию маршрута.
 * Поддерживает живой GPS и синтетику, фильтрует выбросы (> 40 м от трассы),
 * гарантирует строгую монотонность: процент никогда не изменяется в меньшую сторону.
 * 
 * @param task Заявка на ОТО
 * @param workers Список всех сотрудников смены
 * @returns Процент завершения пути бригады (целое число от 0 до 100)
 */
export function calculateTaskTransitProgressPct(task: OtoTask, workers: Worker[]): number {
  if (task.status === 'WORKING' || task.status === 'COMPLETED' || task.status === 'AWAITING_CLOSE') {
    taskProgressCache.delete(task.id);
    return 100;
  }
  if (task.status === 'QUEUED' || !task.crew || task.crew.length === 0) {
    taskProgressCache.delete(task.id);
    return 0;
  }

  const prevProgress = Math.max(task.transitProgressPct ?? 0, taskProgressCache.get(task.id) ?? 0);
  let sumProgress = 0;
  let count = 0;

  for (const member of task.crew) {
    const w = workers.find(x => x.id === member.workerId);
    if (!w) continue;
    count++;

    if (w.status === 'WORKING_ON_SITE') {
      sumProgress += 1.0;
      continue;
    }

    // Полный маршрут: из наряда бригады или путевых точек сотрудника
    const fullPts = (member.waypoints && member.waypoints.length >= 2)
      ? member.waypoints
      : (w.pathWaypoints && w.pathWaypoints.length >= 2 ? w.pathWaypoints : null);

    if (!fullPts || fullPts.length < 2) {
      sumProgress += member.hasArrived ? 1.0 : (prevProgress > 0 ? prevProgress / 100 : 0.05);
      continue;
    }

    const scaleX = 40.0;
    const scaleY = 28.0;
    const { totalDist, cumDist } = getRouteMetrics(fullPts);

    if (totalDist <= 0.001) {
      sumProgress += 1.0;
      continue;
    }

    const destPt = fullPts[fullPts.length - 1];
    const distToDest = Math.hypot((destPt.x - w.x) * scaleX, (destPt.y - w.y) * scaleY);
    if (distToDest <= 3.0) {
      sumProgress += 1.0;
      continue;
    }

    // Для расчётного движения (без живого GPS) считаем линейно по текущему сегменту pathWaypoints,
    // чтобы пересечения/петли маршрута и смена плеча на парковке не вызывали скачков проекции.
    if (!w.gps?.live && w.pathWaypoints && w.pathWaypoints.length >= 2) {
      const remMetrics = getRouteMetrics(w.pathWaypoints);
      const idx = Math.max(0, Math.min(w.pathWaypoints.length - 2, w.currentSegmentIndex ?? 0));
      const ax = w.pathWaypoints[idx].x * scaleX;
      const ay = w.pathWaypoints[idx].y * scaleY;
      const bx = w.pathWaypoints[idx + 1].x * scaleX;
      const by = w.pathWaypoints[idx + 1].y * scaleY;
      const dx = bx - ax;
      const dy = by - ay;
      const segLen2 = dx * dx + dy * dy;
      const t = segLen2 < 1e-6
        ? 0
        : Math.max(0, Math.min(1, ((w.x * scaleX - ax) * dx + (w.y * scaleY - ay) * dy) / segLen2));
      const traveledOnPath = remMetrics.cumDist[idx] + t * Math.hypot(dx, dy);
      const remainingDist = Math.max(0, remMetrics.totalDist - traveledOnPath);
      sumProgress += Math.min(1.0, Math.max(0.0, 1 - remainingDist / totalDist));
      continue;
    }

    // Проекция текущей координаты (w.x, w.y) на полилинию полного маршрута (живой GPS)
    let bestDist = Infinity;
    let bestS = 0;

    for (let i = 0; i < fullPts.length - 1; i++) {
      const ax = fullPts[i].x * scaleX;
      const ay = fullPts[i].y * scaleY;
      const bx = fullPts[i + 1].x * scaleX;
      const by = fullPts[i + 1].y * scaleY;

      const dx = bx - ax;
      const dy = by - ay;
      const segLen2 = dx * dx + dy * dy;

      const wx = w.x * scaleX;
      const wy = w.y * scaleY;

      if (segLen2 < 1e-6) {
        const d = Math.hypot(wx - ax, wy - ay);
        if (d < bestDist) {
          bestDist = d;
          bestS = cumDist[i];
        }
        continue;
      }

      let t = ((wx - ax) * dx + (wy - ay) * dy) / segLen2;
      t = Math.max(0, Math.min(1, t));

      const projX = ax + t * dx;
      const projY = ay + t * dy;
      const distToSeg = Math.hypot(wx - projX, wy - projY);

      if (distToSeg < bestDist) {
        bestDist = distToSeg;
        bestS = cumDist[i] + t * Math.hypot(dx, dy);
      }
    }

    // Фильтрация шумов: если точка не дальше 40 м от трассы — берем проекцию;
    // при аномальном скачке (> 40 м) сохраняем текущий прогресс без деградации
    if (bestDist <= 40.0) {
      const ratio = Math.min(1.0, Math.max(0.0, bestS / totalDist));
      sumProgress += ratio;
    } else if (prevProgress > 0) {
      sumProgress += prevProgress / 100;
    } else {
      sumProgress += 0.05;
    }
  }

  if (count === 0) return 0;
  const avg = sumProgress / count;
  const rawPct = Math.floor(avg * 100);

  // Ограничиваем 99% до фактического прибытия в зону (100% ставится при WORKING_ON_SITE / WORKING).
  // При расчётном движении (без живого GPS) прогресс строго монотонный и не откатывается назад.
  const hasLiveGps = task.crew.some(m => workers.find(x => x.id === m.workerId)?.gps?.live);
  const rawClamped = Math.min(99, Math.max(0, rawPct));
  const filteredPct = hasLiveGps ? rawClamped : Math.max(prevProgress, rawClamped);
  taskProgressCache.set(task.id, filteredPct);
  if (task.transitProgressPct !== undefined || filteredPct > 0) {
    task.transitProgressPct = filteredPct;
  }
  return filteredPct;
}

/**
 * Форматирует фактическую длительность выполнения задачи от выезда до завершения работ.
 * 
 * @param task Завершенная заявка на ОТО
 * @returns Человекочитаемая строка вида "8 мин 24 сек" или "45 сек"
 */
export function formatCompletedTaskDuration(task: OtoTask): string {
  const startSec = task.startedAtSimSec ?? task.createdAtSimSec;
  const endSec = task.completedAtSimSec;

  if (startSec != null && endSec != null && endSec > startSec) {
    const totalSec = Math.round(endSec - startSec);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    if (min > 0) {
      return `${min} мин ${sec > 0 ? `${sec} сек` : ''}`;
    }
    return `${sec} сек`;
  }

  // Резервная приближенная оценка, если метки времени отсутствуют
  const eta = task.maxEtaMinutes || 12;
  const workMin = (task.targetWorkSec || 40) / 60;
  const totalMin = Math.round((eta + workMin) * 10) / 10;
  return `${totalMin} мин`;
}
