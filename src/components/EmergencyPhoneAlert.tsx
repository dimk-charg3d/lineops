/**
 * ЧС на телефоне инженера: что случилось, что делать, куда укрываться. Две кнопки —
 * «Принял, иду в укрытие» (диспетчерская видит, что сигнал дошёл) и «Я в укрытии»
 * (отметка в перекличке). Показывается поверх вызова: вызов на паузе до отбоя.
 */
import React from 'react';
import { ShieldCheck, Siren } from 'lucide-react';
import type { EngineerEmergency } from '../services/engineerBridge';
import { EMERGENCY_PRESETS } from '../services/emergency';
import { formatSimClock } from '../utils/time';

export const EmergencyPhoneAlert: React.FC<{
  emergency: EngineerEmergency;
  onAck?: (sheltered: boolean) => void;
}> = ({ emergency: e, onAck }) => {
  const sheltered = e.affected && e.state === 'SHELTERED';
  const preset = EMERGENCY_PRESETS[e.kind];
  return (
    <div
      className="rounded-2xl p-3 space-y-2.5"
      role="alert"
      style={{ background: sheltered || !e.affected ? 'var(--surface)' : 'var(--danger-soft)', border: `2px solid ${sheltered ? 'var(--ok)' : 'var(--danger)'}` }}
    >
      <div className="flex items-center gap-2">
        <Siren className={`w-5 h-5 ${sheltered || !e.affected ? '' : 'animate-pulse'}`} style={{ color: 'var(--danger)' }} />
        <span className="text-[12px] font-bold tracking-wide" style={{ color: 'var(--danger)' }}>ЧС</span>
        <span className="num text-[11px] ml-auto" style={{ color: 'var(--text-3)' }}>{formatSimClock(e.declaredSimSec)}</span>
      </div>
      <div>
        <div className="text-[18px] font-bold leading-tight">{e.label}</div>
        {e.reason && <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--text-2)' }}>{e.reason}</div>}
      </div>
      {!e.affected ? (
        <div className="text-[13.5px]">Зона: <b>{e.zoneText}</b>. Вы вне зоны: не входите в неё. Вызовы вне зоны идут как обычно.</div>
      ) : sheltered ? (
        <div className="flex items-start gap-2 text-[13.5px]">
          <ShieldCheck className="w-5 h-5 shrink-0" style={{ color: 'var(--ok)' }} />
          <span>Вы отмечены в укрытии <b>{e.shelterLabel}</b>. Оставайтесь там до отбоя: вызовы на паузе.</span>
        </div>
      ) : (
        <>
          <div className="text-[14px] font-semibold">{preset?.action ?? 'Немедленно в укрытие'}</div>
          <div className="text-[13.5px]">Ближайшее укрытие: <b>{e.shelterLabel}</b>. Маршрут — на карте ниже.</div>
          {onAck && (
            <div className="grid gap-1.5">
              {!e.acked && <button className="ui-btn" onClick={() => onAck(false)}>Принял, иду в укрытие</button>}
              <button className="ui-btn ui-btn-danger" onClick={() => onAck(true)}><ShieldCheck className="w-4 h-4" /> Я в укрытии</button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
