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

const TAG_PUNCHLINES: Record<string, string> = {
  'АЛГОС КУН-МАНКРЕСА': 'O(V³): жадный алгоритм нервно курит в сторонке',
  'СВОЙ ПРОТОКОЛ СВЯЗИ': 'Бинарный сокет: быстрее, чем техник добежит до стоянки 12',
  'МЕТРИКИ': '100% SLA: контрольные замеры подтверждают превосходство ядра',
  'CI/CD': 'Прод не падает, а если падает — поднимается быстрее, чем шасси',
  'ПРИЛОЖЕНИЕ': 'PWA работает даже в подвале терминала F без сети'
};

const ROTATING_PUNCHLINES: string[] = [
  'O(V³): жадный алгоритм нервно курит в сторонке',
  'Бинарный сокет: быстрее, чем техник добежит до стоянки 12',
  '100% SLA: контрольные замеры подтверждают превосходство ядра',
  'Прод не падает, а если падает — поднимается быстрее, чем шасси',
  'PWA работает даже в подвале терминала F без сети',
  'ФАП-147 соблюдён, кофе выпит, борт вылетит минута в минуту',
  'Шереметьево спит только в расписании — на перроне жизнь кипит',
  'Ни один болт не останется без контроля по регламенту ТО',
  'A-SMGCS видит всё: телематика перрона с точностью до метра',
  'LineOps Copilot слушает эфир и парсит команды на лету',
  'Сертификат B1/B2 на перроне ценнее, чем ключи от спорткара',
  'Граф перрона UUEE: 179 стоянок и ноль тупиков для тягачей',
  'Телеграм-бот и LineProxy доставляют наряд быстрее радиостанции',
  'Венгерский алгоритм: идеальный баланс ресурсов перрона',
  'Если диспетчер спокоен, значит на перроне запущен LineOps',
  'Критический путь пройден: ни единой минуты задержки рейса'
];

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
  const [activeTag, setActiveTag] = useState<string | null>(null);

  // Печатающаяся и стирающаяся строка с панчлайнами
  const [punchlineIdx, setPunchlineIdx] = useState<number>(0);
  const [displayedText, setDisplayedText] = useState<string>('');
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  useEffect(() => {
    setDisplayedText('');
    setIsDeleting(false);
  }, [activeTag]);

  useEffect(() => {
    if (!isOpen) return;

    const currentTarget = activeTag && TAG_PUNCHLINES[activeTag]
      ? TAG_PUNCHLINES[activeTag]
      : ROTATING_PUNCHLINES[punchlineIdx % ROTATING_PUNCHLINES.length];

    if (!isDeleting) {
      if (displayedText.length < currentTarget.length) {
        const timer = setTimeout(() => {
          setDisplayedText(currentTarget.slice(0, displayedText.length + 1));
        }, 32);
        return () => clearTimeout(timer);
      } else {
        // Стоит 4 секунды после полной печати
        const timer = setTimeout(() => {
          setIsDeleting(true);
        }, 4000);
        return () => clearTimeout(timer);
      }
    } else {
      if (displayedText.length > 0) {
        const timer = setTimeout(() => {
          setDisplayedText(currentTarget.slice(0, displayedText.length - 1));
        }, 16);
        return () => clearTimeout(timer);
      } else {
        setIsDeleting(false);
        setPunchlineIdx(prev => (prev + 1) % ROTATING_PUNCHLINES.length);
      }
    }
  }, [isOpen, displayedText, isDeleting, punchlineIdx, activeTag]);

  const handleMouseMove = (e: React.MouseEvent) => {
    const x = e.clientX;
    const y = e.clientY;
    setMousePos({ x, y });
    const normX = (x / window.innerWidth) - 0.5;
    setTilt(normX * 4);
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleAction = (action: () => void | Promise<void>) => {
    void action();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto overflow-x-hidden"
      style={{
        background: 'radial-gradient(ellipse at center, rgba(10, 14, 26, 0.96) 0%, rgba(3, 4, 8, 0.98) 100%)',
        backdropFilter: 'blur(14px)'
      }}
      onMouseMove={handleMouseMove}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <style>{`
        @keyframes lineopsFlow {
          0% { background-position: 0% 50%; }
          50% { background-position: 100% 50%; }
          100% { background-position: 0% 50%; }
        }
        @keyframes lineopsGlowCycle {
          0%, 100% { filter: drop-shadow(0 0 10px rgba(139, 156, 255, 0.9)); }
          33% { filter: drop-shadow(0 0 14px rgba(52, 211, 153, 0.9)); }
          66% { filter: drop-shadow(0 0 14px rgba(56, 189, 248, 0.9)); }
        }
      `}</style>

      {/* 
        ФОНОВЫЙ ASCII-САМОЛЁТ НА ВЕСЬ ЭКРАН (ВНЕ ПРЕДЕЛОВ РАБОЧЕЙ ОБЛАСТИ)
        Реагирует на мышь: наклон крыльев rotate(±2deg), подсветка нежно-голубым в радиусе курсора
      */}
      <div
        className="fixed inset-0 pointer-events-none flex items-center justify-center overflow-hidden z-0 select-none transition-transform duration-300 ease-out"
        style={{
          transform: `rotate(${tilt}deg) scale(1.02)`,
          transformOrigin: 'center center'
        }}
      >
        <img
          src="./pitch/assets/plane_ascii.png"
          alt=""
          className="w-[110vw] min-w-[1200px] max-w-[1800px] h-auto object-contain opacity-[0.07] mix-blend-screen filter contrast-125"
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
        Верстка без верхнего скролла: min-h-full с центрированием и адаптивными отступами
      */}
      <div className="min-h-full w-full flex flex-col justify-center items-center p-2 sm:p-3 md:p-4">
        <div
          className="relative w-full max-w-[1360px] my-auto flex flex-col text-[#ECECF2] select-none z-10"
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
          <div className="absolute -top-3 -left-3 w-8 h-8 pointer-events-none border-t-2 border-l-2 border-[#8B9CFF] opacity-80" />
          <div className="absolute -top-3 -right-3 w-8 h-8 pointer-events-none border-t-2 border-r-2 border-[#8B9CFF] opacity-80" />
          <div className="absolute -bottom-3 -left-3 w-8 h-8 pointer-events-none border-b-2 border-l-2 border-[#8B9CFF] opacity-80" />
          <div className="absolute -bottom-3 -right-3 w-8 h-8 pointer-events-none border-b-2 border-r-2 border-[#8B9CFF] opacity-80" />

          {/* Дополнительные прецизионные засечки (+) по осям координат */}
          <span className="absolute -top-3 left-1/4 text-sm text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>
          <span className="absolute -top-3 left-1/2 -translate-x-1/2 text-sm text-[#8B9CFF]/70 font-mono pointer-events-none select-none">+</span>
          <span className="absolute -top-3 left-3/4 text-sm text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>
          <span className="absolute -bottom-3 left-1/4 text-sm text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>
          <span className="absolute -bottom-3 left-1/2 -translate-x-1/2 text-sm text-[#8B9CFF]/70 font-mono pointer-events-none select-none">+</span>
          <span className="absolute -bottom-3 left-3/4 text-sm text-[#8B9CFF]/50 font-mono pointer-events-none select-none">+</span>

          {/* Чертёжный веер угловых лучей (FAN 15°, 30°, 45°, 60°, 75°) */}
          <svg
            className="absolute left-[-20px] bottom-[-20px] pointer-events-none opacity-20 w-[380px] h-[380px] z-0"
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
            className="absolute right-8 bottom-3 w-[300px] h-auto opacity-10 pointer-events-none filter invert hidden xl:block select-none z-0"
          />

          {/* ВЕРХНЯЯ ЧЕРТЁЖНАЯ ЛИНЕЙКА (Технический Datum и координаты) */}
          <div className="relative z-10 flex items-center justify-between px-3.5 py-2 border-b border-[#8B9CFF]/20 bg-[#06080F]/90 backdrop-blur-md">
            <div className="flex items-center gap-2 min-w-0 max-w-[45%] sm:max-w-none">
              <span className="text-[#8B9CFF] font-bold text-xs sm:text-sm md:text-base font-mono tracking-wide truncate">
                /home/charg3d/AEROFLOT_AND_PERVYE_ARE_THE_BEST
              </span>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 text-xs sm:text-sm font-mono shrink-0">
              <span className="text-slate-200 font-semibold tracking-wider">Лицейское Братство</span>
              <span className="text-slate-600">/</span>
              <div className="flex items-center gap-1.5 text-emerald-400 font-medium">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
                <span>прод жив</span>
              </div>
              <span className="text-slate-600 hidden sm:inline">/</span>
              <span className="text-slate-300 font-medium hidden sm:inline">b2b saas sixseven</span>
              <button
                onClick={onClose}
                className="ml-1 sm:ml-2 p-1 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                title="Закрыть (ESC)"
                aria-label="Закрыть"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* ГЛАВНОЕ СОДЕРЖИМОЕ ПЛАНШЕТА */}
          <div className="relative z-10 px-4 py-3 sm:px-6 sm:py-4 md:px-8 md:py-5 flex flex-col gap-3.5 sm:gap-4 md:gap-5">

            {/* ШАПКА: БОЛЬШОЕ ПОЛНОЕ ЛОГО LINEOPS В ЦЕНТРЕ + ТЕХНИЧЕСКИЕ ПЛАШКИ */}
            <div className="flex flex-col items-center text-center gap-2.5 sm:gap-3 pb-3 sm:pb-4 border-b border-dashed border-[#8B9CFF]/25">
              <img
                src="./pitch/assets/logo_lineops.png"
                alt="LineOps"
                className="h-16 sm:h-20 md:h-24 lg:h-28 max-h-32 w-auto object-contain filter drop-shadow-[0_0_40px_rgba(139,156,255,0.5)]"
              />

              <div className="flex flex-col items-center gap-1 max-w-3xl">
                <span className="text-xs sm:text-sm md:text-base uppercase tracking-[0.2em] text-[#8B9CFF] font-bold">
                  Интеллектуальная диспетчеризация оперативного ТО
                </span>
                <span className="text-[11px] sm:text-xs md:text-sm text-slate-300 font-mono leading-snug">
                  Оптимальное назначение сертифицированных инженеров B1/B2/A на перроне с учётом дорожной сети, нормативов ФАП-147 и телематики.
                </span>
              </div>

              {/* Технические теги по центру */}
              <div className="flex flex-col items-center gap-2.5 pt-0.5 w-full">
                <div className="flex flex-wrap items-center justify-center gap-2 text-xs sm:text-sm font-mono">
                  <button
                    type="button"
                    onClick={() => setActiveTag(activeTag === 'АЛГОС КУН-МАНКРЕСА' ? null : 'АЛГОС КУН-МАНКРЕСА')}
                    className={`px-2.5 py-1 font-bold tracking-wider cursor-pointer hover:scale-105 active:scale-95 transition-all ${
                      activeTag === 'АЛГОС КУН-МАНКРЕСА' ? 'bg-white text-[#0A0A10] shadow-[0_0_15px_#8B9CFF]' : 'bg-[#8B9CFF] text-[#0A0A10]'
                    }`}
                    title="Нажми, чтобы увидеть панчлайн"
                  >
                    АЛГОС КУН-МАНКРЕСА
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTag(activeTag === 'СВОЙ ПРОТОКОЛ СВЯЗИ' ? null : 'СВОЙ ПРОТОКОЛ СВЯЗИ')}
                    className={`px-2.5 py-1 border font-bold cursor-pointer hover:scale-105 active:scale-95 transition-all ${
                      activeTag === 'СВОЙ ПРОТОКОЛ СВЯЗИ' ? 'bg-[#8B9CFF]/20 border-white text-white shadow-[0_0_15px_#8B9CFF]' : 'border-[#8B9CFF] text-[#8B9CFF]'
                    }`}
                    title="Нажми, чтобы увидеть панчлайн"
                  >
                    СВОЙ ПРОТОКОЛ СВЯЗИ
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTag(activeTag === 'МЕТРИКИ' ? null : 'МЕТРИКИ')}
                    className={`px-2.5 py-1 border font-medium cursor-pointer hover:scale-105 active:scale-95 transition-all ${
                      activeTag === 'МЕТРИКИ' ? 'bg-slate-700 border-white text-white' : 'bg-[#101420] border-slate-700 text-slate-200'
                    }`}
                    title="Нажми, чтобы увидеть панчлайн"
                  >
                    МЕТРИКИ
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTag(activeTag === 'CI/CD' ? null : 'CI/CD')}
                    className={`px-2.5 py-1 font-bold cursor-pointer hover:scale-105 active:scale-95 transition-all ${
                      activeTag === 'CI/CD' ? 'bg-white text-emerald-950 shadow-[0_0_15px_#34D399]' : 'bg-[#ECECF2] text-[#0A0A10]'
                    }`}
                    title="Нажми, чтобы увидеть панчлайн"
                  >
                    CI/CD
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTag(activeTag === 'ПРИЛОЖЕНИЕ' ? null : 'ПРИЛОЖЕНИЕ')}
                    className={`px-2.5 py-1 border font-mono font-medium cursor-pointer hover:scale-105 active:scale-95 transition-all ${
                      activeTag === 'ПРИЛОЖЕНИЕ' ? 'bg-emerald-500/20 border-emerald-300 text-emerald-300 shadow-[0_0_15px_#34D399]' : 'border-emerald-500/50 text-emerald-400'
                    }`}
                    title="Нажми, чтобы увидеть панчлайн"
                  >
                    ПРИЛОЖЕНИЕ
                  </button>
                </div>

                {/* Строчка с панчлайнами (эффект печатной машинки, пауза 4 сек, стирание и цикл) */}
                <div className="flex items-center justify-center min-h-[34px] w-full max-w-2xl px-3.5 py-1 bg-[#080C16]/90 border border-[#8B9CFF]/35 rounded font-mono text-xs sm:text-sm text-[#8B9CFF] shadow-[0_0_14px_rgba(139,156,255,0.12)]">
                  <span className="text-emerald-400 font-bold shrink-0 mr-2 select-none">›</span>
                  <span className="text-slate-200 truncate sm:overflow-visible">«{displayedText}»</span>
                  <span className="inline-block w-1.5 h-3.5 bg-[#8B9CFF] ml-1.5 animate-pulse shrink-0" />
                </div>
              </div>
            </div>

            {/* 4 ИНЖЕНЕРНЫХ ДЕЙСТВИЯ (КРУПНЫЕ ЧИТАЕМЫЕ КАРТОЧКИ) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-3.5">

              {/* 01: Поток вызовов */}
              <button
                onClick={() => handleAction(onRunFlow)}
                className="group relative p-3.5 sm:p-4 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-3 cursor-pointer shadow-xl backdrop-blur-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 text-xs font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                      01
                    </span>
                    <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm sm:text-base">
                      Поток вызовов
                    </span>
                  </div>
                  <Zap className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
                </div>

                <div className="text-xs text-slate-300 font-mono leading-relaxed">
                  Живая реактивная симуляция смены: поток задач на перроне SVO, движение бригад B1/B2 и глобальная балансировка пула.
                </div>

                <div className="pt-2 border-t border-slate-800/80 flex flex-col gap-1 text-[11px] font-mono">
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
                className="group relative p-3.5 sm:p-4 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-3 cursor-pointer shadow-xl backdrop-blur-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 text-xs font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                      02
                    </span>
                    <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm sm:text-base">
                      Открыть метрики
                    </span>
                  </div>
                  <BarChart3 className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
                </div>

                <div className="text-xs text-slate-300 font-mono leading-relaxed">
                  Сравнение стратегий: Венгерский алгоритм O(V³) против жадного подбора, контрольные замеры SLA и расчёт окупаемости.
                </div>

                <div className="pt-2 border-t border-slate-800/80 flex flex-col gap-1 text-[11px] font-mono">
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
                className="group relative p-3.5 sm:p-4 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-3 cursor-pointer shadow-xl backdrop-blur-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 text-xs font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                      03
                    </span>
                    <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm sm:text-base">
                      Интеграции и API
                    </span>
                  </div>
                  <Network className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
                </div>

                <div className="text-xs text-slate-300 font-mono leading-relaxed">
                  Офлайн OpenAPI Swagger спецификация, внешние вебхуки, Telegram-бот и защищенный узел LineProxy для смартфонов инженеров.
                </div>

                <div className="pt-2 border-t border-slate-800/80 flex flex-col gap-1 text-[11px] font-mono">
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
                className="group relative p-3.5 sm:p-4 bg-[#080B14]/90 hover:bg-[#0E1322] border border-[#1b233a] hover:border-[#8B9CFF] text-left transition-all duration-200 flex flex-col justify-between gap-3 cursor-pointer shadow-xl backdrop-blur-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 text-xs font-bold bg-[#8B9CFF] text-[#0A0A10] font-mono">
                      04
                    </span>
                    <span className="font-bold text-white group-hover:text-[#8B9CFF] transition-colors text-sm sm:text-base">
                      Презентация
                    </span>
                  </div>
                  <Presentation className="w-4 h-4 text-slate-500 group-hover:text-[#8B9CFF] shrink-0 transition-colors" />
                </div>

                <div className="text-xs text-slate-300 font-mono leading-relaxed">
                  Интерактивный доклад: архитектура системы, математическая модель оптимизации ресурсов, нормативы ФАП-147 и экономика.
                </div>

                <div className="pt-2 border-t border-slate-800/80 flex flex-col gap-1 text-[11px] font-mono">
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
            <div className="flex items-center justify-center pt-2 sm:pt-3 border-t border-[#8B9CFF]/20">
              <button
                onClick={onClose}
                className="w-full sm:w-auto px-8 py-2.5 bg-[#8B9CFF] hover:bg-[#a3b1ff] text-[#0A0A10] font-bold font-mono text-xs sm:text-sm tracking-wider uppercase transition-colors flex items-center justify-center gap-2.5 cursor-pointer shadow-[0_0_20px_rgba(139,156,255,0.3)] hover:shadow-[0_0_30px_rgba(139,156,255,0.5)]"
              >
                <span>Перейти на карту перрона</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

          </div>

          {/* НИЖНЯЯ ЧЕРТЁЖНАЯ ЛИНЕЙКА (Технический футер) */}
          <div className="relative z-10 px-4 py-2 border-t border-[#8B9CFF]/20 flex items-center justify-center font-mono tracking-widest bg-[#06080F]/90 backdrop-blur-md overflow-hidden">
            <div className="relative flex items-center gap-2.5">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{
                  background: 'linear-gradient(135deg, #8B9CFF, #34D399)',
                  boxShadow: '0 0 10px #8B9CFF, 0 0 18px #34D399'
                }}
              />
              <span
                className="text-sm sm:text-base md:text-lg font-extrabold uppercase tracking-[0.25em] select-none cursor-default"
                style={{
                  background: 'linear-gradient(90deg, #8B9CFF 0%, #38BDF8 25%, #34D399 50%, #A78BFA 75%, #8B9CFF 100%)',
                  backgroundSize: '250% 100%',
                  WebkitBackgroundClip: 'text',
                  WebkitTextFillColor: 'transparent',
                  animation: 'lineopsFlow 4s ease infinite, lineopsGlowCycle 4s ease infinite'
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
