/**
 * Общие элементы кабинета начальника смены. Всё собрано из тех же примитивов,
 * что и пульт диспетчера (ui-panel, ui-label, ui-tag, ui-btn), чтобы оба экрана
 * выглядели одним продуктом: те же токены цвета, шрифт и радиусы.
 */
import React from 'react';

export type PanelTone = 'danger' | 'warn';

const toneColor = (tone?: PanelTone) => (tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : undefined);

/**
 * Раздел страницы: заголовок без разделительной линии, иконка приглушённая (цвет —
 * только у тревоги), число — отдельно от названия. Тело без лишних отступов сверху.
 */
export const Panel: React.FC<{
  title: React.ReactNode;
  icon?: React.ReactNode;
  /** Число рядом с названием: сколько в разделе */
  count?: number;
  right?: React.ReactNode;
  tone?: PanelTone;
  className?: string;
  bodyClassName?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}> = ({ title, icon, count, right, tone, className = '', bodyClassName = '', style, children }) => (
  <section
    className={`ui-panel min-w-0 flex-1 flex flex-col overflow-hidden ${className}`}
    style={{ ...(tone ? { borderColor: toneColor(tone) } : null), ...style }}
  >
    <div className="px-3.5 pt-2.5 pb-1 shrink-0 flex items-center gap-2 min-h-[32px]">
      {icon && <span className="shrink-0 flex [&>svg]:w-3.5 [&>svg]:h-3.5" style={{ color: toneColor(tone) ?? 'var(--text-3)' }}>{icon}</span>}
      <h2 className="text-[14.5px] font-semibold min-w-0 truncate">{title}</h2>
      {count != null && <span className="num text-[14px]" style={{ color: tone ? toneColor(tone) : 'var(--text-3)' }}>{count}</span>}
      <span className="flex-1" />
      {right}
    </div>
    <div className={`px-3.5 pb-3 pt-0.5 min-w-0 flex-1 ${bodyClassName}`}>{children}</div>
  </section>
);

/** Цифра с подписью: сводные показатели раздела. */
export const Stat: React.FC<{ value: React.ReactNode; label: string; tone?: 'danger' | 'warn' | 'ok' }> = ({ value, label, tone }) => (
  <div className="min-w-0">
    <div
      className="num text-[21px] font-bold leading-none"
      style={{ color: tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : tone === 'ok' ? 'var(--ok)' : 'var(--text)' }}
    >
      {value}
    </div>
    <div className="text-[13.5px] mt-1" style={{ color: 'var(--text-3)' }}>{label}</div>
  </div>
);

/**
 * Свободно из скольких — точками по числу единиц (до 8), иначе дробью. Вместо полосы
 * во всю ширину: одна машина — одна точка, занятая — пустая.
 */
export const Pips: React.FC<{ free: number; total: number }> = ({ free, total }) => {
  if (total > 8) {
    return <span className="num text-[14px] font-semibold" style={{ color: free === 0 ? 'var(--danger)' : 'var(--text)' }}>{free}<span className="font-normal" style={{ color: 'var(--text-3)' }}>/{total}</span></span>;
  }
  return (
    <span className="inline-flex items-center gap-[3px]" aria-label={`свободно ${free} из ${total}`}>
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className="w-[7px] h-[7px] rounded-[2px]"
          style={i < free ? { background: 'var(--ok)' } : { boxShadow: `inset 0 0 0 1px ${free === 0 ? 'var(--danger)' : 'var(--border-strong)'}` }}
        />
      ))}
    </span>
  );
};

/** Врезка внутри панели: фон второго уровня и тонкая рамка, без вложенной тени. */
export const Inset: React.FC<{ tone?: 'accent' | 'warn' | 'danger'; className?: string; children: React.ReactNode }> = ({ tone, className = '', children }) => (
  <div
    className={`rounded-lg px-3 py-2.5 text-[14.5px] ${className}`}
    style={{
      background: tone === 'warn' ? 'var(--warn-soft)' : tone === 'danger' ? 'var(--danger-soft)' : tone === 'accent' ? 'var(--accent-soft)' : 'var(--surface-2)',
      color: tone === 'warn' ? 'var(--warn)' : tone === 'danger' ? 'var(--danger)' : 'var(--text-2)',
    }}
  >
    {children}
  </div>
);
