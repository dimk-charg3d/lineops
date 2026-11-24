/**
 * Сценарии для показа: каждый демонстрирует одну возможность системы и
 * подписан, на что смотреть. Каждый стартует из базового состояния смены.
 * Погоду в сценарии не кладём: её включают в шапке на любой симуляции.
 */

import React from 'react';
import { Ban, PlayCircle, Truck, BellOff, Users, Moon, Zap, RefreshCcw, Scale, Smartphone, Square, Siren, Package, AlertTriangle } from 'lucide-react';

export interface ScenarioItem {
  id: string;
  label: string;
  /** Что происходит */
  title: string;
  /** На что смотреть */
  watch: string;
  icon: React.ReactNode;
  /** Требует концепции ЗИП / склада запчастей (на ВДНХ отключается) */
  requiresParts?: boolean;
}

/** Запускается кнопкой на пустой панели вызовов, в меню сценариев её нет */
const SERIES_SCENARIO = { id: 'series', label: 'Серия вызовов', title: '4 плановых вызова подряд', watch: '' };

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
    title: 'Вызовы на приложение: срочный, AOG, отмена',
    watch: 'Push-уведомления, навигация к борту, сирена AOG'
  },
  {
    id: 'standard', label: 'Обычный вызов', icon: <PlayCircle className="w-4 h-4" />,
    title: 'Отказ двигателя (ATA 72): бригада 2×B1 + A',
    watch: 'Маршрутизация по дорогам, карточка «Почему они»'
  },
  {
    id: 'walkStoreCall', label: 'Деталь пешком', icon: <Package className="w-4 h-4" />,
    title: 'Пеший маршрут через склад ЗИП за деталью к борту',
    watch: 'Маршрут: база → склад ЗИП (получение детали) → стоянка ВС',
    requiresParts: true
  },
  {
    id: 'vehicleStoreCall', label: '2 точки: автопарк + ЗИП', icon: <Truck className="w-4 h-4" />,
    title: 'Маршрут через 2 точки: автопарк (спецавто) → склад ЗИП → борт',
    watch: 'Маршрут: база → автопарк → склад ЗИП (получение детали) → стоянка ВС',
    requiresParts: true
  },
  {
    id: 'dataDiscrepancy', label: 'Рассогласование (6.2.1)', icon: <AlertTriangle className="w-4 h-4" />,
    title: 'Подсказки диспетчеру: аномалии процесса и рассогласование данных (критерий 6.2.1)',
    watch: 'Отображение плашки рассогласования, звуковое оповещение и подсказка решения'
  },
  {
    id: 'faultSpecialVehicle', label: 'Спец-авто', icon: <Truck className="w-4 h-4" />,
    title: 'Вызов со спецтехникой (бороскоп)',
    watch: 'Пешком до автопарка → посадка в машину → выезд к борту'
  },
  {
    id: 'shuttles', label: 'Шаттлов меньше, чем заявок', icon: <Truck className="w-4 h-4" />,
    title: 'Дефицит спецтранспорта: 4 заявки на 2 шаттла',
    watch: 'Оптимальное разделение авто и пеших маршрутов'
  },
  {
    id: 'aogSilent', label: 'AOG без ответа', icon: <BellOff className="w-4 h-4" />,
    title: 'Таймаут подтверждения инженера на AOG',
    watch: 'Автопереназначение через 60 с и эскалация'
  },
  {
    id: 'closure', label: 'Закрытие участка', icon: <Ban className="w-4 h-4" />,
    title: 'Динамическое перекрытие дорожного участка',
    watch: 'Мгновенный пересчёт ETA и объезд препятствия'
  },
  {
    id: 'airRaid', label: 'Воздушная опасность', icon: <Siren className="w-4 h-4" />,
    title: 'Объявление воздушной опасности на перроне',
    watch: 'Эвакуация в укрытия, пауза SLA и перекличка'
  },
  {
    id: 'hellish', label: 'Поток вызовов', icon: <Zap className="w-4 h-4" />,
    title: 'Волновой поток из 6–10 вызовов',
    watch: 'Балансировка очереди и контроль лимитов SLA'
  },
  {
    id: 'stop', label: 'Остановить сценарий (очистить перрон)', icon: <Square className="w-4 h-4" />,
    title: 'Снятие всех заявок и возврат сотрудников',
    watch: 'Очередь чиста, персонал свободен'
  }
];
