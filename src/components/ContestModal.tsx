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
import { launchFullscreenConfetti } from '../utils/confetti';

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
              <div className="flex items-baseline gap-2">
                <h2 className="text-[18px] font-bold text-[var(--text-1)]">Конкурс и авторы</h2>
                <span className="text-[11.5px] font-mono text-[var(--text-3)]">
                  {CONTEST_INFO.version}
                </span>
              </div>
              <p className="text-[12px] mt-0.5" style={{ color: 'var(--text-3)' }}>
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
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 p-3 rounded-xl border border-sky-500/20 bg-sky-500/[0.03]">
          <button
            type="button"
            className="flex items-center gap-2.5 p-2.5 rounded-lg border border-sky-500/20 bg-[var(--surface-1)] hover:bg-sky-500/10 hover:border-sky-400/60 transition-all text-left group cursor-pointer"
            onClick={() => {
              onClose();
              if (onOpenAnalytics) onOpenAnalytics();
              else window.dispatchEvent(new CustomEvent('lineops:analytics'));
            }}
          >
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <BarChart3 className="w-4 h-4 text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-[13px] text-[var(--text-1)] group-hover:text-sky-300 transition-colors">
                Проверка
              </div>
              <div className="text-[11px] text-[var(--text-3)] leading-tight">
                Контрольные тесты
              </div>
            </div>
          </button>

          <button
            type="button"
            className="flex items-center gap-2.5 p-2.5 rounded-lg border border-sky-500/20 bg-[var(--surface-1)] hover:bg-sky-500/10 hover:border-sky-400/60 transition-all text-left group cursor-pointer"
            onClick={() => {
              onClose();
              if (onOpenPitch) onOpenPitch();
              else window.dispatchEvent(new Event('lineops:pitch'));
            }}
          >
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <Presentation className="w-4 h-4 text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-[13px] text-[var(--text-1)] group-hover:text-sky-300 transition-colors">
                Презентация
              </div>
              <div className="text-[11px] text-[var(--text-3)] leading-tight">
                Интерактивные слайды
              </div>
            </div>
          </button>

          <button
            type="button"
            className="flex items-center gap-2.5 p-2.5 rounded-lg border border-sky-500/20 bg-[var(--surface-1)] hover:bg-sky-500/10 hover:border-sky-400/60 transition-all text-left group cursor-pointer"
            onClick={() => {
              onClose();
              if (onOpenStressTest) onOpenStressTest();
              else window.dispatchEvent(new Event('lineops:stress-test'));
            }}
          >
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <Flame className="w-4 h-4 text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-[13px] text-[var(--text-1)] group-hover:text-sky-300 transition-colors">
                Стресс-тест
              </div>
              <div className="text-[11px] text-[var(--text-3)] leading-tight">
                Сравнение с ручным
              </div>
            </div>
          </button>

          <button
            type="button"
            className="flex items-center gap-2.5 p-2.5 rounded-lg border border-sky-500/20 bg-[var(--surface-1)] hover:bg-sky-500/10 hover:border-sky-400/60 transition-all text-left group cursor-pointer"
            onClick={() => {
              launchFullscreenConfetti();
              window.dispatchEvent(new CustomEvent('lineops:easter-egg'));
            }}
            title="Воспроизвести на всех телефонах звонок Алексею на максимальной громкости"
          >
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <Sparkles className="w-4 h-4 text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-[13px] text-[var(--text-1)] group-hover:text-sky-300 transition-colors">
                Пасхалка
              </div>
              <div className="text-[11px] text-[var(--text-3)] leading-tight">
                Звонок на устройства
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
                className="p-3 rounded-xl border border-sky-500/20 bg-sky-500/[0.03] transition-all hover:border-sky-500/40 hover:bg-sky-500/[0.06]"
              >
                <div className="font-semibold text-[13.5px] text-[var(--text-1)]">{member.name}</div>
                <div className="text-[11.5px] font-medium text-sky-400 mb-1">{member.role}</div>
                <div className="text-[11.5px] leading-snug text-[var(--text-3)]">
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
                className="p-3 rounded-xl border border-sky-500/20 hover:border-sky-400/60 bg-sky-500/[0.03] hover:bg-sky-500/[0.07] transition-all flex items-center gap-3 group"
              >
                <div className="p-2 rounded-lg bg-sky-500/15 border border-sky-500/25 shrink-0 group-hover:scale-105 transition-transform">
                  {renderLinkIcon(link.id)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-[13.5px] text-[var(--text-1)] group-hover:text-sky-300 transition-colors">
                    {link.title}
                  </div>
                  <p className="text-[11.5px] text-[var(--text-3)] truncate mt-0.5">
                    {link.description}
                  </p>
                </div>
                <ExternalLink className="w-3.5 h-3.5 opacity-40 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all text-sky-400 shrink-0" />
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
