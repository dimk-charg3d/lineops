/**
 * Регламент смены — параметры, которые начальник смены меняет в «Параметрах»:
 * - норматив прибытия бригады к борту (по заданию 15 минут) и что важнее при нехватке людей;
 * - сколько ждать ответа инженера, сколько отказавшийся не получает вызовов;
 * - правила ядра назначения: переброска в пути, каскад для AOG, точная квалификация, ротация, резерв, перестановка;
 * - скорости пешком и на машине, пересадка на машину и получение детали на складе (входят в расчёт времени прибытия);
 * - во сколько раз сжат ремонт в симуляции и как быстро отвечают симулированные инженеры;
 * - экономика: ставки по категориям, ночная надбавка, стоимость минуты простоя борта.
 *
 * Все параметры описаны одним реестром REGULATION_PARAMS: по нему проверяются значения,
 * строится окно настроек и пишется журнал изменений. Норматив и длительность ремонта
 * берутся при создании вызова, поэтому уже идущие работы не пересчитываются; правила
 * назначения действуют со следующего цикла подбора.
 *
 * Действующий регламент — у ядра смены (ShiftEngine хранит свой и включает его при
 * каждом обращении), поэтому на сервере у каждой смены свой. В браузере последний
 * выбранный регламент хранится в localStorage; без него действуют значения по умолчанию.
 */
import { DEFAULT_TUNING, DispatchTuning, setBaseTuning } from '../core/dispatchTuning';
import { ASSIGN_ALGORITHMS, AssignAlgorithm } from '../core/assignment';

/** AUTO — ядро само отправляет бригаду; SEMI — ядро предлагает варианты, бригаду одобряет диспетчер */
export type DispatchMode = 'AUTO' | 'SEMI';

/** AOG_FIRST — борт на земле обслуживается первым, даже если норматив не выдержать; SLA_FIRST — сначала вызовы, которые успевают в норматив */
export type PriorityMode = 'AOG_FIRST' | 'SLA_FIRST';

export interface Regulation extends DispatchTuning {
  /** Норматив прибытия бригады, мин */
  slaMinutes: number;
  priorityMode: PriorityMode;
  /** Алгоритм назначения бригад (core/assignment.ts); сравнение алгоритмов — «Проверка алгоритма» */
  algorithm: AssignAlgorithm;
  /** Режим работы: автомат — бригада уходит сразу; полуавтомат — новый вызов ждёт, пока диспетчер одобрит или соберёт бригаду */
  dispatchMode: DispatchMode;
  /** Обязательное подтверждение закрытия заявки диспетчером (переход в AWAITING_CLOSE) */
  requireCloseApproval: boolean;
  /** Отключение перемещения специалистов по перрону (мгновенное прибытие к ВС и на базы) */
  disableMovement: boolean;
  /** Принудительное использование спецтранспорта инженером (п. 3.3 ТЗ ИТ-2026: запрет пешего хода) */
  forceVehicle: boolean;
  /** За сколько минут до норматива карточка вызова желтеет, мин */
  slaWarnMin: number;
  /** Сколько ждать ответа на обычный вызов до передачи другому, с */
  replySec: number;
  /** То же для AOG, с */
  aogReplySec: number;
  /** Кабинет начальника: с какого момента вызов в очереди считается застрявшим, мин */
  anomalyQueueMin: number;
  /** Кабинет начальника: сколько ждать ответа, прежде чем показать «инженер не отвечает», с */
  anomalyReplySec: number;
  /** Кабинет начальника: сколько секунд остаток пути не должен уменьшаться */
  anomalyRouteStallSec: number;
  /** Кабинет начальника: сколько секунд без точки GPS считать сигнал потерянным */
  anomalyGpsLostSec: number;
  /** Сколько отказавшийся от вызова не получает новых, мин */
  declineCooldownMin: number;
  /** Симулированный инженер (без телефона) отвечает на вызов через столько секунд: от и до */
  autoAckMinSec: number;
  autoAckMaxSec: number;
  /** Скорость пешком и на машине по перрону днём в ясную погоду, км/ч; погода и ночь меняют её в той же пропорции */
  walkKmH: number;
  vehicleKmH: number;
  /** Пересадка на машину в автопарке, мин */
  vehicleBoardingMin: number;
  /** Получение детали на складе, мин */
  partPickupMin: number;
  /** Поставка детали, которой нет на складах ЗИП, мин */
  partOrderMin: number;
  /** Борт вне стоянки: ожидание разрешения на выезд на рулёжку (диспетчер руления), мин */
  taxiClearanceMin: number;
  /** То же на полосу (диспетчер старта), мин */
  runwayClearanceMin: number;
  /** Скорость машины по лётному полю от служебной дороги до борта вне стоянки, км/ч */
  airsideKmH: number;
  /** Пешему инженеру без свободной машины пула — машина сопровождения аэродромной службы: подача, мин */
  escortWaitMin: number;
  /** Скорость буксировки борта тягачом, км/ч */
  towKmH: number;
  /** Ремонт на борту идёт в столько раз быстрее справочной длительности */
  repairSpeedup: number;
  /** Часовая ставка с налогами и накладными, ₽/ч */
  rateB1Rub: number;
  rateB2Rub: number;
  rateARub: number;
  /** Ночная надбавка (22:00–06:00), % — по ТК РФ не ниже 20 */
  nightSurchargePct: number;
  /** Стоимость минуты простоя борта, ₽ */
  downtimeRubPerMin: number;
  /** Осмотр и решение по дефекту (MCC): выключено — работы сразу до конца, как без MCC */
  mcc: boolean;
  /** Сколько ждать решения MCC об отсрочке, реальные секунды; дальше — устранить */
  mccDecisionSec: number;
  /** Осмотр — такая доля работ на борту, % */
  mccInspectPct: number;
  /** Предлагать отложить по MEL, если деталь у борта позже, чем через столько минут */
  mccDeferPartMin: number;
}

export type RegulationGroup = 'RULES' | 'REPLIES' | 'ASSIGN' | 'MOVE' | 'MCC' | 'ECONOMY';

export const REGULATION_GROUPS: { id: RegulationGroup; label: string; hint: string }[] = [
  { id: 'RULES', label: 'Регламент', hint: 'Норматив прибытия и что важнее при нехватке людей' },
  { id: 'REPLIES', label: 'Ответы', hint: 'Сколько ждать ответа инженера и что делать после отказа' },
  { id: 'ASSIGN', label: 'Назначение', hint: 'Правила, по которым ядро подбирает бригаду' },
  { id: 'MOVE', label: 'Время', hint: 'Из чего складывается время прибытия и как быстро идёт ремонт в симуляции' },
  { id: 'MCC', label: 'Решение MCC', hint: 'Осмотр у борта и решение по дефекту: устранить, отложить по MEL, AOG или дефект не подтвердился' },
  { id: 'ECONOMY', label: 'Экономика', hint: 'Ставки, ночная надбавка и цена простоя: по ним журнал ТО и аналитика считают рубли' }
];

interface ParamBase<K extends keyof Regulation> {
  key: K;
  group: RegulationGroup;
  label: string;
  hint: string;
  /** Параметр имеет смысл, только когда включён этот переключатель */
  requires?: keyof Regulation;
}
export type NumberParam = ParamBase<keyof Regulation> & { kind: 'number'; min: number; max: number; step: number; unit: string };
export type BoolParam = ParamBase<keyof Regulation> & { kind: 'bool' };
export type ChoiceParam = ParamBase<keyof Regulation> & { kind: 'choice'; options: { id: string; label: string; hint: string }[] };
export type RegulationParam = NumberParam | BoolParam | ChoiceParam;

export const REGULATION_PARAMS: RegulationParam[] = [
  // --- Регламент ---------------------------------------------------------------------
  { key: 'slaMinutes', group: 'RULES', kind: 'number', min: 5, max: 60, step: 1, unit: 'мин', label: 'Норматив прибытия бригады',
    hint: 'По заданию 15 минут. Если никто не успевает, вызов уходит начальнику смены.' },
  { key: 'priorityMode', group: 'RULES', kind: 'choice', label: 'Что важнее при нехватке людей', hint: '',
    options: [
      { id: 'AOG_FIRST', label: 'Сначала AOG', hint: 'Борт на земле получает людей первым, даже если норматив уже не выдержать.' },
      { id: 'SLA_FIRST', label: 'Сначала норматив', hint: 'Первыми обслуживаются вызовы, которые успевают в норматив. AOG выигрывает только при равных шансах.' }
    ] },
  { key: 'slaWarnMin', group: 'RULES', kind: 'number', min: 1, max: 15, step: 1, unit: 'мин', label: 'Предупреждать заранее',
    hint: 'Карточка вызова желтеет, когда до норматива остаётся столько минут.' },
  { key: 'cascade', group: 'RULES', kind: 'bool', label: 'Критичный вызов снимает с плановой работы',
    hint: 'Если иначе к AOG или срочному вызову не успеть, инженера снимают с некритичной работы, которая ещё далека от завершения. Кто уже начал ремонт (осмотр позади), снимается только решением начальника смены.' },
  { key: 'cascadeConfirm', group: 'RULES', kind: 'bool', requires: 'cascade', label: 'Снимать только с подтверждения начальника смены',
    hint: 'Система не снимает инженера сама: в карточке вызова появляется предложение, решение за начальником смены.' },
  { key: 'cascadeDispatched', group: 'RULES', kind: 'bool', requires: 'cascade', label: 'Разворачивать бригаду в пути при AOG',
    hint: 'Разрешить перенаправлять на AOG специалиста, который уже назначен и едет на плановый вызов, если он ближе всех.' },
  { key: 'minDistanceWithinSla', group: 'RULES', kind: 'bool', label: 'Оптимизация пробега техники внутри SLA',
    hint: 'В пределах норматива 15 минут отдавать предпочтение кандидату с меньшим пробегом техники, исключая холостые перегоны между терминалами.' },
  { key: 'requireCloseApproval', group: 'RULES', kind: 'bool', label: 'Подтверждение закрытия работ (CRS)',
    hint: 'После доклада инженера об окончании работ карточка переходит в статус ожидания закрытия диспетчером перед выдачей CRS.' },
  { key: 'disableMovement', group: 'RULES', kind: 'bool', label: 'Отключение перемещения',
    hint: 'Специалисты не тратят время на путь по перрону: при назначении бригада сразу приступает к работам у борта, а после завершения возвращается на базу.' },
  { key: 'preemptAogScore', group: 'RULES', kind: 'number', min: 1, max: 20, step: 0.5, unit: '', requires: 'cascade', label: 'Порог критичности AOG для снятия',
    hint: 'Критичность = вес типа ВС × тяжесть неисправности / минут до вылета. Ниже порог — снимают чаще.' },
  { key: 'preemptUrgentScore', group: 'RULES', kind: 'number', min: 1, max: 20, step: 0.5, unit: '', requires: 'cascade', label: 'Порог для срочного вызова',
    hint: 'То же для срочного вызова (не AOG). Ниже порог — срочные снимают людей чаще.' },
  { key: 'preemptLowMax', group: 'RULES', kind: 'number', min: 0.5, max: 5, step: 0.5, unit: '', requires: 'cascade', label: 'Какую работу можно прервать',
    hint: 'Снимают только с работы, критичность которой не выше этого значения.' },
  { key: 'preemptAlmostDone', group: 'RULES', kind: 'number', min: 0.1, max: 1, step: 0.05, unit: '', requires: 'cascade', label: 'Не прерывать почти законченное',
    hint: 'Доля выполненной работы, после которой инженера уже не снимают: 0,6 — больше чем на 60%.' },

  // --- Ответы инженеров ---------------------------------------------------------------
  { key: 'replySec', group: 'REPLIES', kind: 'number', min: 20, max: 300, step: 5, unit: 'с', label: 'Ожидание ответа на обычный вызов',
    hint: 'Если инженер не ответил за это время, вызов передаётся другому.' },
  { key: 'aogReplySec', group: 'REPLIES', kind: 'number', min: 10, max: 120, step: 5, unit: 'с', label: 'Ожидание ответа на AOG',
    hint: 'Для AOG ждут меньше, а неотвеченная тревога уходит диспетчеру.' },
  { key: 'anomalyQueueMin', group: 'REPLIES', kind: 'number', min: 3, max: 60, step: 1, unit: 'мин', label: 'Аномалия: вызов в очереди',
    hint: 'Кабинет начальника показывает вызов как застрявший, если он ждёт бригаду дольше этого времени.' },
  { key: 'anomalyReplySec', group: 'REPLIES', kind: 'number', min: 20, max: 300, step: 10, unit: 'с', label: 'Аномалия: инженер не отвечает',
    hint: 'Порог для панели аномалий; само передача вызова другому остаётся по «Ожиданию ответа».' },
  { key: 'anomalyRouteStallSec', group: 'REPLIES', kind: 'number', min: 20, max: 600, step: 10, unit: 'с', label: 'Аномалия: остаток пути не тает',
    hint: 'Сколько секунд расчётный остаток пути должен стоять на месте, чтобы кабинет показал застой.' },
  { key: 'anomalyGpsLostSec', group: 'REPLIES', kind: 'number', min: 15, max: 300, step: 5, unit: 'с', label: 'Аномалия: GPS потерян',
    hint: 'Сколько секунд без свежей точки телефона считать сигнал потерянным.' },
  { key: 'declineCooldownMin', group: 'REPLIES', kind: 'number', min: 0, max: 30, step: 1, unit: 'мин', label: 'Пауза после отказа',
    hint: 'Сколько отказавшийся от вызова не получает новых. 0 — сразу снова в подборе.' },
  { key: 'autoAckMinSec', group: 'REPLIES', kind: 'number', min: 1, max: 120, step: 1, unit: 'с', label: 'Симуляция: ответ инженера не раньше',
    hint: 'Инженеры без телефона в симуляции «читают» вызов и подтверждают его. Подключённые с телефона отвечают сами.' },
  { key: 'autoAckMaxSec', group: 'REPLIES', kind: 'number', min: 1, max: 240, step: 1, unit: 'с', label: 'Симуляция: ответ инженера не позже',
    hint: 'Больше ожидания ответа — и вызов будет уходить другому, как с живым неотвечающим инженером.' },

  // --- Назначение -----------------------------------------------------------------------
  { key: 'dispatchMode', group: 'ASSIGN', kind: 'choice', label: 'Режим работы', hint: '',
    options: [
      { id: 'AUTO', label: 'Автомат', hint: 'Система сама подбирает бригаду и сразу отправляет вызов на телефоны.' },
      { id: 'SEMI', label: 'Полуавтомат', hint: 'Система показывает лучшие варианты, диспетчер одобряет бригаду, меняет её или добавляет людей. На телефоны вызов уходит после одобрения.' }
    ] },
  { key: 'algorithm', group: 'ASSIGN', kind: 'choice', label: 'Алгоритм назначения', hint: '',
    options: ASSIGN_ALGORITHMS.map(a => ({ id: a.id, label: a.id === 'GLOBAL' ? 'LineOps' : a.title.split(':')[0], hint: `${a.short} ${a.weaknesses}` })) },
  { key: 'queueAwareSla', group: 'ASSIGN', kind: 'bool', label: 'Учитывать, сколько вызов уже ждёт',
    hint: 'Успевает ли кандидат, считается от остатка норматива: вызов ждёт 10 минут, инженер в 7 — это уже опоздание, а не «успевает».' },
  { key: 'overdueWeight', group: 'ASSIGN', kind: 'number', min: 0, max: 2, step: 0.05, unit: '', label: 'Штраф за опоздание',
    hint: 'Когда норматив не успеть, опоздание дорожает квадратично: система делит его между вызовами, а не оставляет один вызов надолго. 0 — выключено.' },
  { key: 'preferExactCategory', group: 'ASSIGN', kind: 'bool', label: 'Сначала точная квалификация',
    hint: 'На вызов Cat A идёт техник A, а инженер B1 — только если техника, успевающего в норматив, нет.' },
  { key: 'fatigueTieBreak', group: 'ASSIGN', kind: 'bool', label: 'Ротация при равном времени',
    hint: 'Если двое успевают одинаково, вызов получает тот, у кого за смену меньше вызовов.' },
  { key: 'lookahead', group: 'ASSIGN', kind: 'bool', label: 'Резерв за заканчивающим рядом',
    hint: 'Инженер, который вот-вот закончит у соседнего борта, может взять вызов: «доделает и пойдёт».' },
  { key: 'reassign', group: 'ASSIGN', kind: 'bool', label: 'Переброска в пути',
    hint: 'Освободившийся инженер забирает вызов у едущего, если приедет заметно быстрее.' },
  { key: 'reassignGainMin', group: 'ASSIGN', kind: 'number', min: 0.5, max: 10, step: 0.5, unit: 'мин', requires: 'reassign', label: 'Выигрыш для переброски',
    hint: 'Меньше — инженеров дёргают ради секунд, больше — теряется настоящий выигрыш. Замер: 3 минуты.' },
  { key: 'reassignGainTightMin', group: 'ASSIGN', kind: 'number', min: 0.5, max: 10, step: 0.5, unit: 'мин', requires: 'reassign', label: 'Выигрыш, когда норматив под угрозой',
    hint: 'Если едущий уже не успевает, перебрасывают и ради меньшего выигрыша.' },
  { key: 'reposition', group: 'ASSIGN', kind: 'bool', label: 'Перестановка в простое',
    hint: 'Свободных инженеров переставляют ближе к стоянкам, до которых сейчас никто не успевает.' },
  { key: 'repositionGainMin', group: 'ASSIGN', kind: 'number', min: 1, max: 20, step: 1, unit: 'мин', requires: 'reposition', label: 'Когда переставлять',
    hint: 'Только если до зоны от ближайшего свободного дальше этого.' },

  // --- Время и симуляция ------------------------------------------------------------------
  { key: 'walkKmH', group: 'MOVE', kind: 'number', min: 3, max: 7, step: 0.1, unit: 'км/ч', label: 'Скорость пешком',
    hint: 'Днём в ясную погоду. Дождь, снег, гололёд и ночь снижают её в прежней пропорции.' },
  { key: 'vehicleKmH', group: 'MOVE', kind: 'number', min: 10, max: 40, step: 1, unit: 'км/ч', label: 'Скорость машины по перрону',
    hint: 'Ограничение на перроне днём в ясную погоду; в тоннеле — вдвое быстрее, погода снижает так же.' },
  { key: 'vehicleBoardingMin', group: 'MOVE', kind: 'number', min: 0, max: 5, step: 0.1, unit: 'мин', label: 'Пересадка на машину',
    hint: 'Получить ключи и выехать из автопарка. Добавляется к пути через автопарк.' },
  { key: 'partPickupMin', group: 'MOVE', kind: 'number', min: 0, max: 10, step: 0.1, unit: 'мин', label: 'Получение детали на складе',
    hint: 'Добавляется к пути через склад, когда для ремонта нужна запчасть.' },
  { key: 'partOrderMin', group: 'MOVE', kind: 'number', min: 5, max: 720, step: 5, unit: 'мин', label: 'Поставка детали, которой нет на складах', hint: 'Ориентир для плана, пока складская система не сообщит о приходе детали. За этот же срок приходит пополнение склада, когда остаток позиции падает ниже нормы.' },
  { key: 'taxiClearanceMin', group: 'MOVE', kind: 'number', min: 0, max: 15, step: 0.5, unit: 'мин', label: 'Борт на рулёжке: ждать разрешения',
    hint: 'Выезд на рулёжку к борту вне стоянки — только по разрешению диспетчера руления. Это время входит в прибытие бригады.' },
  { key: 'runwayClearanceMin', group: 'MOVE', kind: 'number', min: 0, max: 20, step: 0.5, unit: 'мин', label: 'Борт на полосе: ждать разрешения',
    hint: 'Выезд на полосу — по разрешению диспетчера старта; полосу сначала освобождают от взлётов и посадок.' },
  { key: 'airsideKmH', group: 'MOVE', kind: 'number', min: 5, max: 30, step: 1, unit: 'км/ч', label: 'Скорость по лётному полю',
    hint: 'Последний отрезок от служебной дороги до борта вне стоянки: только на машине, медленнее, чем по дороге.' },
  { key: 'escortWaitMin', group: 'MOVE', kind: 'number', min: 0, max: 30, step: 1, unit: 'мин', label: 'Подача машины сопровождения',
    hint: 'Пешком на лётное поле не пускают. Если у инженера нет машины и в автопарках свободных нет — его вывозит машина сопровождения аэродромной службы; столько ждать её подачи.' },
  { key: 'towKmH', group: 'MOVE', kind: 'number', min: 2, max: 15, step: 1, unit: 'км/ч', label: 'Скорость буксировки',
    hint: 'С какой скоростью тягач тащит борт с рулёжки на стоянку: по ней считается, что быстрее — чинить на месте или буксировать.' },
  { key: 'repairSpeedup', group: 'MOVE', kind: 'number', min: 1, max: 20, step: 1, unit: '×', label: 'Скорость ремонта в симуляции',
    hint: 'Работа на борту по справочнику идёт 10–30 минут. Здесь она сжимается, чтобы не ждать в демонстрации.' },
  { key: 'forceVehicle', group: 'MOVE', kind: 'bool', label: 'Принудительный спецтранспорт',
    hint: 'Инженеры всегда выезжают на спецавтомобиле (запрет пешего хода по п. 3.3 ТЗ)' },

  // --- Решение MCC ----------------------------------------------------------------------
  { key: 'mcc', group: 'MCC', kind: 'bool', label: 'Осмотр и решение MCC',
    hint: 'Бригада начинает с осмотра, не дожидаясь детали. Инженер сообщает, что нашёл. Если деталь придёт нескоро, а MEL допускает отсрочку, система предлагает отложить дефект; решает начальник смены как дежурный инженер MCC.' },
  { key: 'mccDecisionSec', group: 'MCC', kind: 'number', min: 20, max: 600, step: 10, unit: 'с', requires: 'mcc', label: 'Ждать решения MCC',
    hint: 'В реальных секундах, не модельных: человеку нужно успеть прочитать. Нет решения — дефект устраняют. Сама система дефект не откладывает.' },
  { key: 'mccInspectPct', group: 'MCC', kind: 'number', min: 5, max: 50, step: 5, unit: '%', requires: 'mcc', label: 'Осмотр — доля работ',
    hint: 'Какая часть работ на борту уходит на осмотр и поиск неисправности.' },
  { key: 'mccDeferPartMin', group: 'MCC', kind: 'number', min: 5, max: 240, step: 5, unit: 'мин', requires: 'mcc', label: 'Предлагать отсрочку, если деталь позже',
    hint: 'Деталь будет у борта позже этого — система предлагает отложить дефект по MEL, если пункт MEL это допускает.' },

  // --- Экономика ------------------------------------------------------------------------
  { key: 'rateB1Rub', group: 'ECONOMY', kind: 'number', min: 300, max: 5000, step: 50, unit: '₽/ч', label: 'Ставка инженера B1',
    hint: 'С налогами и накладными. Допущение: авиакомпания подставляет свою тарифную сетку.' },
  { key: 'rateB2Rub', group: 'ECONOMY', kind: 'number', min: 300, max: 5000, step: 50, unit: '₽/ч', label: 'Ставка инженера B2', hint: 'То же для авионики.' },
  { key: 'rateARub', group: 'ECONOMY', kind: 'number', min: 300, max: 5000, step: 50, unit: '₽/ч', label: 'Ставка техника A', hint: 'То же для линейного техника.' },
  { key: 'nightSurchargePct', group: 'ECONOMY', kind: 'number', min: 20, max: 100, step: 5, unit: '%', label: 'Ночная надбавка',
    hint: 'С 22:00 до 06:00. ТК РФ ст. 154 и ПП РФ № 554: не ниже 20 %.' },
  { key: 'downtimeRubPerMin', group: 'ECONOMY', kind: 'number', min: 500, max: 50000, step: 25, unit: '₽/мин', label: 'Минута простоя борта',
    hint: 'По ней аналитика переводит сэкономленные минуты в рубли. По умолчанию €45 × 95 ₽ — короткая тактическая задержка.' }
];

export const DEFAULT_REGULATION: Regulation = {
  ...DEFAULT_TUNING,
  slaMinutes: 15,
  priorityMode: 'AOG_FIRST',
  algorithm: 'GLOBAL',
  dispatchMode: 'SEMI',
  requireCloseApproval: true,
  disableMovement: false,
  forceVehicle: false,
  slaWarnMin: 5,
  replySec: 180,
  aogReplySec: 60,
  anomalyQueueMin: 10,
  anomalyReplySec: 60,
  anomalyRouteStallSec: 60,
  anomalyGpsLostSec: 45,
  declineCooldownMin: 5,
  autoAckMinSec: 4,
  autoAckMaxSec: 12,
  walkKmH: 5.0,
  vehicleKmH: 20,
  vehicleBoardingMin: 10 / 60,
  partPickupMin: 30 / 60,
  partOrderMin: 60,
  taxiClearanceMin: 2,
  runwayClearanceMin: 5,
  airsideKmH: 15,
  escortWaitMin: 6,
  towKmH: 5,
  repairSpeedup: 4,
  rateB1Rub: 1100,
  rateB2Rub: 1100,
  rateARub: 800,
  nightSurchargePct: 20,
  downtimeRubPerMin: 45 * 95,
  mcc: true,
  mccDecisionSec: 90,
  mccInspectPct: 20,
  mccDeferPartMin: 30
};

/** Пределы числовых параметров: { slaMinutes: { min, max }, … } */
export const REGULATION_LIMITS = Object.fromEntries(
  REGULATION_PARAMS.filter((p): p is NumberParam => p.kind === 'number').map(p => [p.key, { min: p.min, max: p.max }])
) as Record<string, { min: number; max: number }>;

const STORAGE_KEY = 'lineops.regulation';

const snap = (v: number, p: NumberParam) => {
  const def = (DEFAULT_REGULATION as unknown as Record<string, unknown>)[p.key];
  if (typeof def === 'number' && Math.abs(v - def) < 1e-6) return def;
  return Number((Math.round(Math.min(p.max, Math.max(p.min, v)) / p.step) * p.step).toFixed(3));
};

/** Любой ввод → допустимый регламент: неизвестное отброшено, числа в пределах и с шагом, остальное по умолчанию */
export function normalizeRegulation(r: Partial<Regulation> | null | undefined): Regulation {
  const src = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_REGULATION } as Record<string, unknown>;
  for (const p of REGULATION_PARAMS) {
    const v = src[p.key];
    if (p.kind === 'number') { if (typeof v === 'number' && Number.isFinite(v)) out[p.key] = snap(v, p); }
    else if (p.kind === 'bool') { if (typeof v === 'boolean') out[p.key] = v; }
    else if (p.options.some(o => o.id === v)) out[p.key] = v;
  }
  // «Не позже» не раньше, чем «не раньше»
  if ((out.autoAckMaxSec as number) < (out.autoAckMinSec as number)) out.autoAckMaxSec = out.autoAckMinSec;
  return out as unknown as Regulation;
}

/** Что изменилось — по-русски, для уведомления и журнала: «Норматив прибытия бригады: 15 → 20 мин» */
export function describeRegulationChanges(prev: Regulation, next: Regulation): string[] {
  const show = (p: RegulationParam, v: unknown) =>
    p.kind === 'bool' ? (v ? 'вкл.' : 'выкл.')
      : p.kind === 'choice' ? (p.options.find(o => o.id === v)?.label ?? String(v))
        : String(v).replace('.', ',');
  return REGULATION_PARAMS
    .filter(p => prev[p.key] !== next[p.key])
    .map(p => `${p.label}: ${show(p, prev[p.key])} → ${show(p, next[p.key])}${p.kind === 'number' && p.unit ? ` ${p.unit}` : ''}`);
}

/** Только отличающиеся поля — так команда серверу и журнал короче */
export function regulationDiff(prev: Regulation, next: Regulation): Partial<Regulation> {
  return Object.fromEntries(REGULATION_PARAMS.filter(p => prev[p.key] !== next[p.key]).map(p => [p.key, next[p.key]])) as Partial<Regulation>;
}

const tuningOf = (r: Regulation): DispatchTuning =>
  Object.fromEntries(Object.keys(DEFAULT_TUNING).map(k => [k, r[k as keyof DispatchTuning]])) as unknown as DispatchTuning;

let current: Regulation = load();
setBaseTuning(tuningOf(current));

function load(): Regulation {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    return normalizeRegulation(raw ? JSON.parse(raw) : {});
  } catch {
    return { ...DEFAULT_REGULATION };
  }
}

export function getRegulation(): Regulation {
  return current;
}

/** Включить регламент без сохранения: так ядро смены делает действующим свой */
export function activateRegulation(r: Regulation): void {
  if (r === current) return;
  current = r;
  setBaseTuning(tuningOf(r));
}

/** Изменить и запомнить в браузере (последний выбранный регламент откроется при следующем запуске) */
export function setRegulation(next: Partial<Regulation>): Regulation {
  activateRegulation(normalizeRegulation({ ...current, ...next }));
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(current)); } catch { /* приватный режим, сервер */ }
  return current;
}

/** Прогон по заданному регламенту (контрольные тесты задания — всегда по заданию); после — прежний */
export function withRegulation<T>(r: Regulation, fn: () => T): T {
  const saved = current;
  activateRegulation(r);
  try { return fn(); } finally { activateRegulation(saved); }
}

export function resetRegulation(): Regulation {
  return setRegulation(DEFAULT_REGULATION);
}

/** Справочная длительность работ → длительность в симуляции */
export const simulatedWorkSec = (catalogSec: number, reg: Regulation = current) =>
  Math.max(10, Math.round(catalogSec / reg.repairSpeedup));

/** Во сколько раз сотрудник ходит быстрее регламента: своя скорость из карточки или 1 */
export const walkFactorOf = (w: { walkKmH?: number }): number => (w.walkKmH ? w.walkKmH / getRegulation().walkKmH : 1);
