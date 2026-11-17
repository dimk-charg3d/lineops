export type EscalationReason = 'SLA_BREACH' | 'NO_QUALIFIED_FREE' | 'NO_STAFF' | 'NO_VEHICLE' | 'NO_ROUTE';

export interface Escalation {
  level: 'SHIFT_LEAD';
  reason: EscalationReason;
  slaLimitMinutes: number;
  bestEtaMinutes: number | null;
  minutesOver: number;
  busyQualified: number;
  notQualified: number;
  message: string;
}

export interface EscalationInput {
  slaLimitMinutes: number;
  bestEtaMinutes: number | null;
  busyQualified: number;
  notQualified: number;
  noVehicle?: boolean;
  vehicleLabel?: string;
  noRoute?: boolean;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export function buildEscalation(input: EscalationInput): Escalation | null {
  const { slaLimitMinutes, bestEtaMinutes, busyQualified, notQualified, noVehicle, vehicleLabel, noRoute } = input;
  const base = { level: 'SHIFT_LEAD' as const, slaLimitMinutes, busyQualified, notQualified };

  if (noRoute) {
    return {
      ...base,
      reason: 'NO_ROUTE',
      bestEtaMinutes: null,
      minutesOver: 0,
      message: 'Маршрут к стоянке заблокирован: проезд перекрыт, бригада не может добраться.'
    };
  }

  if (noVehicle) {
    const vName = vehicleLabel || 'спецтранспорт';
    return {
      ...base,
      reason: 'NO_VEHICLE',
      bestEtaMinutes: null,
      minutesOver: 0,
      message: `В автопарках нет свободного спецтранспорта (${vName}). Требуется вмешательство начальника смены.`
    };
  }

  if (bestEtaMinutes === null) {
    if (busyQualified > 0) {
      return {
        ...base,
        reason: 'NO_QUALIFIED_FREE',
        bestEtaMinutes: null,
        minutesOver: 0,
        message: `Свободных допущенных нет, заняты ${busyQualified}. Ждать освобождения или перехватить.`
      };
    }
    return {
      ...base,
      reason: 'NO_STAFF',
      bestEtaMinutes: null,
      minutesOver: 0,
      message: 'Допущенных сотрудников нет: нужна отметка, допуск на тип ВС или действующий срок.'
    };
  }

  if (bestEtaMinutes > slaLimitMinutes) {
    const over = round1(bestEtaMinutes - slaLimitMinutes);
    return {
      ...base,
      reason: 'SLA_BREACH',
      bestEtaMinutes: round1(bestEtaMinutes),
      minutesOver: over,
      message: `Быстрейший допущенный прибудет за ${round1(bestEtaMinutes)} мин: регламент нарушен на ${over} мин.`
    };
  }

  return null;
}

export const ESCALATION_TITLE: Record<EscalationReason, string> = {
  SLA_BREACH: 'Регламент нарушен',
  NO_QUALIFIED_FREE: 'Все допущенные заняты',
  NO_STAFF: 'Нет допущенных сотрудников',
  NO_VEHICLE: 'Нет требуемого спецтранспорта',
  NO_ROUTE: 'Проезд заблокирован (нет пути)'
};
