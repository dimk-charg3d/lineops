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

import React, { useEffect, useRef, useState } from 'react';
import { QrCode as QrIcon, Send, X, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { QrCode } from './QrCode';
import { RightPanelProps, usePanelModel } from './panel/model';
import { renderCalls } from './panel/CallsTab';
import { renderNewCall } from './panel/NewCallTab';
import { renderShift } from './panel/ShiftTab';

export type PanelTab = 'CALLS' | 'NEW' | 'SHIFT';

export const RightPanel = React.memo<RightPanelProps>(props => {
  const m = usePanelModel(props);
  const { tab, onTabChange, role, currentStand, selectedFault, queued, active, previewCrew, handleLaunch, pickReady, reportRoom } = m;
  const [qrOpen, setQrOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const qrRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!qrOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (qrRef.current && !qrRef.current.contains(e.target as Node)) {
        setQrOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQrOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      window.removeEventListener('keydown', handleKey);
    };
  }, [qrOpen]);

  const link = reportRoom
    ? new URL(`report.html?room=${reportRoom}`, document.baseURI).toString()
    : (typeof document !== 'undefined' ? new URL('report.html', document.baseURI).toString() : '');

  // ---------------------------------------------------------------------------
  // Разметка панели: вкладки — в panel/, состояние и расчёты — в panel/model.ts
  // ---------------------------------------------------------------------------
  if (collapsed) {
    const openCount = queued.length + active.length;
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        className="ui-panel absolute right-3 top-3 z-30 px-3 py-2 flex items-center gap-2 text-[13px] font-medium cursor-pointer hover:brightness-110 transition-all"
        title="Развернуть панель диспетчера"
        aria-label="Развернуть боковую панель"
      >
        <PanelRightOpen className="w-4 h-4" style={{ color: 'var(--accent)' }} />
        <span>Панель</span>
        {openCount > 0 && <span className="num ui-tag ui-tag-accent">{openCount}</span>}
      </button>
    );
  }

  return (
    <aside className="ui-panel absolute right-3 top-3 bottom-3 w-[380px] z-30 flex flex-col overflow-hidden">
      <div className="px-3 pt-2.5 pb-1.5 border-b shrink-0 flex items-center gap-4 text-[13px]" style={{ borderColor: 'var(--border)' }}>
        <button
          className="pb-1 transition-colors font-medium cursor-pointer border-b-2"
          style={{
            borderColor: tab === 'NEW' ? 'var(--accent)' : 'transparent',
            color: tab === 'NEW' ? 'var(--text)' : 'var(--text-3)'
          }}
          onClick={() => onTabChange('NEW')}
          role="tab"
        >
          Новая заявка
        </button>
        <button
          className="pb-1 transition-colors font-medium cursor-pointer border-b-2 flex items-center gap-1.5"
          style={{
            borderColor: tab === 'CALLS' ? 'var(--accent)' : 'transparent',
            color: tab === 'CALLS' ? 'var(--text)' : 'var(--text-3)'
          }}
          onClick={() => onTabChange('CALLS')}
          role="tab"
        >
          Заявки
          {m.requests.some(r => r.status === 'NEW') && <span className="inline-block w-2 h-2 rounded-full" style={{ background: 'var(--danger)' }} aria-label="Есть сообщения извне" />}
        </button>
        <button
          className="pb-1 transition-colors font-medium cursor-pointer border-b-2"
          style={{
            borderColor: tab === 'SHIFT' ? 'var(--accent)' : 'transparent',
            color: tab === 'SHIFT' ? 'var(--text)' : 'var(--text-3)'
          }}
          onClick={() => onTabChange('SHIFT')}
          role="tab"
        >
          Смена
        </button>
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          className="ml-auto pb-1 cursor-pointer hover:opacity-80 transition-opacity"
          style={{ color: 'var(--text-3)' }}
          title="Свернуть панель в бок"
          aria-label="Свернуть боковую панель"
        >
          <PanelRightClose className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3">
        {tab === 'CALLS' && renderCalls(m)}

        {tab === 'NEW' && currentStand && renderNewCall(m)}

        {tab === 'SHIFT' && renderShift(m)}
      </div>

      {tab === 'NEW' && (
        <div className="p-3 border-t shrink-0 flex items-center gap-2 relative" style={{ borderColor: 'var(--border)' }}>
          <button
            type="button"
            className={`ui-btn ui-btn-icon shrink-0 ${qrOpen ? 'ui-btn-active' : ''}`}
            style={{ width: 40, height: 40 }}
            onClick={() => setQrOpen(v => !v)}
            title="QR-код для экипажа (подать заявку с борта)"
            aria-label="QR для экипажа"
            aria-expanded={qrOpen}
          >
            <QrIcon className="w-5 h-5 text-sky-400" />
          </button>
          <button
            className="ui-btn ui-btn-primary flex-1"
            style={{ height: 40 }}
            onClick={handleLaunch}
            disabled={!selectedFault || !pickReady}
            title={!pickReady ? 'Укажите причину ручного выбора' : undefined}
          >
            <Send className="w-4 h-4" />
            {!selectedFault ? 'Выберите неисправность' : previewCrew.length > 0 ? 'Отправить бригаду' : 'Поставить в очередь'}
          </button>

          {qrOpen && (
            <div
              ref={qrRef}
              className="ui-panel absolute bottom-full left-3 mb-2 p-3 z-50 flex flex-col items-center gap-2 shadow-2xl rounded-xl border animate-in fade-in zoom-in-95 duration-150"
              style={{ width: 280, borderColor: 'var(--border)', background: 'var(--surface-1)' }}
            >
              <div className="w-full flex items-center justify-between pb-1 border-b" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                  <QrIcon className="w-4 h-4 text-sky-400" />
                  <span>QR для экипажа</span>
                  <span className="ui-tag ui-tag-warn text-[10px]">только демо</span>
                </div>
                <button
                  type="button"
                  className="text-[12px] opacity-70 hover:opacity-100 px-1 cursor-pointer"
                  onClick={() => setQrOpen(false)}
                  aria-label="Закрыть"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="p-2 bg-white rounded-lg flex items-center justify-center">
                <QrCode value={link} size={180} />
              </div>
              <a
                className="text-[11.5px] underline break-all text-center leading-snug hover:opacity-85"
                href={link}
                target="_blank"
                rel="noreferrer"
                style={{ color: 'var(--accent)' }}
              >
                {link}
              </a>
              <div className="text-[10.5px] text-center leading-snug" style={{ color: 'var(--text-3)' }}>
                Сканируйте камерой телефона для подачи заявки с борта
              </div>
              <div className="w-full text-[10.5px] text-amber-400/90 leading-snug text-center pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                ⚠️ Демо-функция: в реальной эксплуатации заявки с борта принимаются по регламентным каналам (УКВ / ACARS / АСУ).
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
});

export default RightPanel;
