/** Заявки извне в разборе диспетчера: подсказка из каталога, своя формулировка или отказ с причиной */
import React, { useMemo, useState } from 'react';
import { Link2 } from 'lucide-react';
import { ATA_CHAPTER_NAMES, suggestFaults } from '../../constants/faultCatalog';
import { buildCallTask } from '../../services/callFactory';
import { CategoryCode, DefectRequest, OtoTask, REQUEST_SOURCE_LABEL, Stand } from '../../types';

interface FreeFault { name: string; ata: string; categoryCode: CategoryCode }
type AddType = (name: string, ata: string, category: CategoryCode) => void;

/** Неисправности нет в каталоге: диспетчер задаёт главу ATA и допуск, назначение идёт как обычно */
const FreeFaultFields: React.FC<{ name: string; action: string; onCreate: (fault: FreeFault) => void; onAddType: AddType; disabled?: boolean; extra?: React.ReactNode }> = ({ name, action, onCreate, onAddType, disabled, extra }) => {
  const [typeName, setTypeName] = useState('');
  const [asType, setAsType] = useState(false);
  const [ata, setAta] = useState('05');
  const [category, setCategory] = useState<CategoryCode>('B1');
  return (
    <div className="space-y-1.5">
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
      {asType && <input className="ui-input w-full" value={typeName} maxLength={120} onChange={e => setTypeName(e.target.value)} placeholder={`Название типа: ${name.slice(0, 40)}`} aria-label="Название нового типа" />}
      <div className="flex gap-1.5">
        <button className="ui-btn ui-btn-primary flex-1" disabled={disabled} onClick={() => { if (asType) onAddType(typeName.trim() || name, ata, category); onCreate({ name, ata, categoryCode: category }); }}>{action}</button>
        {extra}
      </div>
    </div>
  );
};

export const FreeTextCall: React.FC<{ text: string; onCreate: (fault: FreeFault) => void; onAddType: AddType }> = ({ text, onCreate, onAddType }) => (
  <div className="ui-card p-2.5 space-y-1.5">
    <div className="text-[13px]">«{text}»</div>
    <FreeFaultFields name={text} action="Создать вызов с этим описанием" onCreate={onCreate} onAddType={onAddType} />
  </div>
);

interface RequestCardProps {
  request: DefectRequest;
  stand?: Stand;
  onAccept: (requestId: string, task: OtoTask) => void;
  onReject: (requestId: string, reason: string) => void;
  onAddType: AddType;
}

const RequestCard: React.FC<RequestCardProps> = ({ request: r, stand, onAccept, onReject, onAddType }) => {
  const suggestions = useMemo(() => suggestFaults(r.text), [r.text]);
  const [mode, setMode] = useState<'CHOOSE' | 'FREE' | 'REJECT'>('CHOOSE');
  const [reason, setReason] = useState('');

  const accept = (params: { faultId?: string; freeText?: FreeFault }) => {
    if (!stand) return;
    const task = buildCallTask({ id: `T-${r.id}`, stand, tailNumber: r.tailNumber, ...params });
    if (task) onAccept(r.id, task);
  };

  return (
    <div className="ui-card p-2.5 space-y-2">
      <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>
        {REQUEST_SOURCE_LABEL[r.source]}{r.reporter ? ` · ${r.reporter}` : ''} · Стоянка {r.standLabel}
        {r.tailNumber ? ` · ${r.tailNumber}` : ''}{r.flight ? ` · ${r.flight}` : ''}
      </div>
      <div className="text-[13.5px]">{r.text}</div>
      {mode === 'CHOOSE' && (
        <div className="space-y-1.5">
          {suggestions.map(f => (
            <button key={f.id} className="ui-btn w-full text-left" disabled={!stand} onClick={() => accept({ faultId: f.id })} title={`Создать вызов: ATA ${f.ata}, ${f.category}`}>
              <span className="truncate">ATA {f.ata} · {f.name}</span>
            </button>
          ))}
          {suggestions.length === 0 && <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>В каталоге похожего нет: задайте главу ATA и допуск.</div>}
          <div className="flex gap-1.5">
            <button className="ui-btn flex-1" onClick={() => setMode('FREE')}>Своя формулировка</button>
            <button className="ui-btn flex-1" onClick={() => setMode('REJECT')}>Отклонить</button>
          </div>
        </div>
      )}
      {mode === 'FREE' && (
        <FreeFaultFields
          name={r.text}
          action="Создать вызов"
          disabled={!stand}
          onCreate={freeText => accept({ freeText })}
          onAddType={onAddType}
          extra={<button className="ui-btn" onClick={() => setMode('CHOOSE')}>Назад</button>}
        />
      )}
      {mode === 'REJECT' && (
        <div className="space-y-1.5">
          <input className="ui-input w-full" value={reason} maxLength={200} onChange={e => setReason(e.target.value)} placeholder="Причина: её увидит заявитель" aria-label="Причина отказа" />
          <div className="flex gap-1.5">
            <button className="ui-btn flex-1" disabled={!reason.trim()} onClick={() => onReject(r.id, reason.trim())}>Отклонить заявку</button>
            <button className="ui-btn" onClick={() => setMode('CHOOSE')}>Назад</button>
          </div>
        </div>
      )}
      {!stand && <div className="text-[12.5px]" style={{ color: 'var(--danger)' }}>Этой стоянки нет на открытой схеме: вызов создать нельзя.</div>}
    </div>
  );
};

interface RequestsSectionProps {
  requests: DefectRequest[];
  stands: Stand[];
  /** Код смены на сервере: без него заявку снаружи подать негде */
  room?: string;
  onAccept: RequestCardProps['onAccept'];
  onReject: RequestCardProps['onReject'];
  onAddType: AddType;
}

export const RequestsSection: React.FC<RequestsSectionProps> = ({ requests, stands, room, onAccept, onReject, onAddType }) => {
  const [copied, setCopied] = useState(false);
  const fresh = requests.filter(r => r.status === 'NEW');
  if (!room && fresh.length === 0) return null;
  const link = room ? `${window.location.origin}${window.location.pathname}#/report?room=${room}` : '';
  const copy = () => { void navigator.clipboard?.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); };
  return (
    <section className="space-y-2">
      <div className="ui-label flex items-center justify-between">
        <span>Заявки на разбор</span><span className="num">{fresh.length}</span>
      </div>
      {fresh.map(r => <RequestCard key={r.id} request={r} stand={stands.find(s => s.id === r.standId)} onAccept={onAccept} onReject={onReject} onAddType={onAddType} />)}
      {room && (
        <button className="ui-btn w-full" onClick={copy} title={link}>
          <Link2 className="w-4 h-4" />{copied ? 'Ссылка скопирована' : 'Ссылка для экипажа'}
        </button>
      )}
    </section>
  );
};
