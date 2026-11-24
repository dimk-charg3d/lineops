/**
 * ============================================================================
 * ПОДЛОЖКА ЖИВОЙ КАРТЫ
 * ----------------------------------------------------------------------------
 * Картинка под картой: схема аэродрома, скан плана, снимок. Ложится самым нижним
 * слоем, под дороги и стоянки, и двигается вместе с картой. По умолчанию вписана
 * в границы схемы; поправка — сдвиг, масштаб и поворот относительно этого положения,
 * поэтому «сбросить» — просто нули, а геометрия карты здесь не нужна.
 *
 * Хранится в браузере отдельно для Шереметьево и своего полигона. На сервер не
 * уходит: это вид рабочего места, а не данные смены. Большая картинка при загрузке
 * уменьшается, чтобы не тормозить карту и поместиться в хранилище.
 * ============================================================================
 */
import type { AirfieldMode } from '../types';
import { FIELD_H, FIELD_W, type Rect } from './mapScene';
import vdnkhUnderlayUrl from '../assets/underlay/vdnkh.webp';

export interface UnderlayFit {
  /** Сдвиг центра, доли ширины вписанной картинки */
  dx: number;
  dy: number;
  /** Масштаб к вписанному размеру */
  scale: number;
  /** Поворот, градусы по часовой */
  rotation: number;
}

export interface MapUnderlay {
  /** Картинка (data URL или URL ассета) */
  src: string;
  /** Размер картинки, пиксели */
  w: number;
  h: number;
  name: string;
  visible: boolean;
  opacity: number;
  fit: UnderlayFit;
  /** Подложка накрывает всё логическое поле 1000 × 700 напрямую */
  fullField?: boolean;
}

export const NO_FIT: UnderlayFit = { dx: 0, dy: 0, scale: 1, rotation: 0 };

export const VDNKH_UNDERLAY_SPAN = 2.4;

export const DEFAULT_VDNKH_UNDERLAY: MapUnderlay = {
  src: vdnkhUnderlayUrl,
  w: 2400,
  h: 1680,
  name: 'ВДНХ (ортофотоплан)',
  visible: true,
  opacity: 0.70,
  fit: NO_FIT,
  fullField: true
};

/** Длинная сторона после уменьшения, пиксели: чётко на большом экране и легко для карты */
export const UNDERLAY_MAX_SIDE = 3200;
const KEY = (mode: AirfieldMode) => `lineops.map.underlay.v1:${mode}`;
/** Картинка хранится отдельно: при подгонке и тумблере переписываются только настройки */
const IMG_KEY = (mode: AirfieldMode) => `lineops.map.underlay.img.v1:${mode}`;
const savedSrc: Partial<Record<AirfieldMode, string>> = {};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Проверка сохранённого: битое или чужое не ломает карту, а просто не показывается */
export function parseUnderlay(raw: unknown): MapUnderlay | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const isImageSrc = typeof o.src === 'string' && (
    /^data:image\/(png|jpeg|webp);base64,/.test(o.src) ||
    o.src.includes('underlay') ||
    o.src.includes('.webp') ||
    o.src.startsWith('blob:')
  );
  if (!isImageSrc) return null;
  const f = (o.fit ?? {}) as Record<string, unknown>;
  return {
    src: o.src as string,
    w: Math.max(1, num(o.w, 1)),
    h: Math.max(1, num(o.h, 1)),
    name: typeof o.name === 'string' ? o.name.slice(0, 120) : 'подложка',
    visible: o.visible !== false,
    opacity: clamp(num(o.opacity, 0.5), 0.1, 1),
    fit: { dx: clamp(num(f.dx, 0), -2, 2), dy: clamp(num(f.dy, 0), -2, 2), scale: clamp(num(f.scale, 1), 0.2, 5), rotation: clamp(num(f.rotation, 0), -180, 180) },
    fullField: o.fullField === true
  };
}

export function loadUnderlay(mode: AirfieldMode): MapUnderlay | null {
  try {
    const raw = localStorage.getItem(KEY(mode));
    const src = localStorage.getItem(IMG_KEY(mode));
    if (raw && src) {
      const u = parseUnderlay({ ...JSON.parse(raw), src });
      if (u) {
        savedSrc[mode] = u.src;
        return u;
      }
    }
    if (mode === 'VDNKH') {
      if (raw) {
        try {
          const meta = JSON.parse(raw);
          return {
            ...DEFAULT_VDNKH_UNDERLAY,
            visible: meta.visible !== false,
            opacity: typeof meta.opacity === 'number' ? meta.opacity : DEFAULT_VDNKH_UNDERLAY.opacity,
            fit: meta.fit ? { ...NO_FIT, ...meta.fit } : NO_FIT
          };
        } catch {}
      }
      return DEFAULT_VDNKH_UNDERLAY;
    }
    return null;
  } catch {
    return mode === 'VDNKH' ? DEFAULT_VDNKH_UNDERLAY : null;
  }
}

/** Сохранить; false — не поместилось в хранилище браузера (подложка живёт до закрытия вкладки) */
export function saveUnderlay(mode: AirfieldMode, u: MapUnderlay | null): boolean {
  try {
    if (!u) {
      localStorage.removeItem(KEY(mode));
      localStorage.removeItem(IMG_KEY(mode));
      delete savedSrc[mode];
      return true;
    }
    if (savedSrc[mode] !== u.src) {
      localStorage.setItem(IMG_KEY(mode), u.src);
      savedSrc[mode] = u.src;
    }
    const { src: _src, ...meta } = u;
    localStorage.setItem(KEY(mode), JSON.stringify(meta));
    return true;
  } catch {
    return false;
  }
}

/** Картинка, вписанная в границы схемы с сохранением пропорций (как «contain») */
export function fittedRect(imgW: number, imgH: number, bounds: Rect): Rect {
  const k = Math.min(bounds.w / imgW, bounds.h / imgH);
  const w = imgW * k, h = imgH * k;
  return { x: bounds.x + (bounds.w - w) / 2, y: bounds.y + (bounds.h - h) / 2, w, h };
}

/** Где рисовать: центр, размер и поворот в логических координатах карты */
export function underlayPlacement(u: Pick<MapUnderlay, 'w' | 'h' | 'fit'> & { fullField?: boolean }, bounds: Rect): { cx: number; cy: number; w: number; h: number; rad: number } {
  if (u.fullField) {
    const span = VDNKH_UNDERLAY_SPAN;
    return {
      cx: FIELD_W / 2 + u.fit.dx * FIELD_W,
      cy: FIELD_H / 2 + u.fit.dy * FIELD_H,
      w: FIELD_W * span * u.fit.scale,
      h: FIELD_H * span * u.fit.scale,
      rad: (u.fit.rotation * Math.PI) / 180
    };
  }
  const base = fittedRect(u.w, u.h, bounds);
  return {
    cx: base.x + base.w / 2 + u.fit.dx * base.w,
    cy: base.y + base.h / 2 + u.fit.dy * base.w,
    w: base.w * u.fit.scale,
    h: base.h * u.fit.scale,
    rad: (u.fit.rotation * Math.PI) / 180
  };
}

/** Шаг подгонки: обычный и точный (с Shift) */
export const FIT_STEP = {
  move: { coarse: 0.02, fine: 0.0025 },
  scale: { coarse: 0.02, fine: 0.004 },
  rotate: { coarse: 1, fine: 0.1 }
} as const;

export function nudge(fit: UnderlayFit, what: 'left' | 'right' | 'up' | 'down' | 'bigger' | 'smaller' | 'cw' | 'ccw', fine: boolean): UnderlayFit {
  const m = fine ? FIT_STEP.move.fine : FIT_STEP.move.coarse;
  const s = fine ? FIT_STEP.scale.fine : FIT_STEP.scale.coarse;
  const r = fine ? FIT_STEP.rotate.fine : FIT_STEP.rotate.coarse;
  const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;
  switch (what) {
    case 'left': return { ...fit, dx: round(clamp(fit.dx - m, -2, 2)) };
    case 'right': return { ...fit, dx: round(clamp(fit.dx + m, -2, 2)) };
    case 'up': return { ...fit, dy: round(clamp(fit.dy - m, -2, 2)) };
    case 'down': return { ...fit, dy: round(clamp(fit.dy + m, -2, 2)) };
    case 'bigger': return { ...fit, scale: round(clamp(fit.scale * (1 + s), 0.2, 5)) };
    case 'smaller': return { ...fit, scale: round(clamp(fit.scale / (1 + s), 0.2, 5)) };
    case 'cw': return { ...fit, rotation: round(clamp(fit.rotation + r, -180, 180), 2) };
    case 'ccw': return { ...fit, rotation: round(clamp(fit.rotation - r, -180, 180), 2) };
  }
}

/**
 * Файл → картинка для подложки: только растровые картинки; длинная сторона не больше
 * UNDERLAY_MAX_SIDE, кодируется в WebP с прозрачностью (если браузер не умеет — JPEG).
 */
export async function prepareUnderlayImage(file: File): Promise<{ src: string; w: number; h: number } | { error: string }> {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (isPdf) {
    try {
      const { renderPdfFirstPageToDataUrl } = await import('./pdfUnderlay');
      const src = await renderPdfFirstPageToDataUrl(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('decode'));
        i.src = src;
      });
      return { src, w: img.naturalWidth, h: img.naturalHeight };
    } catch (e) {
      return { error: `Ошибка чтения PDF: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  if (!/^image\/(png|jpeg|webp|gif|bmp)$/.test(file.type)) return { error: 'Нужна картинка (PNG, JPG, WebP) или PDF.' };
  if (file.size > 60 * 1024 * 1024) return { error: 'Файл больше 60 МБ: уменьшите картинку.' };
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('decode'));
      i.src = url;
    });
    const k = Math.min(1, UNDERLAY_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k));
    const h = Math.max(1, Math.round(img.naturalHeight * k));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { error: 'Браузер не дал нарисовать картинку.' };
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    let src = canvas.toDataURL('image/webp', 0.82);
    if (!src.startsWith('data:image/webp')) src = canvas.toDataURL('image/jpeg', 0.85);
    return { src, w, h };
  } catch {
    return { error: 'Картинку не удалось прочитать.' };
  } finally {
    URL.revokeObjectURL(url);
  }
}
