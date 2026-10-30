/**
 * ============================================================================
 * ЗНАК И НАЗВАНИЕ LINEOPS (LOGO)
 * ----------------------------------------------------------------------------
 * Знак — буква L, рассечённая траекторией взлёта, самолёт на конце следа
 * (геометрия в brand/mark). Синий цвет знака постоянный, самолёт и «Line»
 * берут цвет текста темы: белые на тёмной, тёмные на светлой.
 *
 * Название набирается Unbounded 600; если шрифт не загрузился (нет сети),
 * его заменяет жирный Montserrat Alternates.
 * ============================================================================
 */
import React, { useId } from 'react';
import { BRAND, MARK_JET, MARK_L, MARK_PLANE_TRANSFORM, MARK_SLOT, MARK_VIEWBOX, MARK_ASPECT } from '../brand/mark';

interface MarkProps {
  /** Высота знака, px */
  height?: number;
  className?: string;
  title?: string;
}

export const LogoMark: React.FC<MarkProps> = ({ height = 28, className, title }) => {
  const id = useId().replace(/:/g, '');
  return (
    <svg
      viewBox={MARK_VIEWBOX}
      height={height}
      width={Math.round(height * MARK_ASPECT * 10) / 10}
      className={className}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      style={{ flex: 'none', display: 'block' }}
    >
      <defs>
        <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
          <rect width="64" height="64" fill="#fff" />
          <path d={MARK_SLOT} fill="#000" />
        </mask>
      </defs>
      <path d={MARK_L} fill={BRAND.blue} mask={`url(#${id})`} />
      <path d={MARK_JET} transform={MARK_PLANE_TRANSFORM} fill="currentColor" />
    </svg>
  );
};

export const WORDMARK_FONT = "'Unbounded', 'Montserrat Alternates', system-ui, sans-serif";

/** «Line» цветом текста, «Ops» синим */
export const Wordmark: React.FC<{ size?: number; className?: string }> = ({ size = 20, className }) => (
  <span className={className} style={{ fontFamily: WORDMARK_FONT, fontWeight: 600, fontSize: size, letterSpacing: '-0.045em', lineHeight: 1, whiteSpace: 'nowrap' }}>
    Line<span style={{ color: BRAND.blue }}>Ops</span>
  </span>
);

interface LogoProps {
  /** Высота знака; название подбирается по ней */
  height?: number;
  /** Показывать название рядом со знаком */
  withName?: boolean;
  /** Подпись под названием (мелкая) */
  caption?: string;
  className?: string;
}

/** Знак со словом: знак слева, название справа; цвет — от родителя (currentColor) */
export const Logo: React.FC<LogoProps> = ({ height = 28, withName = true, caption, className }) => (
  <span className={`inline-flex items-center ${className ?? ''}`} style={{ gap: Math.round(height * 0.34) }}>
    <LogoMark height={height} title={withName ? undefined : 'LineOps'} />
    {withName && (
      <span className="inline-flex flex-col" style={{ gap: 5 }}>
        <Wordmark size={Math.round(height * 0.78)} />
        {caption && <span style={{ fontSize: Math.max(10, Math.round(height * 0.34)), color: 'var(--text-3)', letterSpacing: '0.02em', lineHeight: 1 }}>{caption}</span>}
      </span>
    )}
  </span>
);

export default Logo;
