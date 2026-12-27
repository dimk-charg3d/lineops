/**
 * ============================================================================
 * CANVAS 2D ДВИЖОК КАРТЫ ПЕРРОНА (USE CANVAS ENGINE)
 * ----------------------------------------------------------------------------
 * Рисует карту Шереметьево и собственного полигона одним кодом: обе схемы
 * приводятся к общей сцене (services/mapScene) — стоянки, базы, терминалы,
 * ВПП и дороги в логических координатах 1000 × 700.
 *
 * Принципы оформления (карта должна читаться на проекторе):
 *   - инфраструктура нейтральная, цвет — только у состояний (mapPalette):
 *     у каждого цвета один смысл;
 *   - дороги — светлая полоса с тёмной обводкой, как на навигационных картах;
 *   - подписи с подложкой и раскладкой без наложений (placeLabel);
 *   - карта вписывается по объектам, а не по пустому полю.
 *
 * Интерактив: перетаскивание и колесо, слежение камеры за сотрудником,
 * подсказки при наведении, клик по стоянке и сотруднику. Свободного
 * сотрудника можно перетащить мышью (и снять с базы): брошенный вне дороги
 * по вызову сначала выйдет на ближайшую дорогу — подсказка показывает, сколько.
 * ============================================================================
 */

import { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import type { Courier } from '../services/partsLogistics';
import { Closure, EmergencyZone, Worker, OtoTask, HoverTooltipData, ThemeMode, WeatherMode, DayPart, AirportElement, AirportConnection, AirfieldMode, Stand } from '../types/index';
import { SVO_RUNWAY_MID_Y } from '../constants/index';
import { drawEmergencyZone, drawShelters, ShelterMark } from '../canvas/layers/emergency';
import { STATUS_COLORS } from '../constants/mapPalette';
import { canMoveWorker, workerStatusOf } from '../utils/workerStatus';
import type { StandCoverageResult } from '../services/coverage';
import type { AirfieldDecor } from '../services/airportBuilder';
import { underlayPlacement, type MapUnderlay } from '../services/mapUnderlay';
import { buildCustomScene, buildSvoScene, FIELD_H, FIELD_W, MapScene, markerDensity, Rect, rectOf, SceneStand, SVO_UNITS_PER_M } from '../services/mapScene';
import { MAP_THEME } from '../canvas/theme';
import { parkingPool } from '../canvas/primitives';
import { roundPolyline, chainSegments } from '../canvas/geometry';
import { BaseCenters, buildClusterIndexes, isParkedAway, LabelBox, workerClusterPos, workersAtBase } from '../canvas/workerLayout';
import { facilityScale, Frame, markerScale, STATIC_PAD } from '../canvas/frame';
import { Aircraft, TrafficState, updateAircraft } from '../canvas/aircraftLifecycle';
import { drawStaticLayer } from '../canvas/layers/staticLayer';
import { drawCrewRoutes, drawTransitRoutes } from '../canvas/layers/routes';
import { drawWorker, placeWorkers } from '../canvas/layers/workers';
import { drawFacilities } from '../canvas/layers/facilities';
import { drawAircraftLayer, drawTrafficLayer } from '../canvas/layers/aircraft';
import { drawClosedStands, drawClosurePreview, drawMarkedStands, drawSchematicStands, standStates } from '../canvas/layers/stands';
import { drawPhantoms, phantomScene } from '../canvas/layers/phantoms';
import { getRegulation } from '../services/regulation';
import { drawHeat, HeatImage } from '../canvas/layers/heat';
import { drawCouriers, drawPartsStores, smoothCouriers } from '../canvas/layers/couriers';
import { drawVehicles } from '../canvas/layers/vehicles';
import { drawBaseLabels } from '../canvas/layers/labels';
import { drawDragHint } from '../canvas/layers/dragHint';
import { drawWeather } from '../canvas/layers/weather';
import { predictCouriers, predictWorkers, SimClockTracker } from '../canvas/motionPredict';

interface UseCanvasEngineProps {
  workersRef: React.MutableRefObject<Worker[]>;
  /** Шаттлы ЗИП: рисуются поверх дорог, у везущего деталь — остаток пути */
  couriersRef?: React.MutableRefObject<Courier[]>;
  tasksRef: React.MutableRefObject<OtoTask[]>;
  /** Смена на сервере: часы последнего сообщения и их ход. Между сообщениями маркеры идут по маршруту сами */
  simClockRef?: React.MutableRefObject<{ sim: number; rate: number } | null>;
  /** Растёт при изменении данных смены: по нему канвас перерисовывается на паузе */
  visualRevRef?: React.MutableRefObject<number>;
  /** Смена на паузе: постоянный цикл отрисовки выключен, кадр только по изменениям */
  paused?: boolean;
  selectedStandId: string | null;
  onSelectStand: (standId: string) => void;
  onOpenStandContext?: (standId: string) => void;
  customElements?: AirportElement[];
  customConnections?: AirportConnection[];
  customDecor?: AirfieldDecor;
  /** Подложка под картой (вид рабочего места): картинка, тумблер, прозрачность, подгонка */
  underlay?: MapUnderlay | null;
  /** Временные закрытия: участки красятся как перекрытые, на стоянках крест */
  closures?: Closure[];
  /** Что собираются закрыть: подсветка, пока открыто окно с причиной */
  closurePreview?: { x: number; y: number }[];
  /** ЧС: действующая или выбираемая зона и укрытия с перекличкой */
  emergencyZone?: EmergencyZone | null;
  emergencyPreview?: boolean;
  emergencyShelters?: ShelterMark[];
  airfieldMode?: AirfieldMode;
  theme: ThemeMode;
  weatherMode?: WeatherMode;
  dayPart?: DayPart;
  isDevMode: boolean;
  onDevPointClick?: (pctX: number, pctY: number) => void;
  showMapSublayer: boolean;
  /** Слой «Готовность»: подсветка стоянок по регламенту SLA (зеленый / желтый / красный) */
  showCoverageLayer?: boolean;
  standCoverages?: StandCoverageResult[];
  /** Показывать самолёты у стоянок (меню «Ещё») */
  showAircraft?: boolean;
  /** Слой «Тепловая карта»: где вызовы вероятнее всего (по размеру бортов, плотности и близости к полосе) */
  showHeatLayer?: boolean;
  trackedWorkerId?: string | null;
  onStopTracking?: () => void;
  onSelectWorker?: (worker: Worker) => void;
  /** Свободного сотрудника перетащили и бросили в точку (проценты карты) */
  onMoveWorker?: (worker: Worker, x: number, y: number) => void;
  /** Режим указания точки: следующий клик по карте возвращает координаты (0..100) вместо выбора объекта */
  onPickPoint?: (x: number, y: number) => void;
  /** Ширина плавающих панелей поверх карты слева и справа: карта вписывается в свободную область */
  viewInsets?: { left: number; right: number };
  /** Фантомные стоянки: борты, вставшие вне стоянки (services/offStand.ts) */
  phantoms?: Stand[];
  /** Клик по пустому месту поля (проценты карты и точка экрана): предложение «борт вне стоянки» */
  onFieldClick?: (x: number, y: number, screen: { x: number; y: number }) => void;
  /**
   * Правая кнопка мыши на карте: меню ограничений и вызова вне стоянки. Точка в процентах
   * карты, точка экрана для меню, стоянка под курсором (если есть) и стоит ли там база
   */
  onMapContextMenu?: (x: number, y: number, screen: { x: number; y: number }, hit: { standId?: string; onFacility: boolean }) => void;
}

/** Радиус скругления оси рулёжки в единицах карты (около 20 м): углы на схеме становятся дугами */
const TAXIWAY_CORNER = 0.5;
/** Скругление поворотов служебной дороги: меньше, чем у рулёжки — дорога узкая */
const ROAD_CORNER = 0.35;
const FACILITY_SUBTITLE = { DUTY: 'Пункт дежурства ПТО', HANGAR: 'Ангарный комплекс', PARKING: 'Автопарк спецтехники' };
const STATUS_RU: Record<string, string> = {
  FREE_STATIONARY: 'Свободен, на базе',
  FREE_PATROLLING: 'Свободен, обход перрона',
  BOARDING_VEHICLE: 'Посадка в машину',
  IN_TRANSIT: 'В пути на вызов',
  WORKING_ON_SITE: 'Работает у борта',
  RETURNING_TO_BASE: 'Возвращается на базу'
};
const CATEGORY_RU: Record<string, string> = { B1: 'B1 · планер и двигатели', B2: 'B2 · авионика', A: 'A · линейный техник' };
const EMPTY_OBSTACLES: any[] = [];
const EMPTY_PHANTOMS: any[] = [];
/** Кадры карты в обычной смене: 30 к/с достаточно для плавного движения и вдвое дешевле 60 */
const SIM_FRAME_MS = 1000 / 30;
/** Сколько держать полную частоту после сдвига/масштаба, чтобы фон перерисовался начисто */
const VIEW_SETTLE_MS = 220;

export function useCanvasEngine({
  workersRef,
  couriersRef,
  tasksRef,
  simClockRef,
  visualRevRef,
  paused = false,
  selectedStandId,
  onSelectStand,
  onOpenStandContext,
  customElements = [],
  customConnections = [],
  customDecor,
  underlay = null,
  closures,
  closurePreview,
  emergencyZone,
  emergencyPreview = false,
  emergencyShelters,
  airfieldMode = 'SVO',
  theme,
  weatherMode = 'CLEAR',
  dayPart = 'DAY',
  isDevMode,
  onDevPointClick,
  showCoverageLayer = false,
  showAircraft = true,
  showHeatLayer = false,
  standCoverages = [],
  trackedWorkerId,
  onStopTracking,
  onSelectWorker,
  onMoveWorker,
  onPickPoint,
  viewInsets,
  phantoms = [],
  onFieldClick,
  onMapContextMenu
}: UseCanvasEngineProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Фантомы — через ref: кадр рисуется без пересоздания функции отрисовки
  const phantomsRef = useRef<Stand[]>(phantoms);
  phantomsRef.current = phantoms;
  /** Где нажали мышь: клик после перетаскивания карты — не клик по полю */
  const downAtRef = useRef<{ x: number; y: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Вид карты живёт в ref: панорама/зум меняются каждый кадр при слежении и перетаскивании,
  // и это не должно поднимать React-рендер. Перерисовку заказывает dirtyRef.
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const zoomRef = useRef<number>(1.0);
  const dirtyRef = useRef(true);
  const draggingWorkerRef = useRef(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoverTooltip, setHoverTooltip] = useState<HoverTooltipData | null>(null);

  // Сглаживание: маркеры плывут, а не прыгают между обновлениями
  const workerSmoothRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const simTrackerRef = useRef(new SimClockTracker());
  const courierSmoothRef = useRef(new Map<string, { x: number; y: number }>());
  const lastFrameTimeRef = useRef<number>(performance.now());
  const aircraftRef = useRef(new Map<string, Aircraft>());
  /** Поле жара сцены, нарисованное в маленький холст: на карту растягивается со сглаживанием */
  const heatImageRef = useRef<HeatImage>(null);
  /** Поток рейсов: самолёты заходят на посадку, рулят, стоят, выстраиваются на взлёт независимо от вызовов */
  const trafficRef = useRef<TrafficState>(null);
  /** Готовый неподвижный фон карты и для какого вида он нарисован (см. drawStaticLayer) */
  const staticLayerRef = useRef<{ canvas: HTMLCanvasElement; key: string; scene: MapScene; rects: Rect[]; pan: { x: number; y: number }; zs: number } | null>(null);
  // Подписи карты набраны шрифтом интерфейса: пока он грузится, фон рисуется запасным, после загрузки — заново
  const fontEpochRef = useRef(0);
  // Подложка: картинка грузится один раз на src; когда готова — фон перерисовывается
  const underlayImgRef = useRef<{ src: string; img: HTMLImageElement; ready: boolean } | null>(null);
  const [underlayEpoch, setUnderlayEpoch] = useState(0);
  useEffect(() => {
    if (!underlay?.src) { underlayImgRef.current = null; return; }
    if (underlayImgRef.current?.src === underlay.src) return;
    const img = new Image();
    const entry = { src: underlay.src, img, ready: false };
    underlayImgRef.current = entry;
    img.onload = () => { if (underlayImgRef.current === entry) { entry.ready = true; setUnderlayEpoch(n => n + 1); } };
    img.src = underlay.src;
  }, [underlay?.src]);
  useEffect(() => {
    void document.fonts?.load('700 10px "Montserrat Alternates"').then(() => { fontEpochRef.current++; dirtyRef.current = true; }).catch(() => { /* остаётся запасной */ });
  }, []);
  /** Последний вид карты и когда он менялся: слой перерисовывается, когда вид успокоился */
  const viewRef = useRef({ zs: 0, x: 0, y: 0, at: 0 });
  const seenTaskIdsRef = useRef<Set<string> | null>(null);

  const isCustomMode = airfieldMode === 'CUSTOM';

  // Сцена меняется только со схемой аэродрома — не на каждом кадре
  const scene = useMemo<MapScene>(
    () => {
      if (airfieldMode === 'CUSTOM') return buildCustomScene(customElements, customConnections, customDecor);
      return buildSvoScene();
    },
    [airfieldMode, customElements, customConnections, customDecor]
  );
  const standById = useMemo(() => new Map(scene.stands.map(s => [s.id, s])), [scene]);

  // Дороги одним контуром на каждый стиль: обводка и полотно рисуются раздельно,
  // поэтому перекрёстки получаются чистыми без отдельных скруглений.
  // Сегменты сначала сшиваются по общим концам: иначе круглая шапка каждого отрезка
  // даёт бугор на кромке дороги, и полотно выглядит рваным.
  // Ограничения участков по видам: для всех, только транспорт, только пешие. Ключ — строка,
  // чтобы фон перерисовывался только при изменении ограничений
  const closedRoadKey = useMemo(() => {
    const keys = (who: 'ALL' | 'VEHICLE' | 'WALK') => (closures ?? []).filter(c => c.kind === 'ROAD' && (c.for ?? 'ALL') === who).flatMap(c => c.targets).sort().join(',');
    return `${keys('ALL')}#${keys('VEHICLE')}#${keys('WALK')}`;
  }, [closures]);
  const closedStandIds = useMemo(() => new Set((closures ?? []).filter(c => c.kind === 'STAND').flatMap(c => c.targets)), [closures]);
  const roadPaths = useMemo(() => {
    const [allKeys, vehKeys, walkKeys] = closedRoadKey.split('#').map(k => new Set(k ? k.split(',') : []));
    const has = (set: Set<string>, r: (typeof scene.roads)[number]) => !!r.key && set.has(r.key);
    // Тоннель МТК машинам закрыт всегда: остановка поезда для пеших закрывает его целиком
    const isClosed = (r: (typeof scene.roads)[number]) => !!r.closed || has(allKeys, r) || (has(vehKeys, r) && has(walkKeys, r)) || (!!r.tunnel && has(walkKeys, r));
    const open = new Path2D();
    const tunnel = new Path2D();
    const closed = new Path2D();
    const closedVehicle = new Path2D();
    const closedWalk = new Path2D();
    const visible = scene.roads.filter(r => !r.spur && !isClosed(r));
    const groups = [
      { path: open, roads: visible.filter(r => !r.tunnel) },
      { path: tunnel, roads: visible.filter(r => r.tunnel) },
      { path: closed, roads: scene.roads.filter(r => !r.spur && isClosed(r)) },
      { path: closedVehicle, roads: visible.filter(r => !r.tunnel && has(vehKeys, r)) },
      { path: closedWalk, roads: visible.filter(r => has(walkKeys, r)) }
    ];
    for (const { path, roads } of groups) {
      for (const chain of chainSegments(roads)) {
        roundPolyline(chain, ROAD_CORNER).forEach((q, i) => (i ? path.lineTo(q.x, q.y) : path.moveTo(q.x, q.y)));
      }
    }
    return { open, tunnel, closed, closedVehicle, closedWalk };
  }, [scene, closedRoadKey]);

  // Фон настоящего аэродрома: перроны, оси рулёжек, здания у перрона и съезды к бортам
  const groundPaths = useMemo(() => {
    const apron = new Path2D(), taxi = new Path2D(), context = new Path2D(), spur = new Path2D();
    const ring = (path: Path2D, pts: { x: number; y: number }[], close: boolean) => {
      pts.forEach((q, i) => (i ? path.lineTo(q.x, q.y) : path.moveTo(q.x, q.y)));
      if (close) path.closePath();
    };
    scene.aprons.forEach(a => ring(apron, a, true));
    // Оси рулёжек — сглаженные: на схеме точки идут по кривой, а не по углам
    (scene.taxiLines ?? scene.taxiways).forEach(t => ring(taxi, roundPolyline(t, TAXIWAY_CORNER), false));
    scene.context.forEach(b => ring(context, b, true));
    for (const r of scene.roads) if (r.spur) { spur.moveTo(r.a.x, r.a.y); spur.lineTo(r.b.x, r.b.y); }
    return { apron, taxi, context, spur };
  }, [scene]);

  // Плашки стоянок и баз — для раскладки маркеров сотрудников (проценты карты)
  const standPts = useMemo<LabelBox[]>(() => [
    ...scene.stands.map(s => ({ x: (s.x / FIELD_W) * 100, y: (s.y / FIELD_H) * 100, hw: (s.w / 2 / FIELD_W) * 100 + 0.3, hh: (s.h / 2 / FIELD_H) * 100 + 0.3 })),
    ...scene.facilities.map(f => ({ x: (f.x / FIELD_W) * 100, y: (f.y / FIELD_H) * 100, hw: (f.w / 2 / FIELD_W) * 100 + 0.3, hh: (f.h / 2 / FIELD_H) * 100 + 0.3 }))
  ], [scene]);

  const pctToLogical = useCallback((pctX: number, pctY: number) => ({ x: (pctX / 100) * FIELD_W, y: (pctY / 100) * FIELD_H }), []);

  const baseCenters = useMemo<BaseCenters>(
    () => new Map(scene.facilities.filter(f => f.kind !== 'PARKING').map(f => [f.id, { x: (f.x / FIELD_W) * 100, y: (f.y / FIELD_H) * 100 }])),
    [scene]
  );

  /** Перетаскиваемый сотрудник: где он сейчас под курсором (логические координаты) */
  const workerDragRef = useRef<{ workerId: string; lx: number; ly: number; startX: number; startY: number; moved: boolean } | null>(null);
  /** После броска не открывать карточку: click приходит следом за mouseup */
  const suppressClickRef = useRef(false);
  const [isDraggingWorker, setIsDraggingWorker] = useState(false);
  draggingWorkerRef.current = isDraggingWorker;

  // ---------------------------------------------------------------------------
  // Отрисовка кадра
  // ---------------------------------------------------------------------------
  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const clock = simClockRef?.current;
    const aheadSim = clock ? simTrackerRef.current.ahead(clock.sim, clock.rate, performance.now()) : 0;
    const workers = predictWorkers(workersRef.current, aheadSim);
    const tasks = tasksRef.current;
    const phantoms = phantomsRef.current;
    // Борты вне стоянки для потока: на рулёжке — препятствие радиусом с полосу движения, на полосе — она закрыта
    const obstacles = phantoms.length === 0 ? EMPTY_OBSTACLES : phantoms.filter(p => p.offStand?.zone === 'RUNWAY' || p.offStand?.zone === 'TAXIWAY').map(p => {
      const at = pctToLogical(p.x, p.y);
      const rw = p.offStand!.zone === 'RUNWAY' ? scene.runways.findIndex(r => r.name === p.offStand!.ref) : -1;
      return { x: at.x, y: at.y, radius: scene.marked ? 30 * SVO_UNITS_PER_M : 12, ...(rw >= 0 ? { runway: rw } : {}) };
    });
    updateAircraft({ tasks, scene, showAircraft, aircraftRef, seenTaskIdsRef, trafficRef, obstacles });
    const T = MAP_THEME[theme];
    const C = STATUS_COLORS[theme];

    const dpr = window.devicePixelRatio || 1;
    const width = container.clientWidth;
    const height = container.clientHeight;
    // Размер буфера меняем только при изменении: присваивание сбрасывает контекст
    const targetW = Math.max(1, Math.round(width * dpr));
    const targetH = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const now = performance.now();
    const dtSec = Math.min(0.1, (now - lastFrameTimeRef.current) / 1000);
    lastFrameTimeRef.current = now;
    const dashOffset = -(now / 26) % 20;

    const panOffset = panRef.current;
    const zs = zoomRef.current;
    // На настоящем аэродроме объекты мелкие: линии маршрутов и подписи держат экранный размер, а не растут с картой
    const ks = (base: number, screen: number) => (scene.marked ? Math.min(base, screen / zs) : base);
    // Густая карта (сотни стоянок): значки сотрудников, баз и подписей мельче, в пропорции со стоянками
    const md = markerDensity(scene.k);
    const mk = markerScale(zs) * md;

    // Слой шире экрана на STATIC_PAD с каждой стороны. При перетаскивании он только сдвигается;
    // пока карту крутят колесом, готовая картинка растягивается, а начисто слой перерисовывается
    // один раз, когда вид успокоился (растеризация фона — самая дорогая часть кадра)
    const uImg = underlayImgRef.current;
    const u = underlay?.visible && uImg?.ready && uImg.src === underlay.src ? underlay : null;
    const underlayKey = u ? `${underlayEpoch}|${u.opacity}|${u.fit.dx}|${u.fit.dy}|${u.fit.scale}|${u.fit.rotation}|${u.src.length}` : '-';
    const layerKey = `${targetW}x${targetH}|${dpr}|${theme}|${fontEpochRef.current}|${closedRoadKey}|${underlayKey}`;
    const view0 = viewRef.current;
    if (view0.zs !== zs || view0.x !== panOffset.x || view0.y !== panOffset.y) viewRef.current = { zs, x: panOffset.x, y: panOffset.y, at: now };
    const settled = now - viewRef.current.at > 140;
    let layer = staticLayerRef.current;
    const shiftOf = (l: NonNullable<typeof layer>) => ({ x: panOffset.x - l.pan.x, y: panOffset.y - l.pan.y });
    const stale = !!layer && (layer.zs !== zs || Math.abs(shiftOf(layer).x) > STATIC_PAD || Math.abs(shiftOf(layer).y) > STATIC_PAD);
    if (!layer || layer.key !== layerKey || layer.scene !== scene || (stale && (settled || layer.zs === zs))) {
      const off = layer?.canvas ?? document.createElement('canvas');
      off.width = targetW + Math.round(2 * STATIC_PAD * dpr);
      off.height = targetH + Math.round(2 * STATIC_PAD * dpr);
      const pan = { x: panOffset.x, y: panOffset.y };
      const underlayDraw = u && uImg ? { img: uImg.img, opacity: u.opacity, ...underlayPlacement(u, scene.bounds) } : null;
      const rects = drawStaticLayer(off.getContext('2d')!, pan, { dpr, width, height, T, scene, zs, ks, paths: { roads: roadPaths, ground: groundPaths }, isCustomMode, underlay: underlayDraw });
      layer = staticLayerRef.current = { canvas: off, key: layerKey, scene, rects, pan, zs };
    }
    if (layer.zs === zs) {
      const sh = shiftOf(layer);
      ctx.drawImage(layer.canvas, Math.round((sh.x - STATIC_PAD) * dpr), Math.round((sh.y - STATIC_PAD) * dpr));
    } else {
      // временно: прежний слой в новом масштабе (экранная точка = pan + логическая × zs)
      const r = zs / layer.zs;
      ctx.save();
      ctx.fillStyle = T.bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(dpr, dpr);
      ctx.translate(panOffset.x - (layer.pan.x + STATIC_PAD) * r, panOffset.y - (layer.pan.y + STATIC_PAD) * r);
      ctx.scale(r, r);
      ctx.drawImage(layer.canvas, 0, 0, layer.canvas.width / dpr, layer.canvas.height / dpr);
      ctx.restore();
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.save();
    ctx.translate(panOffset.x, panOffset.y);
    ctx.scale(zs, zs);

    // Видимая часть карты в логических координатах: что за краем экрана, не рисуем
    const view = { x0: -panOffset.x / zs, y0: -panOffset.y / zs, x1: (width - panOffset.x) / zs, y1: (height - panOffset.y) / zs };
    const inView = (x: number, y: number, m: number) => x > view.x0 - m && x < view.x1 + m && y > view.y0 - m && y < view.y1 + m;
    const f: Frame = { ctx, T, C, theme, scene, zs, md, mk, ks, now, dashOffset, pctToLogical, inView };

    drawCrewRoutes(f, tasks, selectedStandId);
    // Маршруты всех, кто едет на вызов: под стоянками, чтобы плашки не прятались под линиями
    drawTransitRoutes(f, workers);

    const clusterIdx = buildClusterIndexes(workers, standPts, baseCenters, md);
    const drag = workerDragRef.current?.moved ? workerDragRef.current : null;
    const smooth = workerSmoothRef.current;
    const drawn = placeWorkers({ workers, clusterIdx, smooth, drag, trackedWorkerId, baseCenters, dtSec, pctToLogical });

    // Подписи баз вне значков раскладываются позже, вместе со счётчиками свободных
    const annotations = drawFacilities(f, hoveredNodeId);

    const realNow = Date.now();
    const coverages = showCoverageLayer ? standCoverages : null;
    if (showHeatLayer && scene.stands.length > 0) drawHeat(f, tasks, heatImageRef);

    const traffic = trafficRef.current?.sim;
    if (scene.marked) {
      const standState = standStates(tasks, C, coverages, realNow);
      const marking = { standState, selectedStandId, hoveredNodeId, hasAircraft: (id: string) => aircraftRef.current.has(id) || !!traffic?.occupies(id) };
      drawMarkedStands(f, 'ground', marking);
      // Самолёты на земле: на своих местах, поверх разметки
      drawAircraftLayer(f, 'ground', aircraftRef.current, standById);
      drawTrafficLayer(f, 'ground', traffic);
      drawMarkedStands(f, 'labels', marking);
    } else {
      // Самолёты на земле: под плашками стоянок
      drawAircraftLayer(f, 'ground', aircraftRef.current, standById);
      drawTrafficLayer(f, 'ground', traffic);
      drawSchematicStands(f, { tasks, selectedStandId, hoveredNodeId, coverages, realNow });
    }
    drawClosedStands(f, closedStandIds);
    if (closurePreview) drawClosurePreview(f, closurePreview);
    if (emergencyZone) drawEmergencyZone(f, emergencyZone, SVO_RUNWAY_MID_Y, emergencyPreview);
    if (emergencyShelters?.length) drawShelters(f, emergencyShelters);
    // Борты вне стоянки: пустые мигающие места поверх разметки
    const phantomsToDraw = phantoms.length === 0 ? EMPTY_PHANTOMS : phantoms.map(p => phantomScene(p, pctToLogical));
    drawPhantoms(f, phantomsToDraw, { tasks, selectedStandId, impact: traffic?.obstacleImpact() ?? null, rubPerMin: getRegulation().downtimeRubPerMin });

    // Самолёты в воздухе: поверх плашек
    drawTrafficLayer(f, 'air', traffic);
    drawAircraftLayer(f, 'air', aircraftRef.current, standById);

    drawVehicles(f, workers, hoveredNodeId, couriersRef?.current ?? [], airfieldMode);
    drawPartsStores(f, couriersRef?.current ?? []);
    drawCouriers(f, smoothCouriers(predictCouriers(couriersRef?.current ?? [], aheadSim), courierSmoothRef.current, dtSec));
    drawBaseLabels(f, { workers, annotations, terminalLabelRects: layer.rects, trackedWorkerId, dragWorkerId: drag?.workerId, baseCenters });
    if (drag && !isCustomMode) drawDragHint(f, drag, isCustomMode);

    // Сотрудники — поверх всего: сначала свободные на обходе, над ними занятые
    for (const d of drawn) if (d.worker.status === 'FREE_PATROLLING') drawWorker(f, d.worker, d.pos, tasks, workers);
    for (const d of drawn) if (d.worker.status !== 'FREE_PATROLLING') drawWorker(f, d.worker, d.pos, tasks, workers);

    // --- Слежение камеры за выбранным сотрудником ---
    if (trackedWorkerId && !isDragging) {
      const tw = workers.find(w => w.id === trackedWorkerId);
      if (tw) {
        const sp = smooth.get(tw.id) || workerClusterPos(tw, clusterIdx);
        const pos = pctToLogical(sp.x, sp.y);
        const targetZoom = 1.8;
        const nextPan = { x: width / 2 - pos.x * targetZoom, y: height / 2 - pos.y * targetZoom };
        const curPan = panRef.current;
        if (Math.abs(curPan.x - nextPan.x) > 0.01 || Math.abs(curPan.y - nextPan.y) > 0.01) {
          panRef.current = nextPan;
          dirtyRef.current = true;
        }
        if (zoomRef.current !== targetZoom) {
          zoomRef.current = targetZoom;
          dirtyRef.current = true;
        }
      }
    }

    ctx.restore(); // сдвиг и масштаб
    ctx.restore(); // dpr

    drawWeather(ctx, weatherMode, dayPart, now);
  }, [closedStandIds, closurePreview, emergencyZone, emergencyPreview, emergencyShelters, workersRef, tasksRef, couriersRef, selectedStandId, hoveredNodeId, isDragging, pctToLogical, theme, weatherMode, dayPart, trackedWorkerId, scene, standById, roadPaths, standPts, baseCenters, isCustomMode, showCoverageLayer, standCoverages, showAircraft, showHeatLayer, underlay, underlayEpoch]);

  // Колесо: обработчик не пассивный, иначе нельзя отменить прокрутку страницы
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      setHoverTooltip(null);
      setHoveredNodeId(null);
      const prevScale = zoomRef.current;
      const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;
      const newScale = Math.max(0.3, Math.min(6.0, prevScale * zoomFactor));
      userMovedViewRef.current = true;
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const prevPan = panRef.current;
        panRef.current = {
          x: mouseX - (mouseX - prevPan.x) * (newScale / prevScale),
          y: mouseY - (mouseY - prevPan.y) * (newScale / prevScale)
        };
      }
      zoomRef.current = newScale;
      dirtyRef.current = true;
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, []);

  const renderCanvasRef = useRef(renderCanvas);
  renderCanvasRef.current = renderCanvas;

  // Смена перерисовывает карту только когда есть что показать:
  //  - взаимодействие (перетаскивание, слежение, зум) — каждый кадр;
  //  - обычная смена — ~30 к/с;
  //  - пауза — только по dirty-флагу или новому снимку данных;
  //  - скрытая вкладка — кадры не рисуются.
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const draggingMapRef = useRef(isDragging);
  draggingMapRef.current = isDragging;
  const trackedWorkerRef = useRef(trackedWorkerId);
  trackedWorkerRef.current = trackedWorkerId;
  useEffect(() => {
    let animFrameId = 0;
    let lastDraw = 0;
    let lastRev = visualRevRef?.current ?? 0;
    let lastWorkers = workersRef.current;
    let lastTasks = tasksRef.current;
    let lastCouriers = couriersRef?.current;
    let lastSim = simClockRef?.current?.sim;
    const loop = () => {
      animFrameId = requestAnimationFrame(loop);
      if (typeof document !== 'undefined' && document.hidden) return;
      const rev = visualRevRef?.current ?? 0;
      if (rev !== lastRev) { lastRev = rev; dirtyRef.current = true; }
      // Страховка для источников без visualRevRef: подмена массивов или сдвиг часов смены
      if (workersRef.current !== lastWorkers || tasksRef.current !== lastTasks || couriersRef?.current !== lastCouriers) {
        lastWorkers = workersRef.current; lastTasks = tasksRef.current; lastCouriers = couriersRef?.current;
        dirtyRef.current = true;
      }
      const simNow = simClockRef?.current?.sim;
      if (simNow !== lastSim) { lastSim = simNow; dirtyRef.current = true; }
      const now = performance.now();
      const interactive = draggingMapRef.current || draggingWorkerRef.current || !!trackedWorkerRef.current;
      const viewHot = now - viewRef.current.at < VIEW_SETTLE_MS;
      let due = dirtyRef.current || viewHot;
      if (!due && !pausedRef.current) due = interactive || now - lastDraw >= SIM_FRAME_MS;
      else if (due && !pausedRef.current && !viewHot && !interactive && now - lastDraw < SIM_FRAME_MS) due = false;
      if (!due) return;
      dirtyRef.current = false;
      lastDraw = now;
      renderCanvasRef.current();
    };
    animFrameId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animFrameId);
  }, [visualRevRef, workersRef, tasksRef, couriersRef, simClockRef]);

  // Любое изменение пропсов/состояния, попавшее в renderCanvas, требует нового кадра
  useEffect(() => { dirtyRef.current = true; }, [renderCanvas]);

  // ---------------------------------------------------------------------------
  // Вписывание карты в свободную область экрана
  // ---------------------------------------------------------------------------
  const insetLeft = viewInsets?.left ?? 0;
  const insetRight = viewInsets?.right ?? 0;
  const userMovedViewRef = useRef(false);

  /** Показать прямоугольник сцены целиком между плавающими панелями */
  const fitRect = useCallback((r: Rect) => {
    const el = containerRef.current;
    if (!el) return;
    const PAD = 20;
    const TOP = 52; // кнопки вида
    const BOTTOM = 56; // легенда
    const availW = Math.max(240, el.clientWidth - insetLeft - insetRight - PAD * 2);
    const availH = Math.max(200, el.clientHeight - TOP - BOTTOM);
    const scale = Math.max(0.3, Math.min(6, Math.min(availW / r.w, availH / r.h)));
    zoomRef.current = scale;
    panRef.current = {
      x: insetLeft + PAD + availW / 2 - (r.x + r.w / 2) * scale,
      y: TOP + availH / 2 - (r.y + r.h / 2) * scale
    };
    dirtyRef.current = true;
  }, [insetLeft, insetRight]);

  const fitView = useCallback(() => fitRect(scene.bounds), [fitRect, scene]);

  // Автоподгонка при первом показе, смене схемы, размера окна и панелей —
  // пока пользователь сам не сдвинул или не приблизил карту
  useEffect(() => {
    userMovedViewRef.current = false;
    fitView();
  }, [airfieldMode, fitView]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      dirtyRef.current = true;
      if (!userMovedViewRef.current) fitView();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitView]);

  useEffect(() => {
    const onWindowResize = () => { dirtyRef.current = true; };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, []);

  /** Север / юг Шереметьево: вписать объекты своей половины */
  const handlePresetFocus = (preset: 'ALL' | 'NORTH' | 'SOUTH' | 'RESET') => {
    if (preset === 'ALL' || preset === 'RESET') {
      userMovedViewRef.current = false;
      fitView();
      return;
    }
    userMovedViewRef.current = true;
    const half = (y: number) => (preset === 'NORTH' ? y < FIELD_H * 0.45 : y >= FIELD_H * 0.45);
    const items = [...scene.stands, ...scene.facilities].filter(o => half(o.y)).map(rectOf);
    if (items.length === 0) return;
    const x1 = Math.min(...items.map(r => r.x)) - 40;
    const y1 = Math.min(...items.map(r => r.y)) - 40;
    const x2 = Math.max(...items.map(r => r.x + r.w)) + 40;
    const y2 = Math.max(...items.map(r => r.y + r.h)) + 40;
    fitRect({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
  };

  // ---------------------------------------------------------------------------
  // Мышь
  // ---------------------------------------------------------------------------

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    setHoverTooltip(null);
    downAtRef.current = { x: e.clientX, y: e.clientY };
    if (trackedWorkerId && onStopTracking) onStopTracking();
    // Свободный сотрудник под курсором или на базе под курсором — тащим его, а не карту
    if (onMoveWorker && !onPickPoint && containerRef.current) {
      const { lx, ly } = toLogical(e);
      let w = workerAt(lx, ly, 13);
      if (!w) {
        const fac = facilityAt(lx, ly);
        if (fac && fac.kind !== 'PARKING') {
          w = workersRef.current.find(x => x.baseId === fac.id && x.status === 'FREE_STATIONARY' && !isParkedAway(x, baseCenters)) ?? null;
        }
      }
      if (w && canMoveWorker(w)) {
        workerDragRef.current = { workerId: w.id, lx, ly, startX: e.clientX, startY: e.clientY, moved: false };
        return;
      }
    }
    setIsDragging(true);
    setDragStart({ x: e.clientX - panRef.current.x, y: e.clientY - panRef.current.y });
  };

  const toLogical = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = containerRef.current!.getBoundingClientRect();
    const pan = panRef.current;
    const zs = zoomRef.current;
    return { lx: (e.clientX - rect.left - pan.x) / zs, ly: (e.clientY - rect.top - pan.y) / zs };
  };

  /** Сотрудник под курсором — по тем же позициям, что на экране */
  const workerAt = (lx: number, ly: number, radius: number): Worker | null => {
    const clusterIdx = buildClusterIndexes(workersRef.current, standPts, baseCenters, markerDensity(scene.k));
    const r = radius * markerScale(zoomRef.current) * markerDensity(scene.k);
    for (const worker of workersRef.current) {
      const sp = workerSmoothRef.current.get(worker.id) || workerClusterPos(worker, clusterIdx);
      const pos = pctToLogical(sp.x, sp.y);
      if (Math.hypot(lx - pos.x, ly - pos.y) <= r) return worker;
    }
    return null;
  };

  const standAt = (lx: number, ly: number): SceneStand | null => {
    if (scene.marked) {
      // ближайшая стоянка в радиусе (учитывает габариты ВС и разметку)
      const reach = Math.max(14, 18 / zoomRef.current);
      let best: SceneStand | null = null, bd = reach;
      for (const s of scene.stands) { const d = Math.hypot(lx - s.x, ly - s.y); if (d <= bd) { bd = d; best = s; } }
      return best;
    }
    return scene.stands.find(s => Math.abs(lx - s.x) <= s.w / 2 + 2 && Math.abs(ly - s.y) <= s.h / 2 + 2) ?? null;
  };

  const facilityAt = (lx: number, ly: number) =>
    scene.facilities.find(f => Math.abs(lx - f.x) <= (f.w / 2) * facilityScale(scene) + 2 && Math.abs(ly - f.y) <= (f.h / 2) * facilityScale(scene) + 2) ?? null;

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const wd = workerDragRef.current;
    if (wd) {
      if (!wd.moved && Math.hypot(e.clientX - wd.startX, e.clientY - wd.startY) < 4) return;
      const { lx, ly } = toLogical(e);
      wd.lx = Math.max(0, Math.min(FIELD_W, lx));
      wd.ly = Math.max(0, Math.min(FIELD_H, ly));
      if (!wd.moved) { wd.moved = true; setIsDraggingWorker(true); }
      setHoverTooltip(null);
      dirtyRef.current = true;
      return;
    }
    if (isDragging) {
      userMovedViewRef.current = true;
      panRef.current = { x: e.clientX - dragStart.x, y: e.clientY - dragStart.y };
      dirtyRef.current = true;
      return;
    }
    if (!containerRef.current) return;
    const { lx, ly } = toLogical(e);

    let foundNodeId: string | null = null;
    let foundHit: HoverTooltipData | null = null;

    const worker = workerAt(lx, ly, 12);
    if (worker) {
      const base = scene.facilities.find(f => f.id === worker.baseId);
      let taskLabel = 'Нет активных задач';
      if (worker.currentTaskId) {
        const task = tasksRef.current.find(t => t.id === worker.currentTaskId);
        if (task) taskLabel = `${task.standLabel.replace(/^Стоянка\s*/i, '')} (${task.defectLabel || task.categoryLabel})`;
      }
      foundHit = {
        type: 'WORKER',
        title: worker.name,
        subtitle: CATEGORY_RU[worker.categoryCode] ?? worker.categoryCode,
        details: [
          { label: 'Статус:', value: worker.emergencyShelter ? workerStatusOf(worker).label : STATUS_RU[worker.status] ?? worker.status },
          { label: 'База приписки:', value: base ? base.name : worker.baseId },
          { label: 'Транспорт:', value: worker.vehicle === 'APRON_VEHICLE' ? 'Спецавтомобиль (20 км/ч)' : 'Пешком (4.5 км/ч)' },
          { label: 'Текущий вызов:', value: taskLabel },
          ...(onMoveWorker ? [{ label: 'Переместить:', value: canMoveWorker(worker) ? 'перетащите мышью' : 'нельзя — на вызове' }] : [])
        ],
        x: e.clientX,
        y: e.clientY
      };
    }

    if (!foundHit) {
      const stand = standAt(lx, ly);
      if (stand) {
        foundNodeId = stand.id;
        const yPct = (stand.y / FIELD_H) * 100;
        const nearestBase = scene.facilities
          .filter(f => f.kind !== 'PARKING')
          .sort((a, b) => Math.hypot(a.x - stand.x, a.y - stand.y) - Math.hypot(b.x - stand.x, b.y - stand.y))[0];
        foundHit = {
          type: 'STAND',
          title: `Стоянка ${stand.label}`,
          subtitle: stand.aircraftType,
          details: isCustomMode
            ? [{ label: 'Ближайшая база:', value: nearestBase ? nearestBase.name : '—' }]
            : [{ label: 'Зона:', value: yPct < 45 ? 'Северный комплекс (B/C)' : 'Южный комплекс (D/E/F)' }, { label: 'Ближайшая база:', value: nearestBase ? nearestBase.code : '—' }],
          x: e.clientX,
          y: e.clientY
        };
      }
    }

    if (!foundHit) {
      const fac = facilityAt(lx, ly);
      if (fac && fac.id !== 'PARK_APRON') {
        foundNodeId = fac.id;
        const here = workersAtBase(workersRef.current, fac.id, baseCenters);
        const pool = fac.kind === 'PARKING' ? parkingPool(fac.id) : null;
        foundHit = {
          type: 'FACILITY',
          title: fac.name,
          subtitle: FACILITY_SUBTITLE[fac.kind],
          details: pool ? [{ label: 'Свободно машин:', value: pool }] : [],
          ...(fac.kind === 'PARKING' ? {} : { people: here.map(w => ({ name: w.name, code: w.categoryCode })) }),
          x: e.clientX,
          y: e.clientY
        };
      }
    }

    setHoveredNodeId(foundNodeId);
    setHoverTooltip(foundHit);
  };

  const handleMouseUp = () => {
    const wd = workerDragRef.current;
    workerDragRef.current = null;
    if (wd?.moved) {
      setIsDraggingWorker(false);
      suppressClickRef.current = true;
      const w = workersRef.current.find(x => x.id === wd.workerId);
      // Пока тащили, его могли назначить на вызов — тогда остаётся на маршруте
      if (w && canMoveWorker(w)) onMoveWorker?.(w, (wd.lx / FIELD_W) * 100, (wd.ly / FIELD_H) * 100);
    }
    setIsDragging(false);
  };

  const handleMouseLeave = () => {
    handleMouseUp();
    setHoverTooltip(null);
    setHoveredNodeId(null);
  };

  useEffect(() => {
    const handleBlur = () => {
      setHoverTooltip(null);
      setHoveredNodeId(null);
    };
    window.addEventListener('blur', handleBlur);
    return () => window.removeEventListener('blur', handleBlur);
  }, []);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    setHoverTooltip(null);
    if (suppressClickRef.current) { suppressClickRef.current = false; return; }
    if (!containerRef.current) return;
    const { lx, ly } = toLogical(e);

    if (isDevMode && onDevPointClick) {
      onDevPointClick(Math.round((lx / FIELD_W) * 1000) / 10, Math.round((ly / FIELD_H) * 1000) / 10);
      return;
    }

    // Режим указания точки (перемещение сотрудника кликом по карте)
    if (onPickPoint) {
      onPickPoint(Math.max(0, Math.min(100, (lx / FIELD_W) * 100)), Math.max(0, Math.min(100, (ly / FIELD_H) * 100)));
      return;
    }

    const worker = workerAt(lx, ly, 15);
    if (worker) {
      onSelectWorker?.(worker);
      return;
    }
    // Фантом (борт вне стоянки) — раньше стоянок: он поверх разметки
    const reach = Math.max(10, 16 / zoomRef.current);
    const phantom = phantomsRef.current
      .map(p => ({ p, at: pctToLogical(p.x, p.y) }))
      .find(({ at }) => Math.hypot(lx - at.x, ly - at.y) <= reach);
    if (phantom) {
      onSelectStand(phantom.p.id);
      return;
    }
    const stand = standAt(lx, ly);
    if (stand) {
      onSelectStand(stand.id);
      onOpenStandContext?.(stand.id);
      return;
    }
    // Пустое место поля, и карту не тянули: предложить «борт вне стоянки»
    const down = downAtRef.current;
    const panned = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
    if (onFieldClick && !panned && !facilityAt(lx, ly)) {
      onFieldClick(Math.max(0, Math.min(100, (lx / FIELD_W) * 100)), Math.max(0, Math.min(100, (ly / FIELD_H) * 100)), { x: e.clientX, y: e.clientY });
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onMapContextMenu || !containerRef.current) return;
    e.preventDefault();
    setHoverTooltip(null);
    const { lx, ly } = toLogical(e);
    const reach = Math.max(10, 16 / zoomRef.current);
    const phantom = phantomsRef.current
      .map(p => ({ p, at: pctToLogical(p.x, p.y) }))
      .find(({ at }) => Math.hypot(lx - at.x, ly - at.y) <= reach);
    const stand = phantom ? null : standAt(lx, ly);
    onMapContextMenu(
      Math.max(0, Math.min(100, (lx / FIELD_W) * 100)),
      Math.max(0, Math.min(100, (ly / FIELD_H) * 100)),
      { x: e.clientX, y: e.clientY },
      { standId: phantom?.p.id ?? stand?.id, onFacility: !!facilityAt(lx, ly) }
    );
  };

  return {
    containerRef,
    canvasRef,
    hoverTooltip,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleMouseLeave,
    handleClick,
    handleContextMenu,
    handlePresetFocus,
    isDraggingWorker
  };
}
