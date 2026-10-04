/**
 * ============================================================================
 * ПАНЕЛЬ БЫСТРОГО ЗАПУСКА СЦЕНАРИЕВ СИМУЛЯЦИИ (SCENARIO BAR)
 * ----------------------------------------------------------------------------
 * Предзагруженные сценарии контрольной проверки (список — scenarioList.tsx):
 * базовый вызов, серия вызовов, AOG-перехват, кадровый дефицит, удалённые
 * стоянки (спецтранспорт), снегопад, экстремальная нагрузка и сброс смены.
 * ============================================================================
 */

import React from 'react';
import { ThemeMode } from '../types';
import { SCENARIOS } from './scenarioList';

/** Свойства панели сценариев */
interface ScenarioBarProps {

  onRunScenario: (scenarioId: string) => void;
  theme: ThemeMode;
}


export const ScenarioBar: React.FC<ScenarioBarProps> = ({ onRunScenario, theme }) => {
  return (
    <div className={`flex items-center gap-2 px-4 h-[42px] min-h-[42px] border-b overflow-x-auto font-mono text-sm ${
      theme === 'dark' ? 'bg-[#0a0f15] border-[#1e2a3a]' : 'bg-slate-50 border-slate-300'
    }`}>
      <span className={`font-bold uppercase tracking-wider mr-1.5 shrink-0 ${theme === 'dark' ? 'text-gray-500' : 'text-slate-500'}`}>
        Сценарии:
      </span>
      {SCENARIOS.map(sc => {
        const isReset = sc.id === 'reset';
        return (
          <button
            key={sc.id}
            onClick={() => onRunScenario(sc.id)}
            title={sc.title}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg border font-bold transition-all cursor-pointer whitespace-nowrap ${
              isReset
                ? theme === 'dark'
                  ? 'border-red-500/70 bg-red-500/15 text-red-400 hover:bg-red-500/25'
                  : 'border-red-400 bg-red-50 text-red-600 hover:bg-red-100'
                : theme === 'dark'
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                  : 'border-sky-400 bg-sky-50 text-sky-700 hover:bg-sky-100'
            }`}
          >
            {sc.icon}
            <span>{sc.label}</span>
          </button>
        );
      })}
    </div>
  );
};

export default ScenarioBar;
