/**
 * ============================================================================
 * ПРИЛОЖЕНИЕ ИНЖЕНЕРА (PWA, `#/engineer`)
 * ----------------------------------------------------------------------------
 * Экран сотрудника ОТО на весь телефон: вызов, маршрут, «Принял» / «Не могу».
 * Данные приходят из диспетчерской вкладки через мост (services/engineerBridge).
 * Без диспетчерской на связи показывает последнее известное состояние и
 * предупреждение.
 * ============================================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BridgeSnapshot, isSnapshotFresh, openBridgeChannel, parseBridgeMessage } from '../services/engineerBridge';
import { EngineerFeed, selectEngineerView } from '../components/EngineerFeed';
import { CrewNotification, Worker } from '../types';
import { formatSimClock } from '../utils/time';

const STORAGE_KEY = 'lineops.engineer.workerId';

function readInitialWorkerId(): string | null {
  const fromHash = new URLSearchParams(window.location.hash.split('?')[1] || '').get('w');
  if (fromHash) return fromHash;
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

export const EngineerApp: React.FC = () => {
  const [snapshot, setSnapshot] = useState<BridgeSnapshot | null>(null);
  const [workerId, setWorkerId] = useState<string | null>(readInitialWorkerId);
  const [now, setNow] = useState(() => Date.now());
  const channelRef = useRef<BroadcastChannel | null>(null);
  const workerIdRef = useRef<string | null>(workerId);
  workerIdRef.current = workerId;

  useEffect(() => {
    const ch = openBridgeChannel();
    channelRef.current = ch;
    if (!ch) return;
    ch.onmessage = ev => {
      const msg = parseBridgeMessage(ev.data);
      if (msg?.t === 'snapshot') setSnapshot(msg);
    };
    ch.postMessage({ t: 'ping' });
    if (workerIdRef.current) ch.postMessage({ t: 'hello', workerId: workerIdRef.current });
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const bye = () => { if (workerIdRef.current) ch.postMessage({ t: 'bye', workerId: workerIdRef.current }); };
    window.addEventListener('pagehide', bye);
    return () => { window.clearInterval(tick); window.removeEventListener('pagehide', bye); bye(); ch.close(); };
  }, []);

  // Выбор сотрудника: по умолчанию первый из снимка
  useEffect(() => {
    if (!snapshot) return;
    if (!workerId || !snapshot.workers.some(w => w.id === workerId)) {
      const first = snapshot.workers[0]?.id || null;
      if (first) selectWorker(first);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot?.workers.length]);

  const selectWorker = (id: string) => {
    const ch = channelRef.current;
    if (workerIdRef.current && workerIdRef.current !== id) ch?.postMessage({ t: 'bye', workerId: workerIdRef.current });
    setWorkerId(id);
    workerIdRef.current = id;
    try { localStorage.setItem(STORAGE_KEY, id); } catch { /* без хранилища */ }
    ch?.postMessage({ t: 'hello', workerId: id });
  };

  const view = useMemo(
    () => snapshot ? selectEngineerView(workerId, snapshot.workers, snapshot.notifications, snapshot.tasks) : null,
    [snapshot, workerId]
  );
  const online = isSnapshotFresh(snapshot, now);

  const respond = (notificationId: string, accept: boolean) => channelRef.current?.postMessage({ t: 'respond', notificationId, accept });

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden" style={{ background: 'var(--surface-2)', color: 'var(--text)' }}>
      <div className="px-4 pt-3 pb-3 border-b" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-full flex items-center justify-center text-white text-[12px] font-bold num shrink-0" style={{ background: 'var(--accent)' }}>LO</div>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold leading-tight">LineOps · инженер</div>
            <div className="text-[11.5px]" style={{ color: online ? 'var(--ok)' : 'var(--warn)' }}>
              {online ? 'диспетчерская на связи' : snapshot ? 'нет связи с диспетчерской' : 'ожидание диспетчерской…'}
            </div>
          </div>
          {snapshot && <span className="num text-[12px]" style={{ color: 'var(--text-3)' }}>{formatSimClock(snapshot.simClockSec)}</span>}
        </div>
        {snapshot && (
          <label className="block mt-2.5">
            <span className="ui-label">Кто вы</span>
            <select className="ui-input mt-1" value={view?.worker?.id || ''} onChange={e => selectWorker(e.target.value)}>
              {snapshot.workers.map(w => <option key={w.id} value={w.id}>{w.name} · {w.categoryCode}</option>)}
            </select>
          </label>
        )}
      </div>

      {view?.worker ? (
        <EngineerFeed
          worker={view.worker}
          current={view.current as CrewNotification | undefined}
          history={view.history as CrewNotification[]}
          task={view.task}
          simClockSec={snapshot!.simClockSec}
          onRespond={respond}
        />
      ) : (
        <div className="flex-1 flex items-center justify-center text-center px-6 text-[13px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
          Откройте диспетчерскую LineOps в соседней вкладке этого же браузера:
          вызовы появятся здесь, как только система назначит вас на стоянку.
        </div>
      )}

      {snapshot && !online && (
        <div className="px-4 py-2 text-[12px]" style={{ background: 'var(--warn-soft, var(--surface))', color: 'var(--warn)' }}>
          Связь потеряна. Последнее состояние — на {formatSimClock(snapshot.simClockSec)}.
        </div>
      )}
    </div>
  );
};

export default EngineerApp;
