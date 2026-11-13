/**
 * ============================================================================
 * ЧЕРТЁЖ СИСТЕМЫ LINEOPS (XI BLUEPRINT MODAL)
 * ----------------------------------------------------------------------------
 * Стартовый экран в стиле XI / Blueprint (чертёжная сетка, моноширинный
 * шрифт, линейка с делениями, один синий акцент #8B9CFF).
 * Без перегруза — крупное лого, дизайнерский арт самолета и 4 прямых действия:
 * 1. Метрики (Бенчмарки и сравнение стратегий)
 * 2. Поток вызовов (Живая симуляция смены)
 * 3. Интеграции (REST API, Swagger, Webhooks)
 * 4. Презентация (XI-колода проекта)
 * ============================================================================
 */

import React, { useState } from 'react';
import { X, BarChart3, Zap, Network, Presentation, ArrowRight } from 'lucide-react';
import { LogoMark } from './Logo';

export interface WelcomeBlueprintModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRunFlow: () => void;
  onOpenMetrics: () => void;
  onOpenIntegration: () => void;
  onOpenPitch: () => void;
}

const HIDE_KEY = 'lineops.hide_blueprint_guide';

export const WelcomeBlueprintModal: React.FC<WelcomeBlueprintModalProps> = ({
  isOpen,
  onClose,
  onRunFlow,
  onOpenMetrics,
  onOpenIntegration,
  onOpenPitch
}) => {
  const [dontShowAgain, setDontShowAgain] = useState(false);

  if (!isOpen) return null;

  const handleClose = () => {
    if (dontShowAgain) {
      localStorage.setItem(HIDE_KEY, '1');
    }
    onClose();
  };

  const handleAction = (action: () => void) => {
    if (dontShowAgain) {
      localStorage.setItem(HIDE_KEY, '1');
    }
    action();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
      style={{
        background: 'rgba(5, 7, 12, 0.90)',
        backdropFilter: 'blur(10px)'
      }}
      onClick={e => { if (e.target === e.currentTarget) handleClose(); }}
    >
      {/* Главный чертёжный блок XI */}
      <div
        className="relative w-full max-w-[920px] overflow-hidden flex flex-col text-slate-100 select-none"
        style={{
          background: '#07080D',
          border: '1px solid #222b3d',
          boxShadow: '0 30px 80px rgba(0, 0, 0, 0.95), 0 0 0 1px rgba(139, 156, 255, 0.2)',
          fontFamily: "'Martian Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
          maxHeight: '94vh'
        }}
      >
        {/* Чертёжная сетка */}
        <div
          className="absolute inset-0 pointer-events-none opacity-20"
          style={{
            backgroundImage: 'radial-gradient(rgba(255, 255, 255, 0.25) 1px, transparent 1px)',
            backgroundSize: '24px 24px'
          }}
        />

        {/* Фоновый дизайнерский чертёж самолёта */}
        <div
          className="absolute right-0 top-0 w-[420px] h-[220px] pointer-events-none opacity-25 overflow-hidden hidden sm:block"
          style={{
            maskImage: 'linear-gradient(to left, black 40%, transparent 100%)',
            WebkitMaskImage: 'linear-gradient(to left, black 40%, transparent 100%)'
          }}
        >
          <img
            src="./pitch/assets/art_ssj.png"
            alt="Aircraft Blueprint"
            className="w-full h-full object-contain filter invert contrast-150"
          />
        </div>

        {/* Верхняя чертёжная линейка с делениями */}
        <div className="h-6 border-b border-[#1b2333] bg-[#090c14] flex items-center justify-between px-3 text-[10px] text-slate-500 font-mono tracking-wider shrink-0">
          <div className="flex items-center gap-3">
            <span className="text-[#8B9CFF]">SYS: LINEOPS-SVO</span>
            <span>UUEE · ШЕРЕМЕТЬЕВО</span>
            <span className="hidden sm:inline">ФАП-147</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-emerald-400">● 1103 TESTS PASS</span>
            <span>RULER: 1920×1080</span>
          </div>
        </div>

        {/* Основной контент */}
        <div className="p-6 sm:p-8 overflow-y-auto relative z-10 flex flex-col gap-6">

          {/* Шапка: Логотип и статус */}
          <div className="flex items-center justify-between border-b border-[#1a2233] pb-6">
            <div className="flex items-center gap-5">
              {/* Большой чертёжный знак */}
              <div
                className="w-16 h-16 sm:w-20 sm:h-20 shrink-0 flex items-center justify-center p-2.5 relative"
                style={{
                  background: '#0d1322',
                  border: '1px solid #8B9CFF',
                  boxShadow: '0 0 30px rgba(139, 156, 255, 0.25)'
                }}
              >
                <div className="absolute -top-1 -left-1 w-2 h-2 border-t-2 border-l-2 border-[#8B9CFF]" />
                <div className="absolute -bottom-1 -right-1 w-2 h-2 border-b-2 border-r-2 border-[#8B9CFF]" />
                <LogoMark height={52} />
              </div>

              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="text-2xl sm:text-3xl font-bold tracking-tight text-white font-mono">LineOps</span>
                  <span
                    className="px-2 py-0.5 text-[11px] font-bold tracking-wider uppercase text-black"
                    style={{ background: '#8B9CFF' }}
                  >
                    XI BLUEPRINT
                  </span>
                </div>
                <div className="text-xs sm:text-[13px] text-slate-400 font-mono tracking-tight">
                  Интеллектуальная диспетчеризация оперативного ТО воздушных судов
                </div>
              </div>
            </div>

            <button
              onClick={handleClose}
              className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors border border-transparent hover:border-slate-700 cursor-pointer"
              title="Закрыть (ESC)"
              aria-label="Закрыть"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* 4 конкретных инженерных действия (без вайбкода) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">

            {/* 01: Метрики */}
            <button
              onClick={() => handleAction(onOpenMetrics)}
              className="group p-4 bg-[#0c1018] hover:bg-[#111724] border border-[#1d273a] hover:border-[#8B9CFF] text-left transition-all flex flex-col justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#1a2333] text-slate-300 font-mono">01</span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm">
                    Открыть метрики
                  </span>
                </div>
                <BarChart3 className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>
              <div className="text-xs text-slate-400 leading-snug">
                Сравнение стратегий (Венгерский vs Жадный подбор), соблюдение 15-мин SLA и расчёт экономической эффективности.
              </div>
              <div className="flex items-center gap-2 text-[10px] text-[#8B9CFF] font-mono">
                <span>БЕНЧМАРКИ</span>
                <span>·</span>
                <span>ЭКОНОМИКА</span>
                <span>·</span>
                <span className="text-emerald-400">100% SLA</span>
              </div>
            </button>

            {/* 02: Поток вызовов */}
            <button
              onClick={() => handleAction(onRunFlow)}
              className="group p-4 bg-[#0c1018] hover:bg-[#111724] border border-[#1d273a] hover:border-[#8B9CFF] text-left transition-all flex flex-col justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#1a2333] text-slate-300 font-mono">02</span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm">
                    Поток вызовов
                  </span>
                </div>
                <Zap className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>
              <div className="text-xs text-slate-400 leading-snug">
                Живая реактивная симуляция смены: поток задач на перроне SVO, перемещение бригад B1/B2 и венгерская оптимизация.
              </div>
              <div className="flex items-center gap-2 text-[10px] text-[#8B9CFF] font-mono">
                <span>РЕАКТИВНЫЙ ПОТОК</span>
                <span>·</span>
                <span>ВЕНГЕРСКИЙ O(V³)</span>
              </div>
            </button>

            {/* 03: Интеграции */}
            <button
              onClick={() => handleAction(onOpenIntegration)}
              className="group p-4 bg-[#0c1018] hover:bg-[#111724] border border-[#1d273a] hover:border-[#8B9CFF] text-left transition-all flex flex-col justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#1a2333] text-slate-300 font-mono">03</span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm">
                    Интеграции и API
                  </span>
                </div>
                <Network className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>
              <div className="text-xs text-slate-400 leading-snug">
                Офлайн OpenAPI Swagger спецификация, внешние вебхуки, Telegram-бот и защищенный узел LineProxy для смартфонов.
              </div>
              <div className="flex items-center gap-2 text-[10px] text-[#8B9CFF] font-mono">
                <span>SWAGGER UI</span>
                <span>·</span>
                <span>LINEPROXY</span>
                <span>·</span>
                <span>WEBHOOKS</span>
              </div>
            </button>

            {/* 04: Презентация */}
            <button
              onClick={() => handleAction(onOpenPitch)}
              className="group p-4 bg-[#0c1018] hover:bg-[#111724] border border-[#1d273a] hover:border-[#8B9CFF] text-left transition-all flex flex-col justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#1a2333] text-slate-300 font-mono">04</span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm">
                    Презентация (XI Deck)
                  </span>
                </div>
                <Presentation className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>
              <div className="text-xs text-slate-400 leading-snug">
                Интерактивная чертёжная презентация проекта прямо в приложении: архитектура, математика и защита кейса.
              </div>
              <div className="flex items-center gap-2 text-[10px] text-[#8B9CFF] font-mono">
                <span>СЛАЙДЫ PITCH</span>
                <span>·</span>
                <span>КЛАВИША P</span>
                <span>·</span>
                <span>15 СЛАЙДОВ</span>
              </div>
            </button>

          </div>

          {/* Нижний бар перехода на карту */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-2 border-t border-[#1a2233]">
            <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={dontShowAgain}
                onChange={e => setDontShowAgain(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-[#8B9CFF] focus:ring-0"
              />
              <span>Не открывать при запуске</span>
            </label>

            <button
              onClick={handleClose}
              className="w-full sm:w-auto px-6 py-2.5 bg-[#8B9CFF] hover:bg-[#a3b1ff] text-black font-bold font-mono text-xs tracking-wider uppercase transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>Перейти на карту перрона</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

        </div>

        {/* Нижняя чертёжная полоса */}
        <div className="h-5 border-t border-[#1b2333] bg-[#05070c] px-3 flex items-center justify-between text-[9px] text-slate-600 font-mono tracking-widest shrink-0">
          <span>LINEOPS BLUEPRINT · SVO DISPATCH CORE</span>
          <span className="hidden sm:inline">ESC — ЗАКРЫТЬ</span>
        </div>
      </div>
    </div>
  );
};

export default WelcomeBlueprintModal;
