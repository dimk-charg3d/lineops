/**
 * ============================================================================
 * ЧЕРТЁЖ СИСТЕМЫ LINEOPS (XI / BLUEPRINT MODAL)
 * ----------------------------------------------------------------------------
 * Аутентичный визуальный язык колоды XI:
 * - Тёмный чертёжный фон night (#07080D)
 * - Двойная сетка 200px/40px, линейка с делениями и лучами FAN (15°/30°/45°/60°)
 * - Фоновый ASCII-арт самолёта (plane_ascii.png) и чертёж Superjet (art_ssj.png)
 * - Полный официальный логотип LineOps (logo_lineops.png)
 * - 4 конкретных инженерных действия:
 *     1. Открыть метрики
 *     2. Поток вызовов
 *     3. Интеграции и API
 *     4. Презентация (XI Deck)
 * ============================================================================
 */

import React, { useState } from 'react';
import { X, BarChart3, Zap, Network, Presentation, ArrowRight } from 'lucide-react';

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
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
      style={{
        background: 'rgba(3, 4, 8, 0.92)',
        backdropFilter: 'blur(10px)'
      }}
      onClick={e => { if (e.target === e.currentTarget) handleClose(); }}
    >
      {/* Главный чертёжный холст в стиле XI */}
      <div
        className="relative w-full max-w-[960px] overflow-hidden flex flex-col text-[#ECECF2] select-none"
        style={{
          background: '#07080D',
          border: '1px solid rgba(255, 255, 255, 0.12)',
          boxShadow: '0 35px 90px rgba(0, 0, 0, 0.95), 0 0 0 1px rgba(139, 156, 255, 0.25)',
          fontFamily: "'Martian Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, monospace",
          maxHeight: '94vh'
        }}
      >
        {/* Чертёжная сетка XI (200px крупные клетки, 40px мелкие клетки) */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            backgroundImage: `
              linear-gradient(rgba(255, 255, 255, 0.08) 1px, transparent 1px),
              linear-gradient(90deg, rgba(255, 255, 255, 0.08) 1px, transparent 1px),
              linear-gradient(rgba(255, 255, 255, 0.035) 1px, transparent 1px),
              linear-gradient(90deg, rgba(255, 255, 255, 0.035) 1px, transparent 1px)
            `,
            backgroundSize: '200px 200px, 200px 200px, 40px 40px, 40px 40px',
            backgroundPosition: '-1px -1px'
          }}
        />

        {/* Угловой чертёжный веер лучей (FAN 15°, 30°, 45°, 60°) */}
        <svg
          className="absolute left-0 bottom-0 pointer-events-none opacity-20 w-[380px] h-[380px]"
          viewBox="0 0 380 380"
        >
          <line x1="0" y1="380" x2="380" y2="280" stroke="#8B9CFF" strokeWidth="1" strokeDasharray="4 4" />
          <line x1="0" y1="380" x2="380" y2="160" stroke="#8B9CFF" strokeWidth="1" strokeDasharray="4 4" />
          <line x1="0" y1="380" x2="280" y2="0" stroke="#8B9CFF" strokeWidth="1" strokeDasharray="4 4" />
          <line x1="0" y1="380" x2="160" y2="0" stroke="#8B9CFF" strokeWidth="1" strokeDasharray="4 4" />
          <text x="320" y="275" fill="#8B9CFF" fontSize="9" fontFamily="Martian Mono">15°</text>
          <text x="320" y="155" fill="#8B9CFF" fontSize="9" fontFamily="Martian Mono">30°</text>
          <text x="240" y="25" fill="#8B9CFF" fontSize="9" fontFamily="Martian Mono">45°</text>
          <text x="130" y="25" fill="#8B9CFF" fontSize="9" fontFamily="Martian Mono">60°</text>
        </svg>

        {/* Фоновый ASCII-арт самолёта (зашумленность) */}
        <img
          src="./pitch/assets/plane_ascii.png"
          alt=""
          className="absolute right-[-20px] top-4 w-[420px] h-auto opacity-20 pointer-events-none mix-blend-screen hidden sm:block select-none"
        />

        {/* Фоновый дизайнерский чертёж Superjet (авиационная графика) */}
        <img
          src="./pitch/assets/art_ssj.png"
          alt=""
          className="absolute right-12 bottom-[-10px] w-[340px] h-auto opacity-15 pointer-events-none filter invert hidden md:block select-none"
        />

        {/* Чертёжные угловые перекрестия (+) */}
        <span className="absolute top-2 left-2 text-[10px] text-slate-600 font-mono pointer-events-none">+</span>
        <span className="absolute top-2 right-2 text-[10px] text-slate-600 font-mono pointer-events-none">+</span>
        <span className="absolute bottom-2 left-2 text-[10px] text-slate-600 font-mono pointer-events-none">+</span>
        <span className="absolute bottom-2 right-2 text-[10px] text-slate-600 font-mono pointer-events-none">+</span>

        {/* Верхняя чертёжная линейка с делениями (XI header) */}
        <div className="h-7 border-b border-[#1b2333] bg-[#090c14] flex items-center justify-between px-4 text-[10px] text-slate-400 font-mono tracking-wider shrink-0 z-10">
          <div className="flex items-center gap-3">
            <span className="text-[#8B9CFF] font-bold">XI BLUEPRINT</span>
            <span className="text-slate-600">/</span>
            <span>UUEE · ШЕРЕМЕТЬЕВО</span>
            <span className="hidden sm:inline text-slate-600">/</span>
            <span className="hidden sm:inline text-slate-400">179 СТОЯНОК</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-emerald-400 font-semibold">● 1103 TESTS PASS</span>
            <span className="text-slate-600">/</span>
            <span className="text-slate-500">O(V³) HUNGARIAN</span>
          </div>
        </div>

        {/* Контентная область */}
        <div className="p-6 sm:p-8 overflow-y-auto relative z-10 flex flex-col gap-6">

          {/* Шапка: ПОЛНЫЙ ЛОГОТИП LINEOPS + технические плашки */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-[#1b2333] pb-6">
            <div className="flex flex-col gap-3">
              {/* Полный логотип LineOps из ассетов колоды */}
              <div className="flex items-center gap-3">
                <img
                  src="./pitch/assets/logo_lineops.png"
                  alt="LineOps"
                  className="h-12 sm:h-16 w-auto object-contain filter drop-shadow-[0_0_25px_rgba(139,156,255,0.35)]"
                />
              </div>

              {/* Плашки стиля XI (pw, pa, po, pk) */}
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                <span className="px-2 py-0.5 bg-[#8B9CFF] text-[#0A0A10] font-bold">
                  ОТО НА ПЕРРОНЕ
                </span>
                <span className="px-2 py-0.5 border border-[#8B9CFF] text-[#8B9CFF] font-bold">
                  SVO UUEE
                </span>
                <span className="px-2 py-0.5 bg-[#121622] border border-slate-700 text-slate-300">
                  РЕГЛАМЕНТ ≤ 15 МИН
                </span>
                <span className="px-2 py-0.5 bg-[#ECECF2] text-[#0A0A10] font-bold hidden sm:inline">
                  ФАП-147 B1/B2/A
                </span>
              </div>
            </div>

            <button
              onClick={handleClose}
              className="absolute top-9 right-6 sm:static p-2 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors border border-transparent hover:border-slate-700 cursor-pointer"
              title="Закрыть (ESC)"
              aria-label="Закрыть"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* 4 КОНКРЕТНЫХ ДЕЙСТВИЯ: МЕТРИКИ · ПОТОК ВЫЗОВОВ · ИНТЕГРАЦИИ · ПРЕЗЕНТАЦИЯ */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">

            {/* 01: Открыть метрики */}
            <button
              onClick={() => handleAction(onOpenMetrics)}
              className="group relative p-4 bg-[#0a0d15] hover:bg-[#0f1422] border border-[#1e273a] hover:border-[#8B9CFF] text-left transition-all flex flex-col justify-between gap-3 cursor-pointer shadow-lg"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">01</span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm">
                    Открыть метрики
                  </span>
                </div>
                <BarChart3 className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>
              <div className="text-xs text-slate-400 leading-snug">
                Сравнение стратегий: Венгерский алгоритм против жадного подбора, контрольные замеры SLA и расчёт экономики.
              </div>
              <div className="flex items-center gap-2 text-[10px] text-[#8B9CFF] font-mono">
                <span>БЕНЧМАРКИ</span>
                <span>·</span>
                <span>ВЕНГЕРСКИЙ VS ЖАДНЫЙ</span>
                <span>·</span>
                <span className="text-emerald-400">100% SLA</span>
              </div>
            </button>

            {/* 02: Поток вызовов */}
            <button
              onClick={() => handleAction(onRunFlow)}
              className="group relative p-4 bg-[#0a0d15] hover:bg-[#0f1422] border border-[#1e273a] hover:border-[#8B9CFF] text-left transition-all flex flex-col justify-between gap-3 cursor-pointer shadow-lg"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">02</span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm">
                    Поток вызовов
                  </span>
                </div>
                <Zap className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>
              <div className="text-xs text-slate-400 leading-snug">
                Живая реактивная симуляция смены: поток задач на перроне SVO, движение бригад B1/B2 и глобальная балансировка.
              </div>
              <div className="flex items-center gap-2 text-[10px] text-[#8B9CFF] font-mono">
                <span>РЕАКТИВНЫЙ ПОТОК</span>
                <span>·</span>
                <span>ДОРОЖНЫЙ ГРАФ SVO</span>
              </div>
            </button>

            {/* 03: Интеграции и API */}
            <button
              onClick={() => handleAction(onOpenIntegration)}
              className="group relative p-4 bg-[#0a0d15] hover:bg-[#0f1422] border border-[#1e273a] hover:border-[#8B9CFF] text-left transition-all flex flex-col justify-between gap-3 cursor-pointer shadow-lg"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">03</span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm">
                    Интеграции и API
                  </span>
                </div>
                <Network className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>
              <div className="text-xs text-slate-400 leading-snug">
                Офлайн OpenAPI Swagger документация, внешние вебхуки, Telegram-бот и защищенный узел LineProxy для смартфонов.
              </div>
              <div className="flex items-center gap-2 text-[10px] text-[#8B9CFF] font-mono">
                <span>SWAGGER UI</span>
                <span>·</span>
                <span>LINEPROXY</span>
                <span>·</span>
                <span>REST WEBHOOKS</span>
              </div>
            </button>

            {/* 04: Презентация (XI Deck) */}
            <button
              onClick={() => handleAction(onOpenPitch)}
              className="group relative p-4 bg-[#0a0d15] hover:bg-[#0f1422] border border-[#1e273a] hover:border-[#8B9CFF] text-left transition-all flex flex-col justify-between gap-3 cursor-pointer shadow-lg"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">04</span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm">
                    Презентация (XI Deck)
                  </span>
                </div>
                <Presentation className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>
              <div className="text-xs text-slate-400 leading-snug">
                Оригинальная чертёжная презентация проекта прямо в браузере: архитектура, математика и защита кейса.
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
              <span>Не открывать чертёж при запуске</span>
            </label>

            <button
              onClick={handleClose}
              className="w-full sm:w-auto px-6 py-2.5 bg-[#8B9CFF] hover:bg-[#a3b1ff] text-[#0A0A10] font-bold font-mono text-xs tracking-wider uppercase transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-md"
            >
              <span>Перейти на карту перрона</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

        </div>

        {/* Нижняя чертёжная полоса XI */}
        <div className="h-6 border-t border-[#1b2333] bg-[#05070c] px-4 flex items-center justify-between text-[9px] text-slate-500 font-mono tracking-widest shrink-0">
          <span>LINEOPS DISPATCH CORE · BLUEPRINT GUIDE · SVO UUEE</span>
          <span className="hidden sm:inline">ESC — ЗАКРЫТЬ</span>
        </div>
      </div>
    </div>
  );
};

export default WelcomeBlueprintModal;
