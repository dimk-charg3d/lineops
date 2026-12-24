/** Сравнение подходов к диспетчеризации по функциям задания */
import React from 'react';
import { ANALOGS } from './analogs';
import type { AnalyticsModel } from './model';

export function AnalogsTab({ m }: { m: AnalyticsModel }) {
  const { selectedAnalogId, setSelectedAnalogId, selectedAnalog } = m;
  return (
      /* ================================================================= */
      /* TAB 4: DISPATCH APPROACHES MATRIX                                */
      /* ================================================================= */
      <>
        <div className="space-y-2">
          <label className="text-xs font-bold uppercase tracking-wider text-gray-400">
            Выберите класс подхода или системы для сравнения:
          </label>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            {ANALOGS.map(analog => {
              const isSelected = analog.id === selectedAnalogId;
              return (
                <button
                  key={analog.id}
                  onClick={() => setSelectedAnalogId(analog.id)}
                  className={`ui-btn ${isSelected ? 'ui-btn-active' : ''} !h-auto py-2 text-left flex flex-col items-stretch justify-between space-y-2`}
                >
                  <div className="flex items-center space-x-2 font-bold text-xs text-slate-900 dark:text-white truncate">
                    {analog.icon}
                    <span className="truncate">{analog.shortTitle}</span>
                  </div>
                  <div className="text-[10px] font-bold pt-1 border-t border-slate-200 dark:border-[#1a2433] text-[color:var(--text-2)]">
                    Сравнительный профиль
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="py-3 dark:border-[#1e2a3a] space-y-3 border-t border-[color:var(--border)]">
          <div className="flex items-center justify-between border-b pb-2 border-slate-200 dark:border-[#1e2a3a]">
            <div className="flex items-center space-x-2 font-extrabold text-base text-slate-900 dark:text-white">
              {selectedAnalog.icon}
              <span>{selectedAnalog.title}</span>
            </div>
            <span className="ui-tag ui-tag-accent">
              Сопоставление возможностей
            </span>
          </div>

          <p className="text-xs text-slate-700 dark:text-gray-300 leading-relaxed font-medium">
            {selectedAnalog.description}
          </p>
          <div className="text-[11px] text-gray-500 border-t border-slate-200 dark:border-[#1e2a3a] pt-2">
            Источник / способ проверки: <span className="text-[color:var(--text-2)]">{selectedAnalog.source}</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
            <div className="py-3 space-y-1 border-t border-[color:var(--border)]">
              <span className="font-bold text-xs text-emerald-400 uppercase"> Преимущества:</span>
              <ul className="text-xs text-slate-700 dark:text-gray-300 space-y-1 list-disc pl-4 font-medium">
                {selectedAnalog.pros.map((pro, i) => (
                  <li key={i}>{pro}</li>
                ))}
              </ul>
            </div>

            <div className="py-3 space-y-1 border-t border-[color:var(--border)]">
              <span className="font-bold text-xs text-[color:var(--text-2)] uppercase"> Особенности и ограничения:</span>
              <ul className="text-xs text-slate-700 dark:text-gray-300 space-y-1 list-disc pl-4 font-medium">
                {selectedAnalog.cons.map((con, i) => (
                  <li key={i}>{con}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        <div className="py-3 dark:border-[#1e2a3a] space-y-3 border-t border-[color:var(--border)]">
          <div className="flex justify-between items-center text-xs font-bold uppercase text-gray-400">
            <span>Матрица возможностей по классам решений</span>
            <span className="text-[color:var(--text-2)]">Без неподтверждённых KPI</span>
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
                <tr key={key} className="border-t border-slate-200 dark:border-[#1b2635]"><td className="py-1.5 pr-3 text-gray-400">{label}</td>{ANALOGS.map(analog => { const status = analog.features[key]; return <td key={analog.id} className={`py-1.5 pr-2 font-bold ${status === 'YES' ? 'text-emerald-400' : status === 'PARTIAL' ? 'text-[color:var(--text-2)]' : status === 'NO' ? 'text-rose-400' : 'text-gray-500'}`}>{status === 'YES' ? 'Да' : status === 'PARTIAL' ? 'Частично' : status === 'NO' ? 'Нет' : 'Не подтверждено'}</td>; })}</tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      </>
  );
}
