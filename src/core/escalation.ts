/**
 * ============================================================================
 * ЭСКАЛАЦИЯ НАЧАЛЬНИКУ СМЕНЫ
 * ----------------------------------------------------------------------------
 * Когда система не может выполнить регламент 15 минут, она не молчит и не скрывает
 * кандидатов: она формулирует для диспетчера явную эскалацию — что случилось,
 * насколько регламент нарушается и на что можно опереться (занятые, но допущенные).
 *
 * Три причины:
 *   - SLA_BREACH        — допущенный свободный есть, но успевает позже регламента;
 *   - NO_QUALIFIED_FREE — допущенные есть, но все заняты; решение — ждать или перехватить;
 *   - NO_STAFF          — допущенных нет вовсе (отметка, тип ВС или срок).
 *
 * Модуль чистый: без React и без доступа к симуляции.
 * ============================================================================
 */

export type EscalationReason = 'SLA_BREACH' | 'NO_QUALIFIED_FREE' | 'NO_STAFF';

export interface Escalation {
  /** Кому адресована эскалация */
  level: 'SHIFT_LEAD';
  reason: EscalationReason;
  /** Регламент, мин */
  slaLimitMinutes: number;
  /** Лучший доступный ETA, мин (null — свободных допущенных нет) */
  bestEtaMinutes: number | null;
  /** Превышение регламента, мин (0, если неприменимо) */
  minutesOver: number;
  /** Сколько допущенных заняты (кандидаты на перехват/ожидание) */
  busyQualified: number;
  /** Сколько сотрудников не допущены к этой стоянке */
  notQualified: number;
  /** Краткая формулировка для диспетчера */
  message: string;
}

export interface EscalationInput {
  slaLimitMinutes: number;
  /** ETA лучшего свободного допущенного кандидата; null — таких нет */
  bestEtaMinutes: number | null;
  /** Допущенные, но занятые */
  busyQualified: number;
  /** Не допущены */
  notQualified: number;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Возвращает эскалацию или null, если регламент выполним */
export function buildEscalation(input: EscalationInput): Escalation | null {
  const { slaLimitMinutes, bestEtaMinutes, busyQualified, notQualified } = input;
  const base = { level: 'SHIFT_LEAD' as const, slaLimitMinutes, busyQualified, notQualified };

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
  NO_STAFF: 'Нет допущенных сотрудников'
};
