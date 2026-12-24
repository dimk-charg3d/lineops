/**
 * Обмен данными с внешними системами:
 * Быстрый доступ к интерфейсам интеграции LineOps, выпуск ключей и переход в полный каталог.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, KeyRound, Plug, Terminal, X } from 'lucide-react';
import { apiFetch, apiUrl } from '../services/serverLink';
import { openRoleUi } from '../shiftLead/focus';

const Code: React.FC<{ children: string }> = ({ children }) => (
  <pre className="ui-card p-2 text-[11.5px] font-mono overflow-x-auto whitespace-pre select-all" style={{ color: 'var(--text-2)' }}>{children}</pre>
);

const OUTGOING = [
  ['REST API v1 (/api/v1/*)', 'Вызовы ОТО, назначение венгерским алгоритмом, сертификаты CRS, дефектация MCC, ЗИП, ЧС, радар A-SMGCS и сессии'],
  ['GET /api/v1/crs/{code}', 'Верификация цифрового сертификата готовности ВС к вылету (CRS) по хэшу и коду выпуска'],
  ['GET /api/v1/road-blocks/telematics', 'Телематика перрона: радар A-SMGCS (ASTERIX Cat 011/012), ГЛОНАСС EGTS и обходные пути МТК под ВПП'],
  ['GET /api/v1/regulation', 'Параметры регламента ОТО: SLA, веса венгерского алгоритма, лимиты ответа и приоритеты'],
  ['GET /api/v1/alerts', 'Критические алерты смены: риски срыва нормативов SLA, дефицит ЗИП, неподтверждённые вызовы'],
  ['GET /api/journal', 'Журнал смены: кто и что сделал, протокол команд с отпечатками устройств'],
  ['GET /api/decisions', 'Решения венгерского алгоритма: матрица весов, штрафов и аудит оптимальности'],
  ['GET /api/timeline', 'Хронология вызовов для разбора инцидентов и регулярности'],
  ['GET /api/shifts/export', 'Выгрузка закрытой смены целиком в структурированный JSON']
];

export const IntegrationModal: React.FC<{ isOpen: boolean; room?: string; onClose: () => void }> = ({ isOpen, room, onClose }) => {
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const url = apiUrl('/api/requests');
  const body = (standId: string) => ({
    room,
    source: 'OCC',
    reporter: 'ЦУП Аэрофлота',
    standId,
    tailNumber: 'RA-73001',
    flight: 'SU1402',
    text: 'Пробное сообщение: замечание экипажа по гидросистеме'
  });

  const sendSample = async () => {
    setBusy(true);
    setResult(null);
    try {
      const form = await (await apiFetch(`api/requests/form?room=${encodeURIComponent(room || '')}`, undefined)).json();
      const res = await apiFetch('api/requests', undefined, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body(form.stands[0].id))
      });
      const json = await res.json();
      if (isMountedRef.current) {
        setResult(res.ok ? `Принято: ${json.id}. Заявка передана на диспетчерский пульт.` : `Отказ сервера: ${json.error}`);
      }
    } catch {
      if (isMountedRef.current) {
        setResult('Нет связи с сервером');
      }
    } finally {
      if (isMountedRef.current) {
        setBusy(false);
      }
    }
  };

  const openFullIntegrations = () => {
    window.location.hash = '#/shift-lead?tab=integrations';
    window.location.reload();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
      role="dialog"
      aria-modal="true"
      aria-label="Интеграции"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="ui-panel w-full max-w-2xl max-h-[85vh] overflow-y-auto p-4 space-y-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Plug className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-[16px] font-semibold">Интеграции и B2B API</h2>
          </div>
          <button className="ui-btn ui-btn-icon" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>
          LineOps предоставляет открытый REST API v1, Server-Sent Events и вебхуки для связи с внешними системами (Купол, MRO-платформы, АС КПДиОД). Поддерживается авторизация по API-ключам и режим открытого доступа (Sandbox).
        </div>

        <div className="p-3 rounded border border-[var(--border-subtle)] bg-[var(--surface-2)] flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <div className="text-[13px] font-semibold flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>Кабинет интеграций и API-ключей</span>
            </div>
            <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
              Выпуск и ротация ключей, переключение открытого доступа, полный интерактивный справочник по 45+ эндпоинтам REST API v1, SSE и вебхукам.
            </div>
          </div>
          <button className="ui-btn ui-btn-sm font-medium" onClick={openFullIntegrations}>
            <span>Открыть раздел «Интеграции»</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </div>

        <section className="space-y-1.5">
          <div className="ui-label">Входящий интерфейс: заявка с борта (без ключа)</div>
          <div className="text-[12px]" style={{ color: 'var(--text-2)' }}>
            Система авиакомпании или КВС передаёт замечание. Вызов распределяется венгерским алгоритмом после подтверждения диспетчером.
          </div>
          <Code>{`POST ${url}\n${JSON.stringify(body('STAND_145'), null, 2)}\n\n→ { "id": "REQ-…" }\n\nGET ${apiUrl('/api/requests/status')}?room=${room ?? 'КОД'}&id=REQ-…\n→ { "status": "ACCEPTED", "call": { "status": "DISPATCHED", "engineerAssigned": true } }`}</Code>
          {room ? (
            <div className="flex items-center gap-2">
              <button className="ui-btn ui-btn-sm" disabled={busy} onClick={sendSample}>Отправить тестовую заявку</button>
              {result && <span className="text-[12px]" role="status">{result}</span>}
            </div>
          ) : (
            <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>Тестовая заявка отправляется в активную смену.</div>
          )}
        </section>

        <section className="space-y-1.5">
          <div className="ui-label">Исходящие интерфейсы и B2B API v1</div>
          <div className="space-y-1">
            {OUTGOING.map(([path, what]) => (
              <div key={path} className="flex gap-2.5 text-[12px]">
                <code className="shrink-0 font-mono" style={{ color: 'var(--text)' }}>{path}</code>
                <span style={{ color: 'var(--text-2)' }}>{what}</span>
              </div>
            ))}
          </div>
          <div className="text-[12px] pt-1" style={{ color: 'var(--text-3)' }}>
            Интерактивная спецификация Swagger: <a className="underline" href={apiUrl('/api/docs')} target="_blank" rel="noreferrer">/api/docs</a>
          </div>
        </section>
      </div>
    </div>
  );
};
