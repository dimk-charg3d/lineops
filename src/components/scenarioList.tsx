/**
 * Сценарии для показа: каждый демонстрирует одну возможность системы и
 * подписан, на что смотреть. Каждый стартует из базового состояния смены и
 * погоды (см. runScenario в engine/ShiftEngine).
 */

import React from 'react';
import { PlayCircle, Package, Truck, Siren, BellOff, Users, Snowflake, Moon, Zap, RefreshCcw } from 'lucide-react';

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
    id: 'part', label: 'Деталь со склада', icon: <Package className="w-4 h-4" />,
    title: 'Замена блока навигации на дальней стоянке D24',
    watch: 'Пунктир шаттла ЗИП, блок «Деталь» в карточке: почему шаттл, а не склад'
  },
  {
    id: 'shuttles', label: 'Шаттлов меньше, чем заявок', icon: <Truck className="w-4 h-4" />,
    title: 'Четыре замены блока сразу на два шаттла',
    watch: 'Кому достались шаттлы, кто идёт через склад, «Перепланировано» после доставки'
  },
  {
    id: 'aog', label: 'Перехват AOG', icon: <Siren className="w-4 h-4" />,
    title: 'Плановый вызов, затем два AOG',
    watch: 'AOG забирает дефицитных специалистов первым'
  },
  {
    id: 'aogSilent', label: 'AOG без ответа', icon: <BellOff className="w-4 h-4" />,
    title: 'Назначенный на AOG инженер молчит',
    watch: 'Через 30 с вызов уходит другому, эскалация диспетчеру'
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
    id: 'snow', label: 'Снегопад', icon: <Snowflake className="w-4 h-4" />,
    title: 'Скорости падают, работы дольше',
    watch: 'Рост времени прибытия и превышения норматива'
  },
  {
    id: 'hellish', label: 'Поток вызовов', icon: <Zap className="w-4 h-4" />,
    title: 'Непрерывный поток на все стоянки',
    watch: 'Устойчивость: очередь не растёт бесконечно'
  },
  {
    id: 'reset', label: 'Сброс смены', icon: <RefreshCcw className="w-4 h-4" />,
    title: 'Все на базы, вызовы и погода очищены',
    watch: ''
  }
];
