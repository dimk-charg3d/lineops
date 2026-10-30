/** Контрольные тесты задания на реальном ядре (фиксированный seed) */
import React from 'react';
import { CheckCircle2, Play, XCircle } from 'lucide-react';
import type { AnalyticsModel } from './model';

export function ControlTab({ m }: { m: AnalyticsModel }) {
  const { controlReport, onRunControlTests, maxPlanMs } = m;
  return (
      /* ================================================================= */
      /* TAB 5: CONTROL TESTS (реальное ядро, фиксированный seed)           */
      /* ================================================================= */
      <div className="space-y-4">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 py-3 border-t border-[color:var(--border)]">
          <div className="text-xs text-gray-300 space-y-1">
            <div className="font-bold text-slate-900 dark:text-white">Контрольные сценарии задания на графе SVO</div>
            <div className="text-gray-500">
              Каждый сценарий запускает реальное ядро назначения. Проверяются квалификация, правило «не дольше другого доступного», регламент 15 мин и время расчета.
              {controlReport && ` Seed ${controlReport.seed}, общее время ${controlReport.totalMs} мс.`}
            </div>
          </div>
          <button
            onClick={onRunControlTests}
            className="ui-btn ui-btn-primary flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Play className="w-3.5 h-3.5 fill-white" />
            <span>Запустить контрольные тесты</span>
          </button>
        </div>

        {controlReport && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
            <div className="py-3 border-t border-[color:var(--border)]">
              <div className="text-gray-400 uppercase font-bold text-[10px]">Сценариев пройдено</div>
              <div className="text-xl font-semibold num">{controlReport.scenarios.filter(sc => sc.pass).length} / {controlReport.scenarios.length}</div>
            </div>
            <div className="py-3 border-t border-[color:var(--border)]">
              <div className="text-gray-400 uppercase font-bold text-[10px]">Быстрейший доступный</div>
              <div className="text-xl font-semibold num">{controlReport.comparison.auditPassPct}%</div>
            </div>
            <div className="py-3 border-t border-[color:var(--border)]">
              <div className="text-gray-400 uppercase font-bold text-[10px]">ETA: интуитивно → LineOps</div>
              <div className="text-xl font-semibold num">{controlReport.comparison.intuitiveAvgEta} → {controlReport.comparison.systemAvgEta} мин</div>
            </div>
            <div className="py-3 border-t border-[color:var(--border)]">
              <div className="text-gray-400 uppercase font-bold text-[10px]">Макс. время расчета</div>
              <div className="text-xl font-semibold num">{maxPlanMs} мс</div>
            </div>
            {controlReport.admissibility.sample > 0 && (
              <div className="py-3 border-t border-[color:var(--border)]" title="Выборы «интуитивного» диспетчера без допуска на тип ВС или с просроченной отметкой">
                <div className="text-gray-400 uppercase font-bold text-[10px]">Недопустимых выборов</div>
                <div className="text-xl font-semibold num">{controlReport.admissibility.intuitiveInadmissible} из {controlReport.admissibility.sample} → 0</div>
              </div>
            )}
          </div>
        )}

        {controlReport?.scenarios.map((sc, i) => (
          <div key={sc.id} className="py-3 space-y-2 border-t border-[color:var(--border)]" style={sc.pass ? undefined : { boxShadow: 'inset 2px 0 0 var(--danger)', paddingLeft: 10 }}>
            <div className="flex items-center justify-between gap-2">
              <div className="font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                {sc.pass ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <XCircle className="w-4 h-4 text-rose-400" />}
                {i + 1}. {sc.name}
              </div>
              <span className="text-[11px] text-gray-500">≤ {sc.maxPlanMs} мс</span>
            </div>
            <div className="text-[11px] text-gray-500">{sc.description}</div>
            <ul className="text-[11px] space-y-1">
              {sc.checks.map((c, j) => (
                <li key={j} className="flex gap-2">
                  <span className={c.pass ? 'text-emerald-400' : 'text-rose-400'}>{c.pass ? '✓' : '✕'}</span>
                  <span><b className="text-slate-800 dark:text-gray-200">{c.name}:</b> <span className="text-gray-400">{c.details}</span></span>
                </li>
              ))}
            </ul>
            {sc.rows.length > 0 && sc.rows.length <= 12 && (
              <div className="overflow-x-auto">
                <table className="w-full text-[11px] text-left">
                  <thead className="text-gray-500 border-b border-slate-300 dark:border-[#263345]">
                    <tr>
                      <th className="py-1.5 pr-2">Стоянка</th>
                      <th className="py-1.5 pr-2">Требуется</th>
                      <th className="py-1.5 pr-2">Назначен</th>
                      <th className="py-1.5 pr-2">ETA</th>
                      <th className="py-1.5 pr-2">Транспорт</th>
                      <th className="py-1.5 pr-2">Лучший доступный</th>
                      <th className="py-1.5">Интуитивный</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sc.rows.map(r => (
                      <tr key={r.task} className="border-b border-slate-200 dark:border-[#1b2635]">
                        <td className="py-1.5 pr-2">{r.stand}</td>
                        <td className="py-1.5 pr-2">{r.required} · {r.priority}</td>
                        <td className="py-1.5 pr-2">{r.crew}</td>
                        <td className={`py-1.5 pr-2 font-bold ${r.within15 ? 'text-emerald-400' : 'text-rose-400'}`}>{r.etaMinutes} мин</td>
                        <td className="py-1.5 pr-2">{r.transport}</td>
                        <td className="py-1.5 pr-2">{r.fastestAvailableEta != null ? `${r.fastestAvailableEta} мин` : '—'}</td>
                        <td className="py-1.5">{r.intuitiveEtaMinutes != null ? `${r.intuitiveEtaMinutes} мин` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ))}
      </div>
  );
}
