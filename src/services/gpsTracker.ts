/**
 * Геопозиция с телефона инженера. На аэродроме точка берётся как есть. Вне аэродрома (показ не на
 * перроне) телефон двигает инженера от места на карте, где он был при первой точке: смещение настоящее,
 * место условное, и экран об этом говорит. Модуль считает только координаты, отправка — у приложения.
 */
import { insideMap, latLonToMap } from '../constants/svo/geo';

export interface GpsFix { x: number; y: number; accuracyM: number; /** Точка условная: телефон вне аэродрома */ relative: boolean }

export class GpsMapper {
  private anchor: { dx: number; dy: number } | null = null;
  private readonly toMap: (lat: number, lon: number) => { x: number; y: number };
  private readonly isInside: (p: { x: number; y: number }) => boolean;

  constructor(
    toMap?: (lat: number, lon: number) => { x: number; y: number },
    isInside?: (p: { x: number; y: number }) => boolean
  ) {
    this.toMap = toMap || latLonToMap;
    this.isInside = isInside || insideMap;
  }

  /** current — где инженер на карте сейчас: нужно только для привязки вне аэродрома */
  map(lat: number, lon: number, accuracyM: number, current: { x: number; y: number }): GpsFix {
    const p = this.toMap(lat, lon);
    if (this.isInside(p)) { this.anchor = null; return { ...p, accuracyM, relative: false }; }
    if (!this.anchor) this.anchor = { dx: current.x - p.x, dy: current.y - p.y };
    return { x: Math.max(0, Math.min(100, p.x + this.anchor.dx)), y: Math.max(0, Math.min(100, p.y + this.anchor.dy)), accuracyM, relative: true };
  }
}

export type GpsProblem = 'denied' | 'off' | 'lost' | 'insecure' | 'none';

interface GpsWindow {
  LineOpsNative?: { startGps?: () => void; stopGps?: () => void };
  __lineopsGps?: (lat: number, lon: number, accuracy: number) => void;
  __lineopsGpsProblem?: (code: GpsProblem) => void;
}

/**
 * Источник точек: в Android-приложении — само приложение (сайт идёт по HTTP, WebView геопозицию не отдаст),
 * в браузере — стандартный API, ему нужен HTTPS. Возвращает функцию остановки.
 */
export function watchGps(onFix: (lat: number, lon: number, accuracy: number) => void, onProblem: (p: GpsProblem) => void): () => void {
  const w = window as unknown as GpsWindow;
  const native = w.LineOpsNative;
  if (native?.startGps) {
    w.__lineopsGps = onFix;
    w.__lineopsGpsProblem = onProblem;
    native.startGps();
    return () => { native.stopGps?.(); w.__lineopsGps = undefined; w.__lineopsGpsProblem = undefined; };
  }
  if (!window.isSecureContext) { onProblem('insecure'); return () => {}; }
  if (!navigator.geolocation) { onProblem('none'); return () => {}; }
  const id = navigator.geolocation.watchPosition(
    p => onFix(p.coords.latitude, p.coords.longitude, p.coords.accuracy),
    e => onProblem(e.code === e.PERMISSION_DENIED ? 'denied' : 'lost'),
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
  );
  return () => navigator.geolocation.clearWatch(id);
}
