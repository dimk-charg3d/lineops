/** Сравнение стратегий назначения на одной выборке */
import React from 'react';
import { DispatchStat } from '../../types';
import { Play } from 'lucide-react';
import type { AnalyticsModel } from './model';

export function AlgorithmsTab({ m }: { m: AnalyticsModel }) {
  const { dispatchStats, onRunBenchmark, measuredSystemEta, savedMinTotal, auditedStats, auditOkCount, sessionSlaPct, algorithmRows, predictiveInsights } = m;
  return (
      /* ================================================================= */
      /* TAB 3: 6 ALGORITHMS BENCHMARK & METRICS                           */
      /* ================================================================= */
      <div className="space-y-4">
        <div className="p-4 rounded-2xl border bg-slate-100/70 dark:bg-[#101724] border-slate-300 dark:border-[#1e2a3a]">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 mb-4">
            <div>
              <h3 className="font-extrabold text-slate-900 dark:text-white">Сравнение 6 алгоритмов диспетчеризации (Live Benchmark)</h3>
              <p className="text-xs text-gray-500 mt-1">Все метрики вычислены на актуальном снимке перрона и графа дорог SVO.</p>
            </div>
            <button
              onClick={onRunBenchmark}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-white rounded-xl text-xs font-bold transition-all shadow-md shadow-emerald-500/20 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-white" />
              <span>Обновить расчет алгоритмов</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="text-gray-500 border-b border-slate-300 dark:border-[#263345]">
                <tr>
                  <th className="py-2 pr-3">Алгоритм</th>
                  <th className="py-2 pr-3">Средний ETA</th>
                  <th className="py-2 pr-3">SLA &lt;= 15 мин</th>
                  <th className="py-2 pr-3">Дистанция</th>
                  <th className="py-2 pr-3">Время расчета</th>
                  <th className="py-2">Выборка</th>
                </tr>
              </thead>
              <tbody>
                {algorithmRows.map((algorithm, index) => (
                  <tr key={algorithm.id} className="border-b border-slate-200 dark:border-[#1b2635]">
                    <td className={`py-3 pr-3 font-bold ${index === 0 ? 'text-emerald-400' : 'text-slate-700 dark:text-gray-300'}`}>
                      {index === 0 && ''}{algorithm.title}
                      <div className="text-[10px] font-normal text-gray-500 mt-1">{algorithm.note}</div>
                    </td>
                    <td className="py-3 pr-3 font-bold text-sky-400">{algorithm.eta == null ? '—' : `${algorithm.eta.toFixed(2)} мин`}</td>
                    <td className="py-3 pr-3 font-bold text-amber-400">{algorithm.sla == null ? '—' : `${algorithm.sla.toFixed(1)}%`}</td>
                    <td className="py-3 pr-3 text-purple-400">{algorithm.distanceMeters ? `${Math.round(algorithm.distanceMeters)} м` : '—'}</td>
                    <td className="py-3 pr-3 text-gray-400">{algorithm.calculationMs != null ? `${algorithm.calculationMs} мс` : '< 1 мс'}</td>
                    <td className="py-3 text-gray-400">{algorithm.sample || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-2xl border bg-emerald-500/10 border-emerald-500/30">
            <div className="text-xs text-gray-400 uppercase font-bold">LineOps: средний ETA</div>
            <div className="text-2xl font-extrabold text-emerald-400 mt-2">{measuredSystemEta == null ? '—' : `${measuredSystemEta.toFixed(2)} мин`}</div>
            <div className="text-[11px] text-gray-500 mt-1">по фактическим назначениям сессии{auditedStats.length > 0 ? ` · аудит: ${auditOkCount}/${auditedStats.length} быстрейший` : ''}</div>
          </div>
          <div className="p-4 rounded-2xl border bg-sky-500/10 border-sky-500/30">
            <div className="text-xs text-gray-400 uppercase font-bold">Выигрыш против baseline</div>
            <div className="text-2xl font-extrabold text-sky-400 mt-2">{savedMinTotal > 0 ? `${savedMinTotal.toFixed(2)} мин` : '—'}</div>
            <div className="text-[11px] text-gray-500 mt-1">суммарно по текущей сессии</div>
          </div>
          <div className="p-4 rounded-2xl border bg-amber-500/10 border-amber-500/30">
            <div className="text-xs text-gray-400 uppercase font-bold">Пройдено SLA</div>
            <div className="text-2xl font-extrabold text-amber-400 mt-2">
              {sessionSlaPct != null ? `${sessionSlaPct.toFixed(1)}%` : '—'}
            </div>
            <div className="text-[11px] text-gray-500 mt-1">норматив 15 минут</div>
          </div>
        </div>

        <div className="p-4 rounded-2xl border bg-purple-500/10 border-purple-500/30">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="font-extrabold text-slate-900 dark:text-white">Предиктивная оценка нагрузки персонала</h3>
              <p className="text-xs text-gray-500 mt-1">Система заранее сравнивает спрос очереди с доступным составом по квалификациям.</p>
            </div>
            <span className="text-[10px] text-purple-300">Авторский алгоритм прогнозирования дефицита</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            {predictiveInsights.map(insight => (
              <div key={insight.categoryCode} className="rounded-xl border border-purple-500/20 bg-slate-950/20 p-3 text-xs">
                <div className="flex items-center justify-between font-bold">
                  <span>Квалификация Cat {insight.categoryCode}</span>
                  <span className={insight.risk === 'HIGH' ? 'text-rose-400' : insight.risk === 'MEDIUM' ? 'text-amber-400' : 'text-emerald-400'}>
                    {insight.risk}
                  </span>
                </div>
                <div className="text-gray-400 mt-2">Спрос: {insight.queuedDemand} · Доступно: {insight.availableSupply}</div>
                <div className="text-gray-500 mt-1">Дефицит: <span className="text-white font-bold">{insight.deficit}</span></div>
              </div>
            ))}
          </div>
        </div>

        <div className="p-4 rounded-2xl border bg-slate-100/50 dark:bg-[#101724]/50 border-slate-300 dark:border-[#1e2a3a]">
          <div className="text-xs font-bold uppercase text-gray-400 mb-3">Последние измерения (DispatchStat)</div>
          {dispatchStats.length === 0 ? (
            <div className="text-xs text-gray-500">Запустите сценарий нагрузки на карте, чтобы наблюдать фиксацию назначений в реальном времени.</div>
          ) : (
            <div className="space-y-2">
              {dispatchStats.slice(0, 8).map(stat => (
                <div key={stat.taskId} className="grid grid-cols-4 gap-2 text-[11px] border-b border-slate-200 dark:border-[#1b2635] pb-2">
                  <span className="text-gray-300 truncate">{stat.standLabel}</span>
                  <span className="text-sky-400">система {stat.systemEtaMinutes.toFixed(2)} м</span>
                  <span className="text-gray-400">baseline {stat.intuitiveEtaMinutes.toFixed(2)} м</span>
                  <span className={stat.within15 ? 'text-emerald-400' : 'text-rose-400'}>{stat.within15 ? 'SLA OK' : 'SLA breach'}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
  );
}
