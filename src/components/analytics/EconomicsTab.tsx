/** Экономика: эффект в минутах простоя и рублях, калькулятор масштабирования, окупаемость */
import React from 'react';
import { AIRCRAFT_DOWNTIME_COST_PER_MIN } from '../../constants';
import { TrendingUp, Clock, ShieldCheck, Wallet, Clock3, Calculator, DollarSign, Fuel, Users, Plane } from 'lucide-react';
import type { AnalyticsModel } from './model';

export function EconomicsTab({ m }: { m: AnalyticsModel }) {
  const { controlReport, dailyFlights, setDailyFlights, defectRatePct, setDefectRatePct, customDowntimeCost, setCustomDowntimeCost, manualDecisionMin, setManualDecisionMin, criticalSharePct, setCriticalSharePct, completedCount, savedMinTotal, travelSavedPerTask, travelSavedSource, preventedLossRub, dailyDefectTasks, dailySavedMinutes, dailySavedRub, monthlySavedRub, yearlySavedRub, yearlySavedHours, estimatedCapexRub, estimatedAnnualOpexRub, paybackMonths, threeYearNetBenefit, threeYearRoiPct, fmtRub } = m;
  return (
      <div className="space-y-5">
        {/* Top Financial KPI Row */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div className="p-4 rounded-2xl border bg-gradient-to-br from-emerald-500/15 to-emerald-700/5 border-emerald-500/30">
            <div className="flex items-center justify-between text-xs font-bold uppercase text-emerald-400">
              <span>Экономия (факт сессии)</span>
              <Wallet className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-2xl font-black text-emerald-400 mt-2">{fmtRub(preventedLossRub)} ₽</div>
            <div className="text-[11px] text-gray-400 mt-1">
              Сэкономлено: <b className="text-emerald-400">-{savedMinTotal.toFixed(1)} мин</b> простоя ({completedCount} вызовов)
            </div>
          </div>

          <div className="p-4 rounded-2xl border bg-gradient-to-br from-sky-500/15 to-blue-700/5 border-sky-500/30">
            <div className="flex items-center justify-between text-xs font-bold uppercase text-sky-400">
              <span>Годовой прогноз SVO</span>
              <TrendingUp className="w-4 h-4 text-sky-400" />
            </div>
            <div className="text-2xl font-black text-sky-400 mt-2">{fmtRub(yearlySavedRub)} ₽</div>
            <div className="text-[11px] text-gray-400 mt-1">
              Предотвращенный простой: <b className="text-sky-400">~{yearlySavedHours} часов/год</b>
            </div>
          </div>

          <div className="p-4 rounded-2xl border bg-gradient-to-br from-purple-500/15 to-indigo-700/5 border-purple-500/30">
            <div className="flex items-center justify-between text-xs font-bold uppercase text-purple-400">
              <span>Срок окупаемости</span>
              <Clock className="w-4 h-4 text-purple-400" />
            </div>
            <div className="text-2xl font-black text-purple-400 mt-2">{paybackMonths != null ? `${paybackMonths} мес.` : 'не окупается'}</div>
            <div className="text-[11px] text-gray-400 mt-1">
              CAPEX внедрения: ~{fmtRub(estimatedCapexRub)} ₽ · OPEX ~{fmtRub(estimatedAnnualOpexRub)} ₽/год — оценка команды, не данные заказчика
            </div>
          </div>

          <div className="p-4 rounded-2xl border bg-gradient-to-br from-amber-500/15 to-orange-700/5 border-amber-500/30">
            <div className="flex items-center justify-between text-xs font-bold uppercase text-amber-400">
              <span>Чистый 3-летний ROI</span>
              <ShieldCheck className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-2xl font-black text-amber-400 mt-2">{threeYearRoiPct > 0 ? '+' : ''}{threeYearRoiPct}%</div>
            <div className="text-[11px] text-gray-400 mt-1">
              Чистая выгода: <b className="text-amber-400">{fmtRub(threeYearNetBenefit)} ₽</b>
            </div>
          </div>
        </div>

        {/* Исходные данные экономической модели — с источниками */}
        <div className="p-4 rounded-2xl border bg-slate-100/70 dark:bg-[#101724] border-slate-300 dark:border-[#1e2a3a] space-y-3">
          <div className="flex items-center justify-between border-b pb-2 border-slate-200 dark:border-[#1e2a3a]">
            <h3 className="font-extrabold text-sm text-slate-900 dark:text-white flex items-center gap-2">
              <DollarSign className="w-4 h-4 text-emerald-400" />
              Исходные данные модели и источники
            </h3>
            <span className="text-[11px] text-gray-400 font-bold">Регламент прибытия: 15 минут</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 text-xs">
            <div className="p-3 rounded-xl bg-slate-900/40 border border-slate-700/50 space-y-2">
              <div className="flex items-center justify-between font-bold text-sky-400">
                <span className="flex items-center gap-1.5"><Plane className="w-3.5 h-3.5" /> Стоимость минуты задержки у гейта</span>
                <span>€45 / мин (&lt; 30 мин)</span>
              </div>
              <p className="text-gray-400 text-[11px] leading-relaxed">
                Тактическая задержка до 30 минут — около 90% всех задержек; средняя по всем задержкам — €166/мин. Задержки из-за ожидания техника короткие, поэтому базовая ставка — €45 ≈ {fmtRub(AIRCRAFT_DOWNTIME_COST_PER_MIN)} ₽ (курс 95 ₽/€).
              </p>
              <div className="text-[10px] text-gray-500 border-t border-slate-800 pt-1">EUROCONTROL Standard Inputs for Economic Analyses, ed. 10, цены 2022 г.</div>
            </div>

            <div className="p-3 rounded-xl bg-slate-900/40 border border-slate-700/50 space-y-2">
              <div className="flex items-center justify-between font-bold text-amber-400">
                <span className="flex items-center gap-1.5"><Clock3 className="w-3.5 h-3.5" /> Рейсы Аэрофлота</span>
                <span>117.5 тыс. / 2024 г.</span>
              </div>
              <p className="text-gray-400 text-[11px] leading-relaxed">
                Сеть построена через хаб Шереметьево: ≈ 117 500 / 2 / 365 ≈ 160 вылетов из SVO в сутки (оценка). Доля рейсов с задержкой более часа — 6.8%.
              </p>
              <div className="text-[10px] text-gray-500 border-t border-slate-800 pt-1">«Коммерсантъ», 11.07.2025, данные авиакомпании</div>
            </div>

            <div className="p-3 rounded-xl bg-slate-900/40 border border-slate-700/50 space-y-2">
              <div className="flex items-center justify-between font-bold text-rose-400">
                <span className="flex items-center gap-1.5"><Users className="w-3.5 h-3.5" /> Прямые затраты минуты блок-времени</span>
                <span>$98.41 / мин</span>
              </div>
              <p className="text-gray-400 text-[11px] leading-relaxed">
                Экипаж $37.0, топливо $29.3, ТО $18.4, владение ВС $9.8 — ориентир для сравнения: минута занятого самолета стоит дороже, чем принято считать.
              </p>
              <div className="text-[10px] text-gray-500 border-t border-slate-800 pt-1">Airlines for America, U.S. Passenger Carrier Delay Costs, 2025</div>
            </div>

            <div className="p-3 rounded-xl bg-slate-900/40 border border-slate-700/50 space-y-2">
              <div className="flex items-center justify-between font-bold text-emerald-400">
                <span className="flex items-center gap-1.5"><Fuel className="w-3.5 h-3.5" /> Путь инженера на вызов</span>
                <span>{controlReport ? `${controlReport.benchmark[0]?.averageDistanceMeters ?? '—'} м vs ${controlReport.benchmark.find(b => b.id === 'GREEDY_DIRECT')?.averageDistanceMeters ?? '—'} м` : '—'}</span>
              </div>
              <p className="text-gray-400 text-[11px] leading-relaxed">
                Маршрутизация по графу дорог сокращает пробег персонала и перронного транспорта.
              </p>
              <div className="text-[10px] text-gray-500 border-t border-slate-800 pt-1">Измерено: контрольный бенчмарк, LineOps vs выбор «по прямой»</div>
            </div>
          </div>
        </div>

        {/* Interactive Scale Simulator */}
        <div className="p-4 rounded-2xl border bg-slate-100/50 dark:bg-[#101724]/50 border-slate-300 dark:border-[#1e2a3a] space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-extrabold text-sm text-slate-900 dark:text-white flex items-center gap-2">
                <Calculator className="w-4 h-4 text-sky-400" />
                Интерактивный калькулятор экономического эффекта для флота Аэрофлота
              </h3>
              <p className="text-xs text-gray-400">
                Выигрыш на вызов = путь {travelSavedPerTask.toFixed(2)} мин (измерено: {travelSavedSource}) + ручной поиск/согласование {manualDecisionMin.toFixed(1)} мин (допущение, требует хронометража)
              </p>
            </div>
            <span className="text-xs px-2.5 py-1 bg-sky-500/20 text-sky-400 border border-sky-500/30 rounded-lg font-bold">
              Симулятор масштаба
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-3 pt-2">
            {/* Slider 0: Manual decision time (assumption) */}
            <div className="space-y-1.5 bg-slate-900/30 p-3 rounded-xl border border-slate-800">
              <div className="flex justify-between text-xs">
                <span className="text-gray-400">Ручной поиск, мин:</span>
                <span className="font-bold text-purple-400">{manualDecisionMin.toFixed(1)} мин</span>
              </div>
              <input
                type="range"
                min="0"
                max="5"
                step="0.5"
                value={manualDecisionMin}
                onChange={e => setManualDecisionMin(Number(e.target.value))}
                className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-purple-500"
              />
              <div className="flex justify-between text-[10px] text-gray-500">
                <span>0 (только путь)</span>
                <span>5 мин</span>
              </div>
            </div>

            {/* Slider 0b: critical path share (assumption) */}
            <div className="space-y-1.5 bg-slate-900/30 p-3 rounded-xl border border-slate-800">
              <div className="flex justify-between text-xs">
                <span className="text-gray-400">На критическом пути:</span>
                <span className="font-bold text-rose-400">{criticalSharePct}%</span>
              </div>
              <input
                type="range"
                min="10"
                max="100"
                step="5"
                value={criticalSharePct}
                onChange={e => setCriticalSharePct(Number(e.target.value))}
                className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-rose-500"
              />
              <div className="flex justify-between text-[10px] text-gray-500">
                <span>доля вызовов, где минута = задержка вылета</span>
              </div>
            </div>

            {/* Slider 1: Daily Flights */}
            <div className="space-y-1.5 bg-slate-900/30 p-3 rounded-xl border border-slate-800">
              <div className="flex justify-between text-xs">
                <span className="text-gray-400">Рейсов в сутки (SVO):</span>
                <span className="font-bold text-sky-400">{dailyFlights} рейсов</span>
              </div>
              <input
                type="range"
                min="100"
                max="800"
                step="20"
                value={dailyFlights}
                onChange={e => setDailyFlights(Number(e.target.value))}
                className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-sky-500"
              />
              <div className="flex justify-between text-[10px] text-gray-500">
                <span>100 (минимум)</span>
                <span>160 (Аэрофлот, SVO)</span>
                <span>800 (пик)</span>
              </div>
            </div>

            {/* Slider 2: Defect Rate */}
            <div className="space-y-1.5 bg-slate-900/30 p-3 rounded-xl border border-slate-800">
              <div className="flex justify-between text-xs">
                <span className="text-gray-400">Доля вызовов ОТО:</span>
                <span className="font-bold text-amber-400">{defectRatePct}% ({dailyDefectTasks} вызовов/сут)</span>
              </div>
              <input
                type="range"
                min="2.0"
                max="12.0"
                step="0.5"
                value={defectRatePct}
                onChange={e => setDefectRatePct(Number(e.target.value))}
                className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-amber-500"
              />
              <div className="flex justify-between text-[10px] text-gray-500">
                <span>2% (спокойно)</span>
                <span>5.5% (норма)</span>
                <span>12% (снегопад)</span>
              </div>
            </div>

            {/* Slider 3: Cost per min */}
            <div className="space-y-1.5 bg-slate-900/30 p-3 rounded-xl border border-slate-800">
              <div className="flex justify-between text-xs">
                <span className="text-gray-400">Ставка простоя ВС:</span>
                <span className="font-bold text-emerald-400">{fmtRub(customDowntimeCost)} ₽/мин</span>
              </div>
              <input
                type="range"
                min="2000"
                max="16000"
                step="250"
                value={customDowntimeCost}
                onChange={e => setCustomDowntimeCost(Number(e.target.value))}
                className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-emerald-500"
              />
              <div className="flex justify-between text-[10px] text-gray-500">
                <span>€45 &lt;30 мин</span>
                <span>€166 все задержки</span>
              </div>
            </div>
          </div>

          {/* Dynamic Scaling Result Bar */}
          <div className="p-4 rounded-xl bg-gradient-to-r from-emerald-500/10 via-sky-500/10 to-purple-500/10 border border-emerald-500/30 flex flex-col md:flex-row items-center justify-between gap-4">
            <div className="space-y-1 text-center md:text-left">
              <div className="text-xs font-bold uppercase text-gray-400">Расчетная экономия при текущих настройках:</div>
              <div className="text-xl font-black text-emerald-400 flex items-center gap-2">
                <span>{fmtRub(monthlySavedRub)} ₽ / месяц</span>
                <span className="text-gray-500 text-sm font-normal">({fmtRub(yearlySavedRub)} ₽ / год)</span>
              </div>
            </div>
            <div className="flex items-center gap-6 text-xs text-gray-300">
              <div>
                <span className="text-gray-500 block text-[10px]">В сутки:</span>
                <b className="text-sky-400 font-bold">{fmtRub(dailySavedRub)} ₽</b>
              </div>
              <div>
                <span className="text-gray-500 block text-[10px]">Сэкономлено времени:</span>
                <b className="text-amber-400 font-bold">{dailySavedMinutes} мин/сут</b>
              </div>
              <div>
                <span className="text-gray-500 block text-[10px]">Окупаемость:</span>
                <b className="text-purple-400 font-bold">{paybackMonths != null ? `${paybackMonths} мес` : 'не окупается'}</b>
              </div>
            </div>
          </div>
        </div>
      </div>
  );
}
