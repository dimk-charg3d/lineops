/**
 * ============================================================================
 * РАБОЧАЯ ПАНЕЛЬ ДИСПЕТЧЕРА (RIGHT PANEL)
 * ----------------------------------------------------------------------------
 * Три вкладки — три вопроса диспетчера:
 *   «Вызовы»      — что сейчас происходит: очередь, бригады в пути и на борту,
 *                   запас по регламенту 15 минут, обоснование каждого назначения.
 *   «Новый вызов» — зафиксировать вызов экипажа: стоянка + неисправность.
 *                   Предложение считает то же ядро, что и реальное назначение.
 *   «Смена»       — кто где: статус, квалификация и транспорт каждого сотрудника,
 *                   остаток машин на автопарках, дефицит квалификаций.
 * ============================================================================
 */

import React from 'react';
import { Send } from 'lucide-react';
import { RightPanelProps, usePanelModel } from './panel/model';
import { renderCalls } from './panel/CallsTab';
import { renderNewCall } from './panel/NewCallTab';
import { renderShift } from './panel/ShiftTab';

export type PanelTab = 'CALLS' | 'NEW' | 'SHIFT';

export const RightPanel = React.memo<RightPanelProps>(props => {
  const m = usePanelModel(props);
  const { tab, onTabChange, role, currentStand, selectedFault, queued, active, previewCrew, handleLaunch, pickReady } = m;

  // ---------------------------------------------------------------------------
  // Разметка панели: вкладки — в panel/, состояние и расчёты — в panel/model.ts
  // ---------------------------------------------------------------------------
  return (
    <aside className="ui-panel absolute right-3 top-3 bottom-3 w-[380px] z-30 flex flex-col overflow-hidden">
      <div className="p-2 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
        <div className="ui-seg w-full" role="tablist">
          <button className="flex-1" data-active={tab === 'NEW'} onClick={() => onTabChange('NEW')} role="tab">Новая заявка</button>
          <button className="flex-1" data-active={tab === 'CALLS'} onClick={() => onTabChange('CALLS')} role="tab">
            Заявки{queued.length + active.length > 0 ? ` · ${queued.length + active.length}` : ''}
            {m.requests.some(r => r.status === 'NEW') && <span className="ml-1.5 inline-block w-2 h-2 rounded-full align-middle" style={{ background: 'var(--danger)' }} aria-label="Есть сообщения извне" />}
          </button>
          <button className="flex-1" data-active={tab === 'SHIFT'} onClick={() => onTabChange('SHIFT')} role="tab">Смена</button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3">
        {tab === 'CALLS' && renderCalls(m)}

        {tab === 'NEW' && currentStand && renderNewCall(m)}

        {tab === 'SHIFT' && renderShift(m)}
      </div>

      {tab === 'NEW' && (
        <div className="p-3 border-t shrink-0" style={{ borderColor: 'var(--border)' }}>
          <button className="ui-btn ui-btn-primary w-full" style={{ height: 40 }} onClick={handleLaunch} disabled={!selectedFault || !pickReady} title={!pickReady ? 'Укажите причину ручного выбора' : undefined}>
            <Send className="w-4 h-4" />
            {!selectedFault ? 'Выберите неисправность' : previewCrew.length > 0 ? 'Отправить бригаду' : 'Поставить в очередь'}
          </button>
        </div>
      )}
    </aside>
  );
});

export default RightPanel;
