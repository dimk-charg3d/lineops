/**
 * Расчёты окна «Тесты и аналитика»: измерения сессии, контрольные тесты, экономика,
 * калькулятор масштабирования и окупаемость. Вкладки только показывают эти числа.
 */
import { useState, useEffect } from 'react';
import { ThemeMode, DispatchStat, Worker, OtoTask } from '../../types';
import type { AlgorithmBenchmarkResult, ControlTestReport } from '../../services';
import { buildPredictiveLoadInsights } from '../../services';
import { getRegulation } from '../../services/regulation';
import { ANALOGS, SolutionAnalog } from './analogs';
import type { AssignAlgorithm } from '../../core/assignment';

/** Свойства аналитического модального окна */
export interface AnalyticsModalProps {
  isOpen: boolean;
  onClose: () => void;
  roiMetrics: { completedCount: number; systemEtaSumMinutes: number; intuitiveEtaSumMinutes: number };
  dispatchStats: DispatchStat[];
  workers: Worker[];
  tasks: OtoTask[];
  benchmarkResults: AlgorithmBenchmarkResult[];
  onRunBenchmark: () => void;
  /** Отчет контрольных тестов (null — еще не запускались) */
  controlReport: ControlTestReport | null;
  onRunControlTests: () => void;
  theme: ThemeMode;
  /** Рабочий алгоритм смены и как его сменить (регламент) */
  currentAlgorithm: AssignAlgorithm;
  onSetAlgorithm: (a: AssignAlgorithm) => void;
  /** Начальная вкладка при открытии модального окна */
  initialTab?: 'CONTROL' | 'ALGORITHMS' | 'BEFORE_AFTER' | 'ECONOMICS' | 'ANALOGS' | 'METHOD';
}

export function useAnalyticsModel(p: AnalyticsModalProps) {
  const { isOpen, onClose, roiMetrics, dispatchStats, workers, tasks, benchmarkResults, onRunBenchmark, controlReport, onRunControlTests, theme } = p;
  const [selectedAnalogId, setSelectedAnalogId] = useState<SolutionAnalog>('LINEOPS');
  
  // Custom scaling calculator inputs
  const [dailyFlights, setDailyFlights] = useState<number>(160);
  const [defectRatePct, setDefectRatePct] = useState<number>(5.5);
  const [customDowntimeCost, setCustomDowntimeCost] = useState<number>(() => getRegulation().downtimeRubPerMin);
  // Допущение: время ручного поиска и согласования сотрудника диспетчером (мин).
  // Не измерено в прототипе — требует хронометража смены ОТО.
  const [manualDecisionMin, setManualDecisionMin] = useState<number>(2.0);
  // Допущение: доля вызовов, где задержка прибытия инженера переходит в задержку вылета
  const [criticalSharePct, setCriticalSharePct] = useState<number>(30);

  // Автозапуск бенчмарка и контрольных тестов при первом открытии
  useEffect(() => {
    if (isOpen && benchmarkResults.length === 0) {
      onRunBenchmark();
    }
    if (isOpen && !controlReport) {
      onRunControlTests();
    }
  }, [isOpen, benchmarkResults.length, onRunBenchmark, controlReport, onRunControlTests]);

  const selectedAnalog = ANALOGS.find(a => a.id === selectedAnalogId) || ANALOGS[0];

  // Live empirical measurements from simulation session
  const completedCount = dispatchStats.length;
  const measuredSystemEta = dispatchStats.length > 0
    ? dispatchStats.reduce((sum, stat) => sum + stat.systemEtaMinutes, 0) / dispatchStats.length
    : null;
  const measuredBaselineEta = dispatchStats.length > 0
    ? dispatchStats.reduce((sum, stat) => sum + stat.intuitiveEtaMinutes, 0) / dispatchStats.length
    : null;
  const savedMinTotal = dispatchStats.reduce((sum, stat) => sum + stat.savedMinutes, 0);
  const cmp = controlReport?.comparison;
  // Выигрыш в пути на вызов. Базовый источник — контрольные тесты (76 назначений,
  // воспроизводимо). Факт текущей сессии подставляется, только когда выборка
  // сопоставима: по трем вызовам среднее случайно и ломает расчет окупаемости.
  const MIN_SESSION_SAMPLE = 30;
  const useSession = completedCount >= MIN_SESSION_SAMPLE || !cmp;
  const travelSavedPerTask = useSession
    ? (completedCount > 0 ? savedMinTotal / completedCount : 0)
    : Math.max(0, cmp!.intuitiveAvgEta - cmp!.systemAvgEta);
  const travelSavedSource = useSession
    ? (completedCount > 0 ? `факт сессии (${completedCount} назначений)` : 'нет данных')
    : `контрольные тесты (${cmp!.sample} назначений)`;
  // Полный выигрыш = путь (измерено) + ручной поиск/согласование (допущение)
  const avgSavedPerTask = travelSavedPerTask + manualDecisionMin;
  const preventedLossRub = Math.round(savedMinTotal * getRegulation().downtimeRubPerMin);
  const auditedStats = dispatchStats.filter(stat => stat.auditOk !== undefined);
  const auditOkCount = auditedStats.filter(stat => stat.auditOk).length;
  const sessionSlaPct = dispatchStats.length > 0
    ? (dispatchStats.filter(stat => stat.within15).length / dispatchStats.length) * 100
    : null;
  const maxPlanMs = controlReport ? Math.max(...controlReport.scenarios.map(sc => sc.maxPlanMs)) : null;

  // Scaling calculations
  const dailyDefectTasks = Math.round((dailyFlights * (defectRatePct / 100)) * 10) / 10;
  const dailySavedMinutes = Math.round(dailyDefectTasks * avgSavedPerTask * (criticalSharePct / 100) * 10) / 10;
  const dailySavedRub = Math.round(dailySavedMinutes * customDowntimeCost);
  const monthlySavedRub = dailySavedRub * 30;
  const yearlySavedRub = dailySavedRub * 365;
  const yearlySavedHours = Math.round((dailySavedMinutes * 365) / 60);

  // Financial ROI
  const estimatedCapexRub = 8_500_000;
  const estimatedAnnualOpexRub = 1_800_000;
  // Окупаемость — по чистому эффекту (за вычетом OPEX); null — не окупается
  const monthlyNetRub = (yearlySavedRub - estimatedAnnualOpexRub) / 12;
  const paybackMonths = monthlyNetRub > 0 ? Math.round((estimatedCapexRub / monthlyNetRub) * 10) / 10 : null;
  const threeYearNetBenefit = (yearlySavedRub * 3) - (estimatedCapexRub + estimatedAnnualOpexRub * 3);
  const threeYearRoiPct = Math.round((threeYearNetBenefit / (estimatedCapexRub + estimatedAnnualOpexRub * 3)) * 100);

  // Только измеренные значения бенчмарка (запускается автоматически при открытии)
  const algorithmRows = benchmarkResults.map(result => ({
    id: result.id,
    title: result.name,
    eta: result.averageEtaMinutes,
    sla: result.slaCompliancePct,
    sample: result.sampleSize,
    calculationMs: result.calculationMs,
    distanceMeters: result.averageDistanceMeters,
    note: `${result.dispatchedCount} назначено; ${result.note}`
  }));

  const predictiveInsights = buildPredictiveLoadInsights(tasks, workers);
  const fmtRub = (n: number) => Math.round(n).toLocaleString('ru-RU');

  const modalBg = theme === 'dark'
    ? 'bg-[#070a0e]/95 border-[#1e2a3a] text-gray-100 backdrop-blur-2xl shadow-2xl'
    : 'bg-white/95 border-slate-200 text-slate-900 backdrop-blur-2xl shadow-2xl';

  return { ...p, selectedAnalogId, setSelectedAnalogId, dailyFlights, setDailyFlights, defectRatePct, setDefectRatePct, customDowntimeCost, setCustomDowntimeCost, manualDecisionMin, setManualDecisionMin, criticalSharePct, setCriticalSharePct, selectedAnalog, completedCount, measuredSystemEta, measuredBaselineEta, savedMinTotal, cmp, MIN_SESSION_SAMPLE, useSession, travelSavedPerTask, travelSavedSource, avgSavedPerTask, preventedLossRub, auditedStats, auditOkCount, sessionSlaPct, maxPlanMs, dailyDefectTasks, dailySavedMinutes, dailySavedRub, monthlySavedRub, yearlySavedRub, yearlySavedHours, estimatedCapexRub, estimatedAnnualOpexRub, monthlyNetRub, paybackMonths, threeYearNetBenefit, threeYearRoiPct, algorithmRows, predictiveInsights, fmtRub, modalBg };
}

export type AnalyticsModel = ReturnType<typeof useAnalyticsModel>;
