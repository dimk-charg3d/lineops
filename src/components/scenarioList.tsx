/**
 * Сценарии для показа: каждый демонстрирует одну возможность системы и
 * подписан, на что смотреть. Каждый стартует из базового состояния смены.
 * Погоду в сценарии не кладём: её включают в шапке на любой симуляции.
 */

import React from 'react';
import { Ban, PlayCircle, Truck, BellOff, Users, Moon, Zap, RefreshCcw, Scale, Smartphone, Square, Siren } from 'lucide-react';

export interface ScenarioItem {
  id: string;
  label: string;
  /** Что происходит */
  title: string;
  /** На что смотреть */
  watch: string;
  icon: React.ReactNode;
}

/** Запускается кнопкой на пустой панели вызовов, в меню сценариев её нет */
const SERIES_SCENARIO = { id: 'series', label: 'Серия вызовов', title: '4 плановых вызова с реалистичным интервалом', watch: '' };

/** Название и описание сценария для окна подтверждения */
export function describeScenario(id: string): Pick<ScenarioItem, 'id' | 'label' | 'title' | 'watch'> {
  if (id === SERIES_SCENARIO.id) return SERIES_SCENARIO;
  return SCENARIOS.find(s => s.id === id) ?? { id, label: 'Сценарий', title: 'Запуск сценария для показа', watch: '' };
}

/**
 * Любой сценарий, кроме остановки, снимает открытые вызовы (ScenarioDirector.runScenario).
 * Спрашиваем, только когда есть что терять; сброс смены меняет ещё и людей с погодой — спрашиваем всегда.
 */
export function scenarioNeedsConfirm(id: string, openCalls: number): boolean {
  if (id === 'stop') return false;
  return id === 'reset' || openCalls > 0;
}

export const SCENARIOS: ScenarioItem[] = [
  {
    id: 'phoneDemo', label: 'Показ с телефоном', icon: <Smartphone className="w-4 h-4" />,
    title: 'Три вызова по очереди на подключённый телефон: срочный, AOG, затем отмена диспетчером',
    watch: 'Телефон: «Принял» → маршрут → работы; сирена AOG с таймером; баннер отмены с причиной. Следующий шаг — когда закончен прошлый'
  },
  {
    id: 'pilotRequest', label: 'Заявка от пилота', icon: <Smartphone className="w-4 h-4" />,
    title: 'Пилот сообщает о течи своими словами: заявка ждёт разбора диспетчера',
    watch: 'Разбор в «Вызовах» → вызов → назначение; AOG объявляет инженер на телефоне'
  },
  {
    id: 'standard', label: 'Обычный вызов', icon: <PlayCircle className="w-4 h-4" />,
    title: 'Отказ двигателя (ATA 72): бригада 2×B1 + A по главе ATA',
    watch: 'Уведомления «принял», путь по дорогам, карточка «Почему они»'
  },
  {
    id: 'faultSpecialVehicle', label: 'Спецтехника по неисправности', icon: <Truck className="w-4 h-4" />,
    title: 'Стружка в маслофильтре (ATA 72): требуется тележка бороскопа',
    watch: 'Инженер идёт на автопарк за спецтехникой нужного типа, затем едет к борту'
  },
  {
    id: 'shuttles', label: 'Шаттлов меньше, чем заявок', icon: <Truck className="w-4 h-4" />,
    title: 'Четыре замены блока сразу на два шаттла',
    watch: 'Кому достались шаттлы, кто идёт через склад, «Перепланировано» после доставки'
  },
  {
    id: 'aogSilent', label: 'AOG без ответа', icon: <BellOff className="w-4 h-4" />,
    title: 'Назначенный на AOG инженер молчит',
    watch: 'Через 60 с вызов уходит другому, эскалация диспетчеру'
  },
  {
    id: 'closure', label: 'Закрытие участка', icon: <Ban className="w-4 h-4" />,
    title: 'Бригада едет к борту, и участок на её пути закрывают',
    watch: 'Маршрут и время прибытия пересчитываются на ходу, бригада идёт в объезд'
  },
  {
    id: 'airRaid', label: 'Воздушная опасность', icon: <Siren className="w-4 h-4" />,
    title: 'Бригады работают у бортов, и объявляют воздушную опасность на весь аэродром',
    watch: 'Все уходят в ближайшие укрытия, вызовы на паузе без штрафа, перекличка; отбой — кнопкой на баннере ЧС'
  },
  {
    id: 'aogWave', label: 'Несколько AOG сразу', icon: <Scale className="w-4 h-4" />,
    title: 'Три AOG на урезанную смену, пока идут плановая и срочная работы',
    watch: 'Кабинет начальника смены → «Решения»: кто не успевает, запасной вариант, кого нельзя снять, потому что ремонт начат'
  },
  {
    id: 'deficit', label: 'Мало людей — много вызовов', icon: <Users className="w-4 h-4" />,
    title: '4 инженера на волну из 4 вызовов',
    watch: 'Очередь, причины ожидания, глобальное назначение'
  },
  {
    id: 'night', label: 'Наступление ночи', icon: <Moon className="w-4 h-4" />,
    title: 'В 21:55 вызов уходит днём, в 22:00 ночь включается сама',
    watch: 'Скорости и работы замедляются, оплата идёт по ночному тарифу'
  },
  {
    id: 'hellish', label: 'Поток вызовов', icon: <Zap className="w-4 h-4" />,
    title: 'До 10 вызовов одновременно, обычно 6–7: приходят сами',
    watch: 'Устойчивость: очередь не растёт, нагрузка плавает волнами'
  },
  {
    id: 'stop', label: 'Остановить сценарий', icon: <Square className="w-4 h-4" />,
    title: 'Поток вызовов и шаги показа прекращаются, начатые вызовы доводятся до конца',
    watch: 'Голосом: «Копилот, стоп сценарий»'
  },
  {
    id: 'reset', label: 'Сброс смены', icon: <RefreshCcw className="w-4 h-4" />,
    title: 'Все на базы, вызовы и погода очищены',
    watch: ''
  }
];
