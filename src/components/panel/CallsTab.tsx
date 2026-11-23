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
          <section className="space-y-2 p-2.5 rounded-lg border border-amber-500/30 bg-amber-500/5">
            <div className="flex items-center justify-between text-[12px] font-semibold text-amber-500">
              <span className="flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                Подсказки диспетчеру (контроль процесса)
              </span>
              <span className="num text-[11px] px-1.5 py-0.5 rounded bg-amber-500/20">{m.dispatcherAlerts.length}</span>
            </div>
            {m.dispatcherAlerts.map(alert => (
              <div key={alert.id} className="p-2 rounded bg-black/20 border border-white/5 space-y-1 text-[12px]">
                <div className="flex items-center gap-1.5 font-medium">
                  <span className={`text-[10px] px-1 py-0.5 rounded font-mono font-bold ${alert.category === 'DISCREPANCY' ? 'bg-amber-500/20 text-amber-400' : 'bg-rose-500/20 text-rose-400'}`}>
                    {alert.badge}
                  </span>
                  <span className="truncate">{alert.title}</span>
                </div>
                <div className="text-[11.5px] leading-snug" style={{ color: 'var(--text-2)' }}>{alert.message}</div>
                <div className="text-[11px] text-sky-400 font-medium">💡 Рекомендация: {alert.recommendedAction}</div>
              </div>
            ))}
          </section>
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
