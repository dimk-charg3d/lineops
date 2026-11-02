/**
 * Общие элементы кабинета начальника смены. Всё собрано из тех же примитивов,
 * что и пульт диспетчера (ui-panel, ui-label, ui-tag, ui-btn), чтобы оба экрана
 * выглядели одним продуктом: те же токены цвета, шрифт и радиусы.
 */
import React from 'react';

export type PanelTone = 'danger' | 'warn';

const toneColor = (tone?: PanelTone) => (tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : undefined);

/** Раздел страницы: панель с заголовком, иконкой и правым слотом для действий. */
export const Panel: React.FC<{
  title: React.ReactNode;
  icon?: React.ReactNode;
  right?: React.ReactNode;
  tone?: PanelTone;
  className?: string;
  bodyClassName?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}> = ({ title, icon, right, tone, className = '', bodyClassName = '', style, children }) => (
  <section
    className={`ui-panel min-w-0 flex flex-col overflow-hidden ${className}`}
    style={{ ...(tone ? { borderColor: toneColor(tone) } : null), ...style }}
  >
    <div className="px-4 h-11 shrink-0 flex items-center gap-2 border-b" style={{ borderColor: 'var(--border)' }}>
      {icon && <span className="shrink-0 flex" style={{ color: toneColor(tone) ?? 'var(--accent)' }}>{icon}</span>}
      <h2 className="text-[13px] font-semibold flex-1 min-w-0 truncate">{title}</h2>
      {right}
    </div>
    <div className={`p-4 min-w-0 ${bodyClassName}`}>{children}</div>
  </section>
);

/** Крупная цифра с подписью: сводные показатели смены. */
export const Stat: React.FC<{ value: React.ReactNode; label: string; tone?: 'danger' | 'warn' | 'ok' }> = ({ value, label, tone }) => (
  <div className="min-w-0">
    <div
      className="num text-[24px] font-bold leading-none"
      style={{ color: tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : tone === 'ok' ? 'var(--ok)' : 'var(--text)' }}
    >
      {value}
    </div>
    <div className="text-[11.5px] mt-1.5" style={{ color: 'var(--text-3)' }}>{label}</div>
  </div>
);

/** Врезка внутри панели: фон второго уровня и тонкая рамка, без вложенной тени. */
export const Inset: React.FC<{ tone?: 'accent' | 'warn' | 'danger'; className?: string; children: React.ReactNode }> = ({ tone, className = '', children }) => (
  <div
    className={`rounded-lg px-3 py-2.5 text-[12.5px] ${className}`}
    style={{
      background: tone === 'warn' ? 'var(--warn-soft)' : tone === 'danger' ? 'var(--danger-soft)' : tone === 'accent' ? 'var(--accent-soft)' : 'var(--surface-2)',
      color: tone === 'warn' ? 'var(--warn)' : tone === 'danger' ? 'var(--danger)' : 'var(--text-2)',
    }}
  >
    {children}
  </div>
);
