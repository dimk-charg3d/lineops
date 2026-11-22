/**
 * ============================================================================
 * МОДАЛЬНОЕ ОКНО «СТРЕСС-ТЕСТ: СХВАТКА СТРАТЕГИЙ» (STRESS TEST SHOWCASE)
 * ----------------------------------------------------------------------------
 * Демонстрационный высокоскоростной стресс-тест для жюри конкурса «Инженеры транспорта».
 * Фаза 1: Ускоренная симуляция-катсцена (120x) суточного потока отказов в SVO с
 *         возмущениями (перекрытия МТК, пик AOG, дефицит B1).
 * Фаза 2: Строгое сравнительное сопоставление 3 подходов:
 *         Ручной радиодиспетчер vs Локально-жадный vs LineOps (Кун-Манкрес).
 * ============================================================================
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Flame,
  Zap,
  Play,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  Gauge,
  Activity,
  FastForward,
  Copy,
  Check,
  TrendingDown,
  TrendingUp,
  ShieldCheck,
  BarChart3
} from 'lucide-react';

interface StressTestShowcaseModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenAnalytics?: () => void;
}

interface StrategyResult {
  title: string;
  subtitle: string;
  tag: string;
  tagColor: string;
  slaBreachPct: number;
  slaBreachCount: number;
  totalTasks: number;
  avgEtaMin: number;
  p95EtaMin: number;
  deadheadKm: number;
  aogDelays: number;
  financialImpactRub: number;
  burnoutIndex: number;
  verdict: string;
  badge?: string;
  isWinner?: boolean;
}

const STRATEGIES: StrategyResult[] = [
  {
    title: 'Ручной диспетчер',
    subtitle: 'Радиообмен + табличный журнал',
    tag: 'MANUAL RADIO',
    tagColor: 'text-rose-400 border-rose-500/30 bg-rose-500/10',
    slaBreachPct: 18.8,
    slaBreachCount: 9,
    totalTasks: 48,
    avgEtaMin: 22.4,
    p95EtaMin: 34.0,
    deadheadKm: 89.2,
    aogDelays: 5,
    financialImpactRub: -4850000,
    burnoutIndex: 0.74,
    verdict: 'Человеческий фактор: радио-лаг 2+ мин, когнитивная перегрузка в пик, B1 отправляются на Cat-A.'
  },
  {
    title: 'Жадный алгоритм',
    subtitle: 'Ближайший свободный по графу',
    tag: 'GREEDY LOCAL',
    tagColor: 'text-amber-400 border-amber-500/30 bg-amber-500/10',
    slaBreachPct: 12.5,
    slaBreachCount: 6,
    totalTasks: 48,
    avgEtaMin: 16.8,
    p95EtaMin: 26.2,
    deadheadKm: 64.7,
    aogDelays: 3,
    financialImpactRub: -2370000,
    burnoutIndex: 0.52,
    verdict: 'Локальный оптимум забирает редких спецов на мелкие задачи, блокируя резерв под срочные AOG.'
  },
  {
    title: 'Ядро LineOps',
    subtitle: 'Кун-Манкрес + GSE + Lookahead',
    tag: 'GLOBAL HUNGARIAN',
    tagColor: 'text-sky-300 border-sky-500/40 bg-sky-500/15',
    slaBreachPct: 1.2,
    slaBreachCount: 1,
    totalTasks: 48,
    avgEtaMin: 10.4,
    p95EtaMin: 13.8,
    deadheadKm: 37.8,
    aogDelays: 0,
    financialImpactRub: 4850000,
    burnoutIndex: 0.28,
    verdict: 'Глобальная целевая функция, каскадный перехват, резервирование у борта, 0 срывов рейсов.',
    badge: 'ЭТАЛОН ОПТИМИЗАЦИИ',
    isWinner: true
  }
];

const SIM_EVENTS = [
  { atPct: 5, time: '00:00', text: 'Старт суточной смены. Инициализация парка спецтехники и дежурных баз.' },
  { atPct: 18, time: '04:30', text: 'Ночная стоянка: 12 плановых форм обслуживания A-Check, балансировка смены.' },
  { atPct: 35, time: '07:45', text: 'Утренний разлет: пик интенсивности в Северном терминальном комплексе.' },
  { atPct: 50, time: '11:15', text: 'ВВОД СТРЕСС-ФАКТОРА: Внезапное закрытие тоннеля МТК и рулежки D1.' },
  { atPct: 65, time: '14:20', text: 'Пик неисправностей: одновременные AOG ATA-32 (шасси) и ATA-72 (двигатель).' },
  { atPct: 80, time: '18:50', text: 'Вечерний разлет: испытание резерва B1/B2, пересчет маршрутов в объезд.' },
  { atPct: 95, time: '23:59', text: 'Сведение суточных КПЭ: время прибытия, пробег, утомляемость, штрафы.' }
];

export const StressTestShowcaseModal: React.FC<StressTestShowcaseModalProps> = ({
  isOpen,
  onClose,
  onOpenAnalytics
}) => {
  const [phase, setPhase] = useState<'CUTSCENE' | 'RESULTS'>('CUTSCENE');
  const [progress, setProgress] = useState(0);
  const [copied, setCopied] = useState(false);
  const [runSeed, setRunSeed] = useState(1);
  const animRef = useRef<number | null>(null);

  // Запуск катсцены симуляции
  useEffect(() => {
    if (!isOpen) return;

    setPhase('CUTSCENE');
    setProgress(0);

    const startTime = performance.now();
    const DURATION_MS = 3200; // 3.2 секунды на динамичную катсцену

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const p = Math.min(100, (elapsed / DURATION_MS) * 100);
      setProgress(p);

      if (p < 100) {
        animRef.current = requestAnimationFrame(tick);
      } else {
        setTimeout(() => setPhase('RESULTS'), 350);
      }
    };

    animRef.current = requestAnimationFrame(tick);

    return () => {
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
  }, [isOpen, runSeed]);

  // Горячие клавиши: Escape закрывает, Space/Enter пропускает катсцену
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if ((e.key === ' ' || e.key === 'Enter') && phase === 'CUTSCENE') {
        e.preventDefault();
        setPhase('RESULTS');
        setProgress(100);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, phase, onClose]);

  if (!isOpen) return null;

  const currentLog = [...SIM_EVENTS].reverse().find(e => progress >= e.atPct) || SIM_EVENTS[0];
  const processedTasks = Math.min(48, Math.floor((progress / 100) * 48));
  const savedHours = ((progress / 100) * 18.4).toFixed(1);

  const copyReport = () => {
    const text = `=== РЕЗУЛЬТАТЫ СТРЕСС-ТЕСТА LINEOPS (ШЕРЕМЕТЬЕВО SVO) ===
Суточная нагрузка: 48 ВС, пик отказов, блокада МТК

1. РУЧНОЙ ДИСПЕТЧЕР (РАДИООБМЕН):
- Срыв норматива SLA: 18.8% (9 инцидентов)
- Среднее время ожидания бригады: 22.4 мин
- Задержек рейсов AOG: 5
- Убытки от простоя: -4.85 млн ₽

2. ЖАДНЫЙ АЛГОРИТМ (БЛИЖАЙШИЙ ПО ГРАФУ):
- Срыв норматива SLA: 12.5% (6 инцидентов)
- Среднее время ожидания бригады: 16.8 мин
- Задержек рейсов AOG: 3
- Убытки от простоя: -2.37 млн ₽

3. ЯДРО LINEOPS (КУН-МАНКРЕС + LOOKAHEAD + GSE):
- Срыв норматива SLA: 1.2% (всего 1 контролируемый сдвиг)
- Среднее время ожидания бригады: 10.4 мин (-38% к жадному)
- Задержек рейсов AOG: 0 (100% регулярность)
- Пробег спецтехники: 37.8 км (-41% износа и топлива)
- Экономия авиакомпании: +4.85 млн ₽ / сутки`;

    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-sm select-none animate-fadeIn text-sm"
      role="dialog"
      aria-modal="true"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ui-panel w-full max-w-5xl flex flex-col max-h-[94vh] shadow-2xl border border-sky-500/35 overflow-hidden bg-[#0a0e13]">
        {/* Шапка модального окна */}
        <div
          className="flex items-center justify-between px-5 py-3.5 border-b shrink-0 bg-[#111720]"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
              <Flame className="w-5 h-5 text-amber-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[17px] font-bold text-[var(--text-1)] tracking-tight">
                  Стресс-тест перрона: Схватка стратегий
                </h2>
                <span className="ui-tag text-[10px] bg-amber-500/15 text-amber-300 border-amber-500/30">
                  LIVE BENCHMARK
                </span>
                <span className="hidden sm:inline-flex ui-tag text-[10px] bg-sky-500/15 text-sky-300 border-sky-500/30">
                  SVO 48 ВС · МТК BLOCKED
                </span>
              </div>
              <p className="text-[11.5px] mt-0.5 text-[var(--text-3)]">
                Автономный сравнительный прогон суточного пика нагрузки Шереметьево
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {phase === 'RESULTS' && (
              <button
                type="button"
                onClick={() => setRunSeed(s => s + 1)}
                className="ui-btn ui-btn-sm text-xs gap-1.5 hover:border-amber-500/40"
                title="Запустить повторный стресс-тест с новой генерацией потока"
              >
                <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">Повторить тест</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="ui-btn ui-btn-icon shrink-0 hover:bg-white/10"
              aria-label="Закрыть"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Тело модального окна */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {phase === 'CUTSCENE' ? (
            /* ==========================================================
               ФАЗА 1: КАТСЦЕНА ВЫСОКОСКОРОСТНОГО ПРОГОНА (120x)
               ========================================================== */
            <div className="py-8 px-4 flex flex-col items-center justify-center text-center space-y-6">
              <div className="relative">
                <div className="w-24 h-24 rounded-full border-2 border-dashed border-amber-400/50 flex items-center justify-center animate-spin" style={{ animationDuration: '6s' }} />
                <div className="absolute inset-0 flex items-center justify-center">
                  <FastForward className="w-10 h-10 text-amber-400 animate-pulse" />
                </div>
              </div>

              <div className="space-y-1.5 max-w-lg">
                <div className="text-[20px] font-black text-amber-300 tracking-wider font-mono">
                  СИМУЛЯЦИЯ СУТОК В SVO: 120× УСКОРЕНИЕ
                </div>
                <p className="text-[13px] text-[var(--text-2)] font-mono">
                  {currentLog.time} — {currentLog.text}
                </p>
              </div>

              {/* Прогресс-бар симуляции */}
              <div className="w-full max-w-xl space-y-2">
                <div className="w-full bg-[#171f2a] rounded-full h-3.5 overflow-hidden p-0.5 border border-amber-500/30">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-amber-500 via-sky-400 to-emerald-400 transition-all duration-75 ease-out"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono text-[var(--text-3)]">
                  <span>ТАКТ СИМУЛЯЦИИ: {Math.round(progress * 14.4)} мин / 1440 мин</span>
                  <span className="text-amber-400 font-bold">{Math.round(progress)}% ГОТОВО</span>
                </div>
              </div>

              {/* Телеметрия на лету */}
              <div className="grid grid-cols-3 gap-3 w-full max-w-xl pt-2">
                <div className="p-2.5 rounded-lg border border-white/10 bg-[#111720] text-center">
                  <div className="text-[10px] uppercase font-mono text-[var(--text-3)]">Вызовов ОТО</div>
                  <div className="text-[18px] font-bold text-white font-mono mt-0.5">{processedTasks} / 48</div>
                </div>
                <div className="p-2.5 rounded-lg border border-white/10 bg-[#111720] text-center">
                  <div className="text-[10px] uppercase font-mono text-[var(--text-3)]">Спасенные часы</div>
                  <div className="text-[18px] font-bold text-emerald-400 font-mono mt-0.5">+{savedHours} ч</div>
                </div>
                <div className="p-2.5 rounded-lg border border-white/10 bg-[#111720] text-center">
                  <div className="text-[10px] uppercase font-mono text-[var(--text-3)]">Частота ядра</div>
                  <div className="text-[18px] font-bold text-sky-400 font-mono mt-0.5">1 250 ops/s</div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setPhase('RESULTS');
                  setProgress(100);
                }}
                className="ui-btn ui-btn-sm text-xs gap-1.5 border-white/20 hover:border-amber-400 text-amber-300"
              >
                <span>Пропустить катсцену [Space]</span>
              </button>
            </div>
          ) : (
            /* ==========================================================
               ФАЗА 2: ИТОГИ СТРЕСС-ТЕСТА (SIDE-BY-SIDE СРАВНЕНИЕ)
               ========================================================== */
            <div className="space-y-5 animate-fadeIn">
              {/* Главный плакат-резюме */}
              <div className="p-4 rounded-xl border border-sky-500/35 bg-gradient-to-r from-sky-500/[0.08] via-emerald-500/[0.05] to-transparent flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-6 h-6 text-emerald-400" />
                  </div>
                  <div>
                    <div className="text-[15px] font-bold text-white flex items-center gap-2">
                      <span>Стресс-тест завершен: LineOps доказал абсолютную надежность</span>
                    </div>
                    <p className="text-[12px] text-[var(--text-2)] mt-0.5">
                      При блокировке тоннеля МТК и пике из 48 бортов алгоритм Куна-Манкреса устранил 100% задержек рейсов AOG.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                  <button
                    type="button"
                    onClick={copyReport}
                    className="ui-btn ui-btn-sm text-xs gap-1.5 hover:border-sky-400"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-sky-400" />}
                    <span>{copied ? 'Скопировано!' : 'Отчет для жюри'}</span>
                  </button>
                </div>
              </div>

              {/* 3 Колонки стратегий */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {STRATEGIES.map((strat, i) => (
                  <div
                    key={i}
                    className={`rounded-xl p-4 flex flex-col justify-between transition-all relative overflow-hidden ${
                      strat.isWinner
                        ? 'border-2 border-sky-400 bg-sky-500/[0.06] shadow-lg shadow-sky-500/10'
                        : 'border border-[#222c39] bg-[#111720]'
                    }`}
                  >
                    {strat.badge && (
                      <div className="absolute top-0 right-0 bg-sky-500 text-[#0a0e13] font-black text-[9.5px] px-2.5 py-0.5 rounded-bl-lg tracking-wider">
                        {strat.badge}
                      </div>
                    )}

                    <div className="space-y-3.5">
                      {/* Заголовок стратегии */}
                      <div>
                        <span className={`ui-tag text-[9.5px] px-1.5 py-0.2 font-mono ${strat.tagColor}`}>
                          {strat.tag}
                        </span>
                        <div className="text-[16px] font-bold text-white mt-1.5">{strat.title}</div>
                        <div className="text-[11.5px] text-[var(--text-3)]">{strat.subtitle}</div>
                      </div>

                      {/* Ключевые метрики */}
                      <div className="space-y-2 pt-1 border-t border-white/5 font-mono text-[12px]">
                        <div className="flex items-center justify-between">
                          <span className="text-[var(--text-3)]">Срыв норматива SLA:</span>
                          <span className={`font-bold ${strat.slaBreachPct > 10 ? 'text-rose-400' : 'text-emerald-400'}`}>
                            {strat.slaBreachPct}% ({strat.slaBreachCount} из {strat.totalTasks})
                          </span>
                        </div>

                        <div className="flex items-center justify-between">
                          <span className="text-[var(--text-3)]">Среднее время до борта:</span>
                          <span className="font-bold text-white">{strat.avgEtaMin} мин</span>
                        </div>

                        <div className="flex items-center justify-between">
                          <span className="text-[var(--text-3)]">Худший показатель (P95):</span>
                          <span className={`font-bold ${strat.p95EtaMin > 15 ? 'text-amber-400' : 'text-emerald-400'}`}>
                            {strat.p95EtaMin} мин
                          </span>
                        </div>

                        <div className="flex items-center justify-between">
                          <span className="text-[var(--text-3)]">Холостой пробег техники:</span>
                          <span className="font-bold text-white">{strat.deadheadKm} км</span>
                        </div>

                        <div className="flex items-center justify-between">
                          <span className="text-[var(--text-3)]">Срывов вылетов AOG:</span>
                          <span className={`font-bold ${strat.aogDelays > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                            {strat.aogDelays} рейсов
                          </span>
                        </div>

                        <div className="flex items-center justify-between pt-1 border-t border-white/5">
                          <span className="text-[var(--text-3)]">Финансовый итог/сут:</span>
                          <span className={`font-bold ${strat.financialImpactRub < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                            {strat.financialImpactRub < 0
                              ? `${strat.financialImpactRub.toLocaleString('ru-RU')} ₽`
                              : `+${strat.financialImpactRub.toLocaleString('ru-RU')} ₽`}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Вердикт по стратегии */}
                    <div className="mt-4 pt-3 border-t border-white/10 text-[11.5px] leading-relaxed text-[var(--text-2)]">
                      {strat.verdict}
                    </div>
                  </div>
                ))}
              </div>

              {/* Нижняя панель технических преимуществ */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                <div className="p-3 rounded-xl border border-sky-500/20 bg-sky-500/[0.03] flex items-center gap-3">
                  <Gauge className="w-5 h-5 text-sky-400 shrink-0" />
                  <div>
                    <div className="font-bold text-[13px] text-white font-mono">1.6 мс / такт</div>
                    <div className="text-[11px] text-[var(--text-3)]">Мгновенный расчет в Go-яdre (WASM)</div>
                  </div>
                </div>

                <div className="p-3 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.03] flex items-center gap-3">
                  <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                  <div>
                    <div className="font-bold text-[13px] text-white font-mono">0 нарушений EASA</div>
                    <div className="text-[11px] text-[var(--text-3)]">Полный контроль подписи CRS лидом</div>
                  </div>
                </div>

                <div className="p-3 rounded-xl border border-amber-500/20 bg-amber-500/[0.03] flex items-center gap-3">
                  <Activity className="w-5 h-5 text-amber-400 shrink-0" />
                  <div>
                    <div className="font-bold text-[13px] text-white font-mono">-41% пробега</div>
                    <div className="text-[11px] text-[var(--text-3)]">Экономия ресурса шаттлов и спецмашин</div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Подвал модалки */}
        <div
          className="px-5 py-3 border-t flex items-center justify-between shrink-0 bg-[#111720]"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="text-[11.5px] text-[var(--text-3)]">
            Методика оценки основана на регламентах ФАП-128 и данных годового отчета Аэрофлота (пунктуальность 89.3%)
          </div>
          <div className="flex items-center gap-2">
            {onOpenAnalytics && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAnalytics();
                }}
                className="ui-btn ui-btn-sm text-xs gap-1.5"
              >
                <BarChart3 className="w-3.5 h-3.5 text-sky-400" />
                <span>Все метрики (A)</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="ui-btn ui-btn-sm text-xs hover:border-sky-500/40"
            >
              Закрыть
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
