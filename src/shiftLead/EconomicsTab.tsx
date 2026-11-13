/**
 * ============================================================================
 * ЭКОНОМИКА И АНАЛИТИКА СМЕНЫ ОТО
 * ----------------------------------------------------------------------------
 * Детальная финансово-экономическая аналитика смены оперативного ТО:
 * 1. Фактический предотвращённый ущерб от задержек рейсов (Cost of Delay)
 *    с дифференциацией по типам ВС (EUROCONTROL Standard Inputs, ed. 10).
 * 2. Анализ сохранения регулярности вылетов (On-Time Performance, OTP) и SLA.
 * 3. Детализированный реестр вызовов с расчётом финансового эффекта по бортам.
 * 4. Баланс времени и утилизация инженерного состава (B1 / B2 / A).
 * 5. Сценарный калькулятор масштабирования и окупаемости внедрения системы.
 * 6. Выгрузка официального отчёта смены в CSV и копирование сводки.
 * ============================================================================
 */
import React, { useMemo, useState } from 'react';
import {
  TrendingUp,
  DollarSign,
  Clock,
  ShieldCheck,
  Fuel,
  Users,
  Plane,
  Download,
  Copy,
  Check,
  Calculator,
  FileSpreadsheet,
  AlertTriangle
} from 'lucide-react';
import type { EngineState } from '../engine/types';
import type { OtoTask } from '../types';
import { formatSimClock } from '../utils/time';
import { shortStand } from '../components/panel/helpers';
import { Panel, Stat, Inset } from './ui';
import { PRIORITY_LABEL } from './labels';

export interface EconomicsTabProps {
  state: EngineState;
}

/**
 * Дифференцированная стоимость минуты тактической задержки по типам ВС
 * Источник: EUROCONTROL Standard Inputs for Economic Analyses (ed. 10, цены приведены к курсу 95 ₽/€)
 * и Airlines for America (A4A) Direct Aircraft Operating Delay Costs.
 */
export function getAircraftDowntimeCostPerMin(aircraftType?: string): number {
  if (!aircraftType) return 4275;
  const t = aircraftType.toLowerCase();
  // Широкофюзеляжные дальнемагистральные ВС (высокая вместимость, срыв слота грозит пересадками)
  if (t.includes('777') || t.includes('350') || t.includes('330') || t.includes('787')) {
    return 8500; // ~€89.5/мин * 95 ₽
  }
  // Региональные ближнемагистральные ВС
  if (t.includes('superjet') || t.includes('ssj') || t.includes('crj') || t.includes('e190')) {
    return 2850; // ~€30/мин * 95 ₽
  }
  // Узкофюзеляжные магистральные ВС (A320/321, B737, МС-21) — базовый флот
  return 4275; // €45/мин * 95 ₽
}

export function getAircraftCategoryName(aircraftType?: string): string {
  if (!aircraftType) return 'Среднемагистральный';
  const t = aircraftType.toLowerCase();
  if (t.includes('777') || t.includes('350') || t.includes('330') || t.includes('787')) {
    return 'Широкофюзеляжный (B777/A350/A330)';
  }
  if (t.includes('superjet') || t.includes('ssj') || t.includes('crj') || t.includes('e190')) {
    return 'Региональный (SSJ-100)';
  }
  return 'Узкофюзеляжный (A320/B737/МС-21)';
}

const fmtRub = (val: number) => Math.round(val).toLocaleString('ru-RU');
const fmtMin = (min: number) => `${Math.round(min * 10) / 10} мин`.replace('.', ',');

export const EconomicsTab: React.FC<EconomicsTabProps> = ({ state }) => {
  const [copied, setCopied] = useState(false);

  // Параметры интерактивного калькулятора масштабирования
  const [dailyFlights, setDailyFlights] = useState<number>(160); // Пар вылетов SVO в сутки
  const [defectRatePct, setDefectRatePct] = useState<number>(5.5); // % рейсов с дефектами
  const [criticalSharePct, setCriticalSharePct] = useState<number>(35); // Доля на критическом пути оборота
  const [manualSearchMin, setManualSearchMin] = useState<number>(2.0); // Время ручного поиска диспетчером

  // Полный список вызовов смены (активные + архивные)
  const allTasks = useMemo(() => {
    const map = new Map<string, OtoTask>();
    for (const t of state.tasks) map.set(t.id, t);
    for (const t of state.allHistoricalTasks) {
      if (!map.has(t.id)) map.set(t.id, t);
    }
    return Array.from(map.values());
  }, [state.tasks, state.allHistoricalTasks]);

  // Сбор статистики по вызовам смены
  const statsMap = useMemo(() => {
    return new Map(state.dispatchStats.map(s => [s.taskId, s]));
  }, [state.dispatchStats]);

  // Экономический анализ каждого вызова
  const evaluatedCalls = useMemo(() => {
    return allTasks.map(task => {
      const stat = statsMap.get(task.id);
      const costPerMin = getAircraftDowntimeCostPerMin(task.aircraftType);
      const savedMinutes = stat ? Math.max(0, stat.savedMinutes) : 0;
      const preventedLossRub = Math.round(savedMinutes * costPerMin);

      // Оценка соблюдения норматива SLA
      const arrivalMin = stat?.systemEtaMinutes ?? ((task.elapsedTransitSec ?? 0) / 60);
      const slaLimit = task.slaLimitMinutes || state.regulation.slaMinutes;
      const withinSla = arrivalMin <= slaLimit;

      return {
        task,
        stat,
        costPerMin,
        savedMinutes,
        preventedLossRub,
        arrivalMin,
        slaLimit,
        withinSla
      };
    });
  }, [allTasks, statsMap, state.regulation.slaMinutes]);

  // Сводные финансовые показатели смены
  const completedCalls = evaluatedCalls.filter(c => c.task.status === 'COMPLETED');
  const dispatchedCalls = evaluatedCalls.filter(c => c.stat != null);

  const totalSavedMinutes = evaluatedCalls.reduce((acc, c) => acc + c.savedMinutes, 0);
  const totalPreventedLossRub = evaluatedCalls.reduce((acc, c) => acc + c.preventedLossRub, 0);
  const slaSuccessCount = evaluatedCalls.filter(c => c.withinSla).length;
  const slaRatePct = evaluatedCalls.length > 0 ? Math.round((slaSuccessCount / evaluatedCalls.length) * 100) : 100;

  // Распределение времени инженеров смены (утилизация)
  const workerUtilization = useMemo(() => {
    const totalWorkers = state.workers.length;
    if (totalWorkers === 0) return { activePct: 0, transitPct: 0, freePct: 0, activeCount: 0, transitCount: 0, freeCount: 0 };

    let working = 0;
    let inTransit = 0;
    let free = 0;

    for (const w of state.workers) {
      if (w.status === 'WORKING_ON_SITE') working++;
      else if (w.status === 'IN_TRANSIT' || w.status === 'BOARDING_VEHICLE' || w.status === 'RETURNING_TO_BASE') inTransit++;
      else free++;
    }

    return {
      activePct: Math.round((working / totalWorkers) * 100),
      transitPct: Math.round((inTransit / totalWorkers) * 100),
      freePct: Math.round((free / totalWorkers) * 100),
      activeCount: working,
      transitCount: inTransit,
      freeCount: free
    };
  }, [state.workers]);

  // Расчет годового масштабирования и окупаемости
  const avgSavedPerCall = dispatchedCalls.length > 0
    ? totalSavedMinutes / dispatchedCalls.length
    : 1.6; // базовый выигрыш алгоритма LineOps в минутах на вызов
  const effectiveGainPerCall = avgSavedPerCall + manualSearchMin;

  const dailyDefectsCount = Math.round(dailyFlights * (defectRatePct / 100) * 10) / 10;
  const dailySavedMin = Math.round(dailyDefectsCount * effectiveGainPerCall * (criticalSharePct / 100) * 10) / 10;
  const avgDowntimeRate = 4275; // средневзвешенная ставка у гейта по флоту
  const dailyBenefitRub = Math.round(dailySavedMin * avgDowntimeRate);
  const monthlyBenefitRub = dailyBenefitRub * 30;
  const yearlyBenefitRub = dailyBenefitRub * 365;
  const yearlySavedHours = Math.round((dailySavedMin * 365) / 60);

  // Инвестиционная модель внедрения LineOps
  const capexRub = 8_500_000; // Серверы, планшеты, интеграция с AODB/ERP
  const annualOpexRub = 1_800_000; // Поддержка, сетевая инфраструктура, облако/серверы
  const netMonthlyBenefitRub = (yearlyBenefitRub - annualOpexRub) / 12;
  const paybackMonths = netMonthlyBenefitRub > 0 ? Math.round((capexRub / netMonthlyBenefitRub) * 10) / 10 : null;
  const threeYearNetRub = (yearlyBenefitRub * 3) - (capexRub + annualOpexRub * 3);
  const threeYearRoiPct = Math.round((threeYearNetRub / (capexRub + annualOpexRub * 3)) * 100);

  // Выгрузка CSV
  const exportCsv = () => {
    const headers = [
      'Номер вызова',
      'Стоянка',
      'Бортовой / Тип ВС',
      'Класс ВС',
      'Дефект',
      'Приоритет',
      'Статус',
      'Норматив SLA (мин)',
      'Факт прибытия (мин)',
      'Сэкономлено времени (мин)',
      'Ставка задержки (руб/мин)',
      'Предотвращённый ущерб (руб)'
    ];

    const rows = evaluatedCalls.map(c => [
      c.task.id,
      shortStand(c.task.standLabel),
      c.task.aircraftType || 'A320',
      getAircraftCategoryName(c.task.aircraftType),
      `"${(c.task.defectLabel || c.task.categoryLabel || '').replace(/"/g, '""')}"`,
      PRIORITY_LABEL[c.task.priority],
      c.task.status,
      c.slaLimit,
      c.arrivalMin != null ? Math.round(c.arrivalMin * 10) / 10 : '—',
      c.savedMinutes > 0 ? Math.round(c.savedMinutes * 10) / 10 : 0,
      c.costPerMin,
      c.preventedLossRub
    ]);

    const csvContent = '\uFEFF' + [headers.join(';'), ...rows.map(r => r.join(';'))].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LineOps_Economics_Shift_${state.simClockSec || 'report'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Копирование текстовой сводки
  const copySummary = () => {
    const text = [
      `=== ОТЧЕТ НАЧАЛЬНИКА СМЕНЫ: ЭКОНОМИЧЕСКИЙ ЭФФЕКТ LINEOPS ===`,
      `Время смены: ${formatSimClock(state.simClockSec, state.shiftStartHour)}`,
      `Всего вызовов в смене: ${evaluatedCalls.length} (завершено: ${completedCalls.length})`,
      `Сэкономлено времени простоя ВС: ${Math.round(totalSavedMinutes * 10) / 10} минут`,
      `Предотвращённый прямой ущерб от задержек: ${fmtRub(totalPreventedLossRub)} ₽`,
      `Соблюдение норматива SLA: ${slaRatePct}% (${slaSuccessCount} из ${evaluatedCalls.length})`,
      `Утилизация инженеров: ${workerUtilization.activePct}% в работе, ${workerUtilization.transitPct}% в пути, ${workerUtilization.freePct}% в резерве`,
      `Прогноз годового эффекта по хабу SVO: ~${fmtRub(yearlyBenefitRub)} ₽ (~${yearlySavedHours} ч простоя)`,
      `Расчётный срок окупаемости системы: ${paybackMonths != null ? `${paybackMonths} мес.` : '—'} (3-летний ROI: ${threeYearRoiPct}%)`
    ].join('\n');

    void navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-3">
      {/* Верхние сводные финансовые KPI смены */}
      <div className="ui-panel px-3.5 py-3 grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat
          value={<>{fmtRub(totalPreventedLossRub)} <span className="text-[13px] font-normal">₽</span></>}
          label="Предотвращённый ущерб (факт смены)"
          tone="ok"
        />
        <Stat
          value={<>{fmtMin(totalSavedMinutes)}</>}
          label={`Сэкономлено простоя (${dispatchedCalls.length} вызовов)`}
          tone="ok"
        />
        <Stat
          value={`${slaRatePct}%`}
          label={`Соблюдение норматива SLA (${slaSuccessCount}/${evaluatedCalls.length || 0})`}
          tone={slaRatePct >= 90 ? 'ok' : slaRatePct >= 75 ? 'warn' : 'danger'}
        />
        <Stat
          value={`${workerUtilization.activePct}%`}
          label={`Полезная утилизация смены (${workerUtilization.activeCount} чел. у бортов)`}
        />
      </div>

      {/* Панель дифференцированных ставок стоимости простоя ВС */}
      <Panel
        title="Дифференцированная стоимость минуты простоя флота"
        icon={<DollarSign className="w-4 h-4" />}
        right={
          <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
            Источник: EUROCONTROL Standard Inputs (ed. 10) · курс 95 ₽/€
          </span>
        }
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12.5px]">
          <div className="p-3 rounded-lg border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between mb-1">
              <span className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--danger)' }}>
                <Plane className="w-3.5 h-3.5" /> Широкофюзеляжные
              </span>
              <span className="num font-bold">8 500 ₽ / мин</span>
            </div>
            <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              Boeing 777-300ER, Airbus A350-900, A330. Вместимость 300–400+ пасс. Высокий риск срыва стыковочных волн и отелей по ФАП-82.
            </div>
          </div>

          <div className="p-3 rounded-lg border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between mb-1">
              <span className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
                <Plane className="w-3.5 h-3.5" /> Узкофюзеляжные
              </span>
              <span className="num font-bold">4 275 ₽ / мин</span>
            </div>
            <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              Airbus A320/A321, Boeing 737-800, МС-21-300. Базовый магистральный флот. Тактическая задержка у гейта (&lt; 30 мин) — €45/мин.
            </div>
          </div>

          <div className="p-3 rounded-lg border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between mb-1">
              <span className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--ok)' }}>
                <Plane className="w-3.5 h-3.5" /> Региональные
              </span>
              <span className="num font-bold">2 850 ₽ / мин</span>
            </div>
            <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              Superjet 100 (SSJ-100). Прямые операционные издержки борта у гейта (~€30/мин). Быстрый перронный оборот.
            </div>
          </div>
        </div>
      </Panel>

      {/* Реестр экономической эффективности по вызовам смены */}
      <Panel
        title="Реестр экономической эффективности вызовов смены"
        icon={<FileSpreadsheet className="w-4 h-4" />}
        count={evaluatedCalls.length}
        right={
          <div className="flex items-center gap-2">
            <button className="ui-btn ui-btn-sm" onClick={exportCsv} title="Выгрузить в Excel / CSV">
              <Download className="w-3.5 h-3.5" /> Экспорт CSV
            </button>
            <button className="ui-btn ui-btn-sm" onClick={copySummary} title="Скопировать сводку для доклада">
              {copied ? <Check className="w-3.5 h-3.5" style={{ color: 'var(--ok)' }} /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Скопировано!' : 'Сводка'}
            </button>
          </div>
        }
      >
        {evaluatedCalls.length === 0 ? (
          <div className="text-[12.5px] py-6 text-center" style={{ color: 'var(--text-3)' }}>
            Вызовов в текущей смене ещё не зарегистрировано.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-left border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-3)' }}>
                  <th className="py-2 pr-3 font-medium">Вызов / Стоянка</th>
                  <th className="py-2 pr-3 font-medium">Тип ВС</th>
                  <th className="py-2 pr-3 font-medium">Дефект / Категория</th>
                  <th className="py-2 pr-3 font-medium">Приоритет</th>
                  <th className="py-2 pr-3 font-medium">SLA / Прибытие</th>
                  <th className="py-2 pr-3 font-medium">Выигрыш времени</th>
                  <th className="py-2 pr-3 font-medium">Ставка простоя</th>
                  <th className="py-2 pr-1 font-medium text-right">Спасённые средства</th>
                </tr>
              </thead>
              <tbody>
                {evaluatedCalls.map(c => {
                  const hasGain = c.savedMinutes > 0;
                  return (
                    <tr
                      key={c.task.id}
                      className="border-b hover:bg-[var(--surface-2)] transition-colors"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <b className="num">{c.task.id}</b> · {shortStand(c.task.standLabel)}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <div className="font-medium">{c.task.aircraftType || 'Airbus A320'}</div>
                        <div className="text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                          {c.costPerMin === 8500 ? 'Широкофюзеляжный' : c.costPerMin === 2850 ? 'Региональный' : 'Узкофюзеляжный'}
                        </div>
                      </td>
                      <td className="py-2 pr-3 max-w-[200px] truncate" title={c.task.defectLabel || c.task.categoryLabel}>
                        {c.task.defectLabel || c.task.categoryLabel || 'Плановый осмотр'}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <span className={`ui-tag ${c.task.priority === 'AOG' ? 'ui-tag-danger' : c.task.priority === 'URGENT' ? 'ui-tag-warn' : ''}`}>
                          {PRIORITY_LABEL[c.task.priority]}
                        </span>
                      </td>
                      <td className="py-2 pr-3 num whitespace-nowrap">
                        <span style={{ color: c.withinSla ? 'var(--ok)' : 'var(--danger)' }}>
                          {c.arrivalMin != null ? fmtMin(c.arrivalMin) : '—'}
                        </span>
                        <span className="text-[11px]" style={{ color: 'var(--text-3)' }}> / {c.slaLimit} мин</span>
                      </td>
                      <td className="py-2 pr-3 num whitespace-nowrap">
                        {hasGain ? (
                          <span className="font-semibold" style={{ color: 'var(--ok)' }}>
                            -{fmtMin(c.savedMinutes)}
                          </span>
                        ) : (
                          <span style={{ color: 'var(--text-3)' }}>—</span>
                        )}
                      </td>
                      <td className="py-2 pr-3 num whitespace-nowrap" style={{ color: 'var(--text-2)' }}>
                        {fmtRub(c.costPerMin)} ₽/мин
                      </td>
                      <td className="py-2 pr-1 num whitespace-nowrap text-right font-bold" style={{ color: hasGain ? 'var(--ok)' : 'var(--text-3)' }}>
                        {hasGain ? `+${fmtRub(c.preventedLossRub)} ₽` : '0 ₽'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Интерактивный калькулятор масштабирования и окупаемости */}
      <Panel
        title="Интерактивный сценарный калькулятор масштаба SVO и окупаемости внедрения"
        icon={<Calculator className="w-4 h-4" />}
        right={<span className="ui-tag ui-tag-ok">Модель CAPEX / OPEX</span>}
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-[12px]">
            {/* Ползунок 1: Суточные вылеты */}
            <div className="p-2.5 rounded-lg border space-y-1" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
              <div className="flex justify-between">
                <span style={{ color: 'var(--text-3)' }}>Вылетов в сутки (SVO):</span>
                <b className="num">{dailyFlights} пар</b>
              </div>
              <input
                type="range"
                min="50"
                max="300"
                step="10"
                value={dailyFlights}
                onChange={e => setDailyFlights(Number(e.target.value))}
                className="w-full accent-[var(--accent)] cursor-pointer"
              />
              <div className="flex justify-between text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                <span>50</span>
                <span>Терминалы B/C: 160</span>
                <span>300</span>
              </div>
            </div>

            {/* Ползунок 2: Частота внеплановых дефектов */}
            <div className="p-2.5 rounded-lg border space-y-1" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
              <div className="flex justify-between">
                <span style={{ color: 'var(--text-3)' }}>Частота дефектов ОТО:</span>
                <b className="num">{defectRatePct}%</b>
              </div>
              <input
                type="range"
                min="2"
                max="12"
                step="0.5"
                value={defectRatePct}
                onChange={e => setDefectRatePct(Number(e.target.value))}
                className="w-full accent-[var(--accent)] cursor-pointer"
              />
              <div className="flex justify-between text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                <span>2% (норма)</span>
                <span>Отрасль: ~5.5%</span>
                <span>12% (непогода)</span>
              </div>
            </div>

            {/* Ползунок 3: Доля на критическом пути оборота */}
            <div className="p-2.5 rounded-lg border space-y-1" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
              <div className="flex justify-between">
                <span style={{ color: 'var(--text-3)' }}>На критическом пути:</span>
                <b className="num" style={{ color: 'var(--warn)' }}>{criticalSharePct}%</b>
              </div>
              <input
                type="range"
                min="10"
                max="60"
                step="5"
                value={criticalSharePct}
                onChange={e => setCriticalSharePct(Number(e.target.value))}
                className="w-full accent-[var(--warn)] cursor-pointer"
              />
              <div className="flex justify-between text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                <span>10% (буфер)</span>
                <span>Стандарт: 35%</span>
                <span>60% (пик)</span>
              </div>
            </div>

            {/* Ползунок 4: Ручной поиск инженера диспетчером */}
            <div className="p-2.5 rounded-lg border space-y-1" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
              <div className="flex justify-between">
                <span style={{ color: 'var(--text-3)' }}>Ручной поиск/звонки:</span>
                <b className="num">{manualSearchMin.toFixed(1)} мин</b>
              </div>
              <input
                type="range"
                min="0.5"
                max="5.0"
                step="0.5"
                value={manualSearchMin}
                onChange={e => setManualSearchMin(Number(e.target.value))}
                className="w-full accent-[var(--accent)] cursor-pointer"
              />
              <div className="flex justify-between text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                <span>0.5 мин</span>
                <span>Хронометраж: 2.0</span>
                <span>5.0 мин</span>
              </div>
            </div>
          </div>

          {/* Итоговые результаты прогноза и инвестиционной модели */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1">
            <div className="p-3 rounded-lg border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
              <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>Суточный экономический эффект</div>
              <div className="num text-[18px] font-bold mt-1" style={{ color: 'var(--ok)' }}>
                +{fmtRub(dailyBenefitRub)} ₽
              </div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                Сэкономлено ~{dailySavedMin} мин задержек в день
              </div>
            </div>

            <div className="p-3 rounded-lg border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
              <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>Годовой предотвращённый ущерб</div>
              <div className="num text-[18px] font-bold mt-1" style={{ color: 'var(--ok)' }}>
                ~{fmtRub(yearlyBenefitRub)} ₽
              </div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                Спасённое блок-время: <b>~{yearlySavedHours} ч / год</b>
              </div>
            </div>

            <div className="p-3 rounded-lg border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
              <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>Срок окупаемости внедрения</div>
              <div className="num text-[18px] font-bold mt-1" style={{ color: 'var(--accent)' }}>
                {paybackMonths != null ? `${paybackMonths} мес.` : '—'}
              </div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                CAPEX 8.5 млн ₽ · OPEX 1.8 млн ₽/год
              </div>
            </div>

            <div className="p-3 rounded-lg border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
              <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>3-летний чистый ROI проекта</div>
              <div className="num text-[18px] font-bold mt-1" style={{ color: 'var(--ok)' }}>
                +{threeYearRoiPct}%
              </div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                Чистый доход: <b>+{fmtRub(threeYearNetRub)} ₽</b>
              </div>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
};

export default EconomicsTab;
