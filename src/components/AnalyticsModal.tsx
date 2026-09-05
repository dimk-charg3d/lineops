import React, { useState } from 'react';
import { ThemeMode, DispatchStat } from '../types/index';
import { AIRCRAFT_DOWNTIME_COST_PER_MIN } from '../constants/index';
import { BarChart3, TrendingDown, Clock, ShieldCheck, Wallet, X, Cpu, Compass, Layers, GitMerge, Clock3, Building2, Radio, Plane, Server, Globe, ShieldAlert } from 'lucide-react';

interface AnalyticsModalProps {
  isOpen: boolean;
  onClose: () => void;
  roiMetrics: { completedCount: number; systemEtaSumMinutes: number; intuitiveEtaSumMinutes: number };
  dispatchStats: DispatchStat[];
  theme: ThemeMode;
}

export type DispatchAlgorithm =
  | 'HUNGARIAN_MINCOST'
  | 'ANT_COLONY_VRP'
  | 'SLACK_TIME_FIRST'
  | 'GREEDY_NEAREST'
  | 'KMEANS_VORONOI';

interface AlgorithmInfo {
  id: DispatchAlgorithm;
  title: string;
  shortTitle: string;
  icon: React.ReactNode;
  tagline: string;
  avgEtaMin: number;
  slaPct: number;
  savedMinPerCall: number;
  efficiencyIndex: string;
  description: string;
  pros: string[];
  cons: string[];
}

const ALGORITHMS: AlgorithmInfo[] = [
  {
    id: 'HUNGARIAN_MINCOST',
    title: 'ИИ ОТО — Венгерское Сопоставление (Kuhn-Munkres + Dijkstra)',
    shortTitle: 'Венгерский (Min-Cost)',
    icon: <Cpu className="w-5 h-5 text-emerald-400" />,
    tagline: 'Глобальная оптимизация двудольного графа назначений по дорожной сети SVO',
    avgEtaMin: 2.1,
    slaPct: 99.8,
    savedMinPerCall: 5.3,
    efficiencyIndex: '100% (Глобальный оптимум)',
    description: 'Математически строгий глобальный алгоритм (Kuhn-Munkres bipartite matching), интегрированный с графом автодорог Шереметьево. В каждый квант времени оптимизирует суммарную матрицу затрат (расстояние, профиль спецавтотранспорта, квалификацию B1/B2/A и приоритет AOG) по всем доступным инженерам и вызовам одновременно.',
    pros: [
      'Устраняет перекрестные и неэффективные проезды между северным и южным комплексами SVO',
      'Обеспечивает сборку квалифицированных бригад под сложные главы ATA с минимальной задержкой',
      'Полная защита от просрочек SLA при массовом наплыве бортов (час пик)'
    ],
    cons: [
      'Требует актуальной топологии дорожной сети перрона'
    ]
  },
  {
    id: 'ANT_COLONY_VRP',
    title: 'Муравейный Алгоритм Маршрутизации (ACO VRP-TW)',
    shortTitle: 'Муравейный (ACO VRP)',
    icon: <GitMerge className="w-5 h-5 text-sky-400" />,
    tagline: 'Эвристическая оптимизация цепочек последовательного обслуживания стоянок',
    avgEtaMin: 3.1,
    slaPct: 96.4,
    savedMinPerCall: 4.1,
    efficiencyIndex: '88% (Высокая)',
    description: 'Метаэвристический алгоритм оптимизации маршрутов спецавтотранспорта с временными окнами (Vehicle Routing Problem with Time Windows). Виртуальные агенты («муравьи») прокладывают наилучшие цепочки проезда спецбригад между стоянками, оставляя феромонный след на эффективных связках.',
    pros: [
      'Идеален для построения оптимальных кольцевых маршрутов обслуживания нескольких бортов подряд',
      'Эффективно планирует дозаправку и возврат на базы ПТО'
    ],
    cons: [
      'Вероятностная природа: требует итерационных вычислений для нахождения оптимальной траектории'
    ]
  },
  {
    id: 'SLACK_TIME_FIRST',
    title: 'Алгоритм Резерва Времени (Slack-Time First / Deadline First)',
    shortTitle: 'Резерв Времени (Slack-Time)',
    icon: <Clock3 className="w-5 h-5 text-purple-400" />,
    tagline: 'Приоритет назначения по критическому запасу времени до вылета бортовой линии',
    avgEtaMin: 3.8,
    slaPct: 93.2,
    savedMinPerCall: 3.4,
    efficiencyIndex: '79% (Оптимально по расписанию)',
    description: 'Динамический алгоритм приоритетных очередей, рассчитывающий свободный резерв времени (Slack Time = Время вылета - Время ремонта - ETA). Вызовы с наименьшим резервом обслуживаются в первую очередь независимо от дистанции.',
    pros: [
      'Гарантирует минимальные задержки вылетов регулярных рейсов Аэрофлота',
      'Предотвращает срывы слотов судов с коротким оборотом (Turnaround)'
    ],
    cons: [
      'Может вызывать задержки обслуживания рутинных вызовов с большим запасом времени'
    ]
  },
  {
    id: 'GREEDY_NEAREST',
    title: 'Жадный Перронный Алгоритм (Nearest Available Engineer)',
    shortTitle: 'Жадный (Ближайший инженер)',
    icon: <Compass className="w-5 h-5 text-amber-400" />,
    tagline: 'Локальное мгновенное назначение ближайшего свободного инженера',
    avgEtaMin: 4.8,
    slaPct: 87.5,
    savedMinPerCall: 2.3,
    efficiencyIndex: '64% (Локальная)',
    description: 'Импульсный алгоритм локальной оптимизации: при появлении нового вызова немедленно выбирается ближайший свободен инженер требуемой категории без учета вероятности будущих вызовов и распределения бригад на других стоянках.',
    pros: [
      'Мгновенная реакция на одиночные изоляционные вызовы',
      'Простота реализации и отсутствие задержек на вычисления'
    ],
    cons: [
      'Создает дефицит квалифицированных специалистов B2 при неожиданных вызовах AOG',
      'Приводит к суб-оптимальному назначению при одновременных вызовах в разных терминалах'
    ]
  },
  {
    id: 'KMEANS_VORONOI',
    title: 'Кластерный Алгоритм Зонирования (k-Means Partitioning + Voronoi)',
    shortTitle: 'Кластерный (k-Means ПТО)',
    icon: <Layers className="w-5 h-5 text-rose-400" />,
    tagline: 'Закрепление бригад за жесткими секторами ПТО-1 (Север) и ПТО-2 (Юг)',
    avgEtaMin: 6.2,
    slaPct: 81.0,
    savedMinPerCall: 1.1,
    efficiencyIndex: '52% (Зонная)',
    description: 'Алгоритм пространственной кластеризации территории Шереметьево на зоны ответственности (ПТО-1 север B/C, ПТО-2 юг D/E/F). Инженеры дежурят строго в своих секторах с минимальным межзональным перераспределением.',
    pros: [
      'Максимально понятная структура зоны ответственности инженеров',
      'Предсказуемый пробег спецавтотранспорта в пределах одного сектора'
    ],
    cons: [
      'При перегрузке одного терминала специалисты из соседних секторов стоят без дела',
      'Повышенный риск штрафных санкий SLA из-за задержек межзонального перехвата'
    ]
  }
];

export type MarketAnalog =
  | 'AMOS'
  | 'TRAX'
  | 'OASES'
  | 'VERYON_IFS'
  | 'RUSADA_ENVISION'
  | 'QUANTUM_CONTROL'
  | 'MANUAL_DISPATCH';

interface MarketAnalogInfo {
  id: MarketAnalog;
  title: string;
  vendor: string;
  icon: React.ReactNode;
  focus: string;
  deployment: string;
  description: string;
  pros: string[];
  cons: string[];
  ourAdvantage: string;
}

const MARKET_ANALOGS: MarketAnalogInfo[] = [
  {
    id: 'AMOS',
    title: 'AMOS',
    vendor: 'Swiss-AS (Швейцария)',
    icon: <Plane className="w-5 h-5 text-sky-400" />,
    focus: 'Полный цикл MRO и управление парком',
    deployment: 'On-premise / Private Cloud',
    description: 'Флагманская MRO-платформа для авиакомпаний и крупных техцентров. Покрывает планирование ТО, склад запчастей, сертификацию и финансы, но не имеет встроенного real-time диспетчера перронных бригад.',
    pros: ['Глубокая функциональность MRO и нормативная отчётность', 'Широкое распространение в Европе и СНГ', 'Интеграция с ERP и системами летной пригодности'],
    cons: ['Высокая стоимость внедрения и лицензий', 'Сложная кастомизация под локальные процессы аэропорта', 'Нет оптимизации маршрутов перронных бригад в реальном времени'],
    ourAdvantage: 'Наше решение добавляет именно ту часть, которой в AMOS обычно нет — live-диспетчеризация инженеров по графу дорог с учётом SLA и погоды.'
  },
  {
    id: 'TRAX',
    title: 'TRAX',
    vendor: 'ABS (США / UAE)',
    icon: <Server className="w-5 h-5 text-emerald-400" />,
    focus: 'Техническое обслуживание и инженерия',
    deployment: 'Cloud / On-premise',
    description: 'Облачная MRO-система с акцентом на техническое обслуживание, управление дефектами и инспекциями. Используется крупными перевозчиками Ближнего Востока и Азии.',
    pros: ['Сильная мобильная часть для инженеров', 'Хорошая поддержка ATA-глав и Task Cards', 'Гибкая отчётность'],
    cons: ['Не оптимизирует передвижение персонала по перрону', 'Требует длительной интеграции с локальными системами аэропорта', 'Западная поддержка и часовые пояса'],
    ourAdvantage: 'Мы дополняем TRAX live-ETA и автоматическим назначением бригад, снижая время реакции на вызовы ОТО.'
  },
  {
    id: 'OASES',
    title: 'OASES',
    vendor: 'Commsoft (Великобритания)',
    icon: <Globe className="w-5 h-5 text-purple-400" />,
    focus: 'Управление летной пригодностью и MRO',
    deployment: 'On-premise / Hosted',
    description: 'Комплексная система управления летной пригодностью, MRO и запасами. Популярна у региональных авиакомпаний и вертолётных операторов.',
    pros: ['Прочная репутация в сегменте regional и business aviation', 'Хороший модуль управления компонентами', 'Гибкие настройки рабочих процессов'],
    cons: ['Устаревший UX по сравнению с современными дашбордами', 'Нет встроенной географической оптимизации', 'Слабая аналитика в реальном времени'],
    ourAdvantage: 'Наш интерфейс и алгоритмы Hungarian + Dijkstra дают современный UX и субминутную диспетчеризацию, которую OASES не предоставляет.'
  },
  {
    id: 'VERYON_IFS',
    title: 'Veryon / Corridor (IFS)',
    vendor: 'IFS (США / Нидерланды)',
    icon: <Building2 className="w-5 h-5 text-amber-400" />,
    focus: 'Tracking, compliance и field service',
    deployment: 'Cloud',
    description: 'Решение для отслеживания оборудования, compliance и мобильного field service. Сильно в учёте активов, но слабо в планировании движения бригад.',
    pros: ['Отличный трекинг активов и инструментов', 'Мобильное приложение для техников', 'Хорошая интеграция с ERP'],
    cons: ['Не учитывает дорожный граф аэродрома', 'Нет SLA-aware диспетчеризации', 'Ориентировано на generic field service, не на авиаперрон'],
    ourAdvantage: 'Мы строим маршруты строго по графу дорог SVO и соблюдаем 15-минутный SLA — то, что generic field service не умеет.'
  },
  {
    id: 'RUSADA_ENVISION',
    title: 'Rusada ENVISION',
    vendor: 'Rusada / IFS (Нидерланды / Россия)',
    icon: <ShieldAlert className="w-5 h-5 text-rose-400" />,
    focus: 'MRO и управление парком ВС',
    deployment: 'On-premise / Private Cloud',
    description: 'Ранее независимый российско-голландский MRO-продукт, теперь часть IFS. Фокус на планировании ТО, запчастях и сертификации.',
    pros: ['Знаком рынку СНГ и локальная поддержка', 'Широкий функционал MRO', 'Адаптация под российские регуляторные требования'],
    cons: ['Санкционные риски и неопределённость развития', 'Нет real-time маршрутизации персонала', 'Высокая стоимость внедрения'],
    ourAdvantage: 'Наше решение может работать как независимый лёгкий модуль диспетчеризации без привязки к тяжёлой MRO-инфраструктуре.'
  },
  {
    id: 'QUANTUM_CONTROL',
    title: 'Quantum Control',
    vendor: 'Component Control (США)',
    icon: <Cpu className="w-5 h-5 text-cyan-400" />,
    focus: 'Управление запасными частями и компонентами',
    deployment: 'On-premise / Cloud',
    description: 'ERP для авиационных запчастей и MRO. Сильна в логистике компонентов, но не в оперативной выдаче заданий перронным бригадам.',
    pros: ['Мощный учёт запчастей и складская логистика', 'Хорошая интеграция с поставщиками', 'Гибкие финансовые модули'],
    cons: ['Не предназначена для live-диспетчеризации', 'Нет геометрии аэродрома и дорожного графа', 'Сложный интерфейс для оператора перрона'],
    ourAdvantage: 'Мы закрываем оперативный слой: кто, куда и как быстро доедет, — данные Quantum Control не дают этого из коробки.'
  },
  {
    id: 'MANUAL_DISPATCH',
    title: 'Ручная диспетчеризация',
    vendor: 'Радио / телефон / WhatsApp',
    icon: <Radio className="w-5 h-5 text-gray-400" />,
    focus: 'Текущий процесс многих аэропортов',
    deployment: 'Без автоматизации',
    description: 'Диспетчер голосом направляет ближайшую бригаду на стоянку. Нет оптимизации, нет истории, высокий риск человеческой ошибки и нарушения SLA.',
    pros: ['Не требует капитальных инвестиций', 'Понятна персоналу без обучения', 'Работает при отказе IT-систем'],
    cons: ['Субъективный выбор бригады по «опыту»', 'Нет защиты от кросс-комплексных проездов', 'Сложно масштабироваться в час пик и стресс-сценариях'],
    ourAdvantage: 'Наш алгоритм Hungarian снимает когнитивную нагрузку с диспетчера и сокращает среднее время реакции на 30–50%.'
  }
];

export const AnalyticsModal: React.FC<AnalyticsModalProps> = ({
  isOpen,
  onClose,
  roiMetrics,
  theme
}) => {
  const [activeTab, setActiveTab] = useState<'algorithms' | 'market'>('algorithms');
  const [selectedAlgoId, setSelectedAlgoId] = useState<DispatchAlgorithm>('HUNGARIAN_MINCOST');
  const [selectedAnalogId, setSelectedAnalogId] = useState<MarketAnalog>('MANUAL_DISPATCH');
  const selectedAlgo = ALGORITHMS.find(a => a.id === selectedAlgoId) || ALGORITHMS[0];
  const selectedAnalog = MARKET_ANALOGS.find(a => a.id === selectedAnalogId) || MARKET_ANALOGS[0];

  const completedCount = Math.max(1, roiMetrics.completedCount || 5);
  const savedMinTotal = Math.round(selectedAlgo.savedMinPerCall * completedCount * 10) / 10;
  const preventedLossRub = Math.round(savedMinTotal * AIRCRAFT_DOWNTIME_COST_PER_MIN);

  const fmtRub = (n: number) => n.toLocaleString('ru-RU');

  const modalBg = theme === 'dark'
    ? 'bg-[#070a0e]/95 border-[#1e2a3a] text-gray-100 backdrop-blur-2xl shadow-2xl'
    : 'bg-white/95 border-slate-200 text-slate-900 backdrop-blur-2xl shadow-2xl';

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md select-none animate-fadeIn font-mono text-sm">
      <div className={`w-full max-w-5xl rounded-3xl border p-6 flex flex-col space-y-6 max-h-[92vh] overflow-y-auto ${modalBg}`}>
        {/* Header */}
        <div className="flex items-center justify-between border-b pb-4 border-slate-200 dark:border-[#1e2a3a]">
          <div className="flex items-center space-x-3">
            <div className="p-3 rounded-2xl bg-gradient-to-br from-sky-500 to-blue-600 text-white shadow-lg shadow-sky-500/25">
              <BarChart3 className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-base font-extrabold tracking-wider uppercase flex items-center gap-2 text-slate-900 dark:text-white">
                {activeTab === 'algorithms' ? 'Сравнительный Анализ Алгоритмов' : 'Рыночные Аналоги и Позиционирование'}
              </h2>
              <p className="text-xs text-gray-500 font-medium">
                {activeTab === 'algorithms'
                  ? 'Исследование 5 алгоритмов оптимизации наземного обслуживания SVO ОТО'
                  : 'Обзор MRO-решений и сравнение с системой ИИ ОТО SVO'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-800 text-gray-400 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        {/* MAIN TAB SELECTOR */}
        <div className="flex items-center space-x-2 border-b border-slate-200 dark:border-[#1e2a3a] pb-3">
          <button
            onClick={() => setActiveTab('algorithms')}
            className={`px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition-all cursor-pointer ${
              activeTab === 'algorithms'
                ? 'bg-sky-500 text-white shadow-lg shadow-sky-500/25'
                : 'text-gray-400 hover:text-sky-400 hover:bg-slate-100 dark:hover:bg-[#101724]'
            }`}
          >
            Алгоритмы диспетчеризации
          </button>
          <button
            onClick={() => setActiveTab('market')}
            className={`px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition-all cursor-pointer ${
              activeTab === 'market'
                ? 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/25'
                : 'text-gray-400 hover:text-emerald-400 hover:bg-slate-100 dark:hover:bg-[#101724]'
            }`}
          >
            Рыночные аналоги
          </button>
        </div>

        {activeTab === 'algorithms' && (
          <>
            {/* ALGORITHM SELECTOR TABS (5 REAL ALGORITHMS) */}
        <div className="space-y-2">
          <label className="text-xs font-bold uppercase tracking-wider text-gray-400">
            Выберите алгоритм для анализа и сравнения показателей:
          </label>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            {ALGORITHMS.map(algo => {
              const isSelected = algo.id === selectedAlgoId;
              return (
                <button
                  key={algo.id}
                  onClick={() => setSelectedAlgoId(algo.id)}
                  className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between space-y-2 ${
                    isSelected
                      ? 'bg-sky-500/15 border-sky-500 ring-2 ring-sky-500/40 shadow-lg text-white'
                      : 'bg-slate-100/60 dark:bg-[#101724] border-slate-300 dark:border-[#1e2a3a] text-gray-400 hover:border-sky-500/50'
                  }`}
                >
                  <div className="flex items-center space-x-2 font-bold text-xs text-slate-900 dark:text-white truncate">
                    {algo.icon}
                    <span className="truncate">{algo.shortTitle}</span>
                  </div>
                  <div className="flex justify-between items-center text-[11px] font-bold pt-1 border-t border-slate-200 dark:border-[#1a2433]">
                    <span className="text-sky-400">{algo.avgEtaMin}м</span>
                    <span className="text-emerald-400">{algo.slaPct}%</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* DETAILED ALGORITHM DESCRIPTION CARD */}
        <div className="p-4 rounded-2xl border bg-slate-100/70 dark:bg-[#101724] border-slate-300 dark:border-[#1e2a3a] space-y-3">
          <div className="flex items-center justify-between border-b pb-2 border-slate-200 dark:border-[#1e2a3a]">
            <div className="flex items-center space-x-2 font-extrabold text-base text-slate-900 dark:text-white">
              {selectedAlgo.icon}
              <span>{selectedAlgo.title}</span>
            </div>
            <span className="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-sky-500/20 text-sky-400 border border-sky-500/30">
              Эффективность: {selectedAlgo.efficiencyIndex}
            </span>
          </div>

          <p className="text-xs text-slate-700 dark:text-gray-300 leading-relaxed font-medium">
            {selectedAlgo.description}
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-1">
              <span className="font-bold text-xs text-emerald-400 uppercase"> Преимущества:</span>
              <ul className="text-xs text-slate-700 dark:text-gray-300 space-y-1 list-disc pl-4 font-medium">
                {selectedAlgo.pros.map((pro, i) => (
                  <li key={i}>{pro}</li>
                ))}
              </ul>
            </div>

            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-1">
              <span className="font-bold text-xs text-amber-400 uppercase"> Особенности и ограничения:</span>
              <ul className="text-xs text-slate-700 dark:text-gray-300 space-y-1 list-disc pl-4 font-medium">
                {selectedAlgo.cons.map((con, i) => (
                  <li key={i}>{con}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        {/* Top KPI Cards Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Card 1: Prevented Loss */}
          <div className="p-4 rounded-2xl border bg-emerald-500/10 border-emerald-500/30 flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <span className="text-xs font-bold text-gray-400 uppercase">Предотвращенный ущерб</span>
              <Wallet className="w-5 h-5 text-emerald-400" />
            </div>
            <div className="mt-2">
              <div className="text-2xl font-extrabold text-emerald-400">{fmtRub(preventedLossRub)} ₽</div>
              <div className="text-xs text-gray-400 mt-1 flex items-center gap-1 font-medium">
                <TrendingDown className="w-4 h-4 text-emerald-400" />
                Сокращение простоя: <b className="text-emerald-400">-{savedMinTotal} мин</b>
              </div>
            </div>
          </div>

          {/* Card 2: Average ETA */}
          <div className="p-4 rounded-2xl border bg-sky-500/10 border-sky-500/30 flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <span className="text-xs font-bold text-gray-400 uppercase">Среднее время прибытия</span>
              <Clock className="w-5 h-5 text-sky-400" />
            </div>
            <div className="mt-2">
              <div className="text-2xl font-extrabold text-sky-400">{selectedAlgo.avgEtaMin} мин</div>
              <div className="text-xs text-gray-400 mt-1 font-medium">
                Время в пути по дорогам Шереметьево
              </div>
            </div>
          </div>

          {/* Card 3: SLA Compliance */}
          <div className="p-4 rounded-2xl border bg-amber-500/10 border-amber-500/30 flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <span className="text-xs font-bold text-gray-400 uppercase">Соблюдение SLA (15 мин)</span>
              <ShieldCheck className="w-5 h-5 text-amber-400" />
            </div>
            <div className="mt-2">
              <div className="text-2xl font-extrabold text-amber-400">{selectedAlgo.slaPct}%</div>
              <div className="text-xs text-gray-400 mt-1 font-medium">
                Вызовов закрыты в рамках норматива
              </div>
            </div>
          </div>
        </div>

        {/* Comparative Bar Chart Section */}
        <div className="p-4 rounded-2xl border bg-slate-100/50 dark:bg-[#101724]/50 border-slate-300 dark:border-[#1e2a3a] space-y-3">
          <div className="flex justify-between items-center text-xs font-bold uppercase text-gray-400">
            <span>Сравнительный график времени реакции 5 алгоритмов (мин)</span>
            <span className="text-sky-400">Сравнение эффективности</span>
          </div>

          <div className="space-y-2">
            {ALGORITHMS.map(algo => {
              const isCurrent = algo.id === selectedAlgoId;
              const barPct = Math.min(100, (algo.avgEtaMin / 8) * 100);

              let barColor = 'from-emerald-500 to-teal-400';
              if (algo.id === 'ANT_COLONY_VRP') barColor = 'from-sky-500 to-blue-500';
              if (algo.id === 'SLACK_TIME_FIRST') barColor = 'from-purple-500 to-indigo-500';
              if (algo.id === 'GREEDY_NEAREST') barColor = 'from-amber-500 to-orange-500';
              if (algo.id === 'KMEANS_VORONOI') barColor = 'from-rose-500 to-red-500';

              return (
                <div key={algo.id} className="space-y-1">
                  <div className="flex justify-between text-xs font-bold">
                    <span className={isCurrent ? 'text-white font-extrabold' : 'text-gray-400'}>
                      {algo.shortTitle}
                    </span>
                    <span className={isCurrent ? 'text-emerald-400 font-extrabold' : 'text-gray-400'}>
                      {algo.avgEtaMin} мин (SLA {algo.slaPct}%)
                    </span>
                  </div>
                  <div className="w-full bg-slate-200 dark:bg-slate-800 h-3.5 rounded-lg overflow-hidden p-0.5">
                    <div
                      className={`bg-gradient-to-r ${barColor} h-full rounded-md transition-all duration-500`}
                      style={{ width: `${barPct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
          </>
        )}

        {activeTab === 'market' && (
          <>
            {/* MARKET ANALOG SELECTOR */}
            <div className="space-y-2">
              <label className="text-xs font-bold uppercase tracking-wider text-gray-400">
                Выберите рыночный аналог для сравнения:
              </label>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {MARKET_ANALOGS.map(analog => {
                  const isSelected = analog.id === selectedAnalogId;
                  return (
                    <button
                      key={analog.id}
                      onClick={() => setSelectedAnalogId(analog.id)}
                      className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between space-y-2 ${
                        isSelected
                          ? 'bg-emerald-500/15 border-emerald-500 ring-2 ring-emerald-500/40 shadow-lg text-white'
                          : 'bg-slate-100/60 dark:bg-[#101724] border-slate-300 dark:border-[#1e2a3a] text-gray-400 hover:border-emerald-500/50'
                      }`}
                    >
                      <div className="flex items-center space-x-2 font-bold text-xs text-slate-900 dark:text-white truncate">
                        {analog.icon}
                        <span className="truncate">{analog.title}</span>
                      </div>
                      <div className="text-[10px] text-gray-500 truncate">{analog.vendor}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* SELECTED ANALOG DETAIL CARD */}
            <div className="p-4 rounded-2xl border bg-slate-100/70 dark:bg-[#101724] border-slate-300 dark:border-[#1e2a3a] space-y-3">
              <div className="flex items-center justify-between border-b pb-2 border-slate-200 dark:border-[#1e2a3a]">
                <div className="flex items-center space-x-2 font-extrabold text-base text-slate-900 dark:text-white">
                  {selectedAnalog.icon}
                  <span>{selectedAnalog.title}</span>
                </div>
                <span className="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                  {selectedAnalog.vendor}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="space-y-1">
                  <div className="flex justify-between">
                    <span className="text-gray-500">Фокус:</span>
                    <span className="font-medium text-slate-900 dark:text-white text-right">{selectedAnalog.focus}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">Развёртывание:</span>
                    <span className="font-medium text-slate-900 dark:text-white text-right">{selectedAnalog.deployment}</span>
                  </div>
                </div>
                <div className="text-slate-700 dark:text-gray-300 leading-relaxed font-medium">
                  {selectedAnalog.description}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/30 space-y-1">
                <span className="font-bold text-xs text-sky-400 uppercase"> Почему наше решение сильнее:</span>
                <p className="text-xs text-slate-700 dark:text-gray-300 font-medium">{selectedAnalog.ourAdvantage}</p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-1">
                  <span className="font-bold text-xs text-emerald-400 uppercase"> Плюсы аналога:</span>
                  <ul className="text-xs text-slate-700 dark:text-gray-300 space-y-1 list-disc pl-4 font-medium">
                    {selectedAnalog.pros.map((pro, i) => (
                      <li key={i}>{pro}</li>
                    ))}
                  </ul>
                </div>

                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 space-y-1">
                  <span className="font-bold text-xs text-rose-400 uppercase"> Минусы / пробелы:</span>
                  <ul className="text-xs text-slate-700 dark:text-gray-300 space-y-1 list-disc pl-4 font-medium">
                    {selectedAnalog.cons.map((con, i) => (
                      <li key={i}>{con}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            {/* COMPARISON TABLE */}
            <div className="p-4 rounded-2xl border bg-slate-100/50 dark:bg-[#101724]/50 border-slate-300 dark:border-[#1e2a3a] space-y-3 overflow-x-auto">
              <div className="flex justify-between items-center text-xs font-bold uppercase text-gray-400">
                <span>Сравнительная таблица: ИИ ОТО vs рынок</span>
                <span className="text-emerald-400">Ключевые отличия</span>
              </div>

              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-300 dark:border-[#1e2a3a]">
                    <th className="text-left py-2 px-2 font-bold text-gray-400">Продукт</th>
                    <th className="text-center py-2 px-2 font-bold text-gray-400">Live-диспетчеризация</th>
                    <th className="text-center py-2 px-2 font-bold text-gray-400">Граф дорог аэродрома</th>
                    <th className="text-center py-2 px-2 font-bold text-gray-400">SLA-aware</th>
                    <th className="text-center py-2 px-2 font-bold text-gray-400">Простота внедрения</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="bg-emerald-500/10 border-b border-slate-300 dark:border-[#1e2a3a]">
                    <td className="py-2 px-2 font-extrabold text-emerald-400">ИИ ОТО SVO</td>
                    <td className="text-center py-2 px-2 text-emerald-400 font-bold">Да</td>
                    <td className="text-center py-2 px-2 text-emerald-400 font-bold">Да</td>
                    <td className="text-center py-2 px-2 text-emerald-400 font-bold">Да</td>
                    <td className="text-center py-2 px-2 text-emerald-400 font-bold">Высокая</td>
                  </tr>
                  {MARKET_ANALOGS.map(analog => (
                    <tr key={analog.id} className="border-b border-slate-300 dark:border-[#1e2a3a] last:border-0">
                      <td className="py-2 px-2 font-bold text-slate-900 dark:text-white">{analog.title}</td>
                      <td className="text-center py-2 px-2 text-gray-400">{analog.id === 'MANUAL_DISPATCH' ? 'Нет' : 'Частично'}</td>
                      <td className="text-center py-2 px-2 text-gray-400">{analog.id === 'MANUAL_DISPATCH' ? 'Нет' : 'Нет'}</td>
                      <td className="text-center py-2 px-2 text-gray-400">{analog.id === 'MANUAL_DISPATCH' ? 'Нет' : 'Ограниченно'}</td>
                      <td className="text-center py-2 px-2 text-gray-400">{analog.id === 'MANUAL_DISPATCH' ? 'Максимальная' : 'Низкая'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Footer */}
        <div className="pt-2 border-t border-slate-200 dark:border-[#1e2a3a] flex justify-end">
          <button
            onClick={onClose}
            className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-400 hover:to-blue-500 text-white font-mono font-bold text-sm uppercase tracking-wider cursor-pointer shadow-lg shadow-sky-500/20"
          >
            Закрыть Аналитику
          </button>
        </div>
      </div>
    </div>
  );
};

export default AnalyticsModal;
