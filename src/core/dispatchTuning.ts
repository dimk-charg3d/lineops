/**
 * Параметры ядра назначения, которые выбраны, а не следуют из регламента.
 *
 * Каждый параметр обоснован замером: `npm run study` гоняет смены с разными
 * значениями и пишет таблицы в docs/economics/Подбор_параметров.md, а рассуждение —
 * в docs/economics/METRICS_RATIONALE.md. Значения по умолчанию — то, что выбрано по
 * этим таблицам; здесь же записано, почему.
 *
 * Действующие значения задаёт регламент смены: начальник смены меняет их в
 * «Параметрах». withTuning меняет параметры на время одного прогона (только для замеров).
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
  /** Каскад только как предложение: инженера снимают после решения начальника смены */
  cascadeConfirm: boolean;
  /** Каскад может развернуть в пути инженера, назначенного на некритичный вызов (DISPATCHED) */
  cascadeDispatched: boolean;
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
   * B1 — только если техника A, успевающего в норматив, нет. Иначе B1/B2
   * «расходуются» на простые вызовы и их не хватает на свои.
   */
  preferExactCategory: boolean;
  /** При равном времени прибытия — менее загруженный за смену (ротация) */
  fatigueTieBreak: boolean;
  /** Резерв за инженером, который заканчивает работу рядом: «доделает и поедет» */
  lookahead: boolean;
  /**
   * Двухкритериальная оптимизация ресурса: внутри норматива 15 минут (Tier 0)
   * минимизируется фактический пробег техники (min dist) вместо слепой гонки за секундами ETA,
   * предотвращая сквозные прогоны машин через ВПП и снижая износ аэродромного автопарка.
   */
  minDistanceWithinSla: boolean;
  /** В простое свободных инженеров переставляют к стоянкам без прикрытия */
  reposition: boolean;
  /** Перестановка только если зона дальше этого (мин) от ближайшего свободного */
  repositionGainMin: number;
  /**
   * Ярус «успевает в норматив» считается от остатка норматива: норматив минус
   * сколько вызов уже прождал бригаду. Иначе вызов, ждущий 10 минут, с инженером
   * в 7 минутах считается успевающим (7 < 15), хотя прибытие будет на 17-й минуте.
   */
  queueAwareSla: boolean;
  /**
   * Штраф за опоздание: среди тех, кто норматив уже не успевает, стоимость растёт
   * как квадрат опоздания × вес. Оптимум тогда делит опоздание между вызовами, а не
   * оставляет один вызов на 40 минут ради суммы. 0 — штрафа нет, минимизируется сумма.
   */
  overdueWeight: number;
}

export const DEFAULT_TUNING: DispatchTuning = {
  reassignGainMin: 3,
  reassignGainTightMin: 1.5,
  reassign: true,
  cascade: true,
  cascadeConfirm: false,
  cascadeDispatched: true,
  preemptAogScore: 5,
  preemptUrgentScore: 3,
  preemptLowMax: 1.5,
  preemptAlmostDone: 0.6,
  preferExactCategory: true,
  minDistanceWithinSla: false,
  fatigueTieBreak: true,
  lookahead: true,
  reposition: true,
  repositionGainMin: 6,
  queueAwareSla: true,
  overdueWeight: 0.5
};

/** Действующие параметры — из регламента смены (services/regulation.ts) */
let base: DispatchTuning = { ...DEFAULT_TUNING };
/** Изменения на время замера (withTuning) — поверх регламента, кто бы его ни включил */
let override: Partial<DispatchTuning> = {};
let current: DispatchTuning = base;

export const getTuning = (): DispatchTuning => current;

/** Регламент смены передаёт сюда свои правила назначения */
export function setBaseTuning(t: DispatchTuning): void {
  base = t;
  current = { ...base, ...override };
}

/** Прогон с изменёнными параметрами; после — прежние, даже при ошибке */
export function withTuning<T>(over: Partial<DispatchTuning>, fn: () => T): T {
  const saved = override;
  override = { ...saved, ...over };
  current = { ...base, ...override };
  try { return fn(); } finally { override = saved; current = { ...base, ...override }; }
}
