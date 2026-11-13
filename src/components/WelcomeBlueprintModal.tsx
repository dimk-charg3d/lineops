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
 *     04. Инженерная презентация (Интерактивный доклад: модель и защита)
 * ============================================================================
 */

import React, { useState, useEffect } from 'react';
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

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, dontShowAgain]);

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
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 md:p-6 overflow-y-auto"
      style={{
        background: 'radial-gradient(ellipse at center, rgba(10, 14, 26, 0.96) 0%, rgba(3, 4, 8, 0.98) 100%)',
        backdropFilter: 'blur(14px)'
      }}
      onClick={e => { if (e.target === e.currentTarget) handleClose(); }}
    >
      {/* 
        ФОНОВЫЙ ASCII-САМОЛЁТ НА ВЕСЬ ЭКРАН (ВНЕ ПРЕДЕЛОВ РАБОЧЕЙ ОБЛАСТИ)
        Едва заметный (кое-как видимый контур), масштаб на всё окно браузера
      */}
      <div className="fixed inset-0 pointer-events-none flex items-center justify-center overflow-hidden z-0 select-none">
        <img
          src="./pitch/assets/plane_ascii.png"
          alt=""
          className="w-[110vw] min-w-[1200px] max-w-[1800px] h-auto object-contain opacity-[0.07] mix-blend-screen filter contrast-125"
        />
      </div>

      {/* 
        ОТКРЫТЫЙ ЧЕРТЁЖНЫЙ ХОЛСТ LINEOPS
        Без замкнутой прямоугольной рамки: открытый CAD планшет с визирами и крупной типографикой
      */}
      <div
        className="relative w-full max-w-[1380px] my-auto flex flex-col text-[#ECECF2] select-none z-10"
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
        <div className="absolute -top-3 -left-3 w-9 h-9 pointer-events-none border-t-2 border-l-2 border-[#8B9CFF] opacity-80" />
        <div className="absolute -top-3 -right-3 w-9 h-9 pointer-events-none border-t-2 border-r-2 border-[#8B9CFF] opacity-80" />
        <div className="absolute -bottom-3 -left-3 w-9 h-9 pointer-events-none border-b-2 border-l-2 border-[#8B9CFF] opacity-80" />
        <div className="absolute -bottom-3 -right-3 w-9 h-9 pointer-events-none border-b-2 border-r-2 border-[#8B9CFF] opacity-80" />

        {/* Дополнительные прецизионные засечки (+) по осям координат */}
        <span className="absolute -top-3 left-1/4 text-sm text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>
        <span className="absolute -top-3 left-1/2 -translate-x-1/2 text-sm text-[#8B9CFF]/70 font-mono pointer-events-none select-none">+</span>
        <span className="absolute -top-3 left-3/4 text-sm text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>
        <span className="absolute -bottom-3 left-1/4 text-sm text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>
        <span className="absolute -bottom-3 left-1/2 -translate-x-1/2 text-sm text-[#8B9CFF]/70 font-mono pointer-events-none select-none">+</span>
        <span className="absolute -bottom-3 left-3/4 text-sm text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>

        {/* Чертёжный веер угловых лучей (FAN 15°, 30°, 45°, 60°, 75°) */}
        <svg
          className="absolute left-[-30px] bottom-[-30px] pointer-events-none opacity-20 w-[440px] h-[440px] z-0"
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
          className="absolute right-10 bottom-4 w-[360px] h-auto opacity-10 pointer-events-none filter invert hidden xl:block select-none z-0"
        />

        {/* ВЕРХНЯЯ ЧЕРТЁЖНАЯ ЛИНЕЙКА (Технический Datum и координаты) */}
        <div className="relative z-10 flex items-center justify-between px-4 py-2.5 border-b border-[#8B9CFF]/20 text-xs sm:text-sm text-slate-300 font-mono tracking-wider bg-[#06080F]/85 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <span className="text-[#8B9CFF] font-bold tracking-widest">LINEOPS BLUEPRINT</span>
            <span className="text-slate-600">/</span>
            <span className="text-slate-200 font-semibold">UUEE · ШЕРЕМЕТЬЕВО</span>
            <span className="hidden sm:inline text-slate-600">/</span>
            <span className="hidden sm:inline text-slate-300">179 СТОЯНОК</span>
            <span className="hidden md:inline text-slate-600">/</span>
            <span className="hidden md:inline text-slate-400">DATUM 55°58'22"N 037°24'53"E</span>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden sm:flex items-center gap-2 text-emerald-400 font-medium">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>CORE: ACTIVE</span>
            </div>
            <span className="text-slate-600">/</span>
            <span className="text-slate-300 font-medium">O(V³) HUNGARIAN</span>
            <button
              onClick={handleClose}
              className="ml-2 p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              title="Закрыть (ESC)"
              aria-label="Закрыть"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* ГЛАВНОЕ СОДЕРЖИМОЕ ПЛАНШЕТА */}
        <div className="relative z-10 p-5 sm:p-7 md:p-10 flex flex-col gap-7 md:gap-9">

          {/* ШАПКА: БОЛЬШОЕ ПОЛНОЕ ЛОГО LINEOPS В ЦЕНТРЕ + ТЕХНИЧЕСКИЕ ПЛАШКИ */}
          <div className="flex flex-col items-center text-center gap-5 pb-6 border-b border-dashed border-[#8B9CFF]/25">
            <img
              src="./pitch/assets/logo_lineops.png"
              alt="LineOps"
              className="h-28 sm:h-36 md:h-44 max-h-48 w-auto object-contain filter drop-shadow-[0_0_50px_rgba(139,156,255,0.55)]"
            />

            <div className="flex flex-col items-center gap-2 max-w-3xl">
              <span className="text-sm sm:text-base md:text-lg uppercase tracking-[0.25em] text-[#8B9CFF] font-bold">
                Интеллектуальная диспетчеризация оперативного ТО
              </span>
              <span className="text-xs sm:text-sm md:text-base text-slate-300 font-mono leading-relaxed">
                Оптимальное назначение сертифицированных инженеров B1/B2/A на перроне с учётом дорожной сети, нормативов ФАП-147 и телематики.
              </span>
            </div>

            {/* Технические теги по центру */}
            <div className="flex flex-wrap items-center justify-center gap-2.5 text-xs sm:text-sm font-mono pt-1">
              <span className="px-3 py-1.5 bg-[#8B9CFF] text-[#0A0A10] font-bold tracking-wider">
                ОТО НА ПЕРРОНЕ
              </span>
              <span className="px-3 py-1.5 border border-[#8B9CFF] text-[#8B9CFF] font-bold">
                SVO UUEE
              </span>
              <span className="px-3 py-1.5 bg-[#101420] border border-slate-700 text-slate-200 font-medium">
                РЕГЛАМЕНТ ≤ 15 МИН
              </span>
              <span className="px-3 py-1.5 bg-[#ECECF2] text-[#0A0A10] font-bold hidden sm:inline">
                ФАП-147 B1/B2/A
              </span>
              <span className="px-3 py-1.5 border border-emerald-500/50 text-emerald-400 font-mono font-medium hidden md:inline">
                A-SMGCS + ГЛОНАСС
              </span>
            </div>
          </div>

          {/* 4 ИНЖЕНЕРНЫХ ДЕЙСТВИЯ (КРУПНЫЕ ЧИТАЕМЫЕ КАРТОЧКИ) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4.5">

            {/* 01: Поток вызовов */}
            <button
              onClick={() => handleAction(onRunFlow)}
              className="group relative p-5 sm:p-6 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-5 cursor-pointer shadow-xl backdrop-blur-sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="px-2 py-0.5 text-xs sm:text-sm font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                    01
                  </span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-base sm:text-lg">
                    Поток вызовов
                  </span>
                </div>
                <Zap className="w-5 h-5 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>

              <div className="text-xs sm:text-sm text-slate-300 font-mono leading-relaxed">
                Живая реактивная симуляция смены: поток задач на перроне SVO, движение бригад B1/B2 и глобальная балансировка пула.
              </div>

              <div className="pt-2.5 border-t border-slate-800/80 flex flex-col gap-1.5 text-xs font-mono">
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
              className="group relative p-5 sm:p-6 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-5 cursor-pointer shadow-xl backdrop-blur-sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="px-2 py-0.5 text-xs sm:text-sm font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                    02
                  </span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-base sm:text-lg">
                    Открыть метрики
                  </span>
                </div>
                <BarChart3 className="w-5 h-5 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>

              <div className="text-xs sm:text-sm text-slate-300 font-mono leading-relaxed">
                Сравнение стратегий: Венгерский алгоритм O(V³) против жадного подбора, контрольные замеры SLA и расчёт окупаемости.
              </div>

              <div className="pt-2.5 border-t border-slate-800/80 flex flex-col gap-1.5 text-xs font-mono">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">БЕНЧМАРКИ</span>
                  <span className="text-emerald-400 font-bold">100% SLA</span>
                </div>
                <div className="text-slate-400 truncate">
                  ВЕНГЕРСКИЙ VS ЖАДНЫЙ
                </div>
              </div>
            </button>

            {/* 03: Интеграции и API */}
            <button
              onClick={() => handleAction(onOpenIntegration)}
              className="group relative p-5 sm:p-6 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-5 cursor-pointer shadow-xl backdrop-blur-sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="px-2 py-0.5 text-xs sm:text-sm font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                    03
                  </span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-base sm:text-lg">
                    Интеграции и API
                  </span>
                </div>
                <Network className="w-5 h-5 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>

              <div className="text-xs sm:text-sm text-slate-300 font-mono leading-relaxed">
                Офлайн OpenAPI Swagger спецификация, внешние вебхуки, Telegram-бот и защищенный узел LineProxy для смартфонов инженеров.
              </div>

              <div className="pt-2.5 border-t border-slate-800/80 flex flex-col gap-1.5 text-xs font-mono">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">OPENAPI 3.0</span>
                  <span className="text-[#8B9CFF] font-bold">SWAGGER UI</span>
                </div>
                <div className="text-slate-400 truncate">
                  LINEPROXY + TELEGRAM BOT
                </div>
              </div>
            </button>

            {/* 04: Инженерная презентация */}
            <button
              onClick={() => handleAction(onOpenPitch)}
              className="group relative p-5 sm:p-6 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-5 cursor-pointer shadow-xl backdrop-blur-sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="px-2 py-0.5 text-xs sm:text-sm font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                    04
                  </span>
                  <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-base sm:text-lg">
                    Инженерная презентация
                  </span>
                </div>
                <Presentation className="w-5 h-5 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
              </div>

              <div className="text-xs sm:text-sm text-slate-300 font-mono leading-relaxed">
                Интерактивный доклад: архитектура системы, математическая модель оптимизации ресурсов, нормативы ФАП-147 и экономика.
              </div>

              <div className="pt-2.5 border-t border-slate-800/80 flex flex-col gap-1.5 text-xs font-mono">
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

          {/* НИЖНЯЯ ПАНЕЛЬ ПЕРЕХОДА И КЛАВИАТУРНЫХ ПОДСКАЗОК */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-5 pt-4 border-t border-[#8B9CFF]/20">
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2.5 text-sm sm:text-base text-slate-300 hover:text-white cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={dontShowAgain}
                  onChange={e => setDontShowAgain(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-[#8B9CFF] focus:ring-0 cursor-pointer"
                />
                <span>Не открывать чертёж при запуске</span>
              </label>

              <div className="hidden md:flex items-center gap-3 text-xs text-slate-400 font-mono">
                <span>[ESC] ЗАКРЫТЬ</span>
                <span>·</span>
                <span>[P] ДОКЛАД</span>
                <span>·</span>
                <span>[ПРОБЕЛ] ПАУЗА</span>
              </div>
            </div>

            <button
              onClick={handleClose}
              className="w-full sm:w-auto px-8 py-3.5 bg-[#8B9CFF] hover:bg-[#a3b1ff] text-[#0A0A10] font-bold font-mono text-sm sm:text-base tracking-wider uppercase transition-colors flex items-center justify-center gap-3 cursor-pointer shadow-[0_0_20px_rgba(139,156,255,0.3)] hover:shadow-[0_0_30px_rgba(139,156,255,0.5)]"
            >
              <span>Перейти на карту перрона</span>
              <ArrowRight className="w-5 h-5" />
            </button>
          </div>

        </div>

        {/* НИЖНЯЯ ЧЕРТЁЖНАЯ ЛИНЕЙКА (Технический футер) */}
        <div className="relative z-10 px-4 py-2 border-t border-[#8B9CFF]/20 flex items-center justify-between text-xs sm:text-sm text-slate-400 font-mono tracking-widest bg-[#06080F]/85 backdrop-blur-md">
          <span>LINEOPS DISPATCH CORE · АЭРОДРОМ ШЕРЕМЕТЬЕВО (SVO / UUEE) · 179 СТОЯНОК</span>
          <span className="hidden sm:inline">ФЕДЕРАЛЬНЫЙ ЭТАП · ИНЖЕНЕРЫ ТРАНСПОРТА</span>
        </div>
      </div>
    </div>
  );
};

export default WelcomeBlueprintModal;
