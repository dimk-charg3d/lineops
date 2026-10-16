/**
 * ============================================================================
 * ФИРМЕННЫЙ ЗНАК LINEOPS — ЕДИНЫЙ ИСТОЧНИК
 * ----------------------------------------------------------------------------
 * Буква L, рассечённая траекторией взлёта; самолёт сидит на конце следа.
 * Построение: буква — прямоугольный угол (ствол 13, полка 13, внешний R10,
 * внутренний R2.5); щель — дуга R34 под 14°, шире к выходу (0.6 → 6), самолёт
 * 0.6 по касательной к концу дуги, хвостом к щели.
 *
 * Отсюда берут геометрию интерфейс (components/Logo), картинки маршрутов для
 * бота (services/routeImage) и генератор иконок (scripts/brand/build.mjs).
 * Только данные и строки, без DOM — работает в браузере, на сервере и в Node.
 * ============================================================================
 */

/** Цвета бренда: синий знака и тёмная плитка */
export const BRAND = { blue: '#2f6bff', navy: '#0b1220', blueSoft: '#8fb0ff' };

/** Буква L в системе 64 × 64 */
export const MARK_L = 'M8 5H21V43.5A2.5 2.5 0 0 0 23.5 46H46V59H18A10 10 0 0 1 8 49Z';
/** Щель-траектория: вычитается из буквы маской */
export const MARK_SLOT = 'M2.06 50.63L2.72 50.22L3.39 49.99L4.05 49.78L4.7 49.58L5.36 49.37L6 49.16L6.65 48.94L7.29 48.72L7.92 48.48L8.54 48.24L9.17 47.99L9.78 47.73L10.39 47.46L11 47.18L11.59 46.88L12.18 46.58L12.77 46.27L13.34 45.95L13.91 45.61L14.47 45.27L15.03 44.92L15.58 44.56L16.12 44.18L16.65 43.8L17.17 43.41L17.68 43.01L18.19 42.6L18.68 42.18L19.17 41.75L19.65 41.31L20.12 40.87L20.58 40.41L21.03 39.95L21.47 39.48L21.9 39L22.32 38.51L22.73 38.02L23.13 37.51L23.51 37L23.89 36.49L28.56 40.26L28.05 40.82L27.52 41.37L26.99 41.91L26.44 42.44L25.88 42.96L25.31 43.46L24.74 43.95L24.15 44.43L23.55 44.89L22.95 45.35L22.33 45.78L21.71 46.21L21.08 46.62L20.44 47.01L19.79 47.39L19.14 47.76L18.48 48.11L17.81 48.45L17.13 48.77L16.45 49.08L15.77 49.37L15.08 49.64L14.38 49.9L13.68 50.14L12.97 50.37L12.26 50.58L11.55 50.77L10.83 50.95L10.11 51.11L9.39 51.25L8.66 51.37L7.94 51.47L7.21 51.55L6.48 51.62L5.75 51.66L5.02 51.68L4.29 51.67L3.56 51.62L2.84 51.53L2.1 51.23Z';
/** Самолёт: контур с центром в нуле, курс вправо, длина ≈ ±21 */
export const MARK_JET = 'M20 0c0-1.5-1.4-2.6-4-2.6H4.2L-7.6-16.6h-5L-4-2.6h-10l-5-5.8h-3.2l2.6 6.2L-21.2 0l1.6 2.2-2.6 6.2h3.2l5-5.8h10L-12.6 16.6h5L4.2 2.6H16c2.6 0 4-1.1 4-2.6z';
/** Положение самолёта на конце следа */
export const MARK_PLANE = { x: 34.9, y: 27.64, angle: -51.07, scale: 0.6 };
export const MARK_PLANE_TRANSFORM = `translate(${MARK_PLANE.x} ${MARK_PLANE.y}) rotate(${MARK_PLANE.angle}) scale(${MARK_PLANE.scale})`;
/** Габариты знака без плитки: x 7…48, y 4…60 */
export const MARK_VIEWBOX = '7 4 41 56';
export const MARK_ASPECT = 41 / 56;

/**
 * Знак SVG-фрагментом в координатах 64 × 64 (для плиток и картинок).
 * id — уникальный в документе: маска ссылается на него.
 */
export function markInner(id: string, body: string = BRAND.blue, plane: string = '#ffffff'): string {
  return `<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">`
    + `<rect width="64" height="64" fill="#fff"/><path d="${MARK_SLOT}" fill="#000"/></mask></defs>`
    + `<path d="${MARK_L}" fill="${body}" mask="url(#${id})"/>`
    + `<path d="${MARK_JET}" transform="${MARK_PLANE_TRANSFORM}" fill="${plane}"/>`;
}

/** Знак отдельным SVG: тёмный фон — самолёт белый, светлый — тёмный */
export function markSvg(opts: { onDark?: boolean; mono?: string; id?: string } = {}): string {
  const id = opts.id ?? 'lo-mark';
  const body = opts.mono ?? BRAND.blue;
  const plane = opts.mono ?? (opts.onDark === false ? BRAND.navy : '#ffffff');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_VIEWBOX}">${markInner(id, body, plane)}</svg>`;
}

/**
 * Иконка приложения: тёмная плитка со знаком по центру.
 * bleed — без скруглений и с большими полями: для maskable-иконок Android.
 */
export function appIconSvg(opts: { bleed?: boolean; size?: number } = {}): string {
  const k = opts.bleed ? 0.62 : 0.74;
  // знак 41 × 56 в системе 64; центрируем по его габаритам
  const tx = 32 - (7 + 41 / 2) * k, ty = 32 - (4 + 56 / 2) * k;
  const size = opts.size ?? 64;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">`
    + `<rect width="64" height="64" ${opts.bleed ? '' : 'rx="15"'} fill="${BRAND.navy}"/>`
    + `<g transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${k})">${markInner('lo-app', BRAND.blue, '#ffffff')}</g></svg>`;
}
