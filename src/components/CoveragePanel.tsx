/**
 * ============================================================================
 * ПАНЕЛЬ ГОТОВНОСТИ ПЕРРОНА И АВТОПЕРЕСТАНОВКИ (COVERAGE PANEL)
 * ----------------------------------------------------------------------------
 * Отображает:
 * 1. Общий счет готовности перрона (доля пар «стоянка × категория» в пределах 15 мин).
 * 2. Список непокрытых пар со временем ETA ближайшего специалиста.
 * 3. Рекомендации по перестановке дежурных на базы/посты с прогнозом роста счета.
 * 4. Кнопку «Применить» перестановку (через onApplyRepositioning / updateWorker).
 * ============================================================================
 */

import React from 'react';
import { CoverageScoreResult, RepositionMove } from '../services/coverage';
import { PostingResult } from '../services/posting';
import { ShieldCheck, ShieldAlert, ArrowRight, Check, X } from 'lucide-react';
import { getRegulation } from '../services/regulation';

interface CoveragePanelProps {
  coverageResult: CoverageScoreResult;
  suggestions: RepositionMove[];
  onApplyRepositioning?: (move: RepositionMove) => void;
  postingPlan?: PostingResult | null;
  onComputePosting?: () => void;
  onApplyPosting?: () => void;
  onSelectStand?: (standId: string) => void;
  onClose?: () => void;
}

export const CoveragePanel: React.FC<CoveragePanelProps> = ({
  coverageResult,
  suggestions,
  onApplyRepositioning,
  postingPlan,
  onComputePosting,
  onApplyPosting,
  onSelectStand,
  onClose
}) => {
  const { score, coveredCount, totalCount, uncoveredPairs } = coverageResult;
  const scorePct = Math.round(score * 100);

  const scoreColor =
    scorePct >= 90 ? 'var(--ok)' : scorePct >= 70 ? 'var(--warn)' : 'var(--danger)';

  return (
    <div
      className="ui-panel absolute top-14 left-3 z-30 w-[360px] max-h-[calc(100vh-120px)] flex flex-col overflow-hidden shadow-2xl animate-fadeIn"
      style={{ borderColor: 'var(--border-strong)' }}
    >
      {/* Заголовок панели */}
      <div
        className="p-3 border-b flex items-center justify-between shrink-0"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2">
          {scorePct >= 90 ? (
            <ShieldCheck className="w-5 h-5" style={{ color: 'var(--ok)' }} />
          ) : (
            <ShieldAlert className="w-5 h-5" style={{ color: scoreColor }} />
          )}
          <div>
            <div className="text-[14px] font-bold">Готовность перрона</div>
            <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              Регламент прибытия ≤ {getRegulation().slaMinutes} мин
            </div>
          </div>
        </div>
        {onClose && (
          <button
            className="ui-btn ui-btn-icon"
            onClick={onClose}
            title="Закрыть панель"
            aria-label="Закрыть"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {/* Индикатор счета готовности */}
        <div className="ui-card p-3">
          <div className="flex items-baseline justify-between mb-1.5">
            <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-2)' }}>
              Покрытие стоянок
            </span>
            <span className="num text-[18px] font-bold" style={{ color: scoreColor }}>
              {scorePct}%
            </span>
          </div>
          <div className="ui-progress">
            <div style={{ width: `${scorePct}%`, background: scoreColor }} />
          </div>
          <div className="mt-2 text-[12px] flex justify-between" style={{ color: 'var(--text-3)' }}>
            <span>Покрыто слотов:</span>
            <span className="num font-semibold" style={{ color: 'var(--text)' }}>
              {coveredCount} из {totalCount}
            </span>
          </div>
        </div>

        {/* Непокрытые стоянки */}
        <section className="space-y-1.5">
          <div className="ui-label flex items-center justify-between">
            <span>Непокрытые стоянки</span>
            <span className="num">{uncoveredPairs.length}</span>
          </div>

          {uncoveredPairs.length === 0 ? (
            <div
              className="text-[12.5px] p-2.5 rounded-lg border text-center"
              style={{
                borderColor: 'var(--ok)',
                background: 'rgba(34, 197, 94, 0.08)',
                color: 'var(--ok)'
              }}
            >
              Все стоянки закрыты дежурными в {getRegulation().slaMinutes} мин!
            </div>
          ) : (
            <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
              {uncoveredPairs.map((p, idx) => {
                const etaText = Number.isFinite(p.bestEta)
                  ? `${p.bestEta.toFixed(1)} мин`
                  : 'нет инженера';
                return (
                  <div
                    key={`${p.standId}-${p.categoryCode}-${idx}`}
                    className="ui-card p-2 flex items-center justify-between text-[12px] cursor-pointer hover:border-[var(--border-strong)]"
                    onClick={() => onSelectStand?.(p.standId)}
                    title={`Клик — перейти к стоянке ${p.standLabel}`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="num font-bold">{p.standLabel}</span>
                      <span className="ui-tag">{p.categoryCode}</span>
                    </div>
                    <span className="num text-[11.5px]" style={{ color: 'var(--danger)' }}>
                      {etaText}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Оптимальная расстановка всех свободных стационарных дежурных */}
        {onComputePosting && (
          <section className="space-y-2">
            <div className="ui-label">Оптимальная расстановка постов</div>
            <button className="ui-btn ui-btn-sm w-full" onClick={onComputePosting} title="Подобрать посты всем свободным дежурным на стоянках и базах">
              Рассчитать
            </button>
            {postingPlan && (
              <div className="ui-card p-2.5 space-y-2 text-[12px]">
                <div className="flex justify-between num">
                  <span style={{ color: 'var(--text-3)' }}>Покрытие в регламент</span>
                  <span>{Math.round(postingPlan.before.share * 100)}% → <strong style={{ color: 'var(--ok)' }}>{Math.round(postingPlan.after.share * 100)}%</strong></span>
                </div>
                <div className="flex justify-between num">
                  <span style={{ color: 'var(--text-3)' }}>Среднее время доезда</span>
                  <span>{postingPlan.before.meanEta.toFixed(1)} → <strong style={{ color: 'var(--ok)' }}>{postingPlan.after.meanEta.toFixed(1)}</strong> мин</span>
                </div>
                {postingPlan.moves.length === 0 ? (
                  <div className="text-center" style={{ color: 'var(--text-3)' }}>Лучше нынешней расстановки не найдено.</div>
                ) : (
                  <>
                    <div className="max-h-32 overflow-y-auto space-y-0.5">
                      {postingPlan.moves.map(m => (
                        <div key={m.workerId} className="flex justify-between gap-2">
                          <span className="truncate">{m.workerName} <span className="ui-tag">{m.categoryCode}</span></span>
                          <span className="truncate" style={{ color: 'var(--accent)' }}>{m.to.label}</span>
                        </div>
                      ))}
                    </div>
                    {onApplyPosting && (
                      <button className="ui-btn ui-btn-sm ui-btn-primary w-full" onClick={onApplyPosting}>
                        <Check className="w-3 h-3" /> Расставить ({postingPlan.moves.length})
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </section>
        )}

        {/* Предложения перестановки дежурных */}
        <section className="space-y-2">
          <div className="ui-label flex items-center justify-between">
            <span>Рекомендации перестановки</span>
            <span className="num">{suggestions.length}</span>
          </div>

          {suggestions.length === 0 ? (
            <div
              className="text-[12px] p-2 rounded-lg text-center"
              style={{ color: 'var(--text-3)', background: 'var(--surface-2)' }}
            >
              {scorePct >= 100
                ? 'Оптимальная расстановка достигнута.'
                : 'Нет перестановок, улучшающих покрытие.'}
            </div>
          ) : (
            <div className="space-y-2">
              {suggestions.map((s, idx) => {
                const beforePct = Math.round(s.scoreBefore * 100);
                const afterPct = Math.round(s.scoreAfter * 100);
                return (
                  <div key={`${s.workerId}-${s.toBaseId}-${idx}`} className="ui-card p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[12.5px]">
                      <span className="font-semibold">{s.workerName}</span>
                      <span className="ui-tag">{s.categoryCode}</span>
                    </div>

                    <div className="flex items-center gap-1 text-[11.5px]" style={{ color: 'var(--text-2)' }}>
                      <span className="truncate max-w-[120px]" title={s.fromBaseName}>
                        {s.fromBaseName}
                      </span>
                      <ArrowRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
                      <span className="truncate max-w-[120px] font-medium" style={{ color: 'var(--accent)' }} title={s.toBaseName}>
                        {s.toBaseName}
                      </span>
                    </div>

                    <div className="flex items-center justify-between pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                      <span className="text-[11.5px] num" style={{ color: 'var(--text-3)' }}>
                        Покрытие: {beforePct}% → <strong style={{ color: 'var(--ok)' }}>{afterPct}%</strong>
                      </span>
                      {onApplyRepositioning && (
                        <button
                          className="ui-btn ui-btn-sm ui-btn-primary flex items-center gap-1 text-[11.5px]"
                          onClick={() => onApplyRepositioning(s)}
                          title="Переставить дежурного на указанную базу"
                        >
                          <Check className="w-3 h-3" /> Применить
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

export default CoveragePanel;
