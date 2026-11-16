/**
 * Сообщения извне в «Вызовах»: красная плашка с текстом и двумя кнопками. «Принять» открывает обычную
 * регистрацию вызова с уже подставленной стоянкой и бортом, «Отклонить» — причина уходит заявителю.
 * Рядом QR-код страницы, с которой пилот или служба присылают сообщение.
 */
import React, { useState } from 'react';
import { AlertTriangle, QrCode as QrIcon, MessageSquare } from 'lucide-react';
import { ATA_CHAPTER_NAMES } from '../../constants/faultCatalog';
import { CategoryCode, DefectRequest, REQUEST_SOURCE_LABEL, Stand } from '../../types';
import { QrCode } from '../QrCode';

interface FreeFault { name: string; ata: string; categoryCode: CategoryCode }
type AddType = (name: string, ata: string, category: CategoryCode) => void;

/** Неисправности нет в каталоге: диспетчер задаёт главу ATA и допуск, назначение идёт как обычно */
export const FreeTextCall: React.FC<{ text: string; onCreate: (fault: FreeFault) => void; onAddType: AddType }> = ({ text, onCreate, onAddType }) => {
  const [ata, setAta] = useState('05');
  const [category, setCategory] = useState<CategoryCode>('B1');
  const [typeName, setTypeName] = useState('');
  const [asType, setAsType] = useState(false);
  return (
    <div className="ui-card p-2.5 space-y-1.5">
      <div className="text-[13px]">«{text}»</div>
      <select className="ui-input w-full" value={ata} onChange={e => setAta(e.target.value)} aria-label="Глава ATA">
        {Object.entries(ATA_CHAPTER_NAMES).map(([k, v]) => <option key={k} value={k}>ATA {k} · {v}</option>)}
      </select>
      <select className="ui-input w-full" value={category} onChange={e => setCategory(e.target.value as CategoryCode)} aria-label="Категория допуска">
        {(['A', 'B1', 'B2'] as CategoryCode[]).map(c => <option key={c} value={c}>Допуск {c}</option>)}
      </select>
      <label className="flex items-center gap-2 text-[12.5px]">
        <input type="checkbox" checked={asType} onChange={e => setAsType(e.target.checked)} />
        Добавить в каталог как новый тип
      </label>
      {asType && <input className="ui-input w-full" value={typeName} maxLength={120} onChange={e => setTypeName(e.target.value)} placeholder={`Название типа: ${text.slice(0, 40)}`} aria-label="Название нового типа" />}
      <button className="ui-btn ui-btn-primary w-full" onClick={() => { if (asType) onAddType(typeName.trim() || text, ata, category); onCreate({ name: text, ata, categoryCode: category }); }}>
        Создать вызов с этим описанием
      </button>
    </div>
  );
};

const RequestPlate: React.FC<{
  request: DefectRequest;
  known: boolean;
  onAccept: () => void;
  onReject: (reason: string) => void;
  onOpenChat?: (contactId: string) => void;
}> = ({ request: r, known, onAccept, onReject, onOpenChat }) => {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <div role="alert" className="rounded-lg p-3 space-y-2" style={{ border: '1px solid var(--danger)', background: 'color-mix(in srgb, var(--danger) 16%, transparent)' }}>
      <div className="flex items-center gap-2 text-[12.5px] font-semibold" style={{ color: 'var(--danger)' }}>
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span className="min-w-0 truncate flex-1">Извне · {REQUEST_SOURCE_LABEL[r.source]}{r.reporter ? ` · ${r.reporter}` : ''}</span>
        {onOpenChat && (
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-icon shrink-0"
            style={{ width: 26, height: 26 }}
            onClick={() => onOpenChat(r.id)}
            title="Открыть диалог в LineTime"
            aria-label="Чат с заявителем"
          >
            <MessageSquare className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          </button>
        )}
      </div>
      <div className="text-[14px] font-semibold">Стоянка {r.standLabel}{r.tailNumber ? ` · ${r.tailNumber}` : ''}{r.flight ? ` · ${r.flight}` : ''}</div>
      <div className="text-[13.5px]">{r.text}</div>
      {!known && <div className="text-[12.5px]" style={{ color: 'var(--danger)' }}>Этой стоянки нет на открытой схеме: вызов создать нельзя.</div>}
      {rejecting ? (
        <div className="space-y-1.5">
          <input className="ui-input w-full" value={reason} maxLength={200} autoFocus onChange={e => setReason(e.target.value)} placeholder="Причина: её увидит заявитель" aria-label="Причина отказа" />
          <div className="flex gap-1.5">
            <button className="ui-btn flex-1" disabled={!reason.trim()} onClick={() => onReject(reason.trim())}>Отклонить</button>
            <button className="ui-btn" onClick={() => setRejecting(false)}>Назад</button>
          </div>
        </div>
      ) : (
        <div className="flex gap-1.5">
          <button className="ui-btn ui-btn-primary flex-1" disabled={!known} onClick={onAccept}>Принять</button>
          <button className="ui-btn flex-1" onClick={() => setRejecting(true)}>Отклонить</button>
        </div>
      )}
    </div>
  );
};

interface RequestsSectionProps {
  requests: DefectRequest[];
  stands: Stand[];
  /** Код смены на сервере: без него сообщение снаружи подать негде */
  room?: string;
  onAccept: (request: DefectRequest) => void;
  onReject: (requestId: string, reason: string) => void;
  onOpenChat?: (contactId: string) => void;
}

export const RequestsSection: React.FC<RequestsSectionProps> = ({ requests, stands, room, onAccept, onReject, onOpenChat }) => {
  const [qrOpen, setQrOpen] = useState(false);
  const fresh = requests.filter(r => r.status === 'NEW');
  if (!room && fresh.length === 0) return null;
  const link = room ? new URL(`report.html?room=${room}`, document.baseURI).toString() : '';
  return (
    <section className="space-y-2 w-full text-left">
      {fresh.map(r => (
        <RequestPlate key={r.id} request={r} known={stands.some(s => s.id === r.standId)} onAccept={() => onAccept(r)} onReject={reason => onReject(r.id, reason)} onOpenChat={onOpenChat} />
      ))}
      {room && (
        <button className="ui-btn w-full" onClick={() => setQrOpen(o => !o)} aria-expanded={qrOpen}>
          <QrIcon className="w-4 h-4" />QR для экипажа
        </button>
      )}
      {qrOpen && (
        <div className="ui-card p-3 flex flex-col items-center gap-2">
          <QrCode value={link} size={200} />
          <a className="text-[12px] underline break-all text-center" href={link} target="_blank" rel="noreferrer" style={{ color: 'var(--text-2)' }}>{link}</a>
        </div>
      )}
    </section>
  );
};
