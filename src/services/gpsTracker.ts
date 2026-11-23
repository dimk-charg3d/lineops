/**
 * Геопозиция с телефона инженера. На аэродроме точка берётся как есть. Вне аэродрома (показ не на
 * перроне) телефон двигает инженера от места на карте, где он был при первой точке: смещение настоящее,
 * место условное, и экран об этом говорит. Модуль считает только координаты, отправка — у приложения.
 */
import { insideMap, latLonToMap } from '../constants/svo/geo';
import { VDNKH_CONNECTIONS } from '../constants/vdnkh';

export interface GpsFix { x: number; y: number; accuracyM: number; /** Точка условная: телефон вне аэродрома */ relative: boolean }

/**
 * Ортогональная проекция (snapping) точки на ближайшее ребро из 325 дорог графа ВДНХ.
 */
export function snapToVdnkhRoads(pt: { x: number; y: number }): { x: number; y: number } {
  let bestD = Infinity;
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
      const distSq = (pt.x - qx) * (pt.x - qx) + (pt.y - qy) * (pt.y - qy);
      if (distSq < bestD) {
        bestD = distSq;
        bestPt = { x: qx, y: qy };
      }
    }
  }
  return bestPt;
}

export class GpsMapper {
  private anchor: { lat0: number; lon0: number; startX: number; startY: number } | null = null;
  private filteredDisp: { north: number; east: number } | null = null;
  private lastMapped: { x: number; y: number } | null = null;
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
    isVdnkh = true
  ) {
    this.toMap = toMap || latLonToMap;
    this.isInside = isInside || insideMap;
    this.shouldSnap = shouldSnap;
    this.sensitivity = sensitivity;
    this.isVdnkh = isVdnkh;
  }

  reset() {
    this.anchor = null;
    this.filteredDisp = null;
    this.lastMapped = null;
  }

  /** current — где инженер на карте сейчас: нужно только для привязки вне аэродрома */
  map(lat: number, lon: number, accuracyM: number, current: { x: number; y: number }): GpsFix {
    // Отсечение нулевых координат и невалидных чисел (Null Island)
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (Math.abs(lat) < 1e-5 && Math.abs(lon) < 1e-5)) {
      return { x: current.x, y: current.y, accuracyM, relative: true };
    }
    // Отсечение выбросов GPS: точность хуже 35 м отбрасывается
    if (accuracyM > 35) {
      return { x: current.x, y: current.y, accuracyM, relative: true };
    }
    // Высокочувствительный режим: усиливает каждое мелкое смещение в sensitivity раз
    if (this.sensitivity > 1.0) {
      if (!this.anchor || !this.filteredDisp) {
        this.anchor = { lat0: lat, lon0: lon, startX: current.x, startY: current.y };
        this.filteredDisp = { north: 0, east: 0 };
        return { x: current.x, y: current.y, accuracyM, relative: true };
      }

      const rawNorth = (lat - this.anchor.lat0) * 110540.0;
      const rawEast = (lon - this.anchor.lon0) * (Math.cos((lat * Math.PI) / 180) * 111320.0);

      const dNorth = rawNorth - this.filteredDisp.north;
      const dEast = rawEast - this.filteredDisp.east;
      const distChange = Math.hypot(dNorth, dEast);

      // Шумовой порог (deadband): естественное дрожание GPS на месте (0.3-0.6м)
      // Квадратичное демпфирование мелких флуктуаций устраняет дрожание без потери чувствительности
      const deadband = 0.55;
      let factor = 1.0;
      if (distChange < deadband) {
        factor = (distChange / deadband) ** 2;
      }

      // Адаптивное сглаживание: на быстрых шагах отклик мгновенный, на мелких — плавная фильтрация
      const alpha = Math.min(1.0, 0.45 + Math.min(0.55, (distChange / 1.8) * 0.55));
      this.filteredDisp.north += dNorth * factor * alpha;
      this.filteredDisp.east += dEast * factor * alpha;

      const mPerPctX = this.isVdnkh ? 16.0 : 40.0;
      const mPerPctY = this.isVdnkh ? 11.2 : 28.0;

      const dxPct = (this.filteredDisp.east / mPerPctX) * this.sensitivity;
      const dyPct = (-this.filteredDisp.north / mPerPctY) * this.sensitivity;

      const x = Math.max(1, Math.min(99, Math.round((this.anchor.startX + dxPct) * 1000) / 1000));
      const y = Math.max(1, Math.min(99, Math.round((this.anchor.startY + dyPct) * 1000) / 1000));

      return { x, y, accuracyM, relative: true };
    }

    let p = this.toMap(lat, lon);
    if (this.isInside(p)) {
      this.anchor = null;
      if (this.shouldSnap) p = snapToVdnkhRoads(p);
      // Сглаживание дрожания внутри карты: мёртвая зона 0.2% (~2.5м) и фильтр шагов
      if (this.lastMapped) {
        const dx = p.x - this.lastMapped.x;
        const dy = p.y - this.lastMapped.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.25) {
          p = { ...this.lastMapped };
        } else {
          const alpha = Math.min(1.0, 0.4 + (dist / 2.0) * 0.6);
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

    if (!this.anchor) {
      this.anchor = { lat0: lat, lon0: lon, startX: current.x, startY: current.y };
      return { x: current.x, y: current.y, accuracyM, relative: true };
    }

    const p0 = this.toMap(this.anchor.lat0, this.anchor.lon0);
    let x = Math.max(0, Math.min(100, current.x + (p.x - p0.x)));
    let y = Math.max(0, Math.min(100, current.y + (p.y - p0.y)));

    if (this.shouldSnap) {
      const snapped = snapToVdnkhRoads({ x, y });
      return { ...snapped, accuracyM, relative: true };
    }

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
  const id = navigator.geolocation.watchPosition(
    p => {
      const lat = p.coords.latitude;
      const lon = p.coords.longitude;
      const acc = p.coords.accuracy;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      if (Math.abs(lat) < 1e-5 && Math.abs(lon) < 1e-5) return;
      if (acc > 35) return; // Отсекаем грубые точки сотовых вышек
      onFix(lat, lon, acc, p.coords.speed ?? 0, p.coords.heading ?? 0, p.timestamp);
    },
    e => onProblem(e.code === e.PERMISSION_DENIED ? 'denied' : 'lost'),
    { enableHighAccuracy: true, maximumAge: 1500, timeout: 15000 }
  );
  return () => navigator.geolocation.clearWatch(id);
}
