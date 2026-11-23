/**
 * ============================================================================
 * МОДАЛЬНОЕ ОКНО «КОНКУРС И АВТОРЫ» (CONTEST MODAL)
 * ----------------------------------------------------------------------------
 * Отображает информацию об авторах проекта, конкурсе «Инженеры транспорта»,
 * тёплые слова/благодарности команды и прямые ссылки на:
 * - Портфолио автора (https://charg3d.ru/portfolio)
 * - Исходный код на GitHub
 * - Скачивание мобильного приложения (Android APK)
 * - Офлайн-версию LineOps.html и документы
 *
 * Оформлено в единой строгой синей гамме авиационной диспетчерской.
 * ============================================================================
 */

import React, { useEffect } from 'react';
import {
  X,
  Trophy,
  Users,
  Heart,
  ExternalLink,
  Code2,
  Download,
  FileText,
  Briefcase,
  Sparkles,
  BarChart3,
  Presentation,
  Flame
} from 'lucide-react';
import { CONTEST_INFO } from '../constants/contestAbout';

interface ContestModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenAnalytics?: () => void;
  onOpenPitch?: () => void;
  onOpenStressTest?: () => void;
}

export const ContestModal: React.FC<ContestModalProps> = ({
  isOpen,
  onClose,
  onOpenAnalytics,
  onOpenPitch,
  onOpenStressTest
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const renderLinkIcon = (id: string) => {
    switch (id) {
      case 'portfolio':
        return <Briefcase className="w-4 h-4 text-sky-400" />;
      case 'github':
        return <Code2 className="w-4 h-4 text-sky-400" />;
      case 'apk':
        return <Download className="w-4 h-4 text-sky-400" />;
      default:
        return <FileText className="w-4 h-4 text-sky-400" />;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs select-none animate-fadeIn text-sm"
      role="dialog"
      aria-modal="true"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ui-panel w-full max-w-3xl p-6 flex flex-col space-y-5 max-h-[92vh] overflow-y-auto shadow-2xl border border-sky-500/30">
        {/* Шапка окна */}
        <div className="flex items-start justify-between gap-3 border-b pb-4" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center shrink-0">
              <Trophy className="w-5 h-5 text-sky-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[19px] font-bold text-[var(--text-1)]">Конкурс и авторы</h2>
                <span className="ui-tag text-[11px] bg-sky-500/15 text-sky-300 border-sky-500/35">
                  {CONTEST_INFO.version}
                </span>
              </div>
              <p className="text-[12.5px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                {CONTEST_INFO.contestTitle} · {CONTEST_INFO.track}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="ui-btn ui-btn-icon shrink-0 hover:bg-white/10"
            aria-label="Закрыть"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Кнопки быстрого запуска конкурсных разделов */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 p-3.5 rounded-xl border border-sky-500/30 bg-sky-500/[0.05]">
          <button
            type="button"
            className="flex items-center gap-3 p-3 rounded-lg border border-sky-500/25 bg-[var(--surface-1)] hover:bg-sky-500/10 hover:border-sky-400 transition-all text-left group cursor-pointer"
            onClick={() => {
              onClose();
              if (onOpenAnalytics) onOpenAnalytics();
              else window.dispatchEvent(new CustomEvent('lineops:analytics'));
            }}
          >
            <div className="w-9 h-9 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <BarChart3 className="w-5 h-5 text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-[13.5px] text-[var(--text-1)] group-hover:text-sky-300 transition-colors">
                Проверка алгоритма
              </div>
              <div className="text-[11.5px] text-[var(--text-3)] truncate">
                Контрольные тесты и экономика
              </div>
            </div>
          </button>

          <button
            type="button"
            className="flex items-center gap-3 p-3 rounded-lg border border-sky-500/25 bg-[var(--surface-1)] hover:bg-sky-500/10 hover:border-sky-400 transition-all text-left group cursor-pointer"
            onClick={() => {
              onClose();
              if (onOpenPitch) onOpenPitch();
              else window.dispatchEvent(new Event('lineops:pitch'));
            }}
          >
            <div className="w-9 h-9 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <Presentation className="w-5 h-5 text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-[13.5px] text-[var(--text-1)] group-hover:text-sky-300 transition-colors">
                  Презентация
                </span>
                <span className="num text-[10px] px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-300 font-mono">
                  P
                </span>
              </div>
              <div className="text-[11.5px] text-[var(--text-3)] truncate">
                10 интерактивных слайдов
              </div>
            </div>
          </button>

          <button
            type="button"
            className="flex items-center gap-3 p-3 rounded-lg border border-amber-500/35 bg-[var(--surface-1)] hover:bg-amber-500/10 hover:border-amber-400 transition-all text-left group cursor-pointer relative overflow-hidden"
            onClick={() => {
              onClose();
              if (onOpenStressTest) onOpenStressTest();
              else window.dispatchEvent(new Event('lineops:stress-test'));
            }}
          >
            <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <Flame className="w-5 h-5 text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-[13.5px] text-[var(--text-1)] group-hover:text-amber-300 transition-colors">
                  Стресс-тест
                </span>
                <span className="num text-[10px] px-1.5 py-0.2 rounded bg-amber-500/25 text-amber-300 font-mono font-bold">
                  LIVE
                </span>
              </div>
              <div className="text-[11.5px] text-[var(--text-3)] truncate">
                Схватка: Ручной vs LineOps
              </div>
            </div>
          </button>

          <button
            type="button"
            className="flex items-center gap-3 p-3 rounded-lg border border-purple-500/35 bg-[var(--surface-1)] hover:bg-purple-500/10 hover:border-purple-400 transition-all text-left group cursor-pointer relative overflow-hidden"
            onClick={() => {
              window.dispatchEvent(new CustomEvent('lineops:easter-egg'));
            }}
            title="Воспроизвести на всех телефонах звонок Алексею на максимальной громкости"
          >
            <div className="w-9 h-9 rounded-lg bg-purple-500/15 border border-purple-500/35 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <Sparkles className="w-5 h-5 text-purple-400" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-[13.5px] text-[var(--text-1)] group-hover:text-purple-300 transition-colors">
                  Пасхалка
                </span>
                <span className="num text-[10px] px-1.5 py-0.2 rounded bg-purple-500/25 text-purple-300 font-mono font-bold">
                  CALL
                </span>
              </div>
              <div className="text-[11.5px] text-[var(--text-3)] truncate">
                Звонок Алексею
              </div>
            </div>
          </button>
        </div>

        {/* Команда разработчиков */}
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 text-[13px] font-semibold tracking-wide uppercase text-[var(--text-2)]">
            <Users className="w-4 h-4 text-sky-400" />
            <span>Команда разработчиков</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {CONTEST_INFO.team.map((member, i) => (
              <div
                key={i}
                className="p-3.5 rounded-xl border border-sky-500/20 bg-sky-500/[0.03] transition-all hover:border-sky-500/45 hover:bg-sky-500/[0.06]"
              >
                <div className="flex items-center justify-between mb-1">
                  <div className="font-semibold text-[14px] text-[var(--text-1)]">{member.name}</div>
                </div>
                <div className="text-[11.5px] font-medium text-sky-400 mb-1.5">{member.role}</div>
                <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
                  {member.responsibility}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Ссылки и материалы */}
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 text-[13px] font-semibold tracking-wide uppercase text-[var(--text-2)]">
            <Sparkles className="w-4 h-4 text-sky-400" />
            <span>Материалы, код и загрузки</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {CONTEST_INFO.links.map(link => (
              <a
                key={link.id}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                className="p-3 rounded-xl border border-sky-500/25 hover:border-sky-400 bg-sky-500/[0.04] hover:bg-sky-500/[0.09] transition-all flex items-start gap-3 group"
              >
                <div className="mt-0.5 p-2 rounded-lg bg-sky-500/15 border border-sky-500/25 shrink-0">
                  {renderLinkIcon(link.id)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-[13.5px] text-[var(--text-1)] group-hover:text-sky-300 transition-colors">
                      {link.title}
                    </span>
                    {link.badge && (
                      <span className="ui-tag text-[10px] px-1.5 py-0.5 bg-sky-500/15 text-sky-300 border-sky-500/30">
                        {link.badge}
                      </span>
                    )}
                  </div>
                  <p className="text-[12px] truncate mt-0.5" style={{ color: 'var(--text-3)' }}>
                    {link.description}
                  </p>
                </div>
                <ExternalLink className="w-3.5 h-3.5 mt-1 opacity-50 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all text-sky-400 shrink-0" />
              </a>
            ))}
          </div>
        </div>

        {/* Пасхалка / Капсула времени */}
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-[13px] font-semibold tracking-wide uppercase text-[var(--text-2)]">
            <Heart className="w-4 h-4 text-sky-400" />
            <span>Капсула времени от разработчика</span>
          </div>
          <div
            className="p-4 rounded-xl border border-sky-500/25 bg-sky-500/[0.04] space-y-2.5 relative overflow-hidden"
          >
            <div className="absolute top-0 left-0 bottom-0 w-1 bg-sky-500/70" />
            {CONTEST_INFO.messageFromTeam.map((paragraph, idx) => (
              <p
                key={idx}
                className="text-[13px] leading-relaxed"
                style={{ color: 'var(--text-2)' }}
              >
                {paragraph}
              </p>
            ))}
          </div>
        </div>

        {/* Подвал модалки */}
        <div className="pt-2 flex items-center justify-end text-[12px] border-t" style={{ borderColor: 'var(--border)' }}>
          <button
            onClick={onClose}
            className="ui-btn ui-btn-sm hover:border-sky-500/40"
          >
            Закрыть
          </button>
        </div>
      </div>
    </div>
  );
};
