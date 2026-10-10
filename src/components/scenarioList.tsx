/**
 * Единый перечень предзагруженных сценариев симуляции для меню в шапке. Каждый сценарий стартует из базового
 * состояния смены и погоды (см. runScenario в useSimulationEngine).
 */

import React from 'react';
import { ListChecks, Zap, Siren, Snowflake, Users, MapPin, PlayCircle, RefreshCcw } from 'lucide-react';

export interface ScenarioItem {
  id: string;
  label: string;
  title: string;
  icon: React.ReactNode;
}

export const SCENARIOS: ScenarioItem[] = [
  { id: 'standard', label: 'Базовый вызов', title: 'Полная смена на базах, один вызов ATA 72 (бригада 2×B1 + A)', icon: <PlayCircle className="w-4 h-4" /> },
  { id: 'series', label: 'Серия вызовов', title: '4 вызова подряд с интервалом: B1, B1, B2, B2', icon: <ListChecks className="w-4 h-4" /> },
  { id: 'aog', label: 'Перехват AOG', title: 'Рутинный вызов + срочные AOG сверху (приоритет за дефицитный персонал)', icon: <Siren className="w-4 h-4" /> },
  { id: 'deficit', label: 'Кадровый дефицит', title: 'В смене 4 инженера на 4 вызова: очередь, резерв и причины ожидания', icon: <Users className="w-4 h-4" /> },
  { id: 'remote', label: 'Удалённые стоянки', title: 'Вызовы на дальние стоянки: выбор спецтранспорта через автопарк', icon: <MapPin className="w-4 h-4" /> },
  { id: 'snow', label: 'Снегопад', title: 'Внештатные условия: пешком 3.5 км/ч, авто 12 км/ч — ETA растут', icon: <Snowflake className="w-4 h-4" /> },
  { id: 'hellish', label: 'Экстремальная нагрузка', title: 'Непрерывный поток вызовов на все стоянки', icon: <Zap className="w-4 h-4" /> },
  { id: 'reset', label: 'Сброс смены', title: 'Вернуть всех на базы, очистить вызовы и погоду', icon: <RefreshCcw className="w-4 h-4" /> }
];
