/**
 * ============================================================================
 * АНАЛИТИЧЕСКИЙ ДАШБОРД ЭФФЕКТИВНОСТИ, ЭКОНОМИКИ И БЕНЧМАРКИНГА (ANALYTICS MODAL)
 * ----------------------------------------------------------------------------
 * Комплексный аналитический модуль для руководства ПАО «Аэрофлот» и экспертов:
 * - «Экономика и ROI»: Реальная финансово-экономическая модель ОТО Шереметьево
 *   (простой ВС по типам бортов, срывы слотов, компенсации пассажирам, оптимизация ФОТ и ГСМ,
 *   интерактивный калькулятор масштабирования на весь флот и срок окупаемости).
 * - «Бенчмарк: До / После»: Прямое сопоставление ручного процесса и LineOps
 *   (время реакции, средний ETA, % соблюдения 15-мин SLA, предотвращение срыва слотов,
 *   архитектурные отличия от базовых подходов).
 * - «Алгоритмы и метрики»: Сравнение 6 алгоритмов диспетчеризации на единой выборке.
 * - «Подходы к диспетчеризации»: Сопоставление с ручным процессом, жадным правилом,
 *   универсальными EAM/MRO-системами и общеаэропортовыми контурами.
 * Расчёты — analytics/model.ts (useAnalyticsModel), вкладки — analytics/*Tab.tsx.
 * ============================================================================
 */

import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { AnalyticsModalProps, useAnalyticsModel } from './analytics/model';
import { EconomicsTab } from './analytics/EconomicsTab';
import { BeforeAfterTab } from './analytics/BeforeAfterTab';
import { AlgorithmsTab } from './analytics/AlgorithmsTab';
import { ControlTab } from './analytics/ControlTab';
import { AnalogsTab } from './analytics/AnalogsTab';
import { MethodTab } from './analytics/MethodTab';
export type { SolutionAnalog } from './analytics/analogs';

type AnalyticsTab = 'CONTROL' | 'ALGORITHMS' | 'BEFORE_AFTER' | 'ECONOMICS' | 'ANALOGS' | 'METHOD';

/** Порядок вкладок — от проверяемого к расчетному: сначала то, что можно воспроизвести */
const TABS: { id: AnalyticsTab; label: string }[] = [
  { id: 'CONTROL', label: 'Контрольные тесты' },
  { id: 'ALGORITHMS', label: 'Алгоритмы' },
  { id: 'BEFORE_AFTER', label: 'До и после' },
  { id: 'ECONOMICS', label: 'Экономика' },
  { id: 'ANALOGS', label: 'Подходы' },
  { id: 'METHOD', label: 'Как считаем' }
];

export const AnalyticsModal: React.FC<AnalyticsModalProps> = props => {
  const { isOpen, onClose, initialTab } = props;
  const [activeTab, setActiveTab] = useState<AnalyticsTab>(initialTab || 'CONTROL');
  const m = useAnalyticsModel(props);

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 select-none animate-fadeIn text-sm"
      role="dialog"
      aria-modal="true"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="ui-panel w-full max-w-5xl p-5 flex flex-col space-y-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[18px] font-bold">Тесты и аналитика</h2>
            <p className="text-[13px]" style={{ color: 'var(--text-3)' }}>
              Контрольные тесты задания считаются на реальном ядре назначения прямо в браузере. Экономика — с источниками и допущениями.
            </p>
          </div>
          <button onClick={onClose} className="ui-btn ui-btn-icon shrink-0" aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="ui-seg self-start flex-wrap" role="tablist">
          {TABS.map(tab => (
            <button key={tab.id} data-active={activeTab === tab.id} onClick={() => setActiveTab(tab.id)} role="tab">{tab.label}</button>
          ))}
        </div>

        {/* Вкладки: расчёты — в analytics/model.ts, разметка — по файлу на вкладку */}
        {activeTab === 'ECONOMICS' ? <EconomicsTab m={m} />
          : activeTab === 'BEFORE_AFTER' ? <BeforeAfterTab m={m} />
          : activeTab === 'ALGORITHMS' ? <AlgorithmsTab m={m} />
          : activeTab === 'CONTROL' ? <ControlTab m={m} />
          : activeTab === 'METHOD' ? <MethodTab m={m} onOpen={setActiveTab} />
          : <AnalogsTab m={m} />}

        {/* Footer */}
        <div className="pt-2 border-t border-slate-200 dark:border-[#1e2a3a] flex justify-end">
          <button
            onClick={onClose}
            className="ui-btn"
            style={{ height: 36 }}
          >
            Закрыть
          </button>
        </div>
      </div>
    </div>
  );
};

export default AnalyticsModal;
