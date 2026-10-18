/**
 * ============================================================================
 * ПЛАНИРОВЩИК ЗАДАЧ И КОНТРОЛЯ SLA («LINEOPS SCHEDULER»)
 * ----------------------------------------------------------------------------
 * Сервисный модуль фонового контроля жизненного цикла смены ОТО:
 *   — Регулярный аудит дедлайна прибытия (SLA 15 минут) для активных заявок;
 *   — Фиксация события sla_breach в аудит-журнале при нарушении норматива;
 *   — Нотификация подключенных диспетчерских пультов о превышении норматива;
 *   — Очистка завершенных/прибывших задач из списка мониторинга.
 * ============================================================================
 */

export class ShiftScheduler {
  /**
   * @param {{
   *   host: import('./host.mjs').ShiftHost,
   *   now?: () => number,
   *   slaThresholdSec?: number
   * }} options
   */
  constructor({ host, now = Date.now, slaThresholdSec = 900 }) {
    this.host = host;
    this.now = now;
    this.slaThresholdSec = slaThresholdSec; // 15 минут по регламенту (900 сек)
    this.timers = [];
    this.isRunning = false;
    this.flaggedBreaches = new Set(); // Задачи, по которым алерт уже отправлен
  }

  /**
   * Запуск периодических проверок соблюдения регламента
   */
  start(intervalMs = 2000) {
    if (this.isRunning) return;
    this.isRunning = true;
    const timer = setInterval(() => this.audit(), intervalMs);
    this.timers.push(timer);
  }

  /**
   * Остановка планировщика
   */
  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.isRunning = false;
  }

  /**
   * Такт проверки очереди и выявления нарушений SLA
   */
  audit() {
    const state = this.host.engine?.getState?.();
    if (!state) return;

    const simSec = state.simClockSec || 0;
    const tasks = state.tasks || [];

    for (const task of tasks) {
      // Норматив 15 минут относится к времени прибытия бригады к борту.
      // Если бригада уже прибыла (WORKING) или работы завершены (COMPLETED), нарушение SLA прибытия не фиксируется.
      if (task.status === 'COMPLETED' || task.status === 'WORKING') {
        this.flaggedBreaches.delete(task.id);
        continue;
      }

      // Проверка превышения норматива 15 минут (900 секунд) до прибытия
      const elapsed = simSec - (task.createdAtSimSec || 0);
      const isBreached = elapsed > this.slaThresholdSec || (task.withinSla === false && (task.maxEtaMinutes ?? 0) > (this.slaThresholdSec / 60));

      if (isBreached && !this.flaggedBreaches.has(task.id)) {
        this.flaggedBreaches.add(task.id);

        const data = {
          taskId: task.id,
          standId: task.standId,
          elapsedSec: Math.round(elapsed),
          limitSec: this.slaThresholdSec,
          maxEtaMinutes: task.maxEtaMinutes,
          reason: elapsed > this.slaThresholdSec ? 'elapsed_exceeded' : 'eta_exceeded'
        };

        // Запись в системный журнал аудита
        this.host.store?.addEvent?.(this.now(), 'scheduler', 'sla_breach', data);

        // Оповещение диспетчерских пультов
        this.host.broadcastAlert?.({ t: 'sla_breach', ...data });
      }
    }
  }

  status() {
    return {
      active: this.isRunning,
      slaThresholdSec: this.slaThresholdSec,
      flaggedBreaches: this.flaggedBreaches.size,
      managedTimers: this.timers.length
    };
  }
}
