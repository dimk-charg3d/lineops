/**
 * ============================================================================
 * ЧЕРТЁЖ АРХИТЕКТУРЫ LINEOPS (BLUEPRINT MODAL)
 * ----------------------------------------------------------------------------
 * Аутентичный визуальный язык инженерного чертежа / CAD:
 * - Тёмный чертёжный фон night (#05070D) без замкнутой прямоугольной коробки
 * - Открытая сетка координат, прецизионные визирные кресты (+) и угловые засечки
 * - Полноэкранный фоновый ASCII-самолёт на весь экран с едва заметной прозрачностью
 * - Крупный центрированный логотип LineOps (logo_lineops.png)
 * - Увеличенные читаемые шрифты для всех элементов и технических плашек
 * - 4 конкретных инженерных модуля:
 *     01. Поток вызовов (Реактивная симуляция смены на перроне)
 *     02. Открыть метрики (Бенчмарки Венгерского алгоритма и экономика)
 *     03. Интеграции и API (OpenAPI, вебхуки, Telegram-бот, LineProxy)
 *     04. Презентация (Интерактивный доклад: модель и защита)
 * ============================================================================
 */

import React, { useEffect, useState } from 'react';
import { X, BarChart3, Zap, Network, Presentation, ArrowRight } from 'lucide-react';

export interface WelcomeBlueprintModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRunFlow: () => void | Promise<void>;
  onOpenMetrics: () => void | Promise<void>;
  onOpenIntegration: () => void | Promise<void>;
  onOpenPitch: () => void;
}

export const WelcomeBlueprintModal: React.FC<WelcomeBlueprintModalProps> = ({
  isOpen,
  onClose,
  onRunFlow,
  onOpenMetrics,
  onOpenIntegration,
  onOpenPitch
}) => {
  const [mousePos, setMousePos] = useState<{ x: number; y: number } | null>(null);
  const [tilt, setTilt] = useState<number>(0);

  const handleMouseMove = (e: React.MouseEvent) => {
    const x = e.clientX;
    const y = e.clientY;
    setMousePos({ x, y });
    const normX = (x / window.innerWidth) - 0.5;
    setTilt(normX * 4);
  };

  const handleDismiss = () => {
    try {
      localStorage.setItem('lineops.hide_blueprint_guide', '1');
    } catch { /* без хранилища */ }
    onClose();
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleDismiss();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleAction = (action: () => void | Promise<void>) => {
    try {
      localStorage.setItem('lineops.hide_blueprint_guide', '1');
    } catch { /* без хранилища */ }
    void action();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 overflow-hidden flex flex-col justify-center items-center"
      style={{
        background: 'radial-gradient(ellipse at center, rgba(10, 14, 26, 0.96) 0%, rgba(3, 4, 8, 0.98) 100%)',
        backdropFilter: 'blur(14px)'
      }}
      onMouseMove={handleMouseMove}
      onClick={e => { if (e.target === e.currentTarget) handleDismiss(); }}
    >
      <style>{`
        @keyframes lineopsGrayBlueFlow {
          0% { background-position: 0% 50%; }
          50% { background-position: 100% 50%; }
          100% { background-position: 0% 50%; }
        }
        @keyframes lineopsGrayBlueGlow {
          0%, 100% { filter: drop-shadow(0 0 8px rgba(148, 163, 184, 0.65)); }
          50% { filter: drop-shadow(0 0 14px rgba(125, 211, 252, 0.85)); }
        }
      `}</style>

      {/* 
        ФОНОВЫЙ ASCII-САМОЛЁТ НА ВЕСЬ ЭКРАН (ВНЕ ПРЕДЕЛОВ РАБОЧЕЙ ОБЛАСТИ)
        Реагирует на мышь: наклон крыльев rotate(±2deg), подсветка нежно-голубым в радиусе курсора
      */}
      <div
        className="absolute inset-0 pointer-events-none flex items-center justify-center overflow-hidden z-0 select-none transition-transform duration-300 ease-out"
        style={{
          transform: `rotate(${tilt}deg) scale(1.02)`,
          transformOrigin: 'center center'
        }}
      >
        <img
          src="./pitch/assets/plane_ascii.png"
          alt=""
          className="w-[110vw] min-w-[1200px] max-w-[1800px] h-auto object-contain opacity-[0.09] mix-blend-screen filter contrast-125"
        />

        {mousePos && (
          <div
            className="absolute inset-0 flex items-center justify-center animate-pulse"
            style={{
              maskImage: `radial-gradient(circle 260px at ${mousePos.x}px ${mousePos.y}px, black 0%, rgba(0,0,0,0.5) 50%, transparent 100%)`,
              WebkitMaskImage: `radial-gradient(circle 260px at ${mousePos.x}px ${mousePos.y}px, black 0%, rgba(0,0,0,0.5) 50%, transparent 100%)`
            }}
          >
            <img
              src="./pitch/assets/plane_ascii.png"
              alt=""
              className="w-[110vw] min-w-[1200px] max-w-[1800px] h-auto object-contain mix-blend-screen"
              style={{
                filter: 'drop-shadow(0 0 16px rgba(139, 156, 255, 0.95)) brightness(1.7) contrast(1.5)',
                opacity: 0.65
              }}
            />
          </div>
        )}
      </div>

      {/* 
        ОТКРЫТЫЙ ЧЕРТЁЖНЫЙ ХОЛСТ LINEOPS
        Верстка без скролла: изолированный контейнер контента с прозрачными чертёжными линейками
      */}
      <div className="relative z-10 w-full h-full overflow-y-auto overflow-x-hidden flex flex-col justify-center items-center p-2 sm:p-3 md:p-4">
        <div
          className="relative w-full max-w-[1520px] 2xl:max-w-[1640px] my-auto flex flex-col text-[#ECECF2] select-none z-10"
          style={{
            fontFamily: "'Martian Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, monospace"
          }}
        >
          {/* Базовая чертёжная подложка: крупная сетка 200px + мелкая сетка 40px */}
          <div
            className="absolute inset-0 pointer-events-none rounded-none"
            style={{
              backgroundImage: `
                linear-gradient(rgba(139, 156, 255, 0.08) 1px, transparent 1px),
                linear-gradient(90deg, rgba(139, 156, 255, 0.08) 1px, transparent 1px),
                linear-gradient(rgba(255, 255, 255, 0.025) 1px, transparent 1px),
                linear-gradient(90deg, rgba(255, 255, 255, 0.025) 1px, transparent 1px)
              `,
              backgroundSize: '200px 200px, 200px 200px, 40px 40px, 40px 40px',
              backgroundPosition: '-1px -1px',
              maskImage: 'radial-gradient(circle at center, black 85%, transparent 100%)',
              WebkitMaskImage: 'radial-gradient(circle at center, black 85%, transparent 100%)'
            }}
          />

          {/* Инженерные угловые визиры (открытая рамка без сплошных линий) */}
          <div className="absolute -top-3.5 -left-3.5 w-10 h-10 pointer-events-none border-t-2 border-l-2 border-[#8B9CFF] opacity-80" />
          <div className="absolute -top-3.5 -right-3.5 w-10 h-10 pointer-events-none border-t-2 border-r-2 border-[#8B9CFF] opacity-80" />
          <div className="absolute -bottom-3.5 -left-3.5 w-10 h-10 pointer-events-none border-b-2 border-l-2 border-[#8B9CFF] opacity-80" />
          <div className="absolute -bottom-3.5 -right-3.5 w-10 h-10 pointer-events-none border-b-2 border-r-2 border-[#8B9CFF] opacity-80" />

          {/* Дополнительные прецизионные засечки (+) по осям координат */}
          <span className="absolute -top-3 left-1/4 text-base text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>
          <span className="absolute -top-3 left-1/2 -translate-x-1/2 text-base text-[#8B9CFF]/70 font-mono pointer-events-none select-none">+</span>
          <span className="absolute -top-3 left-3/4 text-base text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>
          <span className="absolute -bottom-3 left-1/4 text-base text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>
          <span className="absolute -bottom-3 left-1/2 -translate-x-1/2 text-base text-[#8B9CFF]/70 font-mono pointer-events-none select-none">+</span>
          <span className="absolute -bottom-3 left-3/4 text-base text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>

          {/* Чертёжный веер угловых лучей (FAN 15°, 30°, 45°, 60°, 75°) */}
          <svg
            className="absolute left-[-20px] bottom-[-20px] pointer-events-none opacity-20 w-[420px] h-[420px] z-0"
            viewBox="0 0 440 440"
          >
            <line x1="0" y1="440" x2="440" y2="320" stroke="#8B9CFF" strokeWidth="1" strokeDasharray="4 4" />
            <line x1="0" y1="440" x2="440" y2="190" stroke="#8B9CFF" strokeWidth="1" strokeDasharray="4 4" />
            <line x1="0" y1="440" x2="320" y2="0" stroke="#8B9CFF" strokeWidth="1" strokeDasharray="4 4" />
            <line x1="0" y1="440" x2="190" y2="0" stroke="#8B9CFF" strokeWidth="1" strokeDasharray="4 4" />
            <line x1="0" y1="440" x2="85" y2="0" stroke="#8B9CFF" strokeWidth="1" strokeDasharray="4 4" />
            <text x="380" y="315" fill="#8B9CFF" fontSize="11" fontFamily="Martian Mono">15°</text>
            <text x="380" y="185" fill="#8B9CFF" fontSize="11" fontFamily="Martian Mono">30°</text>
            <text x="280" y="25" fill="#8B9CFF" fontSize="11" fontFamily="Martian Mono">45°</text>
            <text x="155" y="25" fill="#8B9CFF" fontSize="11" fontFamily="Martian Mono">60°</text>
            <text x="60" y="25" fill="#8B9CFF" fontSize="11" fontFamily="Martian Mono">75°</text>
          </svg>

          {/* Дополнительный чертёж Superjet в правом углу */}
          <img
            src="./pitch/assets/art_ssj.png"
            alt=""
            className="absolute right-8 bottom-3 w-[340px] h-auto opacity-10 pointer-events-none filter invert hidden xl:block select-none z-0"
          />

          {/* ВЕРХНЯЯ ЧЕРТЁЖНАЯ ЛИНЕЙКА (Технический Datum и координаты, прозрачная без глухой плашки) */}
          <div className="relative z-10 flex items-center justify-between px-4 sm:px-5 py-2 sm:py-2.5 border-b border-[#8B9CFF]/20">
            <div className="flex items-center gap-2 min-w-0 max-w-[50%] sm:max-w-none">
              <span className="text-[#8B9CFF] font-bold text-sm sm:text-base md:text-lg lg:text-xl font-mono tracking-wide truncate">
                /home/charg3d/AEROFLOT_AND_PERVYE_ARE_THE_BEST
              </span>
            </div>

            <div className="flex items-center gap-3 sm:gap-4 text-xs sm:text-sm md:text-base font-mono shrink-0">
              <span className="text-slate-200 font-semibold tracking-wider">Лицейское Братство</span>
              <span className="text-slate-600">/</span>
              <div className="flex items-center gap-2 text-emerald-400 font-medium">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
                <span>прод жив</span>
              </div>
              <span className="text-slate-600 hidden sm:inline">/</span>
              <span className="text-slate-300 font-medium hidden sm:inline">b2b saas sixseven</span>
              <button
                onClick={handleDismiss}
                className="ml-1 sm:ml-2 p-1.5 text-slate-400 hover:text-white hover:bg-slate-800/60 transition-colors cursor-pointer"
                title="Закрыть (ESC)"
                aria-label="Закрыть"
              >
                <X className="w-5 h-5 sm:w-6 sm:h-6" />
              </button>
            </div>
          </div>

          {/* ГЛАВНОЕ СОДЕРЖИМОЕ ПЛАНШЕТА */}
          <div className="relative z-10 p-3.5 sm:p-5 md:p-6 flex flex-col gap-3.5 sm:gap-4 md:gap-4.5">

            {/* ШАПКА: БОЛЬШОЕ ЧИСТОЕ ЛОГО LINEOPS В ЦЕНТРЕ + ТЕХНИЧЕСКИЕ ПЛАШКИ */}
            <div className="flex flex-col items-center text-center gap-2.5 sm:gap-3 pb-3 sm:pb-3.5 border-b border-dashed border-[#8B9CFF]/25">
              <img
                src="./pitch/assets/logo_lineops.png"
                alt="LineOps"
                className="h-20 sm:h-24 md:h-28 lg:h-32 xl:h-36 max-h-40 w-auto object-contain filter drop-shadow-[0_0_35px_rgba(139,156,255,0.5)]"
              />

              <div className="flex flex-col items-center gap-1 max-w-5xl">
                <span className="text-sm sm:text-base md:text-lg lg:text-xl uppercase tracking-[0.14em] sm:tracking-[0.18em] text-[#8B9CFF] font-bold text-center">
                  Интеллектуальная диспетчеризация <span className="whitespace-nowrap">оперативного ТО</span>
                </span>
                <span className="text-xs sm:text-sm md:text-base text-slate-300 font-mono leading-relaxed">
                  Назначение инженеров B1/B2/A на перроне: дорожный граф, ФАП-147 и телематика.
                </span>
              </div>

              {/* Технические теги по центру */}
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs sm:text-sm md:text-base font-mono pt-0.5">
                <span className="px-3.5 py-1.5 bg-[#8B9CFF] text-[#0A0A10] font-bold tracking-wider">
                  АЛГОС КУН-МАНКРЕСА
                </span>
                <span className="px-3.5 py-1.5 border border-[#8B9CFF] text-[#8B9CFF] font-bold">
                  СВОЙ ПРОТОКОЛ СВЯЗИ
                </span>
                <span className="px-3.5 py-1.5 border border-slate-700 bg-[#101420] text-slate-200 font-medium">
                  МЕТРИКИ
                </span>
                <span className="px-3.5 py-1.5 bg-[#ECECF2] text-[#0A0A10] font-bold">
                  CI/CD
                </span>
                <span className="px-3.5 py-1.5 border border-emerald-500/50 text-emerald-400 font-mono font-medium">
                  ПРИЛОЖЕНИЕ
                </span>
              </div>
            </div>

            {/* 4 ИНЖЕНЕРНЫХ ДЕЙСТВИЯ (КРУПНЫЕ ЧИТАЕМЫЕ КАРТОЧКИ) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-3.5 md:gap-4">

              {/* 01: Поток вызовов */}
              <button
                onClick={() => handleAction(onRunFlow)}
                className="group relative p-3.5 sm:p-4 md:p-4.5 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-3 cursor-pointer shadow-xl backdrop-blur-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 text-xs sm:text-sm md:text-base font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                      01
                    </span>
                    <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-base sm:text-lg md:text-xl">
                      Поток вызовов
                    </span>
                  </div>
                  <Zap className="w-5 h-5 sm:w-6 sm:h-6 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
                </div>

                <div className="text-xs sm:text-sm md:text-base text-slate-300 font-mono leading-snug">
                  Реактивная симуляция смены: поток задач на перроне SVO и балансировка бригад B1/B2.
                </div>

                <div className="pt-2 border-t border-slate-800/80 flex flex-col gap-0.5 text-xs sm:text-sm font-mono">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">РЕАКТИВНЫЙ ПОТОК</span>
                    <span className="text-[#8B9CFF] font-bold">SVO LIVE</span>
                  </div>
                  <div className="text-slate-400 truncate">
                    ДОРОЖНЫЙ ГРАФ ШЕРЕМЕТЬЕВО
                  </div>
                </div>
              </button>

              {/* 02: Открыть метрики */}
              <button
                onClick={() => handleAction(onOpenMetrics)}
                className="group relative p-3.5 sm:p-4 md:p-4.5 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-3 cursor-pointer shadow-xl backdrop-blur-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 text-xs sm:text-sm md:text-base font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                      02
                    </span>
                    <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-base sm:text-lg md:text-xl">
                      Открыть метрики
                    </span>
                  </div>
                  <BarChart3 className="w-5 h-5 sm:w-6 sm:h-6 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
                </div>

                <div className="text-xs sm:text-sm md:text-base text-slate-300 font-mono leading-snug">
                  Кабинет начальника смены: живой мониторинг KPI, динамика соблюдения SLA и контроль рисков.
                </div>

                <div className="pt-2 border-t border-slate-800/80 flex flex-col gap-0.5 text-xs sm:text-sm font-mono">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">КАБИНЕТ НАЧАЛЬНИКА</span>
                    <span className="text-emerald-400 font-bold">МОНИТОРИНГ</span>
                  </div>
                  <div className="text-slate-400 truncate">
                    SLA · ETA · КОНВЕЙЕР ВЫЗОВОВ
                  </div>
                </div>
              </button>

              {/* 03: Интеграции и API */}
              <button
                onClick={() => handleAction(onOpenIntegration)}
                className="group relative p-3.5 sm:p-4 md:p-4.5 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-3 cursor-pointer shadow-xl backdrop-blur-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 text-xs sm:text-sm md:text-base font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                      03
                    </span>
                    <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-base sm:text-lg md:text-xl">
                      Интеграции и API
                    </span>
                  </div>
                  <Network className="w-5 h-5 sm:w-6 sm:h-6 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
                </div>

                <div className="text-xs sm:text-sm md:text-base text-slate-300 font-mono leading-snug">
                  OpenAPI спецификация, внешние вебхуки, Telegram-бот и защищенный узел LineProxy.
                </div>

                <div className="pt-2 border-t border-slate-800/80 flex flex-col gap-0.5 text-xs sm:text-sm font-mono">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">OPENAPI 3.0</span>
                    <span className="text-[#8B9CFF] font-bold">SWAGGER UI</span>
                  </div>
                  <div className="text-slate-400 truncate">
                    LINEPROXY + TELEGRAM BOT
                  </div>
                </div>
              </button>

              {/* 04: Презентация */}
              <button
                onClick={() => handleAction(onOpenPitch)}
                className="group relative p-3.5 sm:p-4 md:p-4.5 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-3 cursor-pointer shadow-xl backdrop-blur-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 text-xs sm:text-sm md:text-base font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                      04
                    </span>
                    <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-base sm:text-lg md:text-xl">
                      Презентация
                    </span>
                  </div>
                  <Presentation className="w-5 h-5 sm:w-6 sm:h-6 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
                </div>

                <div className="text-xs sm:text-sm md:text-base text-slate-300 font-mono leading-snug">
                  Интерактивный доклад: архитектура системы, математическая модель, нормативы и экономика.
                </div>

                <div className="pt-2 border-t border-slate-800/80 flex flex-col gap-0.5 text-xs sm:text-sm font-mono">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">ИНТЕРАКТИВНЫЙ ДОКЛАД</span>
                    <span className="text-[#8B9CFF] font-bold">15 СЛАЙДОВ</span>
                  </div>
                  <div className="text-slate-400 truncate">
                    КЛАВИША P · ПОЛНОЭКРАННЫЙ РЕЖИМ
                  </div>
                </div>
              </button>

            </div>

            {/* НИЖНЯЯ ПАНЕЛЬ ПЕРЕХОДА */}
            <div className="flex items-center justify-center pt-2 sm:pt-2.5 border-t border-[#8B9CFF]/20">
              <button
                onClick={handleDismiss}
                className="w-full sm:w-auto px-10 sm:px-14 py-2.5 sm:py-3 bg-[#8B9CFF] hover:bg-[#a3b1ff] text-[#0A0A10] font-bold font-mono text-sm sm:text-base md:text-lg tracking-wider uppercase transition-colors flex items-center justify-center gap-2.5 cursor-pointer shadow-[0_0_20px_rgba(139,156,255,0.3)] hover:shadow-[0_0_30px_rgba(139,156,255,0.5)]"
              >
                <span>Перейти на карту перрона</span>
                <ArrowRight className="w-5 h-5 sm:w-6 sm:h-6" />
              </button>
            </div>

          </div>

          {/* НИЖНЯЯ ЧЕРТЁЖНАЯ ЛИНЕЙКА (Технический футер, прозрачная чертёжная рамка) */}
          <div className="relative z-10 px-4 py-2 sm:py-2.5 border-t border-[#8B9CFF]/20 flex items-center justify-center font-mono tracking-widest overflow-hidden">
            <div className="relative flex items-center gap-2.5">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{
                  background: 'linear-gradient(135deg, #94A3B8, #7DD3FC)',
                  boxShadow: '0 0 8px rgba(125, 211, 252, 0.7), 0 0 14px rgba(148, 163, 184, 0.5)'
                }}
              />
              <span
                className="text-base sm:text-lg md:text-xl lg:text-2xl font-extrabold uppercase tracking-[0.25em] select-none cursor-default"
                style={{
                  background: 'linear-gradient(90deg, #94A3B8 0%, #CBD5E1 25%, #7DD3FC 50%, #8B9CFF 75%, #38BDF8 90%, #94A3B8 100%)',
                  backgroundSize: '250% 100%',
                  WebkitBackgroundClip: 'text',
                  WebkitTextFillColor: 'transparent',
                  animation: 'lineopsGrayBlueFlow 4.5s ease infinite, lineopsGrayBlueGlow 4.5s ease infinite'
                }}
              >
                made by::charg3d
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default WelcomeBlueprintModal;
