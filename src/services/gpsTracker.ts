/**
 * Геопозиция с телефона инженера. На аэродроме точка берётся как есть. Вне аэродрома (показ не на
 * перроне) телефон двигает инженера от места на карте, где он был при первой точке: смещение настоящее,
 * место условное, и экран об этом говорит. Модуль считает только координаты, отправка — у приложения.
 */
import { insideMap, latLonToMap } from '../constants/svo/geo';
import { VDNKH_CONNECTIONS } from '../constants/vdnkh';

export interface GpsFix {
  x: number;
  y: number;
  accuracyM: number;
  /** Точка условная: телефон вне аэродрома */
  relative: boolean;
  /** Скачок с нечеловеческой скоростью */
  jumpDetected?: boolean;
  jumpSpeed?: number;
}

/**
 * Ортогональная проекция (snapping) точки на ребро дорожного графа ВДНХ.
 * Поддерживает directional map-matching: ребра, перпендикулярные курсу движения, пенализируются.
 */
export function snapToVdnkhRoads(pt: { x: number; y: number }, headingRad?: number, maxDistM = 28.0): { x: number; y: number } {
  let bestScore = Infinity;
  let bestPt = pt;
  for (const c of VDNKH_CONNECTIONS) {
    if (!c.points || c.points.length < 2) continue;
    for (let i = 0; i < c.points.length - 1; i++) {
      const a = c.points[i];
      const b = c.points[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq === 0) continue;
      const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
      const qx = a.x + t * dx;
      const qy = a.y + t * dy;
      const distM = Math.hypot((pt.x - qx) * 40.0, (pt.y - qy) * 28.0);
      if (distM > maxDistM) continue;

      let penalty = 1.0;
      if (headingRad !== undefined && Number.isFinite(headingRad)) {
        const segAng = Math.atan2((b.y - a.y) * 28.0, (b.x - a.x) * 40.0);
        let diff = Math.abs(headingRad - segAng);
        while (diff > Math.PI) diff -= Math.PI;
        diff = Math.abs(diff);
        if (diff > Math.PI / 2) diff = Math.PI - diff;
        // Ребро сильно отклоняется от вектора движения (> 50 град)
        if (diff > (50 * Math.PI) / 180) {
          penalty = 2.1;
        }
      }

      const score = distM * penalty;
      if (score < bestScore) {
        bestScore = score;
        bestPt = { x: qx, y: qy };
      }
    }
  }
  return bestPt;
}

export class GpsMapper {
  private anchor: { lat0: number; lon0: number; startX: number; startY: number } | null = null;
  private anchorPt: { dx: number; dy: number } | null = null;
  private filteredDisp: { north: number; east: number } | null = null;
  private lastMapped: { x: number; y: number } | null = null;
  private lastFixTimeMs: number | null = null;
  private readonly toMap: (lat: number, lon: number) => { x: number; y: number };
  private readonly isInside: (p: { x: number; y: number }) => boolean;
  private readonly shouldSnap: boolean;
  private readonly sensitivity: number;
  private readonly isVdnkh: boolean;

  constructor(
    toMap?: (lat: number, lon: number) => { x: number; y: number },
    isInside?: (p: { x: number; y: number }) => boolean,
    shouldSnap = false,
    sensitivity = 1.0,
    isVdnkh = false
  ) {
    this.toMap = toMap || latLonToMap;
    this.isInside = isInside || insideMap;
    this.shouldSnap = shouldSnap;
    this.sensitivity = sensitivity;
    this.isVdnkh = isVdnkh;
  }

  reset() {
    this.anchor = null;
    this.anchorPt = null;
    this.filteredDisp = null;
    this.lastMapped = null;
    this.lastFixTimeMs = null;
  }

  /** current — где инженер на карте сейчас: нужно только для привязки вне аэродрома */
  map(lat: number, lon: number, accuracyM: number, current: { x: number; y: number }, timeMs?: number): GpsFix {
    // Отсечение нулевых координат и невалидных чисел (Null Island)
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (Math.abs(lat) < 1e-5 && Math.abs(lon) < 1e-5)) {
      return { x: current.x, y: current.y, accuracyM, relative: true };
    }
    // Отсечение выбросов GPS: точность хуже 350 м отбрасывается
    if (accuracyM > 350) {
      if (this.lastMapped) return { ...this.lastMapped, accuracyM, relative: true };
      return { x: current.x, y: current.y, accuracyM, relative: true };
    }

    // Защита от резких скачков со сверхчеловеческой скоростью (> 16 м/с = 57.6 км/ч)
    if (timeMs !== undefined && this.lastMapped && this.lastFixTimeMs !== null) {
      const dtSec = (timeMs - this.lastFixTimeMs) / 1000;
      if (dtSec > 0.05) {
        let approxDistM = 0;
        const targetPt = this.toMap(lat, lon);
        if (this.isInside(targetPt)) {
          const scaleX = this.isVdnkh ? 22.0 : 40.0;
          const scaleY = this.isVdnkh ? 15.4 : 28.0;
          approxDistM = Math.hypot((targetPt.x - this.lastMapped.x) * scaleX, (targetPt.y - this.lastMapped.y) * scaleY);
        } else if (this.anchor) {
          const rawNorth = (lat - this.anchor.lat0) * 110540.0;
          const rawEast = (lon - this.anchor.lon0) * (Math.cos((lat * Math.PI) / 180) * 111320.0);
          approxDistM = Math.hypot(rawNorth - (this.filteredDisp?.north ?? 0), rawEast - (this.filteredDisp?.east ?? 0));
        }
        const speed = approxDistM / dtSec;
        if (speed > 16.0 && approxDistM > 10.0) {
          return { ...this.lastMapped, accuracyM, relative: true, jumpDetected: true, jumpSpeed: speed };
        }
      }
    }
    if (timeMs !== undefined) this.lastFixTimeMs = timeMs;
    let p = this.toMap(lat, lon);
    if (this.isInside(p)) {
      this.anchor = null;
      this.filteredDisp = null;
      if (this.shouldSnap) p = snapToVdnkhRoads(p);
      // Сглаживание дрожания внутри карты: вес измерения обратно пропорционален accuracyM
      if (this.lastMapped) {
        const dx = p.x - this.lastMapped.x;
        const dy = p.y - this.lastMapped.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.11) {
          p = { ...this.lastMapped };
        } else {
          // Вес точности: при 4м вес ~0.82, при 24м вес ~0.42
          const accWeight = Math.max(0.28, Math.min(0.88, 1.0 - (accuracyM / 42.0) * 0.6));
          const stepWeight = Math.min(1.0, 0.38 + (dist / 2.0) * 0.62);
          const alpha = accWeight * stepWeight;
          p = {
            x: Math.round((this.lastMapped.x + dx * alpha) * 1000) / 1000,
            y: Math.round((this.lastMapped.y + dy * alpha) * 1000) / 1000
          };
          this.lastMapped = p;
        }
      } else {
        this.lastMapped = p;
      }
      return { ...p, accuracyM, relative: false };
    }

    // Вне аэродрома:
    if (!this.isVdnkh) {
      if (!this.anchorPt) {
        this.anchorPt = { dx: current.x - p.x, dy: current.y - p.y };
        this.lastMapped = { x: current.x, y: current.y };
        return { x: current.x, y: current.y, accuracyM, relative: true };
      }
      const x = Math.max(0, Math.min(100, Math.round((p.x + this.anchorPt.dx) * 1000) / 1000));
      const y = Math.max(0, Math.min(100, Math.round((p.y + this.anchorPt.dy) * 1000) / 1000));
      this.lastMapped = { x, y };
      return { x, y, accuracyM, relative: true };
    }

    // Вне аэродрома на ВДНХ: относительное смещение от точки привязки с адаптивным демпфированием шума
    if (!this.anchor || !this.filteredDisp) {
      this.anchor = { lat0: lat, lon0: lon, startX: current.x, startY: current.y };
      this.filteredDisp = { north: 0, east: 0 };
      this.lastMapped = { x: current.x, y: current.y };
      return { x: current.x, y: current.y, accuracyM, relative: true };
    }

    const rawNorth = (lat - this.anchor.lat0) * 110540.0;
    const rawEast = (lon - this.anchor.lon0) * (Math.cos((lat * Math.PI) / 180) * 111320.0);

    const dNorth = rawNorth - this.filteredDisp.north;
    const dEast = rawEast - this.filteredDisp.east;
    const distChange = Math.hypot(dNorth, dEast);

    // Шумовой порог (deadband): естественное дрожание GPS на месте (0.45м)
    // Квадратичное демпфирование мелких флуктуаций устраняет дрожание без потери чувствительности
    const deadband = 0.48;
    let factor = 1.0;
    if (distChange < deadband) {
      factor = (distChange / deadband) ** 2;
    }

    // Адаптивное сглаживание: на быстрых шагах отклик мгновенный, на мелких — плавная фильтрация
    const alpha = Math.min(1.0, 0.42 + Math.min(0.58, (distChange / 1.7) * 0.58));
    this.filteredDisp.north += dNorth * factor * alpha;
    this.filteredDisp.east += dEast * factor * alpha;

    const mPerPctX = this.isVdnkh ? 16.0 : 40.0;
    const mPerPctY = this.isVdnkh ? 11.2 : 28.0;

    const dxPct = (this.filteredDisp.east / mPerPctX) * this.sensitivity;
    const dyPct = (-this.filteredDisp.north / mPerPctY) * this.sensitivity;

    let x = Math.max(1, Math.min(99, Math.round((this.anchor.startX + dxPct) * 1000) / 1000));
    let y = Math.max(1, Math.min(99, Math.round((this.anchor.startY + dyPct) * 1000) / 1000));

    if (this.shouldSnap) {
      const snapped = snapToVdnkhRoads({ x, y });
      this.lastMapped = snapped;
      return { ...snapped, accuracyM, relative: true };
    }

    this.lastMapped = { x, y };
    return { x, y, accuracyM, relative: true };
  }
}

export type GpsProblem = 'denied' | 'off' | 'lost' | 'insecure' | 'none';

interface GpsWindow {
  LineOpsNative?: { startGps?: () => void; stopGps?: () => void };
  __lineopsGps?: (lat: number, lon: number, accuracy: number, speed?: number, bearing?: number, timeMs?: number) => void;
  __lineopsGpsProblem?: (code: GpsProblem) => void;
}

/**
 * Источник точек: в Android-приложении — само приложение (сайт идёт по HTTP, WebView геопозицию не отдаст),
 * в браузере — стандартный API, ему нужен HTTPS. Возвращает функцию остановки.
 */
export function watchGps(
  onFix: (lat: number, lon: number, accuracy: number, speed?: number, bearing?: number, timeMs?: number) => void,
  onProblem: (p: GpsProblem) => void
): () => void {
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

  let watchId: number | null = null;
  let fallbackId: number | null = null;
  let active = true;

  const handleFix = (p: GeolocationPosition) => {
    if (!active) return;
    const lat = p.coords.latitude;
    const lon = p.coords.longitude;
    const acc = p.coords.accuracy;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (Math.abs(lat) < 1e-5 && Math.abs(lon) < 1e-5) return;
    if (acc > 350) return; // Отсекаем грубые сотовые вышки (>350 м)
    onFix(lat, lon, acc, p.coords.speed ?? 0, p.coords.heading ?? 0, p.timestamp);
  };

  const startFallback = () => {
    if (!active || fallbackId !== null) return;
    fallbackId = navigator.geolocation.watchPosition(
      handleFix,
      e => {
        if (!active) return;
        onProblem(e.code === e.PERMISSION_DENIED ? 'denied' : 'lost');
      },
      { enableHighAccuracy: false, maximumAge: 10000, timeout: 20000 }
    );
  };

  watchId = navigator.geolocation.watchPosition(
    handleFix,
    e => {
      if (!active) return;
      if (e.code === e.PERMISSION_DENIED) {
        onProblem('denied');
        return;
      }
      // При таймауте спутников в помещении переключаемся на гибридное позиционирование (Wi-Fi/Network)
      startFallback();
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
  );

  return () => {
    active = false;
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    if (fallbackId !== null) navigator.geolocation.clearWatch(fallbackId);
  };
}
