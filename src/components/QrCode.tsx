/**
 * QR-код LineOps (SVG): фирменные скруглённые «глаза» с синим центром и знак LineOps посередине.
 * Модули квадратные: круглые точки и скругления модулей часть кодов делают нечитаемыми для декодера.
 * Коррекция ошибок H (до 30 % кода можно закрыть): знак в центре занимает ~5 % площади и
 * чтению не мешает — это проверяет тест, читая растр раскладки декодером jsQR.
 * Тёмный на белом: камеры хуже читают инвертированный код.
 */
import React, { useId, useMemo } from 'react';
import qrcode from 'qrcode-generator';
import { BRAND, MARK_JET, MARK_L, MARK_PLANE_TRANSFORM, MARK_SLOT } from '../brand/mark';

export interface QrLayout {
  /** Модулей по стороне */
  n: number;
  /** Обычные тёмные модули (без «глаз» и без места под знак): [ряд, столбец] */
  dots: [number, number][];
  /** Левые верхние углы трёх «глаз» 7 × 7 */
  eyes: [number, number][];
  /** Место под знак в центре: левый верхний угол и сторона, в модулях */
  logo: { x: number; y: number; size: number };
}

/** Раскладка кода: что рисовать точками, где «глаза», где знак */
export function qrLayout(value: string): QrLayout {
  const qr = qrcode(0, 'H');
  qr.addData(value);
  qr.make();
  const n = qr.getModuleCount();
  const eyes: [number, number][] = [[0, 0], [0, n - 7], [n - 7, 0]];
  const inEye = (r: number, c: number) => eyes.some(([er, ec]) => r >= er && r < er + 7 && c >= ec && c < ec + 7);
  // Знак — нечётное число модулей около 22 % стороны, по центру
  let size = Math.round(n * 0.22);
  if (size % 2 === 0) size += 1;
  const start = (n - size) / 2;
  const inLogo = (r: number, c: number) => r >= start && r < start + size && c >= start && c < start + size;
  const dots: [number, number][] = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c) && !inEye(r, c) && !inLogo(r, c)) dots.push([r, c]);
  return { n, dots, eyes, logo: { x: start, y: start, size } };
}

const INK = BRAND.navy;

export const QrCode: React.FC<{ value: string; size?: number; title?: string }> = ({ value, size = 148, title }) => {
  const id = useId().replace(/:/g, '');
  const l = useMemo(() => qrLayout(value), [value]);
  const pad = 2;
  const dots = useMemo(() => l.dots.map(([r, c]) => `M${c} ${r}h1v1h-1z`).join(''), [l]);
  // Знак 64 × 64 (габарит буквы 7…48 × 4…60) вписывается в плитку с полем
  const tile = l.logo.size;
  const inner = tile * 0.72;
  const scale = inner / 56;
  const markX = l.logo.x + (tile - 41 * scale) / 2 - 7 * scale;
  const markY = l.logo.y + (tile - 56 * scale) / 2 - 4 * scale;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`${-pad} ${-pad} ${l.n + pad * 2} ${l.n + pad * 2}`}
      role="img"
      aria-label={title || value}
      className="rounded-lg shrink-0"
      style={{ background: '#fff' }}
    >
      <path d={dots} fill={INK} shapeRendering="crispEdges" />
      {l.eyes.map(([r, c]) => (
        <g key={`${r}-${c}`}>
          <rect x={c + 0.5} y={r + 0.5} width={6} height={6} rx={1.8} fill="none" stroke={INK} strokeWidth={1} />
          <rect x={c + 2} y={r + 2} width={3} height={3} rx={0.9} fill={BRAND.blue} />
        </g>
      ))}
      <rect x={l.logo.x + 0.3} y={l.logo.y + 0.3} width={tile - 0.6} height={tile - 0.6} rx={tile * 0.22} fill="#fff" stroke={INK} strokeWidth={0.25} />
      <g transform={`translate(${markX} ${markY}) scale(${scale})`}>
        <defs>
          <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
            <rect width="64" height="64" fill="#fff" />
            <path d={MARK_SLOT} fill="#000" />
          </mask>
        </defs>
        <path d={MARK_L} fill={BRAND.blue} mask={`url(#${id})`} />
        <path d={MARK_JET} transform={MARK_PLANE_TRANSFORM} fill={INK} />
      </g>
    </svg>
  );
};

export default QrCode;
