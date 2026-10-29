/**
 * ============================================================================
 * ТРЕВОГА AOG НА ЭКРАНЕ ИНЖЕНЕРА (AOG ALARM)
 * ----------------------------------------------------------------------------
 * AOG (Aircraft On Ground) — борт не может вылететь. Такой вызов не должен
 * теряться среди обычных сообщений: экран целиком становится тревогой с
 * сиреной и вибрацией, пока инженер не ответит. Обратный отсчёт показывает,
 * сколько осталось до передачи вызова другому и эскалации диспетчеру.
 * ============================================================================
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Volume2 } from 'lucide-react';
import type { CrewNotification } from '../types';
import { RoutePreview } from './EngineerFeed';
import { AOG_REPLY_TIMEOUT_SEC } from '../core/replyTimeouts';
import { AlarmSound } from '../services/alarmSound';
import { isNativeApp } from '../services/nativeShell';

/** Тревога нужна, пока AOG-вызов ждёт ответа этого инженера */
export function isAogAlarm(n: Pick<CrewNotification, 'status' | 'priority'> | undefined | null): boolean {
  return !!n && n.status === 'SENT' && n.priority === 'AOG';
}

/** Ключ пометки «вызов стал AOG»: по нему тревога снимается кнопкой «Понял» и не звучит снова */
export const aogNoticeKey = (n: Pick<CrewNotification, 'id' | 'aogRaisedAtSimSec'>) => `${n.id}@${n.aogRaisedAtSimSec}`;

/** Принятый вызов стал AOG по объявлению другого — тревога, пока инженер не нажал «Понял» */
export function isAogRaisedNotice(
  n: Pick<CrewNotification, 'id' | 'status' | 'priority' | 'aogRaisedAtSimSec'> | undefined | null,
  acknowledged: ReadonlySet<string>
): boolean {
  return !!n && n.status === 'ACCEPTED' && n.priority === 'AOG' && n.aogRaisedAtSimSec != null && !acknowledged.has(aogNoticeKey(n));
}

/** Сколько сим-секунд осталось до передачи вызова другому (не меньше нуля) */
export function aogSecondsLeft(n: Pick<CrewNotification, 'sentAtSimSec'>, simClockSec: number): number {
  return Math.max(0, Math.ceil(AOG_REPLY_TIMEOUT_SEC - (simClockSec - n.sentAtSimSec)));
}

/**
 * Звук тревоги: разблокируется нажатием, дальше включается и выключается сам
 * вместе с тревогой.
 */
export function useAogAlarmSound(active: boolean) {
  const soundRef = useRef<AlarmSound | null>(null);
  if (!soundRef.current) soundRef.current = new AlarmSound();
  const [enabled, setEnabled] = useState(false);

  const enable = useCallback(async () => {
    const ok = await soundRef.current!.unlock();
    setEnabled(ok);
  }, []);

  useEffect(() => {
    const s = soundRef.current!;
    if (active) s.start(); else s.stop();
  }, [active, enabled]);

  useEffect(() => () => soundRef.current?.stop(), []);

  // Android-приложение разрешает звук без нажатия: сирена готова сразу после входа
  useEffect(() => { if (isNativeApp()) void enable(); }, [enable]);

  return { soundEnabled: enabled, enableSound: enable };
}

interface Props {
  notification: CrewNotification;
  simClockSec: number;
  position?: { x: number; y: number };
  soundEnabled: boolean;
  onEnableSound: () => void;
  onRespond: (notificationId: string, accept: boolean) => void;
}

export const AogAlarm: React.FC<Props> = ({ notification: n, simClockSec, position, soundEnabled, onEnableSound, onRespond }) => {
  const left = aogSecondsLeft(n, simClockSec);
  const isVehicle = /авто|машин|автопарк/i.test(n.vehicleLabel);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-center overflow-y-auto"
      style={{ background: '#7f1d1d', color: '#fff' }}
      role="alertdialog"
      aria-modal="true"
      aria-label={`Тревога AOG: стоянка ${n.standLabel}`}
    >
      {/* Пульсирующий фон — тревогу видно боковым зрением */}
      <div className="absolute inset-0 animate-pulse pointer-events-none" style={{ background: '#dc2626', opacity: 0.55 }} />
      <div className="relative w-full max-w-[520px] px-5 py-6 flex flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <AlertTriangle className="w-8 h-8 shrink-0" />
          <div>
            <div className="text-[22px] font-black tracking-wide leading-none">AOG</div>
            <div className="text-[13px] opacity-90">Борт не может вылететь. Нужен ответ сейчас.</div>
          </div>
          <div className="ml-auto text-right">
            <div className="num text-[30px] font-black leading-none">{left}</div>
            <div className="text-[11px] opacity-85">сек до передачи</div>
          </div>
        </div>

        <div className="rounded-2xl p-4 space-y-2" style={{ background: 'rgba(0,0,0,.28)' }}>
          <div className="flex items-baseline gap-2">
            <span className="num text-[44px] font-black leading-none">{n.standLabel.replace(/^Стоянка\s*/i, '')}</span>
            <span className="text-[14px] opacity-90">{n.aircraftType.split(' (')[0]}</span>
          </div>
          <div className="text-[16px] font-semibold">{n.defectLabel}</div>
          <div className="text-[13px] opacity-90">
            {n.etaMinutes} мин · {Math.round(n.distanceMeters)} м · {isVehicle ? 'на машине' : 'пешком'} · старт: {n.startLocationText}
          </div>
          {n.partNote && <div className="text-[13px] font-semibold">{n.partNote}</div>}
          <RoutePreview waypoints={n.waypoints} position={position} />
        </div>

        {!soundEnabled && (
          <button
            className="rounded-xl py-3 text-[14px] font-semibold flex items-center justify-center gap-2"
            style={{ background: 'rgba(255,255,255,.16)', border: '1px solid rgba(255,255,255,.4)' }}
            onClick={onEnableSound}
          >
            <Volume2 className="w-4 h-4" /> Включить звук тревоги
          </button>
        )}

        <button
          className="rounded-2xl py-5 text-[22px] font-black flex items-center justify-center gap-2"
          style={{ background: '#16a34a', color: '#fff' }}
          onClick={() => onRespond(n.id, true)}
        >
          <Check className="w-7 h-7" /> Принял, выезжаю
        </button>
        <button
          className="rounded-2xl py-3 text-[15px] font-semibold"
          style={{ background: 'transparent', color: '#fff', border: '2px solid rgba(255,255,255,.7)' }}
          onClick={() => onRespond(n.id, false)}
        >
          Не могу
        </button>
        <p className="text-[12px] opacity-85 text-center">
          Без ответа вызов перейдёт другому сотруднику, диспетчер получит эскалацию.
        </p>
      </div>
    </div>
  );
};

const ACKS_KEY = 'lineops.aogAcks';

/** Какие пометки «стал AOG» инженер уже подтвердил: помнится на устройстве, чтобы тревога не возвращалась */
export function useAogNoticeAcks() {
  const [acks, setAcks] = useState<ReadonlySet<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(ACKS_KEY) || '[]') as string[]); } catch { return new Set(); }
  });
  const ack = useCallback((key: string) => {
    setAcks(prev => {
      const next = new Set(prev).add(key);
      try { localStorage.setItem(ACKS_KEY, JSON.stringify([...next].slice(-50))); } catch { /* без хранилища */ }
      return next;
    });
  }, []);
  return { acks, ack };
}

/** Баннер у инженера: его принятый вызов стал AOG по объявлению другого. Тревога звучит, пока не нажато «Понял» */
export const AogRaisedBanner: React.FC<{ notification: CrewNotification; onAck: () => void }> = ({ notification, onAck }) => (
  <div className="mx-3 mt-3 rounded-xl p-3 space-y-2" role="alert" style={{ background: 'var(--danger-soft)', border: '2px solid var(--danger)' }}>
    <div className="text-[14px] font-bold" style={{ color: 'var(--danger)' }}>AOG · стоянка {notification.standLabel.replace(/^Стоянка\s*/i, '')}</div>
    <div className="text-[12.5px] leading-snug" style={{ color: 'var(--text-2)' }}>
      Ваш вызов стал AOG: борт не может вылететь. Объявил {notification.aogRaisedBy ?? 'диспетчер'}.
    </div>
    <button className="ui-btn ui-btn-danger w-full" onClick={onAck}>Понял</button>
  </div>
);

