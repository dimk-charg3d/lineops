/** Константы и мелкие помощники панели диспетчера: подписи приоритетов, бригада словами, причины отмены */
import React from 'react';
import { TaskCrewMember, TaskPriority } from '../../types';
import { CrewRequirement } from '../../constants';
import { Car, Footprints } from 'lucide-react';
import { getRegulation } from '../../services/regulation';

/** Действующий норматив прибытия для новых вызовов (регламент смены) */
export const slaLimit = (): number => getRegulation().slaMinutes;

/** Сколько рядов стоянок видно сразу; остальные раскрываются списком */
export const STAND_ROWS = 3;
export const STAND_COLS = 5;

/** Частые причины отмены: выбираются одним нажатием, чтобы подтверждение не замедляло работу */
export const CANCEL_REASONS = ['плохое самочувствие (стало плохо)', 'ложный вызов', 'устранено экипажем', 'борт переставили', 'ошибка диспетчера'];

export const PRIORITY_LABEL: Record<TaskPriority, string> = { AOG: 'AOG', URGENT: 'Срочный', ROUTINE: 'Плановый' };
export const PRIORITY_TAG: Record<TaskPriority, string> = { AOG: 'ui-tag-danger', URGENT: 'ui-tag-warn', ROUTINE: '' };
export const PRIORITY_RANK: Record<TaskPriority, number> = { AOG: 0, URGENT: 1, ROUTINE: 2 };


export const shortStand = (label: string) => label.replace(/^Стоянка\s*/i, '');
export const shortAircraft = (type?: string) => (type || 'ВС').split(' (')[0];
export const cleanLabel = (label: string) => {
  let s = label.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  s = s.replace(/^ожидание\s*:\s*все\s+свободные\s+специалисты\s+нужных\s+категорий\s+уже\s+задействованы\s+на\s+других\s+вызовах\.?/i, 'Нет свободных специалистов.');
  s = s.replace(/^ожидание\s*:\s*/i, '');
  return s;
};
export const fmtMin = (m: number) => `${(Math.round(m * 10) / 10).toFixed(1)} мин`;
/** Состав бригады словами: «2 механика + техник» вместо «2×B1 + A» */
export const CREW_WORDS: Record<string, [string, string, string]> = {
  B1: ['механик', 'механика', 'механиков'],
  B2: ['авионик', 'авионика', 'авиоников'],
  A: ['техник', 'техника', 'техников']
};
export const plural = (n: number, [one, few, many]: [string, string, string]) =>
  n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;
export const crewText = (reqs: CrewRequirement[]) => reqs.map(r => {
  const words = CREW_WORDS[r.categoryCode];
  if (!words) return r.count > 1 ? `${r.count}×${r.categoryCode}` : r.categoryCode;
  return r.count > 1 ? `${r.count} ${plural(r.count, words)}` : words[0];
}).join(' + ');
export const crewCodes = (reqs: CrewRequirement[]) => reqs.map(r => (r.count > 1 ? `${r.count}×${r.categoryCode}` : r.categoryCode)).join(' + ');
export const PRIORITY_HINT: Record<TaskPriority, string> = {
  AOG: 'Вылет невозможен, отложить нельзя — вызов вне очереди',
  URGENT: 'Устранить до вылета или отложить по MEL',
  ROUTINE: 'На вылет не влияет'
};

export const VehicleIcon: React.FC<{ member: TaskCrewMember }> = ({ member }) =>
  member.vehicle === 'APRON_VEHICLE' || member.viaParkingId
    ? <Car className="w-3.5 h-3.5 shrink-0" />
    : <Footprints className="w-3.5 h-3.5 shrink-0" />;

/** Причины снятия исполнителя с вызова (попадают в карточку вызова) */
export const UNASSIGN_REASONS = [
  'плохое самочувствие (стало плохо)',
  'неисправна машина',
  'не выходит на связь',
  'нужен на другом вызове',
  'другая причина'
];

