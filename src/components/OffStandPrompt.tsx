/**
 * Клик по пустому месту поля — предложение «борт встал здесь»: что это за место
 * (полоса, рулёжка, перрон), что из этого следует для выезда, тип борта и вызов
 * бригады. Подтвердили — в точке появляется фантомная стоянка, и открывается форма
 * вызова с высшим приоритетом для полосы и рулёжки.
 */
import React, { useEffect, useState } from 'react';
import { Plane, X } from 'lucide-react';
import { AIRCRAFT_TYPES_BY_GROUP } from '../core/qualification';
import { CLEARANCE_BY, OffStandPlace, ZONE_TEXT, clearanceMinutes } from '../services/offStand';
import { getRegulation } from '../services/regulation';

export interface OffStandPromptState {
  x: number;
  y: number;
  screen: { x: number; y: number };
  place: OffStandPlace;
}

const TYPES = [...AIRCRAFT_TYPES_BY_GROUP.NARROW, ...AIRCRAFT_TYPES_BY_GROUP.REGIONAL, ...AIRCRAFT_TYPES_BY_GROUP.WIDE];
const fmt = (v: number) => String(v).replace('.', ',');

/** Что значит это место для бригады — одной-двумя строками */
function consequences(place: OffStandPlace): string[] {
  const kmh = getRegulation().airsideKmH;
  if (place.zone === 'RUNWAY') {
    return [
      `Полоса закрыта, пока борт на ней. Выезд — по разрешению ${CLEARANCE_BY.RUNWAY}, в расчёте ~${fmt(clearanceMinutes('RUNWAY'))} мин.`,
      `Только на машине, по полю ${kmh} км/ч. Вызов — AOG.`
    ];
  }
  if (place.zone === 'TAXIWAY') {
    return [
      `Рулёжка перекрыта, за бортом встанут другие. Выезд — по разрешению ${CLEARANCE_BY.TAXIWAY}, в расчёте ~${fmt(clearanceMinutes('TAXIWAY'))} мин.`,
      `Только на машине, по полю ${kmh} км/ч. Вызов — AOG.`
    ];
  }
  if (place.zone === 'APRON') return ['На перроне, вне разметки стоянки. Разрешение на выезд не нужно.'];
  return [`Вне покрытий: только на машине, ${kmh} км/ч.`];
}

export const OffStandPrompt: React.FC<{
  prompt: OffStandPromptState;
  onConfirm: (aircraftType: string) => void;
  onCancel: () => void;
}> = ({ prompt, onConfirm, onCancel }) => {
  const [type, setType] = useState(TYPES[0]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const W = 330;
  // Карточка рядом с точкой, не вылезая за край окна
  const left = Math.min(window.innerWidth - W - 12, Math.max(12, prompt.screen.x + 14));
  const top = Math.min(window.innerHeight - 250, Math.max(60, prompt.screen.y - 20));
  const { place } = prompt;
  return (
    <div
      className="ui-panel fixed z-40 p-3.5 space-y-2.5 animate-fadeIn"
      style={{ left, top, width: W }}
      role="dialog"
      aria-label="Борт вне стоянки"
      onMouseDown={e => e.stopPropagation()}
    >
      <div className="flex items-start gap-2">
        <Plane className="w-4 h-4 mt-0.5 shrink-0" style={{ color: place.clearance ? 'var(--danger)' : 'var(--accent)' }} />
        <div className="flex-1 min-w-0">
          <div className="text-[13.5px] font-semibold">Борт встал вне стоянки?</div>
          <div className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>{place.ref ? `${place.label} · ${ZONE_TEXT[place.zone]}` : place.label}</div>
        </div>
        <button type="button" className="ui-btn ui-btn-icon" style={{ height: 26, width: 26 }} onClick={onCancel} aria-label="Закрыть"><X className="w-3.5 h-3.5" /></button>
      </div>
      <div className="text-[12px] leading-snug space-y-1" style={{ color: 'var(--text-3)' }}>
        {consequences(place).map(line => <div key={line}>{line}</div>)}
      </div>
      <label className="block">
        <span className="ui-label">Тип ВС</span>
        <select className="ui-input mt-1 w-full" value={type} onChange={e => setType(e.target.value)} aria-label="Тип воздушного судна">
          {TYPES.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
      </label>
      <div className="flex gap-2">
        <button type="button" className="ui-btn flex-1" style={{ height: 34 }} onClick={onCancel}>Нет</button>
        <button type="button" className="ui-btn ui-btn-primary flex-1" style={{ height: 34 }} onClick={() => onConfirm(type)} autoFocus>Вызвать бригаду</button>
      </div>
    </div>
  );
};

export default OffStandPrompt;
