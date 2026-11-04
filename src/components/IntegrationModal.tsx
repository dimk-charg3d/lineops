/**
 * Обмен данными с внешними системами: что LineOps принимает и отдаёт уже сейчас.
 * Настоящих подключений к системам Аэрофлота, Аэрофлот Техникс и Шереметьево нет: формат — предложение,
 * его согласуют с владельцами систем. Пробная заявка идёт тем же запросом, что и внешняя система.
 */
import React, { useState } from 'react';
import { X } from 'lucide-react';
import { apiUrl } from '../services/serverLink';

const Code: React.FC<{ children: string }> = ({ children }) => (
  <pre className="ui-card p-2 text-[11.5px] overflow-x-auto whitespace-pre" style={{ color: 'var(--text-2)' }}>{children}</pre>
);

const OUTGOING = [
  ['/api/v1 по ключу', 'Вызовы, ответы инженеров, штат и GPS, каталог, регламент, остатки ЗИП, журнал и архив, лента событий и вебхуки: ключ выпускает начальник смены в разделе «Интеграции»'],
  ['GET /api/journal', 'Журнал смены: кто и что сделал, отказы команд'],
  ['GET /api/decisions', 'Решения о назначении: кого выбрали, с каким временем прибытия'],
  ['GET /api/timeline', 'Хронология вызовов для разбора смены'],
  ['GET /api/shifts/export', 'Выгрузка закрытой смены целиком']
];

export const IntegrationModal: React.FC<{ isOpen: boolean; room?: string; onClose: () => void }> = ({ isOpen, room, onClose }) => {
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!isOpen) return null;
  const url = apiUrl('/api/requests');
  const body = (standId: string) => ({ room, source: 'OCC', reporter: 'ЦУП Аэрофлота', standId, tailNumber: 'RA-73001', flight: 'SU1402', text: 'Пробное сообщение: замечание экипажа по гидросистеме' });

  const sendSample = async () => {
    setBusy(true);
    setResult(null);
    try {
      const form = await (await fetch(apiUrl(`/api/requests/form?room=${room}`))).json();
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body(form.stands[0].id)) });
      const json = await res.json();
      setResult(res.ok ? `Принято: ${json.id}. Заявка ждёт разбора во вкладке «Вызовы».` : `Отказ сервера: ${json.error}`);
    } catch {
      setResult('Нет связи с сервером');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60" role="dialog" aria-modal="true" aria-label="Интеграция">
      <div className="ui-panel w-full max-w-2xl max-h-[85vh] overflow-y-auto p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-semibold">Обмен с внешними системами</h2>
          <button className="ui-btn ui-btn-icon" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>
        <div className="text-[13px]" style={{ color: 'var(--text-2)' }}>
          Сейчас подключений к системам Аэрофлота, Аэрофлот Техникс и Шереметьево нет: ниже рабочий интерфейс LineOps и предлагаемый формат, его согласуют с владельцами систем.
        </div>
        <section className="space-y-1.5">
          <div className="ui-label">Входит: сообщение о неисправности</div>
          <div className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>Система авиакомпании передаёт замечание, дальше как у заявки пилота: разбор диспетчером, вызов, назначение. Назначить инженера или объявить AOG снаружи нельзя.</div>
          <Code>{`POST ${url}\n${JSON.stringify(body('STAND_145'), null, 2)}\n\n→ { "id": "REQ-…" }\n\nGET ${apiUrl('/api/requests/status')}?room=${room ?? 'КОД'}&id=REQ-…\n→ { "status": "ACCEPTED", "call": { "status": "DISPATCHED", "engineerAssigned": true } }`}</Code>
          {room ? (
            <div className="flex items-center gap-2">
              <button className="ui-btn" disabled={busy} onClick={sendSample}>Отправить пробное сообщение</button>
              {result && <span className="text-[12.5px]" role="status">{result}</span>}
            </div>
          ) : (
            <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Пробное сообщение работает, когда смена идёт на сервере.</div>
          )}
        </section>
        <section className="space-y-1.5">
          <div className="ui-label">Выходит: данные смены (с токеном диспетчерской)</div>
          <div className="space-y-1">
            {OUTGOING.map(([path, what]) => (
              <div key={path} className="flex gap-3 text-[12.5px]">
                <code className="shrink-0" style={{ color: 'var(--text)' }}>{path}</code>
                <span style={{ color: 'var(--text-2)' }}>{what}</span>
              </div>
            ))}
          </div>
          <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Полное описание: <a className="underline" href={apiUrl('/api/docs')} target="_blank" rel="noreferrer">/api/docs</a></div>
        </section>
      </div>
    </div>
  );
};
