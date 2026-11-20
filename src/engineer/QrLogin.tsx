/**
 * Вход по QR-коду сотрудника: тот же код, что в карточке сотрудника в диспетчерской
 * (ссылка в бота t.me/…?start=K7Q2_B1-07). Камера телефона читает код, приложение
 * подставляет смену и сотрудника — остаётся PIN.
 *
 * Высокоточный авиационный сканер: аппаратный BarcodeDetector + программный jsQR,
 * поддержка фонарика (torch), загрузка QR из галереи, звуковая/тактильная индикация.
 */
import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { X, Zap, ZapOff, Image as ImageIcon, CheckCircle2, AlertTriangle, Scan } from 'lucide-react';

declare global {
  interface Window {
    BarcodeDetector?: {
      new (options?: { formats: string[] }): {
        detect: (image: ImageBitmapSource) => Promise<Array<{ rawValue: string }>>;
      };
      getSupportedFormats?: () => Promise<string[]>;
    };
  }
}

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
      ...(pin && /^\d{1,8}$/.test(pin.trim()) ? { pin: pin.trim() } : {})
    };
  }
  return null;
}

function playScanBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1760, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.18, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
  } catch {
    /* аудио недоступно */
  }
}

export const QrLogin: React.FC<{
  onResult: (r: { room: string; workerId: string; pin?: string }) => void;
  onClose: () => void;
}> = ({ onResult, onClose }) => {
  const video = useRef<HTMLVideoElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [lockedDetails, setLockedDetails] = useState<string | null>(null);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    let alive = true;
    let animId = 0;
    let lastScanTime = 0;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    let detector: InstanceType<NonNullable<typeof window.BarcodeDetector>> | null = null;
    if (typeof window.BarcodeDetector === 'function') {
      try {
        detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch {
        detector = null;
      }
    }

    const handleSuccess = (parsed: { room: string; workerId: string; pin?: string }) => {
      alive = false;
      setLocked(true);
      setLockedDetails(`${parsed.room} · ${parsed.workerId.toUpperCase()}`);
      playScanBeep();
      try {
        navigator.vibrate?.([40, 50, 40]);
      } catch {
        /* без вибро */
      }
      setTimeout(() => {
        onResult(parsed);
      }, 350);
    };

    const processText = (text: string) => {
      const parsed = parseWorkerQr(text);
      if (parsed) {
        handleSuccess(parsed);
        return true;
      }
      setError('Это не QR сотрудника смены. Нужен код из карточки в диспетчерской.');
      return false;
    };

    const scanFrame = async () => {
      if (!alive) return;
      const v = video.current;
      const now = performance.now();

      if (v && v.readyState >= 2 && now - lastScanTime >= 80) {
        lastScanTime = now;

        // 1. Аппаратный BarcodeDetector (GPU/NPU, мгновенно)
        if (detector) {
          try {
            const barcodes = await detector.detect(v);
            if (barcodes && barcodes.length > 0 && barcodes[0].rawValue) {
              if (processText(barcodes[0].rawValue)) return;
            }
          } catch {
            // fallback к программному jsQR
          }
        }

        // 2. Программный jsQR с адаптивным разрешением
        if (alive && ctx) {
          const maxDim = Math.max(v.videoWidth, v.videoHeight);
          if (maxDim > 0) {
            const k = Math.min(1, 560 / maxDim);
            canvas.width = Math.round(v.videoWidth * k);
            canvas.height = Math.round(v.videoHeight * k);
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
            if (code && code.data) {
              if (processText(code.data)) return;
            }
          }
        }
      }

      if (alive) {
        animId = requestAnimationFrame(scanFrame);
      }
    };

    navigator.mediaDevices?.getUserMedia({
      video: {
        facingMode: 'environment',
        width: { ideal: 1280 },
        height: { ideal: 720 }
      },
      audio: false
    })
      .then(s => {
        streamRef.current = s;
        if (!alive) {
          s.getTracks().forEach(t => t.stop());
          return;
        }

        const track = s.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as { torch?: boolean };
          if (caps && caps.torch) {
            setTorchAvailable(true);
          }
        }

        if (video.current) {
          video.current.srcObject = s;
          void video.current.play().catch(() => undefined);
        }
        animId = requestAnimationFrame(scanFrame);
      })
      .catch(() => {
        setError('Нет доступа к камере: разрешите камеру в настройках приложения.');
      });

    return () => {
      alive = false;
      cancelAnimationFrame(animId);
      streamRef.current?.getTracks().forEach(t => t.stop());
    };
  }, [onResult]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      const next = !torchOn;
      await (track as unknown as { applyConstraints: (c: unknown) => Promise<void> }).applyConstraints({
        advanced: [{ torch: next }]
      });
      setTorchOn(next);
    } catch {
      // ошибка фонарика
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);

    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(data.data, data.width, data.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) {
        const parsed = parseWorkerQr(code.data);
        if (parsed) {
          setLocked(true);
          setLockedDetails(`${parsed.room} · ${parsed.workerId.toUpperCase()}`);
          playScanBeep();
          setTimeout(() => onResult(parsed), 350);
          return;
        }
      }
      setError('В выбранном изображении не найден QR-код сотрудника смены.');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setError('Не удалось загрузить изображение.');
    };
    img.src = url;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col select-none overflow-hidden"
      style={{ background: '#020617', fontFamily: 'var(--font-sans, system-ui)' }}
      role="dialog"
      aria-label="Вход по QR-коду"
    >
      <style>{`
        @keyframes hud-scanline {
          0% { top: 4%; opacity: 0.9; }
          50% { top: 96%; opacity: 0.9; }
          100% { top: 4%; opacity: 0.9; }
        }
        @keyframes hud-radar {
          0% { transform: scale(0.95); opacity: 0.8; }
          50% { transform: scale(1.05); opacity: 0.3; }
          100% { transform: scale(0.95); opacity: 0.8; }
        }
      `}</style>

      {/* Верхняя панель управления */}
      <div className="relative z-20 flex items-center justify-between px-4 py-3.5 bg-black/60 backdrop-blur-md border-b border-sky-500/20 text-white">
        <div className="flex items-center gap-2">
          <div className="w-2.5 h-2.5 rounded-full bg-sky-400 animate-pulse" />
          <span className="text-[13px] font-mono tracking-wider uppercase text-sky-200">
            {locked ? 'МЕТКА ЗАХВАЧЕНА' : 'ПОИСК QR-МЕТКИ'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {torchAvailable && (
            <button
              type="button"
              className={`p-2 rounded-lg border transition-all ${torchOn ? 'bg-amber-500/20 border-amber-400 text-amber-300 shadow-[0_0_12px_rgba(251,191,36,0.4)]' : 'bg-white/5 border-white/10 text-white hover:bg-white/10'}`}
              onClick={toggleTorch}
              title={torchOn ? 'Выключить фонарик' : 'Включить фонарик'}
              aria-label="Фонарик"
            >
              {torchOn ? <Zap size={18} className="fill-amber-400" /> : <ZapOff size={18} />}
            </button>
          )}

          <input
            type="file"
            ref={fileInput}
            accept="image/*"
            className="hidden"
            onChange={handleFileSelect}
          />
          <button
            type="button"
            className="p-2 rounded-lg bg-white/5 border border-white/10 text-white hover:bg-white/10 transition-colors"
            onClick={() => fileInput.current?.click()}
            title="Загрузить QR из фото / скриншота"
            aria-label="Загрузить из галереи"
          >
            <ImageIcon size={18} />
          </button>

          <button
            type="button"
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors ml-1"
            onClick={onClose}
            aria-label="Закрыть"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {/* Область камеры и видоискатель */}
      <div className="relative flex-1 overflow-hidden flex items-center justify-center">
        <video
          ref={video}
          className="absolute inset-0 w-full h-full object-cover"
          playsInline
          muted
        />

        {/* Радарная сетка и затемнение вокруг рамки */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background: 'radial-gradient(circle at center, transparent 38%, rgba(2, 6, 23, 0.75) 85%)'
          }}
        />

        {/* Рамка прицела видоискателя */}
        <div
          className="relative w-[72vw] h-[72vw] max-w-[310px] max-h-[310px] rounded-3xl transition-all duration-300"
          style={{
            boxShadow: '0 0 0 9999px rgba(2, 6, 23, 0.65)'
          }}
        >
          {/* 4 угловых авиационных маркера */}
          <div
            className={`absolute top-0 left-0 w-8 h-8 rounded-tl-2xl border-t-[3px] border-l-[3px] transition-colors duration-300 ${locked ? 'border-emerald-400 shadow-[0_0_15px_rgba(52,211,153,0.8)]' : 'border-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.5)]'}`}
          />
          <div
            className={`absolute top-0 right-0 w-8 h-8 rounded-tr-2xl border-t-[3px] border-r-[3px] transition-colors duration-300 ${locked ? 'border-emerald-400 shadow-[0_0_15px_rgba(52,211,153,0.8)]' : 'border-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.5)]'}`}
          />
          <div
            className={`absolute bottom-0 left-0 w-8 h-8 rounded-bl-2xl border-b-[3px] border-l-[3px] transition-colors duration-300 ${locked ? 'border-emerald-400 shadow-[0_0_15px_rgba(52,211,153,0.8)]' : 'border-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.5)]'}`}
          />
          <div
            className={`absolute bottom-0 right-0 w-8 h-8 rounded-br-2xl border-b-[3px] border-r-[3px] transition-colors duration-300 ${locked ? 'border-emerald-400 shadow-[0_0_15px_rgba(52,211,153,0.8)]' : 'border-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.5)]'}`}
          />

          {/* Центральное перекрестие */}
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-25">
            <div className="w-6 h-[1.5px] bg-sky-400" />
            <div className="h-6 w-[1.5px] bg-sky-400 absolute" />
          </div>

          {/* Лазерная сканирующая линия */}
          {!locked && (
            <div
              className="absolute left-3 right-3 h-[2px] pointer-events-none"
              style={{
                background: 'linear-gradient(90deg, transparent, #38bdf8 25%, #38bdf8 75%, transparent)',
                boxShadow: '0 0 12px 2px rgba(56, 189, 248, 0.85)',
                animation: 'hud-scanline 2.2s ease-in-out infinite'
              }}
            />
          )}

          {/* Анимация подтверждения при захвате */}
          {locked && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-emerald-950/40 backdrop-blur-sm rounded-3xl animate-in fade-in zoom-in-95 duration-200">
              <CheckCircle2 size={56} className="text-emerald-400 animate-bounce shadow-emerald-400" />
              {lockedDetails && (
                <span className="mt-3 num font-mono text-[14px] font-bold text-emerald-200 bg-emerald-900/60 px-3 py-1 rounded-full border border-emerald-500/40">
                  {lockedDetails}
                </span>
              )}
            </div>
          )}

          {/* Телеметрия по углам видоискателя */}
          <div className="absolute -top-6 left-1 text-[10px] font-mono text-sky-400/80 tracking-wider">
            [TARGET · QR_CODE]
          </div>
          <div className="absolute -bottom-6 right-1 text-[10px] font-mono text-sky-400/80 tracking-wider">
            AI_VISION · 60FPS
          </div>
        </div>
      </div>

      {/* Нижняя информационная плашка */}
      <div className="relative z-20 px-4 py-4 bg-black/80 backdrop-blur-md border-t border-sky-500/20 text-center">
        {error ? (
          <div className="flex items-center justify-center gap-2 text-rose-300 text-[13px] bg-rose-950/40 border border-rose-500/30 px-3 py-2 rounded-xl" role="alert">
            <AlertTriangle size={16} className="shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        ) : locked ? (
          <div className="flex items-center justify-center gap-2 text-emerald-300 text-[13.5px] font-medium py-1">
            <Scan size={16} className="text-emerald-400 animate-spin" />
            <span>Код принят. Подключение к смене...</span>
          </div>
        ) : (
          <div className="text-sky-200/90 text-[13px] font-medium leading-relaxed">
            Наведите камеру на QR сотрудника в карточке на экране диспетчера
          </div>
        )}
      </div>
    </div>
  );
};
