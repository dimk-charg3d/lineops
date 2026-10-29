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
import { Worker, OtoTask, HoverTooltipData, ThemeMode, WeatherMode, DayPart, AirportElement, AirportConnection, AirfieldMode } from '../types/index';
import { STATUS_COLORS } from '../constants/mapPalette';
import { getVehiclePool } from '../services/vehiclePool';
import { nearestRoadPoint } from '../services/dijkstra';
import { canMoveWorker } from '../utils/workerStatus';
import type { StandCoverageResult } from '../services/coverage';
import type { AirfieldDecor } from '../services/airportBuilder';
import { aircraftSpec, choosePark, drawAircraft, runwayHint } from '../services/aircraftSprite';
import { arrivalDuration, arrivalFrame, buildFlightPlan, departureDuration, departureFrame, FlightFrame, FlightPlan } from '../services/aircraftFlight';
import { AirTraffic, StandSlot, TRAFFIC_TIME_SCALE } from '../services/airTraffic';
import { callCounts, computeStandHeat, heatRgba } from '../services/standHeat';
import {
  buildCustomScene, buildSvoScene, FIELD_H, FIELD_W, labelCandidates, MapScene, markerDensity, placeLabel, Rect, rectOf, rectsOverlap, SceneStand, shortAircraft,
  SVO_UNITS_PER_M
} from '../services/mapScene';

// Полифилл для CanvasRenderingContext2D.roundRect (старые браузеры)
if (typeof CanvasRenderingContext2D !== 'undefined' && !CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x: number, y: number, w: number, h: number, r?: number | number[]): void {
    const rr = Math.min(Array.isArray(r) ? r[0] ?? 0 : r ?? 0, w / 2, h / 2);
    this.moveTo(x + rr, y);
    this.arcTo(x + w, y, x + w, y + h, rr);
    this.arcTo(x + w, y + h, x, y + h, rr);
    this.arcTo(x, y + h, x, y, rr);
    this.arcTo(x, y, x + w, y, rr);
    this.closePath();
  };
}

/** Нейтральная инфраструктура карты по темам */
const MAP_THEME = {
  dark: {
    bg: '#0a0e13',
    grid: 'rgba(148, 163, 184, 0.06)',
    terminalFill: '#18212d',
    terminalStroke: '#2e3b4d',
    terminalText: '#93a3b8',
    runwayFill: '#141b24',
    runwayEdge: '#2b3646',
    runwayMark: 'rgba(226, 232, 240, 0.5)',
    runwayText: '#8090a5',
    roadCasing: '#18212c',
    roadFill: '#3b4b5f',
    roadCenter: 'rgba(226, 232, 240, 0.18)',
    tunnel: '#64748b',
    closed: '#fb923c',
    standBg: '#141c27',
    standBorder: '#46566b',
    standBorderHover: '#a3b1c2',
    standText: '#f1f5f9',
    standSub: '#8796aa',
    selected: '#f8fafc',
    facilityBg: '#0f151d',
    duty: '#e2e8f0',
    hangarFill: 'rgba(129, 140, 248, 0.14)',
    hangar: '#818cf8',
    hangarText: '#c7d2fe',
    parking: '#64748b',
    parkingText: '#cbd5e1',
    car: '#334155',
    halo: '#0a0e13',
    badgeBg: 'rgba(10, 14, 19, 0.92)',
    apron: '#111821',
    taxiway: '#18212c',
    taxiwayLine: 'rgba(234, 179, 8, 0.28)',
    context: '#0f151c',
    contextStroke: '#1b2430',
    standLead: 'rgba(234, 196, 110, 0.5)',
    ghostFill: 'rgba(148, 163, 184, 0.05)',
    ghostStroke: 'rgba(148, 163, 184, 0.3)',
    standNum: '#b8c4d4',
    spur: 'rgba(148, 163, 184, 0.28)'
  },
  light: {
    bg: '#f4f6f9',
    grid: 'rgba(15, 23, 42, 0.05)',
    terminalFill: '#e3e8ef',
    terminalStroke: '#c3ccd8',
    terminalText: '#556274',
    runwayFill: '#d5dbe3',
    runwayEdge: '#b8c1cd',
    runwayMark: 'rgba(255, 255, 255, 0.95)',
    runwayText: '#6b7788',
    roadCasing: '#b7c1ce',
    roadFill: '#ffffff',
    roadCenter: 'rgba(100, 116, 139, 0.28)',
    tunnel: '#94a3b8',
    closed: '#ea580c',
    standBg: '#ffffff',
    standBorder: '#b6c0cd',
    standBorderHover: '#475569',
    standText: '#0f172a',
    standSub: '#64748b',
    selected: '#0f172a',
    facilityBg: '#ffffff',
    duty: '#1e293b',
    hangarFill: 'rgba(79, 70, 229, 0.08)',
    hangar: '#4f46e5',
    hangarText: '#3730a3',
    parking: '#94a3b8',
    parkingText: '#334155',
    car: '#cbd5e1',
    halo: '#f4f6f9',
    badgeBg: 'rgba(255, 255, 255, 0.95)',
    apron: '#e7ebf0',
    taxiway: '#d9dfe7',
    taxiwayLine: 'rgba(202, 138, 4, 0.4)',
    context: '#e9edf2',
    contextStroke: '#d4dbe4',
    standLead: 'rgba(161, 98, 7, 0.45)',
    ghostFill: 'rgba(71, 85, 105, 0.05)',
    ghostStroke: 'rgba(71, 85, 105, 0.32)',
    standNum: '#334155',
    spur: 'rgba(100, 116, 139, 0.4)'
  }
};

/** Цвета слоя «Готовность» */
const COVERAGE_COLORS = { ok: '#22c55e', warning: '#f59e0b', danger: '#ef4444' };

/** Подпись автопарка: сколько машин общего пула свободно */
const parkingPool = (parkingId: string): string | null => {
  const p = getVehiclePool().find(x => x.id === parkingId);
  return p && p.capacity > 0 ? `${p.available}/${p.capacity}` : null;
};

/** Текст с подложкой цвета фона: читается поверх дорог и зданий */
function haloText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, halo: string, width = 3) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = halo;
  ctx.lineWidth = width;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function roundedPolygonPath(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], radius: number) {
  const n = pts.length;
  if (n < 3) return;
  const prev = pts[n - 1];
  ctx.moveTo((prev.x + pts[0].x) / 2, (prev.y + pts[0].y) / 2);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const before = pts[(i + n - 1) % n];
    const next = pts[(i + 1) % n];
    // радиус не больше трети соседних рёбер: иначе на коротких рёбрах (телетрапы) дуга
    // выходит за ребро и закручивается в петлю
    const r = Math.min(radius, Math.hypot(p.x - before.x, p.y - before.y) / 3, Math.hypot(next.x - p.x, next.y - p.y) / 3);
    ctx.arcTo(p.x, p.y, next.x, next.y, r);
  }
  ctx.closePath();
}

/**
 * Разметка стоянки настоящего аэродрома: линия заруливания, стоп-линия у носа и бледный силуэт
 * своего типа борта (по нему видно, широкий борт или узкий). Толщина линий — около пикселя на экране.
 */
function drawStandMarking(
  ctx: CanvasRenderingContext2D, s: SceneStand, zs: number,
  o: { lead: string; leadWidth?: number; ghostFill: string; ghostStroke: string; ghost?: boolean }
) {
  if (s.heading === undefined) return;
  const lw = Math.min(0.9, 1 / zs) * (o.leadWidth ?? 1);
  const cos = Math.cos(s.heading), sin = Math.sin(s.heading);
  const lead = s.lead ?? [];
  ctx.save();
  if (lead.length >= 2) {
    ctx.strokeStyle = o.lead;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.beginPath();
    lead.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.stroke();
    const nose = lead[lead.length - 1];
    ctx.lineWidth = lw * 1.8;
    ctx.beginPath();
    ctx.moveTo(nose.x + sin * 2.2, nose.y - cos * 2.2);
    ctx.lineTo(nose.x - sin * 2.2, nose.y + cos * 2.2);
    ctx.stroke();
  }
  if (o.ghost !== false) {
    drawAircraft(ctx, aircraftSpec(s.aircraftType, SVO_UNITS_PER_M), s.x, s.y, s.heading, 1, {
      fill: o.ghostFill, stroke: o.ghostStroke, plain: true, lineScale: Math.min(0.7, 0.8 / zs)
    });
  }
  ctx.restore();
}

// ============================================================================
// РАСКЛАДКА МАРКЕРОВ СОТРУДНИКОВ
// ----------------------------------------------------------------------------
// Работающие у борта собираются плотным шестиугольным кольцом под плашкой
// стоянки. Места раздаются по категории и ID — группа не «прыгает».
// ============================================================================

const ringSlot = (idx: number, spacing: number) => {
  if (idx <= 0) return { x: 0, y: 0 };
  let ring = 1;
  let base = 1;
  while (idx >= base + ring * 6) {
    base += ring * 6;
    ring++;
  }
  const inRing = idx - base;
  const seg = Math.floor(inRing / ring);
  const along = inRing % ring;
  const angle = (seg / 6) * Math.PI * 2 + (along / ring) * (Math.PI / 3) - Math.PI / 2;
  const radius = ring * spacing;
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
};

interface ClusterIndexes {
  baseSlotIndex: Map<string, number>;
  siteSlotIndex: Map<string, number>;
  /** Плашки с подписями (стоянки, базы), координаты 0..100: маркеры сотрудников не должны их закрывать */
  standPts: LabelBox[];
  /** Размер значков на густой карте (1 — обычная): зазоры и кольца вокруг плашек уменьшаются вместе с ними */
  md: number;
}

/** Плашка объекта на карте: центр и полуразмеры в процентах карты */
interface LabelBox { x: number; y: number; hw: number; hh: number }

// Боковой сдвиг идущего по обходу от оси дороги, в метрах: правая полоса по ходу движения.
// Встречные расходятся по разным сторонам, а маркер остаётся «на линии», а не в стороне от неё.
const LANE_OFFSET_M = 26;
/** Карта 100 × 100 единиц = 4000 × 2800 м */
const M_PER_PCT_X = 40;
const M_PER_PCT_Y = 28;

/** Смещение маркера вправо от направления движения по текущему сегменту маршрута (в процентах карты) */
export function laneOffsetPct(worker: Pick<Worker, 'pathWaypoints' | 'currentSegmentIndex'>, scale = 1): { x: number; y: number } {
  const wp = worker.pathWaypoints;
  const i = worker.currentSegmentIndex ?? 0;
  const a = wp?.[i];
  const b = wp?.[i + 1];
  if (!a || !b) return { x: 0, y: 0 };
  const dxM = (b.x - a.x) * M_PER_PCT_X;
  const dyM = (b.y - a.y) * M_PER_PCT_Y;
  const len = Math.hypot(dxM, dyM);
  if (len < 1e-6) return { x: 0, y: 0 };
  // Правая сторона по ходу на экране (ось Y вниз): поворот вектора на +90°
  const lane = LANE_OFFSET_M * scale;
  return { x: (-dyM / len) * lane / M_PER_PCT_X, y: (dxM / len) * lane / M_PER_PCT_Y };
}

/** Насколько опустить группу маркеров, чтобы она встала под плашкой объекта (0 — объект не задет) */
const dropBelowLabel = (x: number, y: number, boxes: LabelBox[], scale = 1) => {
  const box = boxes.find(b => Math.abs(b.x - x) < b.hw && Math.abs(b.y - y) < b.hh);
  return box ? box.y + box.hh + 2.6 * scale - y : 0;
};

/** Центры баз в процентах карты: по ним видно, что сотрудник стоит не на своей базе */
type BaseCenters = Map<string, { x: number; y: number }>;

/** Свободный стоит не на базе (его перетащили): рисуется отдельно, а не в счётчике базы */
function isParkedAway(w: Worker, bases?: BaseCenters): boolean {
  if (w.status !== 'FREE_STATIONARY' || !bases) return false;
  const b = bases.get(w.baseId);
  return !!b && Math.hypot(w.x - b.x, w.y - b.y) > 2;
}

function buildClusterIndexes(workers: Worker[], standPts: LabelBox[] = [], bases?: BaseCenters, md = 1): ClusterIndexes {
  const baseGroups = new Map<string, Worker[]>();
  const siteGroups = new Map<string, Worker[]>();

  for (const w of workers) {
    if (w.status === 'FREE_STATIONARY') {
      const key = isParkedAway(w, bases) ? `@${w.id}` : w.baseId;
      let g = baseGroups.get(key);
      if (!g) { g = []; baseGroups.set(key, g); }
      g.push(w);
    } else if (w.status === 'WORKING_ON_SITE') {
      const key = w.currentTaskId || w.baseId;
      let g = siteGroups.get(key);
      if (!g) { g = []; siteGroups.set(key, g); }
      g.push(w);
    }
  }

  const baseSlotIndex = new Map<string, number>();
  const siteSlotIndex = new Map<string, number>();
  for (const g of baseGroups.values()) {
    g.sort((a, b) => a.categoryCode.localeCompare(b.categoryCode) || a.id.localeCompare(b.id));
    g.forEach((w, i) => baseSlotIndex.set(w.id, i));
  }
  for (const g of siteGroups.values()) {
    g.sort((a, b) => a.categoryCode.localeCompare(b.categoryCode) || a.id.localeCompare(b.id));
    g.forEach((w, i) => siteSlotIndex.set(w.id, i));
  }
  return { baseSlotIndex, siteSlotIndex, standPts, md };
}

// Положение маркера на карте (проценты): строго по физической позиции, со смещениями раскладки
function workerClusterPos(worker: Worker, idx: ClusterIndexes) {
  const anchorX = worker.x;
  const anchorY = worker.y;

  // Стоящие на стоянке (дежурство, работы на борту) рисуются под её плашкой
  const below = dropBelowLabel(anchorX, anchorY, idx.standPts, idx.md);

  if (worker.status === 'FREE_STATIONARY') {
    const s = ringSlot(idx.baseSlotIndex.get(worker.id) ?? 0, 0.95 * idx.md);
    return { x: anchorX + s.x, y: anchorY + s.y + below };
  }
  if (worker.status === 'WORKING_ON_SITE') {
    const s = ringSlot(idx.siteSlotIndex.get(worker.id) ?? 0, 0.95 * idx.md);
    return { x: anchorX + s.x, y: anchorY + s.y + below };
  }
  // Свободные на обходе идут вдоль дороги, чуть правее её оси
  if (worker.status === 'FREE_PATROLLING') {
    const lane = laneOffsetPct(worker, idx.md);
    return { x: anchorX + lane.x, y: anchorY + lane.y };
  }
  return { x: anchorX, y: anchorY };
}

interface UseCanvasEngineProps {
  workersRef: React.MutableRefObject<Worker[]>;
  /** Шаттлы ЗИП: рисуются поверх дорог, у везущего деталь — остаток пути */
  couriersRef?: React.MutableRefObject<Courier[]>;
  tasksRef: React.MutableRefObject<OtoTask[]>;
  selectedStandId: string | null;
  onSelectStand: (standId: string) => void;
  onOpenStandContext?: (standId: string) => void;
  customElements?: AirportElement[];
  customConnections?: AirportConnection[];
  customDecor?: AirfieldDecor;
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
}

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

/** Масштаб значков баз: сжимаются вместе с плотностью стоянок; на настоящем аэродроме — вдвое меньше обычного */
const facilityScale = (scene: MapScene) => (scene.marked ? 0.5 : Math.max(0.45, markerDensity(scene.k)));

/** Запас неподвижного слоя за краем экрана, CSS px: на столько карту можно сдвинуть без перерисовки */
const STATIC_PAD = 320;

/** Масштаб маркеров и плашек: на экране остаются читаемыми при любом приближении */
const markerScale = (zoom: number) => Math.max(0.75, Math.min(1.8, 1.1 / zoom));

export function useCanvasEngine({
  workersRef,
  couriersRef,
  tasksRef,
  selectedStandId,
  onSelectStand,
  onOpenStandContext,
  customElements = [],
  customConnections = [],
  customDecor,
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
  viewInsets
}: UseCanvasEngineProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [zoomScale, setZoomScale] = useState<number>(1.0);
  const [panOffset, setPanOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoverTooltip, setHoverTooltip] = useState<HoverTooltipData | null>(null);

  // Сглаживание: маркеры плывут, а не прыгают между обновлениями
  const workerSmoothRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const lastFrameTimeRef = useRef<number>(performance.now());
  // Самолёт у стоянки: прилетает на вызов, стоит рядом, пока идёт обслуживание, и улетает, когда вызовов не осталось
  type Aircraft = {
    phase: 'ARRIVING' | 'PARKED' | 'DEPARTING';
    start: number;
    plan: FlightPlan;
    park: { x: number; y: number };
    heading: number;
    radius: number;
    aog: boolean;
    /** Прилетел с анимацией: после остановки на стоянке мигнёт кольцо */
    arrived: boolean;
  };
  const aircraftRef = useRef(new Map<string, Aircraft>());
  /** Поле жара сцены, нарисованное в маленький холст: на карту растягивается со сглаживанием */
  const heatImageRef = useRef<{ scene: MapScene; key: string; canvas: HTMLCanvasElement | null; heat: Record<string, number>; calls: number } | null>(null);
  /** Поток рейсов: самолёты заходят на посадку, рулят, стоят, выстраиваются на взлёт независимо от вызовов */
  const trafficRef = useRef<{ scene: MapScene; sim: AirTraffic; lastMs: number } | null>(null);
  /** Готовый неподвижный фон карты и для какого вида он нарисован (см. drawStaticLayer) */
  const staticLayerRef = useRef<{ canvas: HTMLCanvasElement; key: string; scene: MapScene; rects: Rect[]; pan: { x: number; y: number }; zs: number } | null>(null);
  /** Последний вид карты и когда он менялся: слой перерисовывается, когда вид успокоился */
  const viewRef = useRef({ zs: 0, x: 0, y: 0, at: 0 });
  const seenTaskIdsRef = useRef<Set<string> | null>(null);

  const isCustomMode = airfieldMode === 'CUSTOM';

  // Сцена меняется только со схемой аэродрома — не на каждом кадре
  const scene = useMemo<MapScene>(
    () => (isCustomMode ? buildCustomScene(customElements, customConnections, customDecor) : buildSvoScene()),
    [isCustomMode, customElements, customConnections, customDecor]
  );

  // Дороги одним контуром на каждый стиль: обводка и полотно рисуются раздельно,
  // поэтому перекрёстки получаются чистыми без отдельных скруглений
  const roadPaths = useMemo(() => {
    const open = new Path2D();
    const tunnel = new Path2D();
    const closed = new Path2D();
    for (const r of scene.roads) {
      if (r.spur) continue;
      const p = r.closed ? closed : r.tunnel ? tunnel : open;
      p.moveTo(r.a.x, r.a.y);
      p.lineTo(r.b.x, r.b.y);
    }
    return { open, tunnel, closed };
  }, [scene]);

  // Фон настоящего аэродрома: перроны, оси рулёжек, здания у перрона и съезды к бортам
  const groundPaths = useMemo(() => {
    const apron = new Path2D(), taxi = new Path2D(), context = new Path2D(), spur = new Path2D();
    const ring = (path: Path2D, pts: { x: number; y: number }[], close: boolean) => {
      pts.forEach((q, i) => (i ? path.lineTo(q.x, q.y) : path.moveTo(q.x, q.y)));
      if (close) path.closePath();
    };
    scene.aprons.forEach(a => ring(apron, a, true));
    scene.taxiways.forEach(t => ring(taxi, t, false));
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

  // ---------------------------------------------------------------------------
  // Отрисовка кадра
  // ---------------------------------------------------------------------------
  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const workers = workersRef.current;
    const tasks = tasksRef.current;
    // --- жизненный цикл самолётов у стоянок ---
    {
      const nowMs = performance.now();
      const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const active = new Map<string, OtoTask>();                        // стоянка → вызов (приоритетнее AOG)
      for (const t of tasks) {
        if (t.status === 'COMPLETED') continue;
        const cur = active.get(t.standId);
        if (!cur || (t.priority === 'AOG' && cur.priority !== 'AOG')) active.set(t.standId, t);
      }
      if (!showAircraft) aircraftRef.current.clear();
      const firstFrame = seenTaskIdsRef.current === null;
      const freshIds = firstFrame ? [] : tasks.filter(t => !seenTaskIdsRef.current!.has(t.id)).map(t => t.id);
      const seen = seenTaskIdsRef.current ?? (seenTaskIdsRef.current = new Set());
      tasks.forEach(t => seen.add(t.id));
      const animate = !reduce && freshIds.length <= 6;

      /** Место борта у стоянки и план его полёта; на настоящей стоянке борт ставится носом на конец линии заруливания */
      const computePark = (st: SceneStand, occupied: Array<{ pos: { x: number; y: number }; r: number }>) => {
        const real = scene.marked && st.heading !== undefined;
        const spec = aircraftSpec(st.aircraftType, real ? SVO_UNITS_PER_M : Math.max(0.25, 0.78 * scene.k));
        if (real) {
          const tip = st.lead && st.lead.length ? st.lead[st.lead.length - 1] : { x: st.x, y: st.y };
          const pos = { x: tip.x - Math.cos(st.heading!) * spec.length * 0.5, y: tip.y - Math.sin(st.heading!) * spec.length * 0.5 };
          return { pos, heading: st.heading!, radius: spec.length * 0.5, plan: buildFlightPlan({ roads: scene.roads, runways: scene.runways }, { x: st.x, y: st.y }, pos, st.heading!) };
        }
        const toBox = (o: { x: number; y: number; w: number; h: number }) => rectOf(o);
        const rects = [
          ...scene.stands.filter(x => x.id !== st.id).map(toBox),
          ...scene.facilities.map(toBox),
          ...scene.terminals.filter(t => t.points && t.points.length > 1).map(t => {
            const xs = t.points!.map(q => q.x), ys = t.points!.map(q => q.y);
            return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
          })
        ];
        const circles = scene.terminals.filter(t => t.arc).map(t => ({ x: t.arc!.cx, y: t.arc!.cy, r: t.arc!.r * 0.9 }));
        const choice = choosePark(toBox(st), spec, {
          rects, circles, roads: scene.roads, runways: scene.runways, bounds: scene.bounds, occupied
        }, runwayHint({ x: st.x, y: st.y }, scene.runways));
        return { pos: choice.pos, heading: choice.heading, radius: choice.radius, plan: buildFlightPlan({ roads: scene.roads, runways: scene.runways }, { x: st.x, y: st.y }, choice.pos, choice.heading) };
      };

      // --- поток рейсов: живёт сам по себе, вызовы его не запускают ---
      if (showAircraft && scene.runways.length > 0) {
        let tr = trafficRef.current;
        if (!tr || tr.scene !== scene) {
          const slotFor = (standId: string): StandSlot | null => {
            const st = scene.stands.find(x => x.id === standId);
            if (!st) return null;
            const c = computePark(st, []);
            return { id: standId, type: st.aircraftType, plan: c.plan, park: c.pos, heading: c.heading };
          };
          tr = {
            scene, lastMs: nowMs,
            sim: new AirTraffic(scene.stands.map(x => x.id), slotFor, {
              upm: scene.marked ? SVO_UNITS_PER_M : Math.max(0.25, 0.78 * scene.k),
              maxFlights: scene.marked ? 16 : Math.max(4, Math.min(9, Math.round(scene.stands.length * 0.6))),
              seedParked: scene.marked ? 10 : Math.max(2, Math.round(scene.stands.length * 0.25))
            })
          };
          trafficRef.current = tr;
        }
        const dtTraffic = Math.min(0.1, Math.max(0, (nowMs - tr.lastMs) / 1000));
        tr.lastMs = nowMs;
        if (!reduce) tr.sim.step(dtTraffic * TRAFFIC_TIME_SCALE, id => active.has(id) || aircraftRef.current.has(id));
      } else trafficRef.current = null;

      const spawn = (standId: string, task: OtoTask, arriving: boolean) => {
        if (!showAircraft) return;
        const st = scene.stands.find(x => x.id === standId);
        if (!st) return;
        // Настоящий аэродром: вместо борта стоянку с вызовом отмечает яркий кружок (drawMarkedStands)
        if (scene.marked && st.heading !== undefined) return;
        const choice = computePark(st, [...aircraftRef.current.values()].map(o => ({ pos: o.park, r: o.radius })));
        const plan = choice.plan;
        aircraftRef.current.set(standId, {
          phase: arriving ? 'ARRIVING' : 'PARKED', start: nowMs, plan, park: choice.pos,
          heading: choice.heading, radius: choice.radius, aog: task.priority === 'AOG', arrived: arriving
        });
      };
      for (const [standId, task] of active) {
        const ac = aircraftRef.current.get(standId);
        // Если на стоянке уже стоит борт потока, обслуживают его: второй самолёт не рисуем
        if (!ac) {
          if (!trafficRef.current?.sim.occupies(standId)) spawn(standId, task, animate && freshIds.includes(task.id));   // уже стоящие при открытии — сразу на месте
        } else if (task.priority === 'AOG') ac.aog = true;
      }
      for (const [standId, ac] of aircraftRef.current) {
        if (ac.phase === 'ARRIVING' && nowMs - ac.start >= arrivalDuration(ac.plan)) { ac.phase = 'PARKED'; ac.start = nowMs; }
        if (ac.phase === 'PARKED' && !active.has(standId) && nowMs - ac.start > 1200) {
          if (reduce) aircraftRef.current.delete(standId);
          else { ac.phase = 'DEPARTING'; ac.start = nowMs; }
        }
        if (ac.phase === 'DEPARTING' && nowMs - ac.start >= departureDuration(ac.plan)) {
          aircraftRef.current.delete(standId);
          const again = active.get(standId);                             // пока улетал, на стоянку пришёл новый вызов
          if (again) spawn(standId, again, !reduce);
        }
      }
    }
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

    const zs = zoomScale;
    // На настоящем аэродроме объекты мелкие: линии маршрутов и подписи держат экранный размер, а не растут с картой
    const ks = (base: number, screen: number) => (scene.marked ? Math.min(base, screen / zs) : base);
    // Густая карта (сотни стоянок): значки сотрудников, баз и подписей мельче, в пропорции со стоянками
    const md = markerDensity(scene.k);
    const mk = markerScale(zs) * md;

    /**
     * Неподвижный фон: сетка, перроны, рулёжки, ВПП, здания, дороги, подписи терминалов и разметка
     * стоянок. Рисуется в отдельный холст только при сдвиге, масштабе, теме или смене схемы,
     * а каждый кадр копируется одним drawImage: на полном Шереметьево это тысячи сегментов.
     */
    const drawStaticLayer = (ctx: CanvasRenderingContext2D, pan: { x: number; y: number }): Rect[] => {
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = T.bg;
      ctx.fillRect(0, 0, width + 2 * STATIC_PAD, height + 2 * STATIC_PAD);
      ctx.translate(pan.x + STATIC_PAD, pan.y + STATIC_PAD);
      ctx.scale(zs, zs);
      // --- Сетка поля: 200 × 140 м, едва заметная ---
      ctx.save();
      ctx.strokeStyle = T.grid;
      ctx.lineWidth = 1 / zs;
      ctx.beginPath();
      for (let x = 0; x <= FIELD_W; x += 50) { ctx.moveTo(x, 0); ctx.lineTo(x, FIELD_H); }
      for (let y = 0; y <= FIELD_H; y += 50) { ctx.moveTo(0, y); ctx.lineTo(FIELD_W, y); }
      ctx.stroke();
      ctx.restore();

      // --- Перроны, рулёжки, здания у перрона (настоящий аэродром) ---
      if (scene.marked) {
        ctx.save();
        ctx.fillStyle = T.apron;
        ctx.fill(groundPaths.apron);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        // рулёжка шириной 23 м, по оси — жёлтая линия, как на аэродроме
        ctx.strokeStyle = T.taxiway;
        ctx.lineWidth = 23 * SVO_UNITS_PER_M;
        ctx.stroke(groundPaths.taxi);
        ctx.strokeStyle = T.taxiwayLine;
        ctx.lineWidth = Math.min(0.6, 0.9 / zs);
        ctx.stroke(groundPaths.taxi);
        ctx.fillStyle = T.context;
        ctx.strokeStyle = T.contextStroke;
        ctx.lineWidth = 0.5;
        ctx.fill(groundPaths.context);
        ctx.stroke(groundPaths.context);
        ctx.restore();
      }

      // --- ВПП ---
      for (const rw of scene.runways) {
        const dx = rw.b.x - rw.a.x;
        const dy = rw.b.y - rw.a.y;
        const len = Math.hypot(dx, dy);
        const ang = Math.atan2(dy, dx);
        const W = rw.width;
        ctx.save();
        ctx.translate(rw.a.x, rw.a.y);
        ctx.rotate(ang);
        ctx.fillStyle = T.runwayFill;
        ctx.strokeStyle = T.runwayEdge;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(0, -W / 2, len, W, 2);
        ctx.fill();
        ctx.stroke();
        // Осевая и «зебра» торцов
        ctx.strokeStyle = T.runwayMark;
        ctx.lineWidth = 1;
        ctx.setLineDash([12, 9]);
        ctx.beginPath();
        ctx.moveTo(34, 0);
        ctx.lineTo(len - 34, 0);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = T.runwayMark;
        const stripes = Math.max(2, Math.floor(W / 3.2));
        for (let i = 0; i < stripes; i++) {
          const sy = -W / 2 + 1.5 + i * ((W - 3) / stripes);
          ctx.fillRect(4, sy, 9, (W - 3) / stripes - 1);
          ctx.fillRect(len - 13, sy, 9, (W - 3) / stripes - 1);
        }
        // Обозначения торцов: «06L» у начала, «24R» у конца
        const ends = rw.name.match(/(\d{2}[LRC]?)\s*\/\s*(\d{2}[LRC]?)/);
        ctx.font = '700 9px "JetBrains Mono", monospace';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = T.runwayText;
        if (ends) {
          ctx.textAlign = 'left';
          ctx.fillText(ends[1], 16, 0);
          ctx.textAlign = 'right';
          ctx.fillText(ends[2], len - 16, 0);
        } else {
          ctx.textAlign = 'center';
          ctx.fillText(rw.name, len / 2, W / 2 + 9);
        }
        ctx.restore();
      }

      // --- Терминалы ---
      ctx.save();
      ctx.fillStyle = T.terminalFill;
      ctx.strokeStyle = T.terminalStroke;
      ctx.lineWidth = scene.marked ? 0.8 : 1.2;
      for (const t of scene.terminals) {
        ctx.beginPath();
        if (t.arc) {
          ctx.arc(t.arc.cx, t.arc.cy, t.arc.r, t.arc.start, t.arc.end);
          ctx.closePath();
        } else if (t.points) {
          roundedPolygonPath(ctx, t.points, 3);
        }
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();

      // --- Дороги: обводка, полотно, осевая ---
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // На настоящем аэродроме служебная дорога в масштабе: ~9 м полотна, без осевой
      ctx.strokeStyle = T.roadCasing;
      ctx.lineWidth = scene.marked ? 3.6 : 8;
      ctx.stroke(roadPaths.open);
      ctx.stroke(roadPaths.tunnel);
      ctx.strokeStyle = T.roadFill;
      ctx.lineWidth = scene.marked ? 2.2 : 4.6;
      ctx.stroke(roadPaths.open);
      if (scene.marked) {
        // съезды с дороги к борту: тонкий пунктир
        ctx.strokeStyle = T.spur;
        ctx.lineWidth = 0.7;
        ctx.setLineDash([1.6, 1.6]);
        ctx.stroke(groundPaths.spur);
        ctx.setLineDash([]);
      } else {
        ctx.strokeStyle = T.roadCenter;
        ctx.lineWidth = 0.8;
        ctx.setLineDash([5, 9]);
        ctx.stroke(roadPaths.open);
      }
      // Тоннель: подземный участок — пунктир по тёмному коридору
      ctx.strokeStyle = T.tunnel;
      ctx.lineWidth = 3;
      ctx.setLineDash([9, 7]);
      ctx.stroke(roadPaths.tunnel);
      // Перекрытые дороги — оранжевый пунктир: оранжевый на карте значит только «перекрыто»
      ctx.strokeStyle = T.closed;
      ctx.lineWidth = 3.2;
      ctx.setLineDash([4, 6]);
      ctx.stroke(roadPaths.closed);
      ctx.setLineDash([]);
      ctx.restore();

      // Подпись тоннеля вдоль оси
      for (const r of scene.roads) {
        if (!r.tunnel) continue;
        const len = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
        if (len < 60) continue;
        let ang = Math.atan2(r.b.y - r.a.y, r.b.x - r.a.x);
        if (ang > Math.PI / 2) ang -= Math.PI;
        if (ang < -Math.PI / 2) ang += Math.PI;
        ctx.save();
        ctx.translate((r.a.x + r.b.x) / 2, (r.a.y + r.b.y) / 2);
        ctx.rotate(ang);
        const tf = ks(9, 11);
        ctx.font = `600 ${tf}px "Golos Text", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        haloText(ctx, isCustomMode ? 'тоннель' : 'тоннель МТК', 0, -tf * 1.1, T.terminalText, T.halo, (3 * tf) / 9);
        ctx.restore();
      }

      // --- Подписи терминалов ---
      ctx.save();
      const tfs = ks(12, 14);
      ctx.font = `600 ${tfs}px "Golos Text", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const terminalLabelRects: Rect[] = [];
      for (const t of scene.terminals) {
        if (!t.labelAt || !t.name) continue;
        haloText(ctx, t.name, t.labelAt.x, t.labelAt.y, T.terminalText, T.halo, (3.5 * tfs) / 12);
        const tw = ctx.measureText(t.name).width;
        terminalLabelRects.push({ x: t.labelAt.x - tw / 2, y: t.labelAt.y - tfs * 0.6, w: tw, h: tfs * 1.2 });
      }
      ctx.restore();

      // разметка всех стоянок: линия заруливания, стоп-линия, бледный силуэт места
      if (scene.marked) for (const st of scene.stands) drawStandMarking(ctx, st, zs, { lead: T.standLead, ghostFill: T.ghostFill, ghostStroke: T.ghostStroke });
      ctx.restore();
      return terminalLabelRects;
    };
    // Слой шире экрана на STATIC_PAD с каждой стороны. При перетаскивании он только сдвигается;
    // пока карту крутят колесом, готовая картинка растягивается, а начисто слой перерисовывается
    // один раз, когда вид успокоился (растеризация фона — самая дорогая часть кадра)
    const layerKey = `${targetW}x${targetH}|${dpr}|${theme}`;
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
      const rects = drawStaticLayer(off.getContext('2d')!, pan);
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

    const terminalLabelRects = layer.rects;

    // --- Маршруты бригады выбранного вызова ---
    for (const selectedTask of tasks.filter(t => t.standId === selectedStandId && t.status !== 'COMPLETED')) {
      if (selectedTask.crew.length === 0) continue;
      ctx.save();
      ctx.strokeStyle = selectedTask.priority === 'AOG' ? C.aog : C.transit;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = ks(2.5, 3);
      ctx.setLineDash([ks(7, 8), ks(5, 6)]);
      for (const member of selectedTask.crew) {
        const route = member.waypoints;
        if (!route || route.length < 2) continue;
        ctx.beginPath();
        route.forEach((point, index) => {
          const pos = pctToLogical(point.x, point.y);
          if (index === 0) ctx.moveTo(pos.x, pos.y);
          else ctx.lineTo(pos.x, pos.y);
        });
        ctx.stroke();
      }
      ctx.restore();
    }

    // --- Маршруты всех, кто едет на вызов: под стоянками, чтобы плашки не прятались под линиями ---
    for (const w of workers) {
      if (w.status !== 'IN_TRANSIT' || !w.pathWaypoints || w.pathWaypoints.length < 2) continue;
      const routeColor = w.isEmergency ? C.aog : C.transit;
      const pts = w.pathWaypoints.map(pt => pctToLogical(pt.x, pt.y));
      const remaining = [pctToLogical(w.x, w.y), ...pts.slice((w.currentSegmentIndex || 0) + 1)];
      if (remaining.length < 2) continue;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const trace = () => {
        ctx.beginPath();
        ctx.moveTo(remaining[0].x, remaining[0].y);
        for (let i = 1; i < remaining.length; i++) ctx.lineTo(remaining[i].x, remaining[i].y);
      };
      ctx.strokeStyle = routeColor;
      ctx.globalAlpha = 0.22;
      ctx.lineWidth = ks(7, 9);
      trace();
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.lineWidth = ks(2.6, 3.2);
      trace();
      ctx.stroke();
      // Бегущие штрихи показывают направление движения
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = 0.8;
      ctx.lineWidth = ks(1.4, 1.6);
      ctx.setLineDash([ks(4, 5), ks(12, 14)]);
      ctx.lineDashOffset = dashOffset * 1.2 * ks(1, 1.2);
      trace();
      ctx.stroke();
      ctx.setLineDash([]);
      const target = pts[pts.length - 1];
      ctx.strokeStyle = routeColor;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = ks(1.5, 1.8);
      ctx.beginPath();
      ctx.arc(target.x, target.y, ks(6, 8) + Math.sin(now / 150) * ks(2, 2.5), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // --- Сотрудники: положения со сглаживанием ---
    const clusterIdx = buildClusterIndexes(workers, standPts, baseCenters, md);
    const drag = workerDragRef.current?.moved ? workerDragRef.current : null;
    // Постоянная времени ~125 мс: перекрывает интервал обновлений с сервера (150 мс)
    const smoothK = 1 - Math.exp(-dtSec * 8);
    const smooth = workerSmoothRef.current;
    const alive = new Set<string>();
    const drawn: { worker: Worker; pos: { x: number; y: number } }[] = [];
    for (const worker of workers) {
      alive.add(worker.id);
      if (drag && drag.workerId === worker.id) {
        // Под курсором, без сглаживания; после броска маркер не «прилетает» издалека
        smooth.set(worker.id, { x: (drag.lx / FIELD_W) * 100, y: (drag.ly / FIELD_H) * 100 });
        drawn.push({ worker, pos: { x: drag.lx, y: drag.ly } });
        continue;
      }
      if (worker.status === 'FREE_STATIONARY' && worker.id !== trackedWorkerId && !isParkedAway(worker, baseCenters)) {
        smooth.delete(worker.id);
        continue;
      }
      const target = workerClusterPos(worker, clusterIdx);
      const prev = smooth.get(worker.id);
      // Настоящий перенос (новая смена, сброс сценария) — без «полёта» через карту
      const renderPos = prev && Math.hypot(target.x - prev.x, target.y - prev.y) < 12
        ? { x: prev.x + (target.x - prev.x) * smoothK, y: prev.y + (target.y - prev.y) * smoothK }
        : target;
      smooth.set(worker.id, renderPos);
      drawn.push({ worker, pos: pctToLogical(renderPos.x, renderPos.y) });
    }
    for (const id of smooth.keys()) if (!alive.has(id)) smooth.delete(id);

    const drawWorker = (worker: Worker, pos: { x: number; y: number }) => {
      const isAog = worker.isEmergency || tasks.some(t => t.priority === 'AOG' && (t.status === 'DISPATCHED' || t.status === 'WORKING') && t.crew.some(m => m.workerId === worker.id));
      let color = C.free;
      if (worker.status === 'IN_TRANSIT' || worker.status === 'BOARDING_VEHICLE') color = C.transit;
      if (worker.status === 'RETURNING_TO_BASE') color = C.returning;
      if (worker.status === 'WORKING_ON_SITE') color = C.working;
      if (isAog && worker.status !== 'RETURNING_TO_BASE') color = C.aog;
      if (worker.awaitingAck) color = C.awaiting;
      const isBusy = worker.status === 'IN_TRANSIT' || worker.status === 'BOARDING_VEHICLE' || worker.status === 'WORKING_ON_SITE';

      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.scale(mk, mk);

      // AOG: пульсирующее кольцо; подпись — только в пути (стоянка и так красная)
      if (isAog && (worker.status === 'IN_TRANSIT' || worker.status === 'WORKING_ON_SITE')) {
        const pr = 13 + Math.sin(now / 90) * 2.5;
        ctx.strokeStyle = C.aog;
        ctx.lineWidth = 2;
        ctx.shadowColor = C.aog;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(0, 0, pr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.shadowBlur = 0;
        if (worker.status === 'IN_TRANSIT' && !worker.awaitingAck) {
          ctx.font = '800 9px "Golos Text", sans-serif';
          ctx.textAlign = 'center';
          haloText(ctx, 'AOG', 0, -pr - 5, C.aog, T.halo);
        }
      }

      const inVehicle = worker.vehicle === 'APRON_VEHICLE' && (worker.status === 'IN_TRANSIT' || worker.status === 'RETURNING_TO_BASE' || worker.status === 'BOARDING_VEHICLE');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (inVehicle) {
        // Спецмашина: корпус, лобовое стекло, маячок; внутри — категория или число пассажиров
        const crewCount = worker.currentTaskId
          ? workers.filter(w => w.currentTaskId === worker.currentTaskId && w.vehicle === 'APRON_VEHICLE' && (w.status === 'IN_TRANSIT' || w.status === 'BOARDING_VEHICLE')).length
          : 1;
        ctx.shadowColor = color;
        ctx.shadowBlur = isBusy ? 10 : 0;
        ctx.fillStyle = T.facilityBg;
        ctx.strokeStyle = color;
        ctx.lineWidth = isAog ? 2.2 : 1.6;
        ctx.beginPath();
        ctx.roundRect(-14, -7.5, 28, 15, 4);
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = `${color}55`;
        ctx.beginPath();
        ctx.roundRect(6, -5.5, 5, 11, 1.5);
        ctx.fill();
        const beacon = Math.sin(now / 80) * 0.5 + 0.5;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(-9, -4.5, 1.6 + beacon * 1.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = '800 9px "JetBrains Mono", monospace';
        ctx.fillText(crewCount > 1 ? `×${crewCount}` : worker.categoryCode, -1.5, 0.5);
        if (worker.awaitingAck) {
          ctx.font = '600 9px "Golos Text", sans-serif';
          haloText(ctx, 'ждёт ответа', 0, -15, color, T.halo);
        } else if (worker.status === 'BOARDING_VEHICLE') {
          ctx.font = '600 9px "Golos Text", sans-serif';
          haloText(ctx, `посадка ${Math.ceil(worker.boardingSecRemaining || 30)} с`, 0, -15, color, T.halo);
        }
      } else {
        // Пеший сотрудник: кольцо цвета состояния, внутри категория
        const R = isBusy ? 10 : 7.5;
        if (isBusy) {
          ctx.shadowColor = color;
          ctx.shadowBlur = 8;
        }
        ctx.fillStyle = color;
        ctx.strokeStyle = T.halo;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(0, 0, R, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = T.facilityBg;
        ctx.beginPath();
        ctx.arc(0, 0, R - 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.font = `700 ${isBusy ? 9 : 8}px "JetBrains Mono", monospace`;
        ctx.fillText(worker.categoryCode, 0, 0.5);
        if (worker.awaitingAck) {
          ctx.font = '600 9px "Golos Text", sans-serif';
          haloText(ctx, 'ждёт ответа', 0, -R - 7, color, T.halo);
        }
      }
      ctx.restore();
    };

    // --- Базы: пункты ПТО, ангары, автопарки ---
    // Подписи вне значков раскладываются позже, вместе со счётчиками свободных
    const annotations: { anchor: Rect; text: string; color: string; border: string }[] = [];
    const facK = facilityScale(scene);
    for (const f of scene.facilities) {
      const r = rectOf(f);
      const hovered = hoveredNodeId === f.id;
      ctx.save();
      // Значки баз сжимаются вокруг центра вместе с плотностью стоянок
      ctx.translate(f.x, f.y);
      ctx.scale(facK, facK);
      ctx.translate(-f.x, -f.y);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (f.kind === 'PARKING') {
        ctx.fillStyle = T.facilityBg;
        ctx.strokeStyle = hovered ? T.standBorderHover : T.parking;
        ctx.lineWidth = hovered ? 1.8 : 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.roundRect(r.x, r.y, r.w, r.h, 5);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        const pool = parkingPool(f.id);
        ctx.font = '700 10px "Golos Text", sans-serif';
        const labelW = ctx.measureText(f.code).width;
        const inside = r.h >= 42 && r.w >= labelW + 14;
        // Машины рядом: значки показывают, что здесь берут транспорт
        const cars = Math.max(1, Math.min(5, Math.floor((r.w - 8) / 20)));
        const carY = inside ? f.y + 6 : f.y;
        for (let i = 0; i < cars; i++) {
          const cx = f.x + (i - (cars - 1) / 2) * 19;
          ctx.fillStyle = T.car;
          ctx.beginPath();
          ctx.roundRect(cx - 7, carY - 4.5, 14, 9, 2);
          ctx.fill();
        }
        if (inside) {
          ctx.fillStyle = T.parkingText;
          ctx.fillText(f.code, f.x, r.y + 11);
          if (pool) {
            ctx.font = '600 9px "JetBrains Mono", monospace';
            ctx.fillText(`машин ${pool}`, f.x, r.y + r.h - 9);
          }
        } else {
          annotations.push({ anchor: r, text: pool ? `${f.code} · машин ${pool}` : f.code, color: T.parkingText, border: T.parking });
        }
      } else {
        const isHangar = f.kind === 'HANGAR';
        ctx.fillStyle = T.facilityBg;
        ctx.beginPath();
        ctx.roundRect(r.x, r.y, r.w, r.h, 6);
        ctx.fill();
        if (isHangar) {
          ctx.fillStyle = T.hangarFill;
          ctx.fill();
        }
        ctx.strokeStyle = hovered ? T.standBorderHover : isHangar ? T.hangar : T.duty;
        ctx.lineWidth = hovered ? 2.4 : 1.6;
        ctx.stroke();
        const big = r.h >= 40;
        ctx.font = big ? '700 12px "Golos Text", sans-serif' : '700 10.5px "JetBrains Mono", monospace';
        ctx.fillStyle = isHangar ? T.hangarText : T.duty;
        ctx.fillText(f.code, f.x, f.y + 0.5);
      }
      ctx.restore();
    }

    const drawAircraftLayer = (layer: 'ground' | 'air') => {
      for (const [standId, ac] of aircraftRef.current) {
        const st = standById.get(standId);
        if (!st) continue;
        const real = scene.marked && st.heading !== undefined;
        const spec = aircraftSpec(st.aircraftType, real ? SVO_UNITS_PER_M : Math.max(0.25, 0.78 * scene.k));
        // у борта в масштабе тень, дым и огни соразмерно меньше
        const u = real ? 0.3 : 1;
        const col = ac.aog ? C.aog : C.transit;
        const elapsed = now - ac.start;
        const f: FlightFrame = ac.phase === 'ARRIVING' ? arrivalFrame(ac.plan, elapsed)
          : ac.phase === 'DEPARTING' ? departureFrame(ac.plan, elapsed)
          : { x: ac.park.x, y: ac.park.y, heading: ac.heading, scale: 1, alpha: 1, done: false, stage: 'TAXI' };
        const airborne = f.scale > 1.04;
        if ((layer === 'air') !== airborne) continue;
        if (!inView(f.x, f.y, spec.span * f.scale + 20)) continue;
        // мелкий на экране борт — простым силуэтом: детали и огни всё равно не различить
        const tiny = spec.length * f.scale * zs < 22;
        ctx.save();
        // дым от шин в момент касания
        if (ac.phase === 'ARRIVING' && (f.stage === 'ROLL' || (f.stage === 'AIR' && f.scale < 1.15))) {
          const k = f.stage === 'ROLL' ? Math.min(1, (elapsed - 1900) / 900) : 0;
          for (let i = 0; i < 5; i++) {
            const kk = k - i * 0.14;
            if (kk <= 0 || kk >= 1) continue;
            ctx.globalAlpha = 0.4 * (1 - kk);
            ctx.fillStyle = theme === 'dark' ? '#cbd5e1' : '#64748b';
            ctx.beginPath();
            ctx.arc(f.x - Math.cos(f.heading) * (4 + i * 7 + kk * 12) * u, f.y - Math.sin(f.heading) * (4 + i * 7 + kk * 12) * u, (1.8 + kk * 5) * u, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        const lift = f.scale - 1;
        ctx.globalAlpha = 1;
        if (lift > 0.02) drawAircraft(ctx, spec, f.x + (5 + lift * 14) * u, f.y + (7 + lift * 18) * u, f.heading, 1 + lift * 0.25, { fill: '#000000', stroke: '#000000', alpha: 0.28 * f.alpha / (1 + lift), lineScale: u, plain: true });
        // подсветка движущегося борта: у борта в масштабе — одно цветное пятно вместо размытия
        // каждой детали (размытие тени — самая дорогая операция холста)
        const moving = ac.phase !== 'PARKED';
        if (moving && real) {
          ctx.globalAlpha = 0.28 * f.alpha;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(f.x, f.y, spec.span * f.scale * 0.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        drawAircraft(ctx, spec, f.x, f.y, f.heading, f.scale, {
          fill: theme === 'dark' ? '#eef2f8' : '#ffffff',
          stroke: theme === 'dark' ? '#6b7c92' : '#334155',
          livery: '#1e3a8a',
          glow: moving && !real ? col : undefined,
          alpha: f.alpha,
          lightsT: tiny ? undefined : now + standId.length * 137,
          lineScale: u,
          plain: tiny
        });
        // кольцо на стоянке сразу после остановки
        if (ac.phase === 'PARKED' && ac.arrived && elapsed < 900) {
          const k = elapsed / 900;
          ctx.globalAlpha = 0.7 * (1 - k); ctx.strokeStyle = col; ctx.lineWidth = 2.2 / zs;
          ctx.beginPath(); ctx.ellipse(ac.park.x, ac.park.y, spec.span * (0.4 + k * 0.8), spec.span * (0.4 + k * 0.8), 0, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.restore();
      }
    };

    /** Борта потока рейсов: тот же силуэт, что у самолётов с вызовами, но без цвета приоритета */
    const drawTrafficLayer = (layer: 'ground' | 'air') => {
      const sim = trafficRef.current?.sim;
      if (!sim) return;
      const k = scene.marked ? SVO_UNITS_PER_M : Math.max(0.25, 0.78 * scene.k);
      const u = scene.marked ? 0.3 : 1;
      for (const f of sim.flights) {
        if (f.phase === 'GONE') continue;
        const spec = aircraftSpec(f.type, k);
        const airborne = f.scale > 1.04;
        if ((layer === 'air') !== airborne) continue;
        if (!inView(f.x, f.y, spec.span * f.scale + 20)) continue;
        const tiny = spec.length * f.scale * zs < 22;
        const moving = f.phase !== 'PARKED';
        const lift = f.scale - 1;
        ctx.save();
        // дым шин в первые секунды пробега
        if (f.phase === 'ROLL' && f.alpha === 1) {
          ctx.globalAlpha = 0.35;
          ctx.fillStyle = theme === 'dark' ? '#cbd5e1' : '#64748b';
          for (let i = 0; i < 4; i++) {
            ctx.beginPath();
            ctx.arc(f.x - Math.cos(f.heading) * (3 + i * 5) * u, f.y - Math.sin(f.heading) * (3 + i * 5) * u, (1.6 + i * 0.9) * u, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
        if (lift > 0.02) drawAircraft(ctx, spec, f.x + (5 + lift * 14) * u, f.y + (7 + lift * 18) * u, f.heading, 1 + lift * 0.25, { fill: '#000000', stroke: '#000000', alpha: 0.28 * f.alpha / (1 + lift), lineScale: u, plain: true });
        // идущий борт слегка подсвечен: на общем плане его видно среди стоящих
        if (moving && !airborne) {
          ctx.globalAlpha = 0.2 * f.alpha;
          ctx.fillStyle = theme === 'dark' ? '#7dd3fc' : '#0284c7';
          ctx.beginPath();
          ctx.arc(f.x, f.y, spec.span * 0.62, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        drawAircraft(ctx, spec, f.x, f.y, f.heading, f.scale, {
          fill: theme === 'dark' ? '#eef2f8' : '#ffffff',
          stroke: theme === 'dark' ? '#6b7c92' : '#334155',
          livery: '#1e3a8a',
          alpha: f.alpha,
          lightsT: tiny ? undefined : now + f.id * 211,
          lineScale: u,
          plain: tiny
        });
        ctx.restore();
      }
    };

    const realNow = Date.now();
    // Вызовы по стоянкам — один проход за кадр, а не перебор всех вызовов для каждой стоянки.
    // Вызов в очереди тоже виден на карте (жёлтым), но назначенный важнее; среди равных — AOG.
    const rankTask = (t: OtoTask) => (t.status === 'QUEUED' ? 2 : 0) + (t.priority === 'AOG' ? 0 : 1);
    const taskByStand = new Map<string, OtoTask>();
    const doneAt = new Set<string>();
    for (const t of tasks) {
      if (t.status === 'DISPATCHED' || t.status === 'WORKING' || t.status === 'QUEUED') {
        const cur = taskByStand.get(t.standId);
        if (!cur || rankTask(t) < rankTask(cur)) taskByStand.set(t.standId, t);
      } else if (t.status === 'COMPLETED' && (t as any).completedAtMs && realNow - (t as any).completedAtMs < 5000) {
        doneAt.add(t.standId);
      }
    }
    const standById = new Map(scene.stands.map(s => [s.id, s]));
    const coverByStand = showCoverageLayer ? new Map(standCoverages.map(c => [c.stand.id, c])) : null;
    /** Состояние стоянки: самый срочный вызов, недавнее завершение, цвет слоя готовности */
    const standState = (s: SceneStand) => {
      const task = taskByStand.get(s.id);
      const stateColor = task
        ? (task.priority === 'AOG' ? C.aog : task.status === 'QUEUED' ? C.awaiting : task.status === 'WORKING' ? C.working : C.transit)
        : doneAt.has(s.id) ? C.free : null;
      let coverColor: string | null = null;
      if (!stateColor && coverByStand) {
        const cov = coverByStand.get(s.id);
        if (cov) coverColor = cov.status === 'ok' ? COVERAGE_COLORS.ok : cov.status === 'warning' ? COVERAGE_COLORS.warning : COVERAGE_COLORS.danger;
      }
      return { task, stateColor, coverColor };
    };
    // Видимая часть карты в логических координатах: что за краем экрана, не рисуем
    const view = { x0: -panOffset.x / zs, y0: -panOffset.y / zs, x1: (width - panOffset.x) / zs, y1: (height - panOffset.y) / zs };
    const inView = (x: number, y: number, m: number) => x > view.x0 - m && x < view.x1 + m && y > view.y0 - m && y < view.y1 + m;

    /**
     * Стоянки настоящего аэродрома: в масштабе, как разметка на перроне.
     * 'ground' — линия заруливания, стоп-линия, бледный силуэт места, кольцо вызова (под бортами);
     * 'labels' — номера: у стоянок с вызовом, выбранной и наведённой — всегда и читаемого размера,
     * у остальных — когда приближение позволяет прочесть.
     */
    const drawMarkedStands = (pass: 'ground' | 'labels') => {
      const smallLabels = 4.2 * zs >= 6.5;
      // мелкие номера не налезают друг на друга: номер из OSM важнее безымянного «М…», лишний не рисуется
      const taken: Rect[] = [];
      const order = pass === 'labels' && smallLabels
        ? [...scene.stands].sort((a, b) => Number(/^М\d/.test(a.label)) - Number(/^М\d/.test(b.label)))
        : scene.stands;
      for (const s of order) {
        if (s.heading === undefined || !inView(s.x, s.y, 40)) continue;
        const { task, stateColor, coverColor } = standState(s);
        const isSelected = selectedStandId === s.id;
        const isHovered = hoveredNodeId === s.id;
        const important = !!task || isSelected || isHovered;
        // обычная стоянка уже нарисована в неподвижном слое: в кадре её не трогаем
        if (pass === 'ground' ? !important && !coverColor : !important && !smallLabels) continue;
        const spec = aircraftSpec(s.aircraftType, SVO_UNITS_PER_M);
        const cos = Math.cos(s.heading), sin = Math.sin(s.heading);
        ctx.save();
        if (pass === 'ground') {
          // обычная разметка уже в неподвижном слое; поверх — только стоянки с вызовом, выбранная,
          // наведённая и окрашенные слоем готовности.
          // Стоянка с вызовом: мягкий ореол и яркий кружок цвета вызова — видно с любого приближения
          if (task) {
            const rr = Math.max(spec.span * 0.62 + 1.5, 9 / zs);
            const glow = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, rr);
            glow.addColorStop(0, `${stateColor}66`);
            glow.addColorStop(0.6, `${stateColor}24`);
            glow.addColorStop(1, `${stateColor}00`);
            ctx.fillStyle = glow;
            ctx.beginPath();
            ctx.arc(s.x, s.y, rr, 0, Math.PI * 2);
            ctx.fill();
            const core = Math.max(spec.span * 0.22, 4.5 / zs);
            ctx.fillStyle = stateColor!;
            ctx.strokeStyle = T.halo;
            ctx.lineWidth = 1.5 / zs;
            ctx.beginPath();
            ctx.arc(s.x, s.y, core, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
          if (!task && (important || coverColor)) {
            drawStandMarking(ctx, s, zs, {
              lead: stateColor ?? (isSelected ? T.selected : isHovered ? T.standBorderHover : T.standLead),
              leadWidth: task ? 2.4 : important ? 1.6 : 1,
              ghostFill: stateColor ? `${stateColor}66` : coverColor ? `${coverColor}38` : T.ghostFill,
              ghostStroke: stateColor ?? (isSelected ? T.selected : isHovered ? T.standBorderHover : coverColor ?? T.ghostStroke),
              ghost: !task && !aircraftRef.current.has(s.id)
            });
          }
          // кольцо вызова: сплошное, вокруг — расходящаяся волна; у работающей бригады — дуга прогресса
          if (task || isSelected) {
            const r = Math.max(spec.span * 0.62 + 1.5, 9 / zs);
            ctx.strokeStyle = isSelected && !task ? T.selected : stateColor!;
            if (task) {
              const k = (now % 1600) / 1600;
              ctx.globalAlpha = 0.6 * (1 - k);
              ctx.lineWidth = 2 / zs;
              ctx.beginPath();
              ctx.arc(s.x, s.y, r * (1 + k * 0.6), 0, Math.PI * 2);
              ctx.stroke();
            }
            ctx.globalAlpha = 0.95;
            ctx.lineWidth = 2.2 / zs;
            ctx.beginPath();
            ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
            ctx.stroke();
            if (task && task.status === 'WORKING') {
              const ratio = Math.min(1, Math.max(0, (task.elapsedWorkSec || 0) / (task.targetWorkSec || 40)));
              ctx.globalAlpha = 1;
              ctx.lineWidth = 2.4 / zs;
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.arc(s.x, s.y, r + 2.4 / zs, -Math.PI / 2, -Math.PI / 2 + Math.max(0.05, ratio) * Math.PI * 2);
              ctx.stroke();
            }
          }
        } else {
          // номер — за хвостом борта, на линии заруливания
          const back = spec.length / 2 + 3.2;
          const lx = s.x - cos * back, ly = s.y - sin * back;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          if (important) {
            const fs = 10.5 / zs;
            ctx.font = `700 ${fs}px "JetBrains Mono", monospace`;
            const tw = ctx.measureText(s.label).width;
            const bg = stateColor ?? (isSelected ? T.selected : T.badgeBg);
            ctx.fillStyle = bg;
            ctx.strokeStyle = stateColor ?? T.standBorderHover;
            ctx.lineWidth = 1 / zs;
            ctx.beginPath();
            ctx.roundRect(lx - tw / 2 - 4 / zs, ly - fs * 0.75, tw + 8 / zs, fs * 1.5, 4 / zs);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = stateColor || isSelected ? T.halo : T.standText;
            ctx.fillText(s.label, lx, ly + 0.5 / zs);
          } else if (smallLabels) {
            const box = { x: lx - s.label.length * 1.35 - 0.6, y: ly - 2.4, w: s.label.length * 2.7 + 1.2, h: 4.8 };
            if (!taken.some(r => rectsOverlap(r, box))) {
              taken.push(box);
              ctx.font = '700 4.2px "JetBrains Mono", monospace';
              haloText(ctx, s.label, lx, ly, T.standNum, T.halo, 1.6);
            }
          }
        }
        ctx.restore();
      }
    };

    // --- Тепловая карта: поле жара под стоянками ---
    if (showHeatLayer && scene.stands.length > 0) {
      let hi = heatImageRef.current;
      // Жар по настоящим вызовам смены: поле пересобирается, когда их стало больше (раз на вызов, не на кадр)
      const counts = callCounts(tasksRef.current);
      const key = Object.entries(counts).map(([k, v]) => `${k}:${v}`).sort().join(',');
      if (!hi || hi.scene !== scene || hi.key !== key) {
        const asStands = scene.stands.map(st => ({ id: st.id, label: st.label, complex: 'NORTH' as never, x: st.x / FIELD_W * 100, y: st.y / FIELD_H * 100, aircraftType: st.aircraftType }));
        const rw = scene.runways.map(r => ({ a: { x: r.a.x / FIELD_W * 100, y: r.a.y / FIELD_H * 100 }, b: { x: r.b.x / FIELD_W * 100, y: r.b.y / FIELD_H * 100 } }));
        const heat = computeStandHeat(asStands, rw, 96, 67, counts);
        const cv = document.createElement('canvas');
        cv.width = heat.field.cols; cv.height = heat.field.rows;
        const cx = cv.getContext('2d');
        if (cx) {
          const img = cx.createImageData(cv.width, cv.height);
          heat.field.cells.forEach((v, i) => {
            const [r, g, b, a] = heatRgba(v, 0.62);
            img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = Math.round(a * 255 * (v < 0.04 ? v / 0.04 : 1));
          });
          cx.putImageData(img, 0, 0);
        }
        hi = { scene, key, canvas: cx ? cv : null, heat: heat.byStand, calls: heat.observedCalls };
        heatImageRef.current = hi;
      }
      if (hi.canvas) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(hi.canvas, 0, 0, FIELD_W, FIELD_H);
        ctx.restore();
      }
    }

    if (scene.marked) {
      drawMarkedStands('ground');
      // --- Самолёты на земле: на своих местах, поверх разметки ---
      drawAircraftLayer('ground');
      drawTrafficLayer('ground');
      drawMarkedStands('labels');
    } else {
    // --- Самолёты на земле: под плашками стоянок ---
    drawAircraftLayer('ground');
    drawTrafficLayer('ground');

    // --- Стоянки ---
    for (const s of scene.stands) {
      const r = rectOf(s);
      const isSelected = selectedStandId === s.id;
      const isHovered = hoveredNodeId === s.id;
      // Несколько вызовов на стоянке: цвет по самому срочному
      const task = tasks
        .filter(t => (t.status === 'DISPATCHED' || t.status === 'WORKING') && t.standId === s.id)
        .sort((a, c) => (a.priority === 'AOG' ? 0 : 1) - (c.priority === 'AOG' ? 0 : 1))[0];
      const recentDone = !task && tasks.some(t => t.status === 'COMPLETED' && t.standId === s.id && (t as any).completedAtMs && realNow - (t as any).completedAtMs < 5000);
      const stateColor = task
        ? (task.priority === 'AOG' ? C.aog : task.status === 'WORKING' ? C.working : C.transit)
        : recentDone ? C.free : null;
      let coverColor: string | null = null;
      if (!stateColor && showCoverageLayer) {
        const cov = standCoverages.find(c => c.stand.id === s.id);
        if (cov) coverColor = cov.status === 'ok' ? COVERAGE_COLORS.ok : cov.status === 'warning' ? COVERAGE_COLORS.warning : COVERAGE_COLORS.danger;
      }
      const tint = stateColor ?? coverColor;

      ctx.save();
      // Пульсирующая рамка: у стоянки идёт работа или она выбрана
      if (task || isSelected) {
        const pulse = 3 + Math.sin(now / 180) * 1.6;
        ctx.strokeStyle = isSelected ? T.selected : stateColor!;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([2, 4]);
        ctx.lineDashOffset = dashOffset;
        ctx.beginPath();
        ctx.roundRect(r.x - pulse, r.y - pulse, r.w + pulse * 2, r.h + pulse * 2, 8);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }

      ctx.fillStyle = T.standBg;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 5 * s.k);
      ctx.fill();
      if (tint) {
        ctx.fillStyle = `${tint}2e`;
        ctx.fill();
      }
      ctx.strokeStyle = isSelected ? T.selected : tint ?? (isHovered ? T.standBorderHover : T.standBorder);
      ctx.lineWidth = (isSelected ? 2.6 : tint || isHovered ? 2 : 1.2) * Math.max(0.5, s.k);
      if (isSelected) {
        ctx.shadowColor = T.selected;
        ctx.shadowBlur = 8;
      }
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Номер стоянки — крупно; если не помещается, шрифт уменьшается
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // Плотные стоянки (k < 1): шрифт и подпись сжимаются вместе с плашкой, тип борта скрывается
      const compact = s.k < 0.55;
      let fs = 14 * s.k;
      const minFs = 9 * s.k;
      ctx.font = `700 ${fs}px "JetBrains Mono", monospace`;
      while (fs > minFs && ctx.measureText(s.label).width > r.w - 6 * s.k) {
        fs -= 1 * s.k;
        ctx.font = `700 ${fs}px "JetBrains Mono", monospace`;
      }
      ctx.fillStyle = stateColor ?? T.standText;
      // Номер мельче 4.5 пикселей не прочесть: на общем виде остаются одни плашки, цифры появляются при приближении
      const readable = fs * zs >= 4.5;
      if (readable) ctx.fillText(s.label, s.x, compact ? s.y : s.y - 5 * s.k);
      if (!compact && readable) {
        ctx.font = `600 ${8.5 * s.k}px "Golos Text", sans-serif`;
        ctx.fillStyle = T.standSub;
        ctx.fillText(shortAircraft(s.aircraftType), s.x, s.y + 9 * s.k);
      }

      // Прогресс работ у борта
      if (task && task.status === 'WORKING') {
        const ratio = Math.min(1, Math.max(0, (task.elapsedWorkSec || 0) / (task.targetWorkSec || 40)));
        const barY = r.y + r.h + 3;
        ctx.fillStyle = T.standBg;
        ctx.beginPath();
        ctx.roundRect(r.x, barY, r.w, 4, 2);
        ctx.fill();
        ctx.fillStyle = stateColor!;
        ctx.beginPath();
        ctx.roundRect(r.x, barY, Math.max(2, r.w * ratio), 4, 2);
        ctx.fill();
      }
      ctx.restore();
    }
    }

    // --- Самолёты в воздухе: поверх плашек ---
    drawTrafficLayer('air');
    drawAircraftLayer('air');

    // --- Шаттлы ЗИП: квадратный маркер, у везущего деталь — остаток пути ---
    // Виден, только пока работает: появляется на складе при выезде и исчезает по возвращении
    for (const c of couriersRef?.current ?? []) {
      if (c.status === 'IDLE') continue;
      const pos = pctToLogical(c.x, c.y);
      ctx.save();
      if (c.status === 'DELIVERING' && c.pathWaypoints && c.pathWaypoints.length > 1) {
        const rest = [{ x: c.x, y: c.y }, ...c.pathWaypoints.slice((c.currentSegmentIndex ?? 0) + 1)];
        ctx.beginPath();
        rest.forEach((p, i) => { const q = pctToLogical(p.x, p.y); if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y); });
        ctx.strokeStyle = C.parts;
        ctx.lineWidth = 2.2 / zs;
        ctx.setLineDash([6 / zs, 5 / zs]);
        ctx.lineDashOffset = dashOffset;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.translate(pos.x, pos.y);
      ctx.scale(mk, mk);
      const busy = c.status === 'DELIVERING';
      if ((c.loadSecRemaining ?? 0) > 0) {
        ctx.beginPath();
        ctx.arc(0, 0, 14 + Math.sin(now / 160) * 3, 0, Math.PI * 2);
        ctx.strokeStyle = C.parts;
        ctx.globalAlpha = 0.7;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (c.status === 'RETURNING') ctx.globalAlpha = 0.6;
      ctx.fillStyle = busy ? C.parts : T.facilityBg;
      ctx.strokeStyle = C.parts;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-11, -8, 22, 16, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = busy ? '#1f0a24' : C.parts;
      ctx.font = 'bold 8px "Golos Text", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('ЗИП', 0, 0.5);
      ctx.restore();
    }

    // --- Подписи баз: счётчики свободных и автопарки, без наложений ---
    // Свободные на базе собираются в одну плашку со счётом по категориям:
    // десятки кружков поверх значка базы не читаются
    const baseCounts = new Map<string, { x: number; y: number; counts: Record<string, number> }>();
    for (const w of workers) {
      if (w.status !== 'FREE_STATIONARY' || w.id === trackedWorkerId || w.id === drag?.workerId || isParkedAway(w, baseCenters)) continue;
      const g = baseCounts.get(w.baseId) ?? { x: w.x, y: w.y, counts: {} };
      g.counts[w.categoryCode] = (g.counts[w.categoryCode] ?? 0) + 1;
      baseCounts.set(w.baseId, g);
    }
    for (const [baseId, g] of baseCounts) {
      // Одно число словами: «B1 2 · B2 1» читалось как «B12 · B21»; разбивка по категориям — во вкладке «Смена»
      const free = Object.values(g.counts).reduce((a, b) => a + b, 0);
      if (free === 0) continue;
      const fac = scene.facilities.find(f => f.id === baseId);
      const p = pctToLogical(g.x, g.y);
      annotations.unshift({ anchor: fac ? rectOf(fac) : { x: p.x - 4, y: p.y - 4, w: 8, h: 8 }, text: `свободно ${free}`, color: C.free, border: C.free });
    }
    const obstacles: Rect[] = [
      ...scene.stands.map(s => { const r = rectOf(s); return { x: r.x - 2, y: r.y - 2, w: r.w + 4, h: r.h + 10 }; }),
      ...scene.facilities.map(rectOf),
      ...terminalLabelRects
    ];
    ctx.save();
    ctx.font = '600 9.5px "Golos Text", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const a of annotations) {
      const w = (ctx.measureText(a.text).width + 12) * mk;
      const h = 15 * mk;
      const spot = placeLabel(labelCandidates(a.anchor, w, h, 3), obstacles);
      obstacles.push(spot);
      ctx.save();
      ctx.translate(spot.x + spot.w / 2, spot.y + spot.h / 2);
      ctx.scale(mk, mk);
      ctx.fillStyle = T.badgeBg;
      ctx.strokeStyle = a.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(-w / mk / 2, -7.5, w / mk, 15, 7.5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = a.color;
      ctx.fillText(a.text, 0, 0.5);
      ctx.restore();
    }
    ctx.restore();

    // --- Перетаскивание: куда сотрудник выйдет на дорогу по вызову ---
    if (drag && !isCustomMode) {
      const road = nearestRoadPoint({ x: (drag.lx / FIELD_W) * 100, y: (drag.ly / FIELD_H) * 100 });
      if (road && road.offMeters > 15) {
        const rp = pctToLogical(road.x, road.y);
        ctx.save();
        ctx.strokeStyle = C.free;
        ctx.lineWidth = 1.6 * mk;
        ctx.setLineDash([5 * mk, 4 * mk]);
        ctx.beginPath();
        ctx.moveTo(drag.lx, drag.ly);
        ctx.lineTo(rp.x, rp.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = C.free;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, 3.5 * mk, 0, Math.PI * 2);
        ctx.fill();
        ctx.translate(drag.lx, drag.ly);
        ctx.scale(mk, mk);
        ctx.font = '600 10px "Golos Text", sans-serif';
        ctx.textAlign = 'center';
        haloText(ctx, `до дороги ${Math.round(road.offMeters)} м`, 0, 22, C.free, T.halo);
        ctx.restore();
      }
    }

    // --- Сотрудники — поверх всего: сначала свободные на обходе, над ними занятые ---
    for (const d of drawn) if (d.worker.status === 'FREE_PATROLLING') drawWorker(d.worker, d.pos);
    for (const d of drawn) if (d.worker.status !== 'FREE_PATROLLING') drawWorker(d.worker, d.pos);

    // --- Слежение камеры за выбранным сотрудником ---
    if (trackedWorkerId && !isDragging) {
      const tw = workers.find(w => w.id === trackedWorkerId);
      if (tw) {
        const sp = smooth.get(tw.id) || workerClusterPos(tw, clusterIdx);
        const pos = pctToLogical(sp.x, sp.y);
        const targetZoom = 1.8;
        setPanOffset({ x: width / 2 - pos.x * targetZoom, y: height / 2 - pos.y * targetZoom });
        setZoomScale(targetZoom);
      }
    }

    ctx.restore(); // сдвиг и масштаб
    ctx.restore(); // dpr

    // --- Погода поверх всей карты, в экранных координатах ---
    if (weatherMode && weatherMode !== 'CLEAR') {
      ctx.save();
      const w = canvas.width;
      const h = canvas.height;
      if (weatherMode === 'BLIZZARD') {
        ctx.fillStyle = '#ffffff';
        const windOffset = (now * 0.15) % w;
        ctx.globalAlpha = 0.75;
        for (let i = 0; i < 180; i++) {
          const fx = ((Math.sin(now / 800 + i * 17) * 0.5 + 0.5) * w + windOffset + i * 20) % w;
          const fy = (now * 0.12 + i * 23) % h;
          ctx.beginPath();
          ctx.arc(fx, fy, 1.0 + (i % 3) * 0.8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = 'rgba(224, 242, 254, 0.08)';
        ctx.fillRect(0, 0, w, h);
      } else if (weatherMode === 'RAIN') {
        ctx.strokeStyle = '#7dd3fc';
        ctx.lineWidth = 1.2;
        ctx.globalAlpha = 0.5;
        for (let i = 0; i < 80; i++) {
          const rx = (i * 37 + now * 0.2) % w;
          const ry = (i * 53 + now * 0.6) % h;
          ctx.beginPath();
          ctx.moveTo(rx, ry);
          ctx.lineTo(rx - 3, ry + 12 + (i % 5) * 4);
          ctx.stroke();
        }
      } else if (weatherMode === 'FOG') {
        const drift = Math.sin(now / 4000) * w * 0.05;
        const fog = ctx.createRadialGradient(w / 2 + drift, h / 2, Math.min(w, h) * 0.15, w / 2 + drift, h / 2, Math.max(w, h) * 0.65);
        fog.addColorStop(0, 'rgba(203, 213, 225, 0.10)');
        fog.addColorStop(1, 'rgba(203, 213, 225, 0.42)');
        ctx.fillStyle = fog;
        ctx.fillRect(0, 0, w, h);
      } else if (weatherMode === 'ICE') {
        ctx.fillStyle = 'rgba(125, 211, 252, 0.08)';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#e0f2fe';
        for (let i = 0; i < 40; i++) {
          ctx.globalAlpha = ((Math.sin(now / 600 + i * 1.7) + 1) / 2) * 0.7;
          ctx.fillRect((i * 97.3) % w, (i * 61.7) % h, 2, 2);
        }
      }
      ctx.restore();
    }
    if (dayPart === 'NIGHT') {
      ctx.save();
      const w = ctx.canvas.width;
      const h = ctx.canvas.height;
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.7);
      g.addColorStop(0, 'rgba(3, 7, 18, 0.35)');
      g.addColorStop(1, 'rgba(2, 6, 23, 0.75)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }, [panOffset, zoomScale, workersRef, tasksRef, couriersRef, selectedStandId, hoveredNodeId, isDragging, pctToLogical, theme, weatherMode, dayPart, trackedWorkerId, scene, roadPaths, standPts, baseCenters, isCustomMode, showCoverageLayer, standCoverages, showAircraft, showHeatLayer]);

  // Колесо: обработчик не пассивный, иначе нельзя отменить прокрутку страницы
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;
      setZoomScale(prevScale => {
        userMovedViewRef.current = true;
        const newScale = Math.max(0.3, Math.min(6.0, prevScale * zoomFactor));
        if (containerRef.current) {
          const rect = containerRef.current.getBoundingClientRect();
          const mouseX = e.clientX - rect.left;
          const mouseY = e.clientY - rect.top;
          setPanOffset(prevPan => ({
            x: mouseX - (mouseX - prevPan.x) * (newScale / prevScale),
            y: mouseY - (mouseY - prevPan.y) * (newScale / prevScale)
          }));
        }
        return newScale;
      });
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, []);

  // Непрерывная анимация
  useEffect(() => {
    let animFrameId: number;
    const loop = () => {
      renderCanvas();
      animFrameId = requestAnimationFrame(loop);
    };
    animFrameId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animFrameId);
  }, [renderCanvas]);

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
    setZoomScale(scale);
    setPanOffset({
      x: insetLeft + PAD + availW / 2 - (r.x + r.w / 2) * scale,
      y: TOP + availH / 2 - (r.y + r.h / 2) * scale
    });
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
      if (!userMovedViewRef.current) fitView();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitView]);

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
    setDragStart({ x: e.clientX - panOffset.x, y: e.clientY - panOffset.y });
  };

  const toLogical = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = containerRef.current!.getBoundingClientRect();
    return { lx: (e.clientX - rect.left - panOffset.x) / zoomScale, ly: (e.clientY - rect.top - panOffset.y) / zoomScale };
  };

  /** Сотрудник под курсором — по тем же позициям, что на экране */
  const workerAt = (lx: number, ly: number, radius: number): Worker | null => {
    const clusterIdx = buildClusterIndexes(workersRef.current, standPts, baseCenters, markerDensity(scene.k));
    const r = radius * markerScale(zoomScale) * markerDensity(scene.k);
    for (const worker of workersRef.current) {
      if (worker.status === 'FREE_STATIONARY' && worker.id !== trackedWorkerId && !isParkedAway(worker, baseCenters)) continue;
      const sp = workerSmoothRef.current.get(worker.id) || workerClusterPos(worker, clusterIdx);
      const pos = pctToLogical(sp.x, sp.y);
      if (Math.hypot(lx - pos.x, ly - pos.y) <= r) return worker;
    }
    return null;
  };

  const standAt = (lx: number, ly: number): SceneStand | null => {
    if (scene.marked) {
      // разметка мелкая: ближайшая стоянка в радиусе, который на экране не меньше 10 пикселей
      const reach = Math.max(6, 10 / zoomScale);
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
      return;
    }
    if (isDragging) {
      userMovedViewRef.current = true;
      setPanOffset({ x: e.clientX - dragStart.x, y: e.clientY - dragStart.y });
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
          { label: 'Статус:', value: STATUS_RU[worker.status] ?? worker.status },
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
      if (fac) {
        foundNodeId = fac.id;
        const free = workersRef.current.filter(w => w.baseId === fac.id && w.status === 'FREE_STATIONARY').length;
        const pool = fac.kind === 'PARKING' ? parkingPool(fac.id) : null;
        foundHit = {
          type: 'FACILITY',
          title: fac.name,
          subtitle: FACILITY_SUBTITLE[fac.kind],
          details: pool ? [{ label: 'Свободно машин:', value: pool }] : [{ label: 'Свободных на базе:', value: String(free) }],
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
    const stand = standAt(lx, ly);
    if (stand) {
      onSelectStand(stand.id);
      onOpenStandContext?.(stand.id);
    }
  };

  return {
    containerRef,
    canvasRef,
    hoverTooltip,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleClick,
    handlePresetFocus,
    isDraggingWorker
  };
}
