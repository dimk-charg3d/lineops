/**
 * Сообщения извне в «Вызовах»: красная плашка с текстом и двумя кнопками. «Принять» открывает обычную
 * регистрацию вызова с уже подставленной стоянкой и бортом, «Отклонить» — причина уходит заявителю.
 * Рядом QR-код страницы, с которой пилот или служба присылают сообщение.
 */
import React, { useState } from 'react';
import { AlertTriangle, MessageSquare } from 'lucide-react';
import { ATA_CHAPTER_NAMES } from '../../constants/faultCatalog';
import { CategoryCode, CrewRequirement, DefectRequest, REQUEST_SOURCE_LABEL, Stand } from '../../types';

export interface FreeFault { name: string; ata: string; categoryCode: CategoryCode; requiredCrew?: CrewRequirement[] }
export type AddType = (name: string, ata: string, category: CategoryCode, requiredCrew?: CrewRequirement[]) => void;

/** Неисправности нет в каталоге: диспетчер задаёт главу ATA и состав бригады, назначение идёт как обычно */
export const FreeTextCall: React.FC<{ text: string; onCreate: (fault: FreeFault) => void; onAddType: AddType }> = ({ text, onCreate, onAddType }) => {
  const [ata, setAta] = useState('05');
  const [crew, setCrew] = useState<Record<CategoryCode, number>>({ A: 0, B1: 1, B2: 0 });
  const [typeName, setTypeName] = useState('');
  const [asType, setAsType] = useState(false);

  const totalCrew = crew.A + crew.B1 + crew.B2;
  const effectiveCrew: CrewRequirement[] = (['A', 'B1', 'B2'] as const)
    .filter(c => crew[c] > 0)
    .map(c => ({ categoryCode: c, count: crew[c] }));

  // Основная категория слота (по приоритету: B1 -> B2 -> A)
  const mainCat: CategoryCode = crew.B1 > 0 ? 'B1' : crew.B2 > 0 ? 'B2' : 'A';

  const handleCreate = () => {
    const finalCrew = effectiveCrew.length > 0 ? effectiveCrew : [{ categoryCode: 'B1' as const, count: 1 }];
    if (asType) {
      onAddType(typeName.trim() || text, ata, mainCat, finalCrew);
    }
    onCreate({ name: text, ata, categoryCode: mainCat, requiredCrew: finalCrew });
  };

  return (
    <div className="ui-card p-2.5 space-y-2">
      <div className="text-[13px] font-medium leading-snug">«{text}»</div>
      <select className="ui-input w-full" value={ata} onChange={e => setAta(e.target.value)} aria-label="Глава ATA">
        {Object.entries(ATA_CHAPTER_NAMES).map(([k, v]) => <option key={k} value={k}>ATA {k} · {v}</option>)}
      </select>

      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11.5px]" style={{ color: 'var(--text-3)' }}>
          <span>Состав бригады</span>
          <span className="num font-semibold" style={{ color: totalCrew === 0 ? 'var(--warn)' : 'var(--text-2)' }}>
            {totalCrew === 0 ? 'нужен хотя бы 1' : `${totalCrew} чел.`}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {(['A', 'B1', 'B2'] as const).map(cat => (
            <div
              key={cat}
              className="flex items-center justify-between px-2 py-1 rounded border select-none transition-colors"
              style={{
                borderColor: crew[cat] > 0 ? 'var(--accent)' : 'var(--border)',
                background: crew[cat] > 0 ? 'var(--accent-soft)' : 'var(--surface-2)'
              }}
            >
              <span className="font-bold text-[12.5px]">{cat}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="w-5 h-5 rounded flex items-center justify-center text-[12px] font-bold hover:bg-[var(--surface-3)] cursor-pointer"
                  onClick={() => setCrew(prev => ({ ...prev, [cat]: Math.max(0, prev[cat] - 1) }))}
                  aria-label={`Уменьшить ${cat}`}
                >-</button>
                <span className="num font-bold text-[13px] min-w-[10px] text-center">{crew[cat]}</span>
                <button
                  type="button"
                  className="w-5 h-5 rounded flex items-center justify-center text-[12px] font-bold hover:bg-[var(--surface-3)] cursor-pointer"
                  onClick={() => setCrew(prev => ({ ...prev, [cat]: Math.min(5, prev[cat] + 1) }))}
                  aria-label={`Увеличить ${cat}`}
                >+</button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <label className="flex items-center gap-2 text-[12.5px] cursor-pointer">
        <input type="checkbox" checked={asType} onChange={e => setAsType(e.target.checked)} />
        <span>Добавить в каталог как новый тип</span>
      </label>
      {asType && (
        <input
          className="ui-input w-full"
          value={typeName}
          maxLength={120}
          onChange={e => setTypeName(e.target.value)}
          placeholder={`Название типа: ${text.slice(0, 40)}`}
          aria-label="Название нового типа"
        />
      )}
      <button
        className="ui-btn ui-btn-primary w-full"
        disabled={totalCrew === 0}
        onClick={handleCreate}
      >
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

export const RequestsSection: React.FC<RequestsSectionProps> = ({ requests, stands, onAccept, onReject, onOpenChat }) => {
  const fresh = requests.filter(r => r.status === 'NEW');
  if (fresh.length === 0) return null;
  return (
    <section className="space-y-2 w-full text-left">
      {fresh.map(r => (
        <RequestPlate key={r.id} request={r} known={stands.some(s => s.id === r.standId)} onAccept={() => onAccept(r)} onReject={reason => onReject(r.id, reason)} onOpenChat={onOpenChat} />
      ))}
    </section>
  );
};
