/**
 * Вход по QR-коду сотрудника: тот же код, что в карточке сотрудника в диспетчерской
 * (ссылка в бота t.me/…?start=K7Q2_B1-07). Камера телефона читает код, приложение
 * подставляет смену и сотрудника — остаётся PIN. Декодер jsQR, без сети.
 */
import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { X } from 'lucide-react';

/** Из QR сотрудника — код смены, ID сотрудника (w-b1-07) и опциональный PIN смены; чужой QR — null */
export function parseWorkerQr(text: string): { room: string; workerId: string; pin?: string } | null {
  let start: string | null = null;
  let room: string | null = null;
  let w: string | null = null;
  let pin: string | null = null;
  try {
    const u = new URL(text.trim());
    start = u.searchParams.get('start');
    // Ссылка приложения инженера: …#/engineer?room=K7Q2&w=B1-07&pin=1234
    const hashQuery = u.hash.includes('?') ? new URLSearchParams(u.hash.slice(u.hash.indexOf('?') + 1)) : null;
    room = u.searchParams.get('room') ?? hashQuery?.get('room') ?? null;
    w = u.searchParams.get('w') ?? hashQuery?.get('w') ?? null;
    pin = u.searchParams.get('pin') ?? hashQuery?.get('pin') ?? null;
  } catch {
    start = text.trim();
  }
  if (start) {
    const m = start.match(/^([A-Z0-9]{4})_([A-Z0-9]+-[A-Z0-9]+)(?:_([0-9]+))?$/i);
    if (m) {
      return {
        room: m[1].toUpperCase(),
        workerId: `w-${m[2].toLowerCase()}`,
        ...(m[3] ? { pin: m[3] } : {})
      };
    }
    return null;
  }
  if (room && w && /^[A-Z0-9]{4}$/i.test(room) && (/^[A-Z0-9]+-[A-Z0-9]+$/i.test(w) || /^w-[A-Z0-9]+-[A-Z0-9]+$/i.test(w))) {
    return {
      room: room.toUpperCase(),
      workerId: `w-${w.replace(/^w-/i, '').toLowerCase()}`,
      ...(pin ? { pin: pin.trim() } : {})
    };
  }
  return null;
}

export const QrLogin: React.FC<{ onResult: (r: { room: string; workerId: string; pin?: string }) => void; onClose: () => void }> = ({ onResult, onClose }) => {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let alive = true;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const scan = () => {
      const v = video.current;
      if (!alive || !v || !ctx || v.readyState < 2) return;
      // Достаточно 480 px по длинной стороне: так кадр читается быстро и на слабом телефоне
      const k = Math.min(1, 480 / Math.max(v.videoWidth, v.videoHeight));
      canvas.width = Math.round(v.videoWidth * k);
      canvas.height = Math.round(v.videoHeight * k);
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (!code) return;
      const parsed = parseWorkerQr(code.data);
      if (parsed) { alive = false; onResult(parsed); }
      else setError('Это не QR сотрудника смены. Он в карточке сотрудника в диспетчерской.');
    };
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then(s => {
        stream = s;
        if (!alive) { s.getTracks().forEach(t => t.stop()); return; }
        if (video.current) { video.current.srcObject = s; void video.current.play().catch(() => undefined); }
        timer = window.setInterval(scan, 250);
      })
      .catch(() => setError('Нет доступа к камере: разрешите её в настройках приложения.'));
    return () => { alive = false; window.clearInterval(timer); stream?.getTracks().forEach(t => t.stop()); };
  }, [onResult]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: '#000' }} role="dialog" aria-label="Вход по QR-коду">
      <div className="flex items-center justify-between px-4 py-3" style={{ color: '#fff' }}>
        <span className="text-[15px] font-semibold">Наведите на QR сотрудника</span>
        <button type="button" className="ui-btn" onClick={onClose} aria-label="Закрыть"><X size={16} /></button>
      </div>
      <div className="relative flex-1 overflow-hidden">
        <video ref={video} className="absolute inset-0 w-full h-full object-cover" playsInline muted />
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[64vw] h-[64vw] max-w-[320px] max-h-[320px] rounded-2xl" style={{ boxShadow: '0 0 0 9999px rgba(0,0,0,.45)', border: '2px solid #2f6bff' }} />
      </div>
      {error && <div className="px-4 py-3 text-[13px]" style={{ color: '#ffb4ab' }} role="alert">{error}</div>}
    </div>
  );
};
