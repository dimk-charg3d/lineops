/** До и после: ручной выбор диспетчера против LineOps на тех же вызовах */
import React from 'react';
import { BarChart3, X, Sparkles, CheckCircle, Play } from 'lucide-react';
import { ANALOGS } from './analogs';
import type { AnalyticsModel } from './model';

export function BeforeAfterTab({ m }: { m: AnalyticsModel }) {
  const { dispatchStats, onRunBenchmark, cmp, sessionSlaPct, maxPlanMs } = m;
  return (
      /* ================================================================= */
      /* TAB 2: BEFORE / AFTER & ARCHITECTURAL DIFFERENCES                */
      /* ================================================================= */
      <div className="space-y-5">
        {/* Action Toolbar to trigger real benchmark */}
        <div className="flex items-center justify-between py-3 border-t border-[color:var(--border)]">
          <div className="flex items-center space-x-2 text-xs text-gray-300">
            <Sparkles className="w-4 h-4 text-sky-400" />
            <span>Эмпирический замер на реальном дорожном графе Шереметьево (SVO)</span>
          </div>
          <button
            onClick={onRunBenchmark}
            className="ui-btn ui-btn-primary flex items-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 fill-white" />
            <span>Пересчитать бенчмарк в реальном времени</span>
          </button>
        </div>

        {/* Visual Process Comparison: Before vs After */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* BEFORE: Traditional Manual / Radio */}
          <div className="py-3 space-y-4 border-t border-[color:var(--border)]">
            <div className="flex items-center justify-between border-b border-rose-500/20 pb-3">
              <div className="flex items-center space-x-2 text-rose-400 font-black text-base uppercase">
                <X className="w-5 h-5" />
                <span>ДО ВНЕДРЕНИЯ (Ручной процесс)</span>
              </div>
              <span className="text-[10px] px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold">Базовый процесс</span>
            </div>

            <div className="space-y-2.5 text-xs text-slate-700 dark:text-gray-300">
              <div className="flex items-start gap-2">
                <span className="text-rose-400 font-bold shrink-0"></span>
                <span><b>Поиск по рации:</b> диспетчер опрашивает техников о местоположении и занятости (оценка 2–4 мин, требует хронометража).</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="text-rose-400 font-bold shrink-0"></span>
                <span><b>Локальная жадность (Greedy):</b> Назначение ближайшего "на глаз" приводит к захвату редких инженеров B2 на рутинные задачи.</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="text-rose-400 font-bold shrink-0"></span>
                <span><b>Оголение базовых секторов:</b> Бригады скапливаются в одном терминале, оставляя противоположный сектор без прикрытия.</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="text-rose-400 font-bold shrink-0"></span>
                <span><b>Выбор «по прямой»:</b> ближайший на схеме сотрудник не всегда ближайший по дорогам перрона и тоннелю.</span>
              </div>
            </div>

            <div className="py-3 text-center border-t border-[color:var(--border)]">
              <div className="text-[10px] uppercase text-rose-300 font-bold">Средний ETA «интуитивного» выбора</div>
              <div className="text-2xl font-semibold num mt-0.5">{cmp ? `${cmp.intuitiveAvgEta} мин` : '—'}</div>
              <div className="text-[10px] text-gray-500">ближайший по прямой на схеме; ≤ 15 мин: {cmp ? `${cmp.intuitiveSlaPct}%` : '—'}</div>
            </div>
          </div>

          {/* AFTER: LineOps Pure Engine */}
          <div className="py-3 space-y-4 border-t border-[color:var(--border)]">
            <div className="flex items-center justify-between border-b border-emerald-500/20 pb-3">
              <div className="flex items-center space-x-2 text-emerald-400 font-black text-base uppercase">
                <CheckCircle className="w-5 h-5" />
                <span>ПОСЛЕ ВНЕДРЕНИЯ (LineOps)</span>
              </div>
              <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold">Оптимум AI</span>
            </div>

            <div className="space-y-2.5 text-xs text-slate-700 dark:text-gray-300">
              <div className="flex items-start gap-2">
                <span className="text-emerald-400 font-bold shrink-0"></span>
                <span><b>Мгновенный расчет:</b> предложение формируется за <b>{maxPlanMs != null ? `≤ ${maxPlanMs} мс` : '< 10 с'}</b> (контрольные тесты, очередь до 200 заявок).</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="text-emerald-400 font-bold shrink-0"></span>
                <span><b>Никогда не дольше доступного кандидата:</b> венгерский алгоритм с лексикографической целью (приоритет → квалификация/SLA → ETA); аудит каждого назначения.</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="text-emerald-400 font-bold shrink-0"></span>
                <span><b>Спецтранспорт:</b> для пешего инженера сравнивается «пешком» и «через автопарк на машине», машина списывается из пула.</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="text-emerald-400 font-bold shrink-0"></span>
                <span><b>Маршрутизация по графу SVO:</b> Строит кратчайший путь по служебным дорогам и межтерминальному тоннелю.</span>
              </div>
            </div>

            <div className="py-3 text-center border-t border-[color:var(--border)]">
              <div className="text-[10px] uppercase text-emerald-300 font-bold">Средний ETA LineOps</div>
              <div className="text-2xl font-semibold num mt-0.5">{cmp ? `${cmp.systemAvgEta} мин` : '—'}</div>
              <div className="text-[10px] text-gray-400">по дорожному графу; ≤ 15 мин: {cmp ? `${cmp.systemSlaPct}%` : '—'}</div>
            </div>
          </div>
        </div>

        {/* Comprehensive Metrics Before vs After Table */}
        <div className="py-3 dark:border-[#1e2a3a] space-y-3 border-t border-[color:var(--border)]">
          <h3 className="font-extrabold text-sm text-slate-900 dark:text-white flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-sky-400" />
            Сводная таблица измеримых улучшений (KPI Before vs After)
          </h3>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="text-gray-500 border-b border-slate-300 dark:border-[#263345]">
                <tr>
                  <th className="py-2.5 pr-3">Параметр / Метрика</th>
                  <th className="py-2.5 pr-3 text-rose-400">ДО (Ручной процесс)</th>
                  <th className="py-2.5 pr-3 text-emerald-400">ПОСЛЕ (LineOps)</th>
                  <th className="py-2.5 text-sky-400">Эффект / Дельта</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1b2635]">
                <tr>
                  <td className="py-2.5 pr-3 font-bold text-gray-300">Время подбора сотрудника</td>
                  <td className="py-2.5 pr-3 text-rose-400">2–4 мин (оценка)</td>
                  <td className="py-2.5 pr-3 text-emerald-400 font-bold">{maxPlanMs != null ? `≤ ${maxPlanMs} мс` : '—'}</td>
                  <td className="py-2.5 text-sky-400 font-bold">замер контрольных тестов</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-bold text-gray-300">Средний ETA к борту (одиночные вызовы)</td>
                  <td className="py-2.5 pr-3 text-rose-400">{cmp ? `${cmp.intuitiveAvgEta} мин` : '—'}</td>
                  <td className="py-2.5 pr-3 text-emerald-400 font-bold">{cmp ? `${cmp.systemAvgEta} мин` : '—'}</td>
                  <td className="py-2.5 text-emerald-400 font-bold">{cmp ? `быстрее в ${cmp.faster}, равно в ${cmp.equal}, медленнее в ${cmp.slower} из ${cmp.sample}` : '—'}</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-bold text-gray-300">Прибытие в пределах 15 мин</td>
                  <td className="py-2.5 pr-3 text-rose-400">{cmp ? `${cmp.intuitiveSlaPct}%` : '—'}</td>
                  <td className="py-2.5 pr-3 text-emerald-400 font-bold">{cmp ? `${cmp.systemSlaPct}%` : '—'}</td>
                  <td className="py-2.5 text-sky-400 font-bold">контрольные сценарии SVO</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-bold text-gray-300">Назначен быстрейший доступный кандидат</td>
                  <td className="py-2.5 pr-3 text-rose-400">не гарантируется</td>
                  <td className="py-2.5 pr-3 text-emerald-400 font-bold">{cmp ? `${cmp.auditPassPct}%` : '—'}</td>
                  <td className="py-2.5 text-sky-400 font-bold">аудит каждого назначения</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-bold text-gray-300">Текущая сессия: прибытие ≤ 15 мин</td>
                  <td className="py-2.5 pr-3 text-rose-400">{dispatchStats.length > 0 ? `${((dispatchStats.filter(st => st.baselineWithin15).length / dispatchStats.length) * 100).toFixed(1)}%` : '—'}</td>
                  <td className="py-2.5 pr-3 text-emerald-400 font-bold">{sessionSlaPct != null ? `${sessionSlaPct.toFixed(1)}%` : '—'}</td>
                  <td className="py-2.5 text-sky-400 font-bold">{dispatchStats.length} назначений</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Architectural Differences by Approach */}
        <div className="py-3 dark:border-[#1e2a3a] space-y-3 border-t border-[color:var(--border)]">
          <h3 className="font-extrabold text-sm text-slate-900 dark:text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-400" />
            За счёт чего LineOps выигрывает у базовых подходов?
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="py-3 space-y-1.5 border-t border-[color:var(--border)]">
              <div className="font-bold text-sky-400">1. Против тяжёлых EAM/MRO-систем</div>
              <p className="text-gray-400 leading-relaxed text-[11px]">
                Универсальные ERP/EAM- и MRO-платформы ведут учёт нарядов, но <b>не имеют карты перрона в реальном времени</b> и не рассчитывают физический ETA инженера по графу дорог с учётом тоннелей SVO.
              </p>
            </div>

            <div className="py-3 space-y-1.5 border-t border-[color:var(--border)]">
              <div className="font-bold text-purple-400">2. Против общеаэропортовых систем</div>
              <p className="text-gray-400 leading-relaxed text-[11px]">
                Общеаэропортовые контуры решают задачи перрона и гейтов в целом, но <b>не оптимизируют сложные квалификационные составы</b> линейного ТО по ATA Spec 100 и категории B1/B2/A.
              </p>
            </div>

            <div className="py-3 space-y-1.5 border-t border-[color:var(--border)]">
              <div className="font-bold text-emerald-400">3. Против жадного правила ближайшего</div>
              <p className="text-gray-400 leading-relaxed text-[11px]">
                Локально-жадные алгоритмы захватывают первого попавшегося сотрудника. LineOps <b>решает глобальную матрицу назначений</b>, предотвращая дефицит редких допусков.
              </p>
            </div>
          </div>
        </div>
      </div>
  );
}
