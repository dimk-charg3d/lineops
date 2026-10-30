/** Аналоги: сравнение по функциям задания */
import React from 'react';
import { ANALOGS } from './analogs';
import type { AnalyticsModel } from './model';

export function AnalogsTab({ m }: { m: AnalyticsModel }) {
  const { selectedAnalogId, setSelectedAnalogId, selectedAnalog } = m;
  return (
      /* ================================================================= */
      /* TAB 4: MARKET ANALOGS MATRIX                                      */
      /* ================================================================= */
      <>
        <div className="space-y-2">
          <label className="text-xs font-bold uppercase tracking-wider text-gray-400">
            Выберите класс решения для сравнения:
          </label>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            {ANALOGS.map(analog => {
              const isSelected = analog.id === selectedAnalogId;
              return (
                <button
                  key={analog.id}
                  onClick={() => setSelectedAnalogId(analog.id)}
                  className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between space-y-2 ${
                    isSelected
                      ? 'bg-sky-500/15 border-sky-500 ring-2 ring-sky-500/40 shadow-lg text-white'
                      : 'bg-slate-100/60 dark:bg-[#101724] border-slate-300 dark:border-[#1e2a3a] text-gray-400 hover:border-sky-500/50'
                  }`}
                >
                  <div className="flex items-center space-x-2 font-bold text-xs text-slate-900 dark:text-white truncate">
                    {analog.icon}
                    <span className="truncate">{analog.shortTitle}</span>
                  </div>
                  <div className="text-[10px] font-bold pt-1 border-t border-slate-200 dark:border-[#1a2433] text-sky-400">
                    Сравнительный профиль
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="p-4 rounded-2xl border bg-slate-100/70 dark:bg-[#101724] border-slate-300 dark:border-[#1e2a3a] space-y-3">
          <div className="flex items-center justify-between border-b pb-2 border-slate-200 dark:border-[#1e2a3a]">
            <div className="flex items-center space-x-2 font-extrabold text-base text-slate-900 dark:text-white">
              {selectedAnalog.icon}
              <span>{selectedAnalog.title}</span>
            </div>
            <span className="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-sky-500/20 text-sky-400 border border-sky-500/30">
              Сопоставление возможностей
            </span>
          </div>

          <p className="text-xs text-slate-700 dark:text-gray-300 leading-relaxed font-medium">
            {selectedAnalog.description}
          </p>
          <div className="text-[11px] text-gray-500 border-t border-slate-200 dark:border-[#1e2a3a] pt-2">
            Источник / способ проверки: <span className="text-sky-400">{selectedAnalog.source}</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-1">
              <span className="font-bold text-xs text-emerald-400 uppercase"> Преимущества:</span>
              <ul className="text-xs text-slate-700 dark:text-gray-300 space-y-1 list-disc pl-4 font-medium">
                {selectedAnalog.pros.map((pro, i) => (
                  <li key={i}>{pro}</li>
                ))}
              </ul>
            </div>

            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-1">
              <span className="font-bold text-xs text-amber-400 uppercase"> Особенности и ограничения:</span>
              <ul className="text-xs text-slate-700 dark:text-gray-300 space-y-1 list-disc pl-4 font-medium">
                {selectedAnalog.cons.map((con, i) => (
                  <li key={i}>{con}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        <div className="p-4 rounded-2xl border bg-slate-100/50 dark:bg-[#101724]/50 border-slate-300 dark:border-[#1e2a3a] space-y-3">
          <div className="flex justify-between items-center text-xs font-bold uppercase text-gray-400">
            <span>Матрица возможностей аналогов</span>
            <span className="text-sky-400">Без неподтверждённых KPI</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-[11px]">
            <div className="font-bold text-gray-500">Решение</div>
            <div className="font-bold text-gray-500">Маршрут</div>
            <div className="font-bold text-gray-500">Квалификация</div>
            <div className="font-bold text-gray-500">Загрузка / SLA</div>
            {ANALOGS.map(analog => (
              <React.Fragment key={analog.id}>
                <div className={analog.id === selectedAnalogId ? 'font-bold text-emerald-400' : 'text-gray-300'}>{analog.shortTitle}</div>
                <div className="text-gray-400">{analog.route}</div>
                <div className="text-gray-400">{analog.qualification}</div>
                <div className="text-gray-400">{analog.workload}; {analog.sla}</div>
              </React.Fragment>
            ))}
          </div>
          <div className="overflow-x-auto border-t border-slate-200 dark:border-[#1e2a3a] pt-3">
            <table className="w-full text-[11px] text-left">
              <thead className="text-gray-500"><tr><th className="py-1 pr-3">Функция</th>{ANALOGS.map(analog => <th key={analog.id} className="py-1 pr-2">{analog.shortTitle}</th>)}</tr></thead>
              <tbody>{([
                ['workOrders', 'Заявки / work orders'],
                ['qualification', 'Квалификация'],
                ['liveLocation', 'Геопозиция'],
                ['roadRouting', 'Маршрут по дорогам'],
                ['workload', 'Загрузка'],
                ['sla', 'SLA 15 минут']
              ] as const).map(([key, label]) => (
                <tr key={key} className="border-t border-slate-200 dark:border-[#1b2635]"><td className="py-1.5 pr-3 text-gray-400">{label}</td>{ANALOGS.map(analog => { const status = analog.features[key]; return <td key={analog.id} className={`py-1.5 pr-2 font-bold ${status === 'YES' ? 'text-emerald-400' : status === 'PARTIAL' ? 'text-amber-400' : status === 'NO' ? 'text-rose-400' : 'text-gray-500'}`}>{status === 'YES' ? 'Да' : status === 'PARTIAL' ? 'Частично' : status === 'NO' ? 'Нет' : 'Не подтверждено'}</td>; })}</tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      </>
  );
}
