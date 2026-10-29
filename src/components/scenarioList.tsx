/**
 * Сценарии для показа: каждый демонстрирует одну возможность системы и
 * подписан, на что смотреть. Каждый стартует из базового состояния смены.
 * Погоду в сценарии не кладём: её включают в шапке на любой симуляции.
 */

import React from 'react';
import { PlayCircle, Truck, BellOff, Users, Moon, Zap, RefreshCcw, Smartphone, Square } from 'lucide-react';

export interface ScenarioItem {
  id: string;
  label: string;
  /** Что происходит */
  title: string;
  /** На что смотреть */
  watch: string;
  icon: React.ReactNode;
}

export const SCENARIOS: ScenarioItem[] = [
  {
    id: 'phoneDemo', label: 'Показ с телефоном', icon: <Smartphone className="w-4 h-4" />,
    title: 'Три вызова по очереди на подключённый телефон: срочный, AOG, затем отмена диспетчером',
    watch: 'Телефон: «Принял» → маршрут → работы; сирена AOG с таймером; баннер отмены с причиной. Следующий шаг — когда закончен прошлый'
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
    title: 'Непрерывный поток на все стоянки',
    watch: 'Устойчивость: очередь не растёт бесконечно'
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
