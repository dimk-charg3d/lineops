/** Вкладка «Вызовы»: очередь, в работе, завершённые */
import React from 'react';
import { ChevronDown, CheckCircle2, AlertTriangle } from 'lucide-react';
import { renderTask } from './TaskCard';
import { RequestsSection } from './RequestsSection';
import type { PanelModel } from './model';

export function renderCalls(m: PanelModel) {
  const { onTabChange, tasks, onRunScenario, activeScenarioName, showCompleted, setShowCompleted, queued, active, completed, selectedStandOpenCalls } = m;
  const requests = (
    <RequestsSection requests={m.requests} stands={m.stands} room={m.reportRoom} onAccept={m.startRequest} onReject={m.onRejectRequest} onOpenChat={m.onOpenChat} />
  );
  return (
    tasks.length === 0 && !m.requests.some(r => r.status === 'NEW') ? (
      <div className="h-full flex flex-col items-center justify-center text-center px-6 gap-3">
        {requests}
        <CheckCircle2 className="w-8 h-8" style={{ color: 'var(--text-3)' }} />
        <div className="text-[14px] font-semibold">Активных вызовов нет</div>
        <div className="text-[13px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
          Нажмите на стоянку на карте или создайте вызов вручную. Готовые ситуации — в меню «Сценарии».
        </div>
        <div className="flex gap-2">
          <button className="ui-btn ui-btn-primary" onClick={() => onTabChange('NEW')}>Новая заявка</button>
          <button className="ui-btn" onClick={() => onRunScenario('series')} title="4 вызова подряд с интервалом">Сценарий «Серия вызовов»</button>
        </div>
      </div>
    ) : (
      <div className="space-y-4">
        {requests}
        {activeScenarioName !== 'Оперативный план' && (queued.length > 0 || active.length > 0) && (
          <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>
            Сценарий: <span style={{ color: 'var(--text-2)' }}>{activeScenarioName}</span>
          </div>
        )}
        {selectedStandOpenCalls > 0 && (
          <button className="ui-btn w-full" onClick={() => onTabChange('NEW')} title="Вызовы на одной стоянке независимы: у каждого своя бригада и свой приоритет">
            Ещё заявка на эту стоянку ({selectedStandOpenCalls} уже есть)
          </button>
        )}
        {m.dispatcherAlerts && m.dispatcherAlerts.length > 0 && (
          <details className="group rounded-lg border border-amber-500/25 bg-amber-500/5">
            <summary className="flex items-center justify-between px-2.5 py-1.5 text-[11.5px] font-semibold text-amber-400 cursor-pointer list-none select-none">
              <span className="flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Контроль процесса</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="num text-[10.5px] px-1.5 py-0.5 rounded bg-amber-500/20">{m.dispatcherAlerts.length}</span>
                <ChevronDown className="w-3.5 h-3.5 transition-transform group-open:rotate-180" />
              </span>
            </summary>
            <div className="border-t border-amber-500/15 divide-y divide-white/5 max-h-[200px] overflow-y-auto">
              {m.dispatcherAlerts.map(alert => (
                <div key={alert.id} className="px-2.5 py-1.5 text-[11px] leading-snug space-y-0.5" title={`Рекомендация: ${alert.recommendedAction}`}>
                  <div className="flex items-center gap-1.5">
                    <span className={`text-[9.5px] px-1 py-0.5 rounded font-mono font-bold whitespace-nowrap shrink-0 ${alert.category === 'DISCREPANCY' ? 'bg-amber-500/20 text-amber-400' : 'bg-rose-500/20 text-rose-400'}`}>
                      {alert.badge}
                    </span>
                    <span className="font-medium truncate" style={{ color: 'var(--text)' }}>{alert.title}</span>
                  </div>
                  <div style={{ color: 'var(--text-3)' }}>{alert.message}</div>
                </div>
              ))}
            </div>
          </details>
        )}
        {queued.length > 0 && (
          <section className="space-y-2">
            <div className="ui-label flex items-center justify-between"><span>В очереди</span><span className="num">{queued.length}</span></div>
            {queued.map(t => renderTask(m, t))}
          </section>
        )}
        {active.length > 0 && (
          <section className="space-y-2">
            <div className="ui-label flex items-center justify-between"><span>В работе</span><span className="num">{active.length}</span></div>
            {active.map(t => renderTask(m, t))}
          </section>
        )}
        {completed.length > 0 && (
          <section className="space-y-2">
            <button className="ui-label w-full flex items-center justify-between cursor-pointer" onClick={() => setShowCompleted(v => !v)} aria-expanded={showCompleted}>
              <span>Завершены</span>
              <span className="flex items-center gap-1 num">{completed.length}<ChevronDown className={`w-3.5 h-3.5 transition-transform ${showCompleted ? 'rotate-180' : ''}`} /></span>
            </button>
            {showCompleted && completed.map(t => renderTask(m, t))}
          </section>
        )}
      </div>
    )
  );
}
