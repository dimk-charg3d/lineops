/** Классы подходов и систем диспетчеризации: возможности, источники, сильные и слабые стороны */
import React from 'react';
import { DispatchStat } from '../../types';
import { Cpu, Compass, Layers, GitMerge, Clock3 } from 'lucide-react';

export type SolutionAnalog =
  | 'MANUAL_DISPATCH'
  | 'NEAREST_ENGINEER'
  | 'ERP_EAM'
  | 'AIRPORT_OPERATIONS'
  | 'LINEOPS';

export interface AnalogInfo {
  id: SolutionAnalog;
  title: string;
  shortTitle: string;
  icon: React.ReactNode;
  tagline: string;
  route: string;
  qualification: string;
  workload: string;
  sla: string;
  source: string;
  features: Record<'workOrders' | 'qualification' | 'liveLocation' | 'roadRouting' | 'workload' | 'sla', 'YES' | 'PARTIAL' | 'NO' | 'UNKNOWN'>;
  description: string;
  pros: string[];
  cons: string[];
}

export const ANALOGS: AnalogInfo[] = [
  {
    id: 'MANUAL_DISPATCH',
    title: 'Ручная диспетчеризация по рации (журнал / звонки)',
    shortTitle: 'Ручная по рации',
    icon: <Cpu className="w-5 h-5 text-emerald-400" />,
    tagline: 'Звонок или сообщение диспетчеру и ручное назначение сотрудника',
    route: 'Обычно не рассчитывается автоматически',
    qualification: 'Проверяется человеком по памяти/справочнику',
    workload: 'Оценивается субъективно',
    sla: 'Зависит от опыта оператора',
    source: 'Базовый процесс из регламентов авиакомпаний',
    features: { workOrders: 'YES', qualification: 'PARTIAL', liveLocation: 'NO', roadRouting: 'NO', workload: 'PARTIAL', sla: 'PARTIAL' },
    description: 'Базовый процесс для сравнения: диспетчер получает вызов по рации/телефону, сверяет расположение и занятость сотрудников, затем вручную назначает исполнителя.',
    pros: [
      'Не требует сложной ИТ-инфраструктуры',
      'Гибко учитывает нестандартные обстоятельства'
    ],
    cons: [
      'Высокая задержка на согласование (2-4 мин на звонки)',
      'Человеческий фактор и ошибки при пиковых волнах вызовов',
      'Не видит всей топологии перрона и конфликтов ресурсов'
    ]
  },
  {
    id: 'NEAREST_ENGINEER',
    title: 'Жадное правило ближайшего (Greedy Baseline)',
    shortTitle: 'Ближайший (Greedy)',
    icon: <GitMerge className="w-5 h-5 text-sky-400" />,
    tagline: 'Простой автоматический baseline без глобального планирования',
    route: 'Прямая или локальная оценка расстояния',
    qualification: 'Фильтр по категории',
    workload: 'Обычно учитывается только бинарная занятость',
    sla: 'Проверяется постфактум',
    source: 'Типовые эвристические модули диспетчеризации',
    features: { workOrders: 'PARTIAL', qualification: 'YES', liveLocation: 'PARTIAL', roadRouting: 'NO', workload: 'PARTIAL', sla: 'PARTIAL' },
    description: 'Типовая локальная эвристика: система выбирает ближайшего подходящего сотрудника для одного вызова, не оптимизируя одновременно очередь и ресурсы.',
    pros: [
      'Простая реализация',
      'Быстро работает на единичном изолированном вызове'
    ],
    cons: [
      '«Эффект домино»: занимает редкого специалиста B2 на плановый вызов, лишая срочный AOG-борт помощи',
      'Игнорирует дорожную сеть перрона (рулежные дорожки, тоннели)'
    ]
  },
  {
    id: 'ERP_EAM',
    title: 'Тяжёлые универсальные EAM/MRO-системы',
    shortTitle: 'EAM / MRO',
    icon: <Clock3 className="w-5 h-5 text-purple-400" />,
    tagline: 'Управление заявками, ресурсами, регламентами и историей ТО',
    route: 'Зависит от внешней интеграции с GIS аэропорта',
    qualification: 'Поддерживается через справочники персонала',
    workload: 'Поддерживается через статусы нарядов',
    sla: 'Настраивается правилами предприятия',
    source: 'Типовая функциональность корпоративных ERP/EAM- и MRO-платформ',
    features: { workOrders: 'YES', qualification: 'PARTIAL', liveLocation: 'PARTIAL', roadRouting: 'UNKNOWN', workload: 'YES', sla: 'YES' },
    description: 'Класс корпоративных систем управления техническим обслуживанием. Сильная сторона — единый контур заявок и истории работ, но оперативная маршрутизация по дорожному графу в реальном времени отсутствует.',
    pros: [
      'Единый учёт нарядов и регламентов ТОиР',
      'Глубокая интеграция с бухгалтерским и складским контуром'
    ],
    cons: [
      'Тяжеловесная архитектура без расчета реального ETA по перрону',
      'Отсутствие оптимизации 15-минутного SLA на перроне'
    ]
  },
  {
    id: 'AIRPORT_OPERATIONS',
    title: 'Общеаэропортовые операционные системы (AODB / RMS)',
    shortTitle: 'AODB / RMS',
    icon: <Compass className="w-5 h-5 text-amber-400" />,
    tagline: 'Оперативное управление ресурсами и событиями аэропорта',
    route: 'Использует GIS/карту перрона',
    qualification: 'Базовый учет специальностей',
    workload: 'Учитывается в общеаэропортовом контуре',
    sla: 'Контролируется через KPI оборота рейсов',
    source: 'Типовая функциональность общеаэропортовых операционных контуров',
    features: { workOrders: 'PARTIAL', qualification: 'UNKNOWN', liveLocation: 'PARTIAL', roadRouting: 'PARTIAL', workload: 'YES', sla: 'YES' },
    description: 'Широкий класс систем управления аэропортом: перрон, гейты, спецтехника и багаж. LineOps сфокусирован на узкой высококритичной задаче ОТО ВС и легко подключается к внешнему контуру через REST API и вебхуки.',
    pros: [
      'Широкий контекст общеаэропортовой деятельности',
      'Хорошая интеграция с телеметрией ВС'
    ],
    cons: [
      'Не учитывает регламентные составы бригад по ATA Spec 100 и категории B1/B2/A',
      'Высокая стоимость внедрения и лицензирования'
    ]
  },
  {
    id: 'LINEOPS',
    title: 'LineOps — предлагаемый прототип',
    shortTitle: 'LineOps',
    icon: <Layers className="w-5 h-5 text-rose-400" />,
    tagline: 'Квалификация + загрузка + ETA + дорожный граф в единой системе',
    route: 'Dijkstra по графу дорог и тоннелей SVO / CUSTOM',
    qualification: 'B1, B2, A и регламентные составы бригад ATA Spec 100',
    workload: 'Статусы, занятость, резервы баз и перераспределение',
    sla: 'Динамический SLA-slack, жесткий норматив 15 минут',
    source: 'Измеряется в текущем прототипе по DispatchStat',
    features: { workOrders: 'YES', qualification: 'YES', liveLocation: 'PARTIAL', roadRouting: 'YES', workload: 'YES', sla: 'YES' },
    description: 'Система сквозной диспетчеризации ОТО: принимает дефект, формирует требования к бригаде, выбирает глобальный минимум назначения через венгерский алгоритм, рассчитывает путь по дорогам SVO и ведет онлайн-контроль SLA.',
    pros: [
      'Глобальное двухдольное назначение вместо жадного поиска',
      'Точный расчет ETA по графу служебных дорог и тоннелей',
      'Zone Guard — защита баз от опустошения и дефицита ресурсов',
      'Динамический расчет предотвращенного ущерба и сэкономленного времени'
    ],
    cons: [
      'Прототип использует симулированные координаты для демонстрации',
      'Для боевого запуска требуется интеграция с шиной телеметрии и AMMS'
    ]
  }
];
