/**
 * ============================================================================
 * ПОДСКАЗКИ ДИСПЕТЧЕРУ: АНОМАЛИИ ПРОЦЕССА И РАССОГЛАСОВАНИЕ ДАННЫХ
 * ----------------------------------------------------------------------------
 * Реализует требования ТЗ (п. 6.2.1, +1 балл):
 * «в числе отображаемых/озвучиваемых подсказок присутствуют подсказки
 * для диспетчера, предупреждающие о некорректном течении процесса,
 * и рассогласования данных».
 * ============================================================================
 */

import { OtoTask, Worker, Stand } from '../types';
import { canServe } from '../core/qualification';

export type DispatcherAlertCategory = 'DISCREPANCY' | 'ANOMALY';

export type DispatcherAlertType =
  | 'DISCREPANCY_FLIGHT_STAND'
  | 'DISCREPANCY_TELEMETRY_GPS'
  | 'DISCREPANCY_QUALIFICATION'
  | 'ANOMALY_ROUTE_DEVIATION'
  | 'ANOMALY_TRANSIT_STALL'
  | 'ANOMALY_UNASSIGNED_HIGH_PRIORITY';

export interface DispatcherAlert {
  id: string;
  type: DispatcherAlertType;
  category: DispatcherAlertCategory;
  severity: 'CRITICAL' | 'WARNING';
  badge: string;
  title: string;
  message: string;
  recommendedAction: string;
  spokenPrompt: string;
  standId?: string;
  standLabel?: string;
  taskId?: string;
  workerId?: string;
  workerName?: string;
  detectedAtSimSec: number;
}

/**
 * Выявляет аномалии процесса и рассогласование данных смены:
 * - несовпадение рейса в заявке и борта на стоянке
 * - потеря GPS-сигнала/телеметрии инженера в пути
 * - несоответствие квалификации исполнителя требованиям дефекта
 * - отклонение инженера от утверждённого маршрута более 50 метров
 * - задержка/остановка спецтранспорта на перроне
 * - критический AOG-вызов без назначенной бригады
 */
export function detectDispatcherAlerts(
  tasks: readonly OtoTask[],
  workers: readonly Worker[],
  stands: readonly Stand[],
  simClockSec: number
): DispatcherAlert[] {
  const alerts: DispatcherAlert[] = [];
  const standMap = new Map<string, Stand>(stands.map(s => [s.id, s]));

  // 1. Проверка заявок на рассогласования и аномалии
  for (const task of tasks) {
    if (task.status === 'COMPLETED' || task.status === 'AWAITING_CLOSE') continue;
    const stand = standMap.get(task.standId);

    // Рассогласование рейса: в заявке указан один рейс, а на стоянке в плане другой
    if (stand && task.flight && stand.flightNumber && task.flight.trim().toUpperCase() !== stand.flightNumber.trim().toUpperCase()) {
      alerts.push({
        id: `disc-flight-${task.id}`,
        type: 'DISCREPANCY_FLIGHT_STAND',
        category: 'DISCREPANCY',
        severity: 'CRITICAL',
        badge: 'РАССОГЛАСОВАНИЕ ДАННЫХ',
        title: `Рассогласование рейса: ${task.standLabel}`,
        message: `На стоянке ${task.standLabel} по плану рейс ${stand.flightNumber}, а в заявке ${task.id} указан ${task.flight}.`,
        recommendedAction: 'Сверить номер рейса с планом стоянок и скорректировать заявку',
        spokenPrompt: `Внимание диспетчера: обнаружено рассогласование данных на стоянке ${task.standLabel}. Номер рейса не совпадает с суточным планом.`,
        standId: task.standId,
        standLabel: task.standLabel,
        taskId: task.id,
        detectedAtSimSec: simClockSec
      });
    }

    // Рассогласование квалификации: назначен сотрудник, не имеющий допуска под категорию дефекта
    if (task.requiredCrew && task.requiredCrew.length > 0 && task.crew.length > 0) {
      for (const cm of task.crew) {
        const w = workers.find(work => work.id === cm.workerId);
        if (w) {
          const reqCode = task.requiredCrew[0].categoryCode;
          if (!canServe(w, reqCode)) {
            alerts.push({
              id: `disc-qual-${task.id}-${w.id}`,
              type: 'DISCREPANCY_QUALIFICATION',
              category: 'DISCREPANCY',
              severity: 'CRITICAL',
              badge: 'РАССОГЛАСОВАНИЕ КВАЛИФИКАЦИИ',
              title: `Несоответствие допуска: ${w.name}`,
              message: `Заявка ${task.id} (${task.defectLabel || task.categoryCode}) требует категорию ${reqCode}, а у назначенного ${w.name} категория ${w.categoryCode}.`,
              recommendedAction: 'Выполнить ротацию бригады на сотрудника с требуемым допуском',
              spokenPrompt: `Внимание диспетчера: рассогласование квалификации. Назначенный исполнитель ${w.name} не имеет требуемого допуска.`,
              standId: task.standId,
              standLabel: task.standLabel,
              taskId: task.id,
              workerId: w.id,
              workerName: w.name,
              detectedAtSimSec: simClockSec
            });
          }
        }
      }
    }

    // Аномалия: критический AOG-вызов без назначенной бригады
    if (task.priority === 'AOG' && task.status === 'QUEUED' && task.crew.length === 0) {
      alerts.push({
        id: `anom-aog-empty-${task.id}`,
        type: 'ANOMALY_UNASSIGNED_HIGH_PRIORITY',
        category: 'ANOMALY',
        severity: 'CRITICAL',
        badge: 'НЕКОРРЕКТНОЕ ТЕЧЕНИЕ',
        title: `AOG без бригады: ${task.standLabel}`,
        message: `Вызов наивысшего приоритета AOG на стоянке ${task.standLabel} находится в очереди без назначенных исполнителей.`,
        recommendedAction: 'Применить каскадное переназначение с плановых работ или задействовать резерв',
        spokenPrompt: `Внимание диспетчера: критический вызов А О Гэ без бригады на стоянке ${task.standLabel}. Требуется вмешательство.`,
        standId: task.standId,
        standLabel: task.standLabel,
        taskId: task.id,
        detectedAtSimSec: simClockSec
      });
    }
  }

  // 2. Аномалии движения и рассогласование телеметрии исполнителей
  for (const w of workers) {
    if (w.offShift) continue;

    // Рассогласование телеметрии / потеря GPS в пути
    const inTransit = !!w.currentTaskId && ((w.pathWaypoints && w.pathWaypoints.length > 0) || w.status === 'IN_TRANSIT');
    if (inTransit && (w.gpsState === 'LOST' || w.gpsState === 'OUTDATED')) {
      alerts.push({
        id: `disc-gps-${w.id}`,
        type: 'DISCREPANCY_TELEMETRY_GPS',
        category: 'DISCREPANCY',
        severity: 'WARNING',
        badge: 'РАССОГЛАСОВАНИЕ ТЕЛЕМЕТРИИ',
        title: `Потеря GPS: ${w.name}`,
        message: `Телеметрия инженера ${w.name} в пути перестала поступать (статус GPS: ${w.gpsState === 'LOST' ? 'нет сигнала' : 'данные устарели'}).`,
        recommendedAction: 'Запросить координаты инженера по голосовой радиосвязи и зафиксировать в журнале',
        spokenPrompt: `Внимание диспетчера: потерян сигнал телеметрии инженера ${w.name}. Запросите координаты по рации.`,
        workerId: w.id,
        workerName: w.name,
        taskId: w.currentTaskId,
        detectedAtSimSec: simClockSec
      });
    }

    // Аномалия: отклонение от утверждённого маршрута более 50 метров
    if (w.routeDeviationMeters && w.routeDeviationMeters > 50) {
      alerts.push({
        id: `anom-deviation-${w.id}`,
        type: 'ANOMALY_ROUTE_DEVIATION',
        category: 'ANOMALY',
        severity: 'CRITICAL',
        badge: 'НЕКОРРЕКТНОЕ ТЕЧЕНИЕ',
        title: `Отклонение от маршрута: ${w.name} (${Math.round(w.routeDeviationMeters)} м)`,
        message: `Инженер ${w.name} отклонился от утверждённой схемы движения на ${Math.round(w.routeDeviationMeters)} м. Возможен выход на полосу руления ВС.`,
        recommendedAction: 'Связаться с инженером, предупредить о выходе за пределы зоны и скорректировать маршрут',
        spokenPrompt: `Внимание диспетчера: некорректное течение процесса. Инженер ${w.name} сошёл с маршрута более чем на пятьдесят метров.`,
        workerId: w.id,
        workerName: w.name,
        taskId: w.currentTaskId,
        detectedAtSimSec: simClockSec
      });
    }

    // Аномалия: остановка / застревание транспорта на перроне
    if (w.isStalledOnApron) {
      alerts.push({
        id: `anom-stall-${w.id}`,
        type: 'ANOMALY_TRANSIT_STALL',
        category: 'ANOMALY',
        severity: 'WARNING',
        badge: 'НЕКОРРЕКТНОЕ ТЕЧЕНИЕ',
        title: `Задержка спецтранспорта: ${w.name}`,
        message: `Транспортное средство инженера ${w.name} остановлено на перроне более 2 минут (руление ВС или препятствие на пути).`,
        recommendedAction: 'Уточнить у водителя причину остановки и статус свободности полосы движения',
        spokenPrompt: `Внимание диспетчера: задержка спецтранспорта ${w.name} на перроне. Уточните причину остановки.`,
        workerId: w.id,
        workerName: w.name,
        taskId: w.currentTaskId,
        detectedAtSimSec: simClockSec
      });
    }
  }

  return alerts;
}
