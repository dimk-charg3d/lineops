/**
 * Параметры ядра назначения, которые выбраны, а не следуют из регламента.
 *
 * Каждый параметр обоснован замером: `npm run study` гоняет смены с разными
 * значениями и пишет таблицы в docs/economics/Подбор_параметров.md, а рассуждение —
 * в docs/economics/METRICS_RATIONALE.md. Значения по умолчанию — то, что выбрано по
 * этим таблицам; здесь же записано, почему.
 *
 * withTuning меняет параметры на время одного прогона (только для замеров).
 */
export interface DispatchTuning {
  /**
   * Переброска в пути: свободный инженер забирает вызов у едущего, если
   * приедет быстрее хотя бы на столько минут. Меньше — инженеров дёргают
   * туда-обратно ради секунд; больше — теряется настоящий выигрыш.
   * Замер (48 смен): 3 мин не хуже 2 мин ни в одной нагрузке при на 30% меньшем
   * числе перебросок; 0.5 мин значимо хуже; без переброски в пик −5.7 п.п. SLA.
   */
  reassignGainMin: number;
  /** То же, когда вызов уже не успевает в норматив: берётся любой заметный выигрыш */
  reassignGainTightMin: number;
  /** Переброска в пути включена */
  reassign: boolean;
  /** Каскад: AOG может снять инженера с плановой работы, если иначе не успеть */
  cascade: boolean;
  /**
   * Порог «критичности» вызова для каскада: P = вес типа ВС × тяжесть
   * неисправности / минут до вылета. AOG — от preemptAogScore, URGENT — от
   * preemptUrgentScore. Снимать можно только с работы с P не выше preemptLowMax
   * и выполненной не больше чем на preemptAlmostDone.
   */
  preemptAogScore: number;
  preemptUrgentScore: number;
  preemptLowMax: number;
  preemptAlmostDone: number;
  /**
   * Сначала точная квалификация: на вызов Cat A идёт техник A, а инженер
   * B1/B2 — только если техника A, успевающего в норматив, нет. Иначе B1/B2
   * «расходуются» на простые вызовы и их не хватает на свои.
   */
  preferExactCategory: boolean;
  /** При равном времени прибытия — менее загруженный за смену (ротация) */
  fatigueTieBreak: boolean;
  /** Резерв за инженером, который заканчивает работу рядом: «доделает и поедет» */
  lookahead: boolean;
  /** В простое свободных инженеров переставляют к стоянкам без прикрытия */
  reposition: boolean;
  /** Перестановка только если зона дальше этого (мин) от ближайшего свободного */
  repositionGainMin: number;
}

export const DEFAULT_TUNING: DispatchTuning = {
  reassignGainMin: 3,
  reassignGainTightMin: 1.5,
  reassign: true,
  cascade: true,
  preemptAogScore: 5,
  preemptUrgentScore: 3,
  preemptLowMax: 1.5,
  preemptAlmostDone: 0.6,
  preferExactCategory: true,
  fatigueTieBreak: true,
  lookahead: true,
  reposition: true,
  repositionGainMin: 6
};

let current: DispatchTuning = { ...DEFAULT_TUNING };

export const getTuning = (): DispatchTuning => current;

/** Прогон с изменёнными параметрами; после — прежние, даже при ошибке */
export function withTuning<T>(over: Partial<DispatchTuning>, fn: () => T): T {
  const saved = current;
  current = { ...saved, ...over };
  try { return fn(); } finally { current = saved; }
}
