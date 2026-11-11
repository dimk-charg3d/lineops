/**
 * Тревога ЧС на весь экран телефона — как у AOG: пульсирующий красный фон, сирена, укрытие
 * и маршрут до него. Держится, пока инженер не ответил «Принял, иду в укрытие» или «Я в укрытии».
 */
import React from 'react';
import { ShieldCheck, Siren } from 'lucide-react';
import type { EngineerEmergency } from '../services/engineerBridge';
import { EMERGENCY_PRESETS, pathMeters } from '../services/emergency';
import type { MapScene } from '../services/mapScene';
import { RouteNavigator } from './RouteNavigator';

export const EmergencyAlarm: React.FC<{
  emergency: EngineerEmergency;
  /** Маршрут до укрытия от ядра смены; нет — укрытие называется словами */
  route?: { x: number; y: number }[];
  position?: { x: number; y: number };
  scene?: MapScene | null;
  onAck: (sheltered: boolean) => void;
  /** Встроен в окно телефона (не на весь экран браузера) */
  embedded?: boolean;
}> = ({ emergency: e, route, position, scene, onAck, embedded }) => {
  const m = route && route.length >= 2 ? pathMeters(route) : 0;
  return (
    <div
      className={embedded ? 'absolute inset-0 z-40 flex justify-center overflow-y-auto rounded-[24px]' : 'fixed inset-0 z-50 flex justify-center overflow-y-auto'}
      style={{ background: '#7f1d1d', color: '#fff' }}
      role="alertdialog"
      aria-modal="true"
      aria-label={`ЧС: ${e.label}`}
    >
      <div className="absolute inset-0 animate-pulse pointer-events-none" style={{ background: '#dc2626', opacity: 0.55 }} />
      <div className={`relative w-full ${embedded ? 'px-4 py-4' : 'max-w-[520px] px-5 py-6'} flex flex-col gap-3.5`}>
        <div className="flex items-center gap-2.5">
          <Siren className={`${embedded ? 'w-7 h-7' : 'w-9 h-9'} shrink-0 text-white animate-pulse`} />
          <div className="min-w-0">
            <div className={`${embedded ? 'text-[18px]' : 'text-[22px]'} font-black tracking-wide leading-none`}>ЧС · {e.label}</div>
            <div className="text-[12.5px] opacity-90 truncate">{[e.reason, e.zoneText].filter(Boolean).join(' · ')}</div>
          </div>
        </div>

        <div className="rounded-2xl p-3.5 space-y-2" style={{ background: 'rgba(0,0,0,.32)' }}>
          <div className={`${embedded ? 'text-[15px]' : 'text-[18px]'} font-bold`}>{EMERGENCY_PRESETS[e.kind]?.action ?? 'Немедленно в укрытие'}</div>
          <div className="text-[14px]">Укрытие: <b className="text-[18px]">{e.shelterLabel}</b>{m > 0 ? ` · ${Math.round(m)} м` : ''}</div>
          {route && route.length >= 2 && (
            <div className="rounded-xl overflow-hidden" style={{ background: 'var(--surface)', color: 'var(--text)' }}>
              <RouteNavigator waypoints={route} position={position} destination={`Укрытие ${e.shelterLabel}`} scene={scene} moving distanceMeters={m} etaMinutes={Math.max(1, Math.round(m / 75))} />
            </div>
          )}
        </div>

        <button
          className={`rounded-2xl ${embedded ? 'py-3.5 text-[17px]' : 'py-5 text-[21px]'} font-black transition-transform active:scale-95 flex items-center justify-center gap-2.5 shadow-lg`}
          style={{ background: '#16a34a', color: '#fff' }}
          onClick={() => onAck(true)}
        >
          <ShieldCheck className={`${embedded ? 'w-5 h-5' : 'w-6 h-6'}`} /> Я в укрытии
        </button>
        <p className="text-[11.5px] opacity-85 text-center">Нажмите кнопку, когда доберётесь до безопасного помещения укрытия.</p>
      </div>
    </div>
  );
};
