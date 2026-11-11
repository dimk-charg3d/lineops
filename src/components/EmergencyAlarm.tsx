/**
 * Тревога ЧС на весь экран телефона — как у AOG: пульсирующий красный фон, сирена, укрытие
 * и маршрут до него. Держится, пока инженер не ответил «Принял, иду в укрытие» или «Я в укрытии».
 */
import React from 'react';
import { ShieldCheck, Siren, Volume2 } from 'lucide-react';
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
  soundEnabled: boolean;
  onEnableSound: () => void;
  onAck: (sheltered: boolean) => void;
  /** Встроен в окно телефона (не на весь экран браузера) */
  embedded?: boolean;
}> = ({ emergency: e, route, position, scene, soundEnabled, onEnableSound, onAck, embedded }) => {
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

        {!soundEnabled && (
          <button className="rounded-xl py-2.5 text-[13.5px] font-semibold flex items-center justify-center gap-2" style={{ background: 'rgba(255,255,255,.16)', border: '1px solid rgba(255,255,255,.4)' }} onClick={onEnableSound}>
            <Volume2 className="w-4 h-4" /> Включить звук сирены
          </button>
        )}

        <button className={`rounded-2xl ${embedded ? 'py-3.5 text-[17px]' : 'py-5 text-[21px]'} font-black transition-transform active:scale-95`} style={{ background: '#16a34a', color: '#fff' }} onClick={() => onAck(false)}>
          Принял, иду в укрытие
        </button>
        <button className="rounded-2xl py-2.5 text-[14px] font-semibold flex items-center justify-center gap-2" style={{ background: 'transparent', color: '#fff', border: '2px solid rgba(255,255,255,.7)' }} onClick={() => onAck(true)}>
          <ShieldCheck className="w-4 h-4" /> Я уже в укрытии
        </button>
        <p className="text-[11.5px] opacity-85 text-center">Диспетчер видит перекличку: без ответа вы в списке «не отвечают».</p>
      </div>
    </div>
  );
};
