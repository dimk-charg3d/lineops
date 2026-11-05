/**
 * ============================================================================
 * РЕДАКТОР СОБСТВЕННОГО ПОЛИГОНА (LOCATION BUILDER)
 * ----------------------------------------------------------------------------
 * Собирает схему любого перрона и проверяет на ней диспетчеризацию.
 *
 * Холст — всё свободное место экрана: масштаб колесом, прокрутка средней
 * кнопкой или с зажатым пробелом, «Вписать» — клавиша 0. Поле 4000 × 2800 м,
 * одна логическая единица холста = 4 м по обеим осям.
 *
 * Инструменты:
 *   - выбор: клик, Shift+клик, рамка; перенос группы, стрелки — сдвиг на шаг;
 *   - объекты: стоянка, пункт ПТО, автопарк, ангар, терминал, ВПП;
 *   - ряд стоянок: протянуть мышью — стоянки с шагом и дорога между ними;
 *   - дорога: цепочка кликов; клик по дороге врезает перекрёсток;
 *   - линейка: расстояние и время пешком и на машине.
 * Ещё: размеры мышью за углы, выравнивание, копирование (Ctrl+C / Ctrl+V,
 * Ctrl+D), подложка-картинка для обводки реальной схемы, слой доступности —
 * время пешком от ближайшей базы прямо на дорогах.
 *
 * Редактор работает с черновиком; на карту схема попадает по «Применить».
 * ============================================================================
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AirportConnection, AirportElement, AirportElementKind } from '../types';
import { AIRFIELD_PRESETS } from '../constants/airfieldPresets';
import { distBetweenMeters, exportAirfieldJson, parseAirfieldJson, validateAirfield } from '../services';
import { roadDistancesFrom } from '../services/airfieldLayout';
import {
  alignElements, AlignMode, cloneSelection, DEFAULT_SIZE, hasRoad, Layout, makeElement, moveElements,
  removeElements, road, snapCoord, splitConnection, standRow, standRowCount, walkBand
} from '../services/builderOps';
import { IcaoImport } from './IcaoImport';
import { normalizeAircraftType } from '../core/qualification';
import {
  MousePointer2, Route, Plane, Wrench, ParkingCircle, Building2, Warehouse, Minus, Undo2, Redo2, Trash2, X,
  Download, Upload, LayoutTemplate, Play, Copy, AlertTriangle, CheckCircle2, AlertCircle, Wand2, Ban, Rows3,
  Ruler, Maximize, ImagePlus, Eye, EyeOff, Footprints, AlignStartVertical, AlignCenterVertical, AlignEndVertical,
  AlignStartHorizontal, AlignCenterHorizontal, AlignEndHorizontal, AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter, Keyboard, MapPin, Package, ChevronDown
} from 'lucide-react';
import { svoAsLayout } from '../services/svoLayout';
import type { AirfieldDecor } from '../services/airportBuilder';

interface Props {
  initialElements: AirportElement[];
  initialConnections: AirportConnection[];
  /** Оформление аэродрома из OSM, если схема загружена по коду */
  initialDecor?: AirfieldDecor;
  /** Откуда взята стартовая схема: показывается при открытии */
  baseNote?: string;
  onClose: () => void;
  /** Применить схему: полигон становится активным аэродромом, смена расставляется заново */
  onApply: (elements: AirportElement[], connections: AirportConnection[], decor?: AirfieldDecor) => void;
}

type Tool = 'SELECT' | 'ROAD' | 'ROW' | 'MEASURE' | AirportElementKind;
type Pt = { x: number; y: number };

// Поле 1000 × 700 логических единиц = 4000 × 2800 м
const FIELD_W = 1000;
const FIELD_H = 700;
const px = (x: number) => x * 10;
const py = (y: number) => y * 7;

const UNDERLAY_KEY = 'lineops.builder.underlay.v1';

const OBJECT_TOOLS: { kind: AirportElementKind; label: string; hint: string; key: string; icon: React.ReactNode }[] = [
  { kind: 'STAND', label: 'Стоянка ВС', hint: 'Место, куда вызывают бригаду', key: '1', icon: <Plane className="w-4 h-4" /> },
  { kind: 'DUTY_STATION', label: 'Пункт ПТО', hint: 'База смены: здесь дежурят сотрудники', key: '2', icon: <Wrench className="w-4 h-4" /> },
  { kind: 'PARKING', label: 'Автопарк', hint: 'Общий пул спецтранспорта', key: '3', icon: <ParkingCircle className="w-4 h-4" /> },
  { kind: 'HANGAR', label: 'Ангар', hint: 'База смены при ангарном комплексе', key: '4', icon: <Warehouse className="w-4 h-4" /> },
  { kind: 'TERMINAL', label: 'Терминал', hint: 'Ориентир, в маршрутах не участвует', key: '5', icon: <Building2 className="w-4 h-4" /> },
  { kind: 'RUNWAY', label: 'ВПП', hint: 'Ориентир, в маршрутах не участвует', key: '6', icon: <Minus className="w-4 h-4" /> },
  { kind: 'STORE', label: 'Склад ЗИП', hint: 'Запчасти и шаттлы: деталь привезут к борту. Соедините дорогой', key: '9', icon: <Package className="w-4 h-4" /> },
  { kind: 'GEO_ANCHOR', label: 'GPS-метка', hint: 'Точка с настоящими координатами. Две метки привязывают схему к GPS', key: 'G', icon: <MapPin className="w-4 h-4" /> }
];

const KIND_NAME: Record<AirportElementKind, string> = {
  STAND: 'Стоянка ВС',
  DUTY_STATION: 'Пункт ПТО',
  PARKING: 'Автопарк',
  HANGAR: 'Ангар',
  TERMINAL: 'Терминал',
  RUNWAY: 'ВПП',
  WAYPOINT: 'Узел дороги',
  STORE: 'Склад ЗИП',
  GEO_ANCHOR: 'GPS-метка'
};

/** Цвета типов — те же, что на карте: инфраструктура нейтральная, ангар индиго */
const KIND_COLOR: Record<AirportElementKind, string> = {
  STAND: 'var(--text-2)',
  DUTY_STATION: 'var(--text)',
  PARKING: 'var(--text-3)',
  HANGAR: 'var(--kind-hangar)',
  TERMINAL: 'var(--text-3)',
  RUNWAY: 'var(--text-3)',
  WAYPOINT: 'var(--text-3)',
  STORE: 'var(--parts, #c084fc)',
  GEO_ANCHOR: 'var(--accent)'
};

const BAND_COLOR = { ok: '#22c55e', warn: '#f59e0b', bad: '#ef4444', none: 'var(--text-3)' };

const AIRCRAFT_TYPES = ['Airbus A320-200', 'Airbus A321neo', 'Boeing 737-800', 'МС-21-300', 'Superjet 100', 'Airbus A330-300', 'Airbus A350-900', 'Boeing 777-300ER'];
const RESIZABLE: AirportElementKind[] = ['PARKING', 'HANGAR', 'TERMINAL', 'RUNWAY'];
/** Ориентиры и метки на схеме: дорогу к ним не проложить */
const isLandmark = (e: Pick<AirportElement, 'kind'>) => e.kind === 'RUNWAY' || e.kind === 'TERMINAL' || e.kind === 'GEO_ANCHOR';
const SNAP_STEPS = [0, 25, 50, 100];
const ROW_SPACINGS = [240, 300, 360, 450];

/** Настоящий аэропорт с сотней стоянок: плашки мельче и без подробностей, иначе они закрывают друг друга */
let denseLayout = false;

/** Размер объекта на холсте в логических единицах */
const sizeOf = (e: Pick<AirportElement, 'kind' | 'width' | 'height'>) => {
  if (e.kind === 'STAND') return denseLayout ? { w: 30, h: 18 } : { w: 56, h: 34 };
  if (e.kind === 'DUTY_STATION') return { w: 40, h: 26 };
  if (e.kind === 'WAYPOINT') return { w: 10, h: 10 };
  if (e.kind === 'GEO_ANCHOR') return { w: 22, h: 22 };
  const d = DEFAULT_SIZE[e.kind];
  return { w: px(e.width || d.width), h: py(e.height || d.height) };
};

const fmtMeters = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} км` : `${Math.round(m / 5) * 5} м`);
const walkMin = (m: number) => m / 75;
const driveMin = (m: number) => m / 333.3;

export const LocationBuilderWorkspace: React.FC<Props> = ({ initialElements, initialConnections, initialDecor, baseNote, onClose, onApply }) => {
  const [layout, setLayout] = useState<Layout>({ elements: initialElements, connections: initialConnections });
  // Оформление живёт отдельно от правок: правки двигают стоянки, а разметка догоняет их на карте
  const [decor, setDecor] = useState<AirfieldDecor | undefined>(initialDecor);
  const { elements, connections } = layout;
  const undoRef = useRef<Layout[]>([]);
  const redoRef = useRef<Layout[]>([]);
  const [, bumpHistory] = useState(0);
  const [isDirty, setIsDirty] = useState(false);

  const [tool, setTool] = useState<Tool>('SELECT');
  const [panel, setPanel] = useState<'PROPS' | 'CHECK'>('CHECK');
  const [selection, setSelection] = useState<string[]>([]);
  const [selectedConnId, setSelectedConnId] = useState<string | null>(null);
  // Выбор на схеме сам открывает свойства
  useEffect(() => { if (selection.length > 0 || selectedConnId) setPanel('PROPS'); }, [selection, selectedConnId]);
  const [roadFromId, setRoadFromId] = useState<string | null>(null);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [snapStep, setSnapStep] = useState(50);
  const [rowSpacing, setRowSpacing] = useState(300);
  const [rowAircraft, setRowAircraft] = useState(AIRCRAFT_TYPES[0]);
  const [showAccess, setShowAccess] = useState(false);
  const [isPresetOpen, setIsPresetOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [message, setMessage] = useState<string | null>(baseNote ?? null);
  const [focusIssueIds, setFocusIssueIds] = useState<string[]>([]);
  const [measure, setMeasure] = useState<{ a: Pt; b: Pt } | null>(null);
  const [band, setBand] = useState<{ a: Pt; b: Pt } | null>(null);
  const [rowDraft, setRowDraft] = useState<{ a: Pt; b: Pt } | null>(null);
  // Последняя точка жеста: отпускание мыши может прийти раньше перерисовки
  const bandRef = useRef<{ a: Pt; b: Pt } | null>(null);
  const rowRef = useRef<{ a: Pt; b: Pt } | null>(null);

  const [underlay, setUnderlay] = useState<{ src: string; opacity: number; visible: boolean } | null>(() => {
    try {
      const raw = localStorage.getItem(UNDERLAY_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  // Вид: логическая точка в левом верхнем углу и пикселей экрана на единицу
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState({ x: -20, y: -20, s: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const fittedRef = useRef(false);
  const spaceRef = useRef(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const underlayRef = useRef<HTMLInputElement>(null);
  const clipboardRef = useRef<Layout | null>(null);
  const pasteCountRef = useRef(0);

  /** Активный жест мыши */
  const gestureRef = useRef<
    | { mode: 'pan'; sx: number; sy: number; vx: number; vy: number }
    | { mode: 'move'; ids: string[]; start: Pt; anchor: Pt; base: AirportElement[]; moved: boolean }
    | { mode: 'resize'; id: string; moved: boolean }
    | { mode: 'band'; additive: boolean }
    | { mode: 'row' }
    | { mode: 'measure' }
    | null
  >(null);

  const report = useMemo(() => validateAirfield(elements, connections), [elements, connections]);
  const errorIds = useMemo(() => new Set(report.issues.filter(i => i.level === 'error').flatMap(i => i.elementIds)), [report]);
  const warnIds = useMemo(() => new Set(report.issues.filter(i => i.level === 'warning').flatMap(i => i.elementIds)), [report]);
  const byId = useMemo(() => new Map(elements.map(e => [e.id, e])), [elements]);
  const selSet = useMemo(() => new Set(selection), [selection]);
  const selected = selection.length === 1 ? byId.get(selection[0]) ?? null : null;
  const selectedMany = selection.map(id => byId.get(id)).filter(Boolean) as AirportElement[];
  const selectedConn = connections.find(c => c.id === selectedConnId) || null;
  const roadFrom = roadFromId ? byId.get(roadFromId) ?? null : null;

  // Слой доступности: путь по дорогам от ближайшей базы до каждого узла
  const accessDist = useMemo(() => {
    if (!showAccess) return null;
    const bases = elements.filter(e => e.kind === 'DUTY_STATION' || e.kind === 'HANGAR').map(e => e.id);
    return roadDistancesFrom(bases, elements, connections);
  }, [showAccess, elements, connections]);

  // ---------------------------------------------------------------------------
  // Вид: размер холста, вписывание, масштаб
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const fitTo = useCallback((r: { x: number; y: number; w: number; h: number }, pad = 40) => {
    const el = wrapRef.current;
    if (!el || el.clientWidth === 0) return;
    const W = el.clientWidth;
    // Снизу — панель масштаба: схема вписывается над ней
    const BOTTOM = 56;
    const H = el.clientHeight - BOTTOM;
    const s = Math.max(0.2, Math.min(12, Math.min(W / (r.w + pad * 2), H / (r.h + pad * 2))));
    setView({ x: r.x + r.w / 2 - W / (2 * s), y: r.y + r.h / 2 - H / (2 * s), s });
  }, []);

  /** Границы набора объектов в логических единицах */
  const boundsOf = useCallback((items: AirportElement[]) => {
    if (items.length === 0) return { x: 0, y: 0, w: FIELD_W, h: FIELD_H };
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const e of items) {
      const { w, h } = sizeOf(e);
      x1 = Math.min(x1, px(e.x) - w / 2);
      y1 = Math.min(y1, py(e.y) - h / 2);
      x2 = Math.max(x2, px(e.x) + w / 2);
      y2 = Math.max(y2, py(e.y) + h / 2);
    }
    return { x: x1, y: y1, w: Math.max(80, x2 - x1), h: Math.max(60, y2 - y1) };
  }, []);

  const fitAll = useCallback(() => fitTo(elements.length ? boundsOf(elements) : { x: 0, y: 0, w: FIELD_W, h: FIELD_H }), [elements, boundsOf, fitTo]);
  const fitField = useCallback(() => fitTo({ x: 0, y: 0, w: FIELD_W, h: FIELD_H }, 24), [fitTo]);

  useEffect(() => {
    if (!fittedRef.current && size.w > 0) {
      fittedRef.current = true;
      fitAll();
    }
  }, [size, fitAll]);

  const zoomAt = useCallback((sx: number, sy: number, factor: number) => {
    setView(v => {
      const s = Math.max(0.2, Math.min(12, v.s * factor));
      const lx = v.x + sx / v.s;
      const ly = v.y + sy / v.s;
      return { x: lx - sx / s, y: ly - sy / s, s };
    });
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  /** Экран → проценты карты */
  const toMap = (e: { clientX: number; clientY: number }): Pt => {
    const r = wrapRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (v.x + (e.clientX - r.left) / v.s) / 10, y: (v.y + (e.clientY - r.top) / v.s) / 7 };
  };
  const snapPt = (p: Pt): Pt => ({ x: snapCoord(p.x, 'x', snapStep), y: snapCoord(p.y, 'y', snapStep) });

  // ---------------------------------------------------------------------------
  // История изменений
  // ---------------------------------------------------------------------------
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const checkpoint = useCallback(() => {
    undoRef.current = [...undoRef.current.slice(-79), layoutRef.current];
    redoRef.current = [];
    setIsDirty(true);
    bumpHistory(n => n + 1);
  }, []);

  const commit = useCallback((next: Layout) => {
    checkpoint();
    setLayout(next);
  }, [checkpoint]);

  const clearSelection = () => {
    setSelection([]);
    setSelectedConnId(null);
  };

  const undo = useCallback(() => {
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current.push(layoutRef.current);
    setLayout(prev);
    setSelection(s => s.filter(id => prev.elements.some(e => e.id === id)));
    setSelectedConnId(null);
    setRoadFromId(null);
    bumpHistory(n => n + 1);
  }, []);

  const redo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(layoutRef.current);
    setLayout(next);
    bumpHistory(n => n + 1);
  }, []);

  // ---------------------------------------------------------------------------
  // Операции над схемой
  // ---------------------------------------------------------------------------
  const updateElement = (id: string, updates: Partial<AirportElement>) => {
    setLayout(prev => ({ ...prev, elements: prev.elements.map(e => (e.id === id ? { ...e, ...updates } : e)) }));
  };

  const removeSelection = useCallback(() => {
    const cur = layoutRef.current;
    if (selection.length > 0) {
      commit(removeElements(cur, selection));
      if (roadFromId && selection.includes(roadFromId)) setRoadFromId(null);
      setSelection([]);
    } else if (selectedConnId) {
      commit({ ...cur, connections: cur.connections.filter(c => c.id !== selectedConnId) });
      setSelectedConnId(null);
    }
  }, [selection, selectedConnId, roadFromId, commit]);

  const copySelection = useCallback(() => {
    if (selection.length === 0) return false;
    const cur = layoutRef.current;
    const ids = new Set(selection);
    clipboardRef.current = {
      elements: cur.elements.filter(e => ids.has(e.id)),
      connections: cur.connections.filter(c => ids.has(c.from as string) && ids.has(c.to as string))
    };
    pasteCountRef.current = 0;
    return true;
  }, [selection]);

  const paste = useCallback(() => {
    const clip = clipboardRef.current;
    if (!clip || clip.elements.length === 0) return;
    pasteCountRef.current += 1;
    const cur = layoutRef.current;
    // Копия встаёт под группой с зазором 200 м: копия ряда — параллельный ряд
    const top = Math.min(...clip.elements.map(e => e.y - sizeOf(e).h / 2 / 7));
    const bottom = Math.max(...clip.elements.map(e => e.y + sizeOf(e).h / 2 / 7));
    const dy = (bottom - top + 200 / 28) * pasteCountRef.current;
    const { added, newIds } = cloneSelection(
      { elements: [...cur.elements, ...clip.elements.filter(e => !cur.elements.some(x => x.id === e.id))], connections: clip.connections },
      clip.elements.map(e => e.id),
      { x: 0, y: dy }
    );
    commit({ elements: [...cur.elements, ...added.elements], connections: [...cur.connections, ...added.connections] });
    setSelection(newIds);
    setSelectedConnId(null);
    setMessage(`Вставлено объектов: ${newIds.length}.`);
  }, [commit]);

  const duplicate = useCallback(() => {
    if (copySelection()) paste();
  }, [copySelection, paste]);

  const nudge = useCallback((dxM: number, dyM: number) => {
    if (selection.length === 0) return;
    commit({ ...layoutRef.current, elements: moveElements(layoutRef.current.elements, selection, dxM / 40, dyM / 28) });
  }, [selection, commit]);

  const align = (mode: AlignMode) => commit({ ...layout, elements: alignElements(elements, selection, mode) });

  /**
   * Автоматическая дорожная сеть: минимальное остовное дерево (алгоритм Краскала)
   * между всеми объектами, кроме ориентиров, плюс связь каждого объекта с ближайшим
   * соседом — чтобы у маршрутов был объезд.
   */
  const autoConnect = () => {
    const nodes = elements.filter(e => !isLandmark(e));
    if (nodes.length < 2) return;
    const parent = new Map(nodes.map(n => [n.id, n.id]));
    const find = (id: string): string => {
      while (parent.get(id) !== id) id = parent.get(id)!;
      return id;
    };
    const pairs: { a: AirportElement; b: AirportElement; d: number }[] = [];
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) pairs.push({ a: nodes[i], b: nodes[j], d: distBetweenMeters(nodes[i], nodes[j]) });
    }
    pairs.sort((p, q) => p.d - q.d);
    const next: AirportConnection[] = [];
    for (const p of pairs) {
      const ra = find(p.a.id);
      const rb = find(p.b.id);
      if (ra === rb) continue;
      parent.set(ra, rb);
      next.push(road(p.a.id, p.b.id));
    }
    for (const n of nodes) {
      const near = pairs.find(p => (p.a.id === n.id || p.b.id === n.id) && !hasRoad(next, p.a.id, p.b.id));
      if (near && near.d < 1200) next.push(road(near.a.id, near.b.id));
    }
    commit({ elements, connections: next });
    setMessage(`Дороги проложены автоматически: ${next.length} участков. Отменить — Ctrl+Z.`);
  };

  const replaceLayout = (next: Layout, note?: string, nextDecor?: AirfieldDecor) => {
    commit(next);
    setDecor(nextDecor);
    clearSelection();
    setRoadFromId(null);
    setMeasure(null);
    if (note) setMessage(note);
    // Новая схема — показать целиком
    requestAnimationFrame(() => fitTo(next.elements.length ? boundsOf(next.elements) : { x: 0, y: 0, w: FIELD_W, h: FIELD_H }));
  };

  const applyPreset = (id: string) => {
    const preset = AIRFIELD_PRESETS.find(p => p.id === id);
    if (!preset) return;
    replaceLayout({ elements: preset.elements, connections: preset.connections });
    setIsPresetOpen(false);
  };

  const handleExport = () => {
    const blob = new Blob([exportAirfieldJson({ ...layout, decor })], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lineops-polygon.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (file: File | undefined) => {
    if (!file) return;
    const result = parseAirfieldJson(await file.text());
    if (result.layout) replaceLayout(result.layout, `Схема загружена: ${result.layout.elements.filter(e => e.kind === 'STAND').length} стоянок.`, result.layout.decor);
    else setMessage(result.error || 'Не удалось прочитать файл.');
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleUnderlay = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const next = { src: String(reader.result), opacity: 0.45, visible: true };
      setUnderlay(next);
      setMessage('Подложка растянута на поле 4 × 2.8 км. Обведите по ней стоянки и дороги.');
      fitField();
    };
    reader.readAsDataURL(file);
    if (underlayRef.current) underlayRef.current.value = '';
  };

  useEffect(() => {
    try {
      if (underlay) localStorage.setItem(UNDERLAY_KEY, JSON.stringify(underlay));
      else localStorage.removeItem(UNDERLAY_KEY);
    } catch {
      // Большая картинка может не поместиться в хранилище — подложка живёт до закрытия вкладки
    }
  }, [underlay]);

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 4500);
    return () => clearTimeout(t);
  }, [message]);

  // ---------------------------------------------------------------------------
  // Мышь на холсте
  // ---------------------------------------------------------------------------
  const startPan = (e: React.PointerEvent) => {
    gestureRef.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  const onCanvasDown = (e: React.PointerEvent) => {
    if (e.button === 1 || e.button === 2 || (e.button === 0 && spaceRef.current)) {
      e.preventDefault();
      startPan(e);
      return;
    }
    if (e.button !== 0) return;
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    const raw = toMap(e);
    const p = snapPt(raw);
    setFocusIssueIds([]);

    if (tool === 'ROAD') {
      // Клик рядом с дорогой — перекрёсток с ней, по пустому месту — узел поворота
      const near = nearestConnection(raw, 12);
      if (near) {
        roadToConnection(near, raw);
        return;
      }
      if (!roadFromId) return;
      const wp = makeElement('WAYPOINT', p.x, p.y, elements);
      commit({ elements: [...elements, wp], connections: [...connections, road(roadFromId, wp.id)] });
      setRoadFromId(wp.id);
    } else if (tool === 'ROW') {
      rowRef.current = { a: p, b: p };
      setRowDraft(rowRef.current);
      gestureRef.current = { mode: 'row' };
    } else if (tool === 'MEASURE') {
      setMeasure({ a: p, b: p });
      gestureRef.current = { mode: 'measure' };
    } else if (tool !== 'SELECT') {
      const el = makeElement(tool, p.x, p.y, elements);
      commit({ elements: [...elements, el], connections });
      setSelection([el.id]);
      setSelectedConnId(null);
    } else {
      if (!e.shiftKey) clearSelection();
      bandRef.current = { a: raw, b: raw };
      setBand(bandRef.current);
      gestureRef.current = { mode: 'band', additive: e.shiftKey };
    }
  };

  const onElementDown = (e: React.PointerEvent, item: AirportElement) => {
    if (e.button !== 0 || spaceRef.current) return;
    e.stopPropagation();
    setSelectedConnId(null);
    setFocusIssueIds([]);

    if (tool === 'ROAD') {
      if (isLandmark(item)) {
        setMessage('Дороги ведут к стоянкам, базам и автопаркам. Терминал и ВПП — ориентиры.');
        return;
      }
      if (!roadFromId) setRoadFromId(item.id);
      else if (roadFromId === item.id) setRoadFromId(null);
      else {
        if (!hasRoad(connections, roadFromId, item.id)) commit({ elements, connections: [...connections, road(roadFromId, item.id)] });
        setRoadFromId(item.id);
      }
      return;
    }
    if (tool === 'MEASURE' || tool === 'ROW') {
      onCanvasDown(e);
      return;
    }

    let ids: string[];
    if (e.shiftKey) {
      ids = selSet.has(item.id) ? selection.filter(id => id !== item.id) : [...selection, item.id];
      setSelection(ids);
      if (!ids.includes(item.id)) return;
    } else {
      ids = selSet.has(item.id) ? selection : [item.id];
      setSelection(ids);
    }
    if (tool !== 'SELECT') setTool('SELECT');
    gestureRef.current = { mode: 'move', ids, start: toMap(e), anchor: { x: item.x, y: item.y }, base: elements, moved: false };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  /** Ближайшая дорога в пределах maxPx экранных пикселей от точки (проценты карты) */
  const nearestConnection = (p: Pt, maxPx: number): AirportConnection | null => {
    let best: AirportConnection | null = null;
    let bestD = maxPx / viewRef.current.s;
    const qx = px(p.x), qy = py(p.y);
    for (const c of layoutRef.current.connections) {
      const a = byId.get(c.from as string);
      const b = byId.get(c.to as string);
      if (!a || !b) continue;
      const ax = px(a.x), ay = py(a.y), bx = px(b.x), by = py(b.y);
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((qx - ax) * (bx - ax) + (qy - ay) * (by - ay)) / len2)) : 0;
      const d = Math.hypot(qx - (ax + t * (bx - ax)), qy - (ay + t * (by - ay)));
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  };

  /** Врезка: дорога делится узлом в точке клика и соединяется с началом цепочки */
  const roadToConnection = (c: AirportConnection, p: Pt) => {
    const split = splitConnection(layoutRef.current, c.id, p);
    if (!split) return;
    const next = split.layout;
    if (roadFromId && roadFromId !== split.nodeId) next.connections = [...next.connections, road(roadFromId, split.nodeId)];
    commit(next);
    setRoadFromId(split.nodeId);
    if (roadFromId) setMessage('Перекрёсток с дорогой создан.');
  };

  const onConnDown = (e: React.PointerEvent, c: AirportConnection) => {
    if (e.button !== 0 || spaceRef.current) return;
    e.stopPropagation();
    if (tool === 'ROAD') {
      roadToConnection(c, toMap(e));
      return;
    }
    if (tool !== 'SELECT') return;
    setSelectedConnId(c.id);
    setSelection([]);
  };

  const onResizeDown = (e: React.PointerEvent, item: AirportElement) => {
    e.stopPropagation();
    gestureRef.current = { mode: 'resize', id: item.id, moved: false };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const g = gestureRef.current;
    if (g?.mode === 'pan') {
      const v = viewRef.current;
      setView({ ...v, x: g.vx - (e.clientX - g.sx) / v.s, y: g.vy - (e.clientY - g.sy) / v.s });
      return;
    }
    const p = toMap(e);
    setCursor(p);
    if (!g) return;
    if (g.mode === 'move') {
      // Привязка — по тащимому объекту, остальные сдвигаются на ту же величину
      const target = snapPt({ x: g.anchor.x + (p.x - g.start.x), y: g.anchor.y + (p.y - g.start.y) });
      const dx = target.x - g.anchor.x;
      const dy = target.y - g.anchor.y;
      if (!g.moved && Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;
      if (!g.moved) {
        checkpoint();
        g.moved = true;
      }
      setLayout(prev => ({ ...prev, elements: moveElements(g.base, g.ids, dx, dy) }));
    } else if (g.mode === 'resize') {
      const el = layoutRef.current.elements.find(x => x.id === g.id);
      if (!el) return;
      if (!g.moved) {
        checkpoint();
        g.moved = true;
      }
      const sp = snapPt(p);
      updateElement(g.id, {
        width: Math.max(2, Math.min(100, Math.round(Math.abs(sp.x - el.x) * 2 * 10) / 10)),
        height: Math.max(1.5, Math.min(100, Math.round(Math.abs(sp.y - el.y) * 2 * 10) / 10))
      });
    } else if (g.mode === 'band' && bandRef.current) {
      bandRef.current = { ...bandRef.current, b: p };
      setBand(bandRef.current);
    } else if (g.mode === 'row' && rowRef.current) {
      rowRef.current = { ...rowRef.current, b: snapPt(p) };
      setRowDraft(rowRef.current);
    } else if (g.mode === 'measure') {
      setMeasure(m => (m ? { ...m, b: snapPt(p) } : m));
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const g = gestureRef.current;
    gestureRef.current = null;
    if (!g) return;
    if (g.mode === 'band' && bandRef.current) {
      const fin = { ...bandRef.current, b: toMap(e) };
      const x1 = Math.min(fin.a.x, fin.b.x), x2 = Math.max(fin.a.x, fin.b.x);
      const y1 = Math.min(fin.a.y, fin.b.y), y2 = Math.max(fin.a.y, fin.b.y);
      if (x2 - x1 > 0.3 || y2 - y1 > 0.3) {
        const inside = layoutRef.current.elements.filter(el => el.x >= x1 && el.x <= x2 && el.y >= y1 && el.y <= y2).map(el => el.id);
        setSelection(s => (g.additive ? [...new Set([...s, ...inside])] : inside));
      }
      bandRef.current = null;
      setBand(null);
    } else if (g.mode === 'row' && rowRef.current) {
      const fin = { ...rowRef.current, b: snapPt(toMap(e)) };
      const cur = layoutRef.current;
      if (distBetweenMeters(fin.a, fin.b) >= 40) {
        const row = standRow(fin.a, fin.b, rowSpacing, cur.elements, rowAircraft);
        commit({ elements: [...cur.elements, ...row.elements], connections: [...cur.connections, ...row.connections] });
        setSelection(row.elements.map(el => el.id));
        setMessage(`Ряд из ${row.elements.length} стоянок: ${row.elements[0].label}–${row.elements[row.elements.length - 1].label}. Соедините его дорогой с базой.`);
      }
      rowRef.current = null;
      setRowDraft(null);
    } else if (g.mode === 'measure') {
      setMeasure(m => (m ? { ...m, b: snapPt(toMap(e)) } : m));
    }
  };

  // ---------------------------------------------------------------------------
  // Клавиатура
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      if (e.code === 'Space') {
        spaceRef.current = true;
        e.preventDefault();
        return;
      }
      if (mod && (key === 'z' || key === 'я')) {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
      } else if (mod && (key === 'y' || key === 'н')) {
        e.preventDefault();
        redo();
      } else if (mod && (key === 'c' || key === 'с')) {
        if (copySelection()) setMessage(`Скопировано объектов: ${selection.length}.`);
      } else if (mod && (key === 'v' || key === 'м')) {
        e.preventDefault();
        paste();
      } else if (mod && (key === 'd' || key === 'в')) {
        e.preventDefault();
        duplicate();
      } else if (mod && (key === 'a' || key === 'ф')) {
        e.preventDefault();
        setSelection(elements.map(el => el.id));
      } else if (e.key === 'Escape') {
        if (isHelpOpen) setIsHelpOpen(false);
        else if (roadFromId) setRoadFromId(null);
        else if (measure) setMeasure(null);
        else if (tool !== 'SELECT') setTool('SELECT');
        else clearSelection();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        removeSelection();
      } else if (e.key.startsWith('Arrow') && selection.length > 0) {
        e.preventDefault();
        const step = (snapStep || 10) * (e.shiftKey ? 4 : 1);
        nudge(e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0);
      } else if (mod) {
        return;
      } else if (key === 'v' || key === 'м') {
        setTool('SELECT');
        setRoadFromId(null);
      } else if (key === 'r' || key === 'к') {
        setTool('ROAD');
        const s = selection.length === 1 ? byId.get(selection[0]) : null;
        setRoadFromId(s && !isLandmark(s) ? s.id : null);
      } else if (key === 't' || key === 'е' || e.key === '7') {
        setTool('ROW');
      } else if (key === 'm' || key === 'ь' || e.key === '8') {
        setTool('MEASURE');
      } else if (e.key === '0' || key === 'f' || key === 'а') {
        fitAll();
      } else if (key === 'a' || key === 'ф') {
        setShowAccess(v => !v);
      } else if (e.key === '?' || e.key === ',') {
        setIsHelpOpen(v => !v);
      } else if (e.key === '+' || e.key === '=') {
        zoomAt(size.w / 2, size.h / 2, 1.25);
      } else if (e.key === '-') {
        zoomAt(size.w / 2, size.h / 2, 0.8);
      } else {
        const objTool = OBJECT_TOOLS.find(t => t.key === e.key || (t.kind === 'GEO_ANCHOR' && (key === 'g' || key === 'п')));
        if (objTool) {
          setTool(objTool.kind);
          setRoadFromId(null);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      spaceRef.current = false;
      // Иначе браузер «нажмёт» кнопку, на которой остался фокус
      const tag = document.activeElement?.tagName.toLowerCase();
      if (tag !== 'input' && tag !== 'textarea') e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [tool, roadFromId, selection, measure, isHelpOpen, elements, byId, snapStep, size, undo, redo, removeSelection, copySelection, paste, duplicate, nudge, fitAll, zoomAt]);

  // ---------------------------------------------------------------------------
  // Подсказка текущего шага
  // ---------------------------------------------------------------------------
  const hint = tool === 'ROAD'
    ? roadFrom
      ? `Дорога от «${roadFrom.label || 'узла'}»: кликните объект, пустое место (поворот) или другую дорогу (перекрёсток). Esc — закончить.`
      : 'Дорога: кликните объект, от которого она начинается.'
    : tool === 'ROW'
      ? `Ряд стоянок: протяните мышью линию ряда. Шаг ${rowSpacing} м.`
      : tool === 'MEASURE'
        ? 'Линейка: протяните мышью — расстояние и время в пути.'
        : tool !== 'SELECT'
          ? `${KIND_NAME[tool]}: кликните место на схеме. Esc — закончить.`
          : selection.length > 1
            ? `Выбрано объектов: ${selection.length}. Перетаскивайте группу, стрелки — сдвиг, Ctrl+D — копия.`
            : selected || selectedConn
              ? 'Свойства выбранного — справа. Delete — удалить.'
              : 'Клик — выбрать, рамка — выбрать несколько. Колесо — масштаб, средняя кнопка или пробел — прокрутка.';

  const connLength = (c: AirportConnection) => {
    const a = byId.get(c.from as string);
    const b = byId.get(c.to as string);
    return a && b ? distBetweenMeters(a, b) : 0;
  };

  // ---------------------------------------------------------------------------
  // Отрисовка
  // ---------------------------------------------------------------------------
  const s = view.s;
  const vbW = size.w / s || FIELD_W;
  const vbH = size.h / s || FIELD_H;
  /** Логическая величина, видимая на экране как n пикселей */
  const scr = (n: number) => n / s;

  const renderElement = (item: AirportElement) => {
    const { w, h } = sizeOf(item);
    const isSel = selSet.has(item.id);
    const isFrom = roadFromId === item.id;
    const isFocus = focusIssueIds.includes(item.id);
    const problem = errorIds.has(item.id) ? 'var(--danger)' : warnIds.has(item.id) ? 'var(--warn)' : null;
    const color = KIND_COLOR[item.kind];
    const stroke = isSel || isFrom ? 'var(--accent)' : problem || color;
    const access = item.kind === 'STAND' ? report.standAccess[item.id] : undefined;
    const accessBand = showAccess && item.kind === 'STAND' ? walkBand(accessDist?.get(item.id)) : null;

    return (
      <g
        key={item.id}
        transform={`translate(${px(item.x)} ${py(item.y)})`}
        onPointerDown={e => onElementDown(e, item)}
        style={{ cursor: tool === 'SELECT' ? 'move' : 'pointer' }}
      >
        {(isSel || isFrom || isFocus) && (
          <rect x={-w / 2 - scr(5)} y={-h / 2 - scr(5)} width={w + scr(10)} height={h + scr(10)} rx={scr(6)} fill="none"
            stroke={isFocus && !isSel ? (problem || 'var(--accent)') : 'var(--accent)'} strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeDasharray="4 4" />
        )}
        {item.kind === 'GEO_ANCHOR' ? (
          <>
            <circle r={8} fill="var(--surface)" stroke={stroke} strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <path d="M -12 0 H 12 M 0 -12 V 12" stroke={stroke} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
            <text textAnchor="middle" y={22} fontSize="10" fontWeight="600" fill={item.lat === undefined ? 'var(--warn)' : 'var(--text-2)'} paintOrder="stroke" stroke="var(--surface)" strokeWidth="3">{item.lat === undefined ? 'нет координат' : item.label}</text>
          </>
        ) : item.kind === 'WAYPOINT' ? (
          <circle r={isSel || isFrom ? 5.5 : 4} fill="var(--surface)" stroke={stroke} strokeWidth={2} vectorEffect="non-scaling-stroke" />
        ) : item.kind === 'RUNWAY' ? (
          <>
            <rect x={-w / 2} y={-h / 2} width={w} height={h} rx="2" fill="var(--surface-3)" stroke={stroke} strokeWidth={isSel ? 2 : 1} vectorEffect="non-scaling-stroke" />
            <line x1={-w / 2 + 30} x2={w / 2 - 30} y1="0" y2="0" stroke="var(--text-3)" strokeWidth="1.2" strokeDasharray="12 9" />
            <text textAnchor="middle" y={-h / 2 - 6} fontSize="11" fontWeight="600" fill="var(--text-3)" paintOrder="stroke" stroke="var(--surface)" strokeWidth={3}>{item.label}</text>
          </>
        ) : (
          <>
            {/* Непрозрачная подложка: дорога не должна просвечивать сквозь объект */}
            <rect x={-w / 2} y={-h / 2} width={w} height={h} rx="5" fill="var(--surface)" />
            <rect x={-w / 2} y={-h / 2} width={w} height={h} rx="5"
              fill={item.kind === 'TERMINAL' ? 'var(--surface-3)' : item.kind === 'HANGAR' ? 'var(--kind-hangar-soft)' : accessBand ? `${BAND_COLOR[accessBand]}22` : 'var(--surface-2)'}
              stroke={accessBand && !isSel ? BAND_COLOR[accessBand] : stroke}
              strokeDasharray={item.kind === 'PARKING' ? '5 4' : undefined}
              strokeWidth={isSel || isFrom || problem || accessBand ? 2.2 : 1.4} vectorEffect="non-scaling-stroke" />
          </>
        )}

        {item.kind === 'STAND' && (
          <>
            <text textAnchor="middle" y={denseLayout ? 4 : -2} fontSize={denseLayout ? 11 : 14} fontWeight="700" fill="var(--text)" className="num">{item.label}</text>
            {!denseLayout && <text textAnchor="middle" y="11" fontSize="8.5" fill="var(--text-3)">{(item.aircraftType || '').replace(/^(Airbus|Boeing)\s/, '')}</text>}
            {(!denseLayout || isSel || showAccess) && (showAccess ? accessDist?.get(item.id) != null : !!access) && (
              <text textAnchor="middle" y={h / 2 + 12} fontSize="9.5" className="num" paintOrder="stroke" stroke="var(--surface)" strokeWidth={3} strokeLinejoin="round"
                fill={showAccess ? BAND_COLOR[accessBand!] : access!.driveMin > 15 ? 'var(--danger)' : access!.walkMin > 15 ? 'var(--warn)' : 'var(--text-3)'}>
                {showAccess ? `${walkMin(accessDist!.get(item.id)!).toFixed(1)} мин пешком` : fmtMeters(access!.meters)}
              </text>
            )}
          </>
        )}
        {item.kind === 'DUTY_STATION' && (
          <text textAnchor="middle" y="4" fontSize="10.5" fontWeight="700" fill="var(--text)" className="num">{item.label || 'ПТО'}</text>
        )}
        {item.kind === 'STORE' && (
          <text textAnchor="middle" y={4} fontSize="10.5" fontWeight="700" fill="var(--text)">{item.label} · {item.shuttles ?? 1}</text>
        )}
        {(item.kind === 'PARKING' || item.kind === 'HANGAR' || item.kind === 'TERMINAL') && (
          <text textAnchor="middle" y={4} fontSize="11" fontWeight="600" fill={item.kind === 'HANGAR' ? 'var(--kind-hangar-text)' : item.kind === 'TERMINAL' ? 'var(--text-3)' : 'var(--text-2)'}>
            {item.label}
          </text>
        )}

        {/* Ручки размера: тянуть за угол, центр остаётся на месте */}
        {selected?.id === item.id && RESIZABLE.includes(item.kind) && tool === 'SELECT' && (
          [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => (
            <rect
              key={`${sx}${sy}`}
              x={(sx * w) / 2 - scr(5)}
              y={(sy * h) / 2 - scr(5)}
              width={scr(10)}
              height={scr(10)}
              fill="var(--surface)"
              stroke="var(--accent)"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
              style={{ cursor: sx === sy ? 'nwse-resize' : 'nesw-resize' }}
              onPointerDown={e => onResizeDown(e, item)}
            />
          ))
        )}
      </g>
    );
  };

  denseLayout = report.stands > 40;
  const readiness: { label: string; value?: string; state: 'ok' | 'bad' | 'none'; hint: string; tool?: Tool }[] = [
    { label: 'Стоянки', value: report.stands ? String(report.stands) : '', state: report.stands ? 'ok' : 'bad', hint: 'Куда вызывают бригаду', tool: 'STAND' },
    { label: 'Базы смены', value: report.bases ? String(report.bases) : '', state: report.bases ? 'ok' : 'bad', hint: 'Где дежурят сотрудники: пункт ПТО или ангар', tool: 'DUTY_STATION' },
    { label: 'Дороги', value: report.roadMeters ? fmtMeters(report.roadMeters) : '', state: report.ready && report.roadMeters ? 'ok' : report.roadMeters ? 'bad' : 'bad', hint: 'До каждой стоянки должна быть дорога от базы', tool: 'ROAD' },
    { label: 'Автопарк', value: report.parkings ? String(report.parkings) : '', state: report.parkings ? 'ok' : 'none', hint: 'Необязательно: общий пул машин и спецтехники', tool: 'PARKING' },
    { label: 'Склад ЗИП', value: report.stores ? `${report.stores}, шаттлов ${report.shuttles}` : '', state: report.stores ? 'ok' : 'none', hint: 'Необязательно: без склада детали на этой схеме не считаются', tool: 'STORE' },
    { label: 'GPS', value: '', state: report.geoReady ? 'ok' : 'none', hint: 'Необязательно: две метки с координатами, и телефоны инженеров покажут настоящие точки', tool: 'GEO_ANCHOR' }
  ];
  const errors = report.issues.filter(i => i.level === 'error');
  const warnings = report.issues.filter(i => i.level === 'warning');
  const ghostKind = tool !== 'SELECT' && tool !== 'ROAD' && tool !== 'ROW' && tool !== 'MEASURE' ? tool : null;
  const gridMinor = s > 1.6;

  // Ряд стоянок: предпросмотр положения
  const rowPreview = useMemo(() => {
    if (!rowDraft || distBetweenMeters(rowDraft.a, rowDraft.b) < 40) return null;
    return standRow(rowDraft.a, rowDraft.b, rowSpacing, elements, rowAircraft).elements;
  }, [rowDraft, rowSpacing, elements, rowAircraft]);

  const measureM = measure ? distBetweenMeters(measure.a, measure.b) : 0;
  const cursorSnap = cursor ? snapPt(cursor) : null;

  const toolBtn = (id: Tool, icon: React.ReactNode, label: string, key: string, title: string) => (
    <button
      key={id}
      className={`ui-btn w-full justify-start ${tool === id ? 'ui-btn-active' : ''}`}
      onClick={() => { setTool(id); setRoadFromId(null); }}
      title={title}
    >
      {icon} <span className="flex-1 text-left">{label}</span> <kbd className="num text-[11px]" style={{ color: 'var(--text-3)' }}>{key}</kbd>
    </button>
  );

  return (
    <div className="absolute inset-0 z-40 flex flex-col select-none" style={{ background: 'var(--bg)' }}>
      {/* Верхняя панель: откуда схема, правка, запуск */}
      <div className="h-14 shrink-0 px-3 flex items-center gap-2 border-b" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <div className="min-w-0 mr-2 flex-1">
          <div className="text-[14px] font-bold leading-tight">Конструктор аэропорта</div>
          <div className="text-[12px] truncate" style={{ color: 'var(--text-3)' }}>{hint}</div>
        </div>

        <div className="relative">
          <button className={`ui-btn ${isPresetOpen ? 'ui-btn-active' : ''}`} onClick={() => setIsPresetOpen(v => !v)} title="С чего начать схему" aria-expanded={isPresetOpen}>
            <LayoutTemplate className="w-4 h-4" /> Начать с <ChevronDown className="w-3.5 h-3.5" />
          </button>
          {isPresetOpen && (
            <div className="ui-panel absolute top-full right-0 mt-2 w-[340px] p-1.5 z-50">
              <button onClick={() => { const svo = svoAsLayout(); replaceLayout(svo, `Шереметьево загружено: ${svo.elements.filter(e => e.kind === 'STAND').length} стоянок. Правьте и запускайте.`); setIsPresetOpen(false); }} className="w-full px-2.5 py-2 rounded-lg text-left cursor-pointer hover:bg-[var(--surface-2)]">
                <span className="block text-[13px] font-semibold">Шереметьево</span>
                <span className="block text-[12px]" style={{ color: 'var(--text-3)' }}>Действующая схема со складами и GPS: основа для своих правок</span>
              </button>
              {AIRFIELD_PRESETS.map(p => (
                <button key={p.id} onClick={() => applyPreset(p.id)} className="w-full px-2.5 py-2 rounded-lg text-left cursor-pointer hover:bg-[var(--surface-2)]">
                  <span className="block text-[13px] font-semibold">{p.label}</span>
                  <span className="block text-[12px]" style={{ color: 'var(--text-3)' }}>{p.description}</span>
                </button>
              ))}
              <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
              <button onClick={() => { setIsPresetOpen(false); fileRef.current?.click(); }} className="w-full px-2.5 py-2 rounded-lg text-left cursor-pointer hover:bg-[var(--surface-2)] flex items-center gap-2 text-[13px]"><Upload className="w-4 h-4" /> Файл схемы .json</button>
              <button onClick={() => { setIsPresetOpen(false); underlayRef.current?.click(); }} className="w-full px-2.5 py-2 rounded-lg text-left cursor-pointer hover:bg-[var(--surface-2)] flex items-center gap-2 text-[13px]"><ImagePlus className="w-4 h-4" /> Подложка: картинка схемы, чтобы обвести</button>
            </div>
          )}
        </div>
        <IcaoImport
          onImported={(model, openOnMap) => {
            const layoutNext = { elements: model.elements, connections: model.connections };
            replaceLayout(layoutNext, `Загружено: ${model.report.name} (${[model.report.icao, model.report.iata].filter(Boolean).join(' / ')}) — ${model.report.counts.stands} стоянок, ${model.report.counts.roadKm} км дорог.`, model.decor);
            if (openOnMap) onApply(model.elements, model.connections, model.decor);
          }}
        />
        <input ref={underlayRef} type="file" accept="image/*" className="hidden" onChange={e => handleUnderlay(e.target.files?.[0])} />
        <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={e => handleImport(e.target.files?.[0])} />

        <div className="w-px h-6" style={{ background: 'var(--border)' }} />
        <button className="ui-btn ui-btn-icon" onClick={undo} disabled={undoRef.current.length === 0} title="Отменить (Ctrl+Z)" aria-label="Отменить"><Undo2 className="w-4 h-4" /></button>
        <button className="ui-btn ui-btn-icon" onClick={redo} disabled={redoRef.current.length === 0} title="Повторить (Ctrl+Shift+Z)" aria-label="Повторить"><Redo2 className="w-4 h-4" /></button>
        <button className="ui-btn ui-btn-icon" onClick={handleExport} title="Сохранить схему в файл .json" aria-label="Сохранить схему"><Download className="w-4 h-4" /></button>
        <button className="ui-btn ui-btn-icon ui-btn-danger" onClick={() => replaceLayout({ elements: [], connections: [] })} disabled={elements.length === 0} title="Очистить схему" aria-label="Очистить схему"><Trash2 className="w-4 h-4" /></button>

        <div className="w-px h-6" style={{ background: 'var(--border)' }} />
        <button
          className="ui-btn ui-btn-primary"
          disabled={!report.ready}
          onClick={() => onApply(elements, connections, decor)}
          title={report.ready ? 'Сделать схему активным аэродромом и расставить смену' : 'Сначала исправьте ошибки схемы: вкладка «Проверка»'}
        >
          <Play className="w-4 h-4" /> Запустить смену
        </button>
        <div className="relative">
          <button className="ui-btn ui-btn-icon" onClick={() => (isDirty ? setConfirmClose(true) : onClose())} title="Закрыть конструктор" aria-label="Закрыть конструктор"><X className="w-4 h-4" /></button>
          {confirmClose && (
            <div className="ui-panel absolute top-full right-0 mt-2 w-[260px] p-3 z-50">
              <div className="text-[13px] font-semibold">Закрыть без запуска?</div>
              <div className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>Изменения схемы не попадут на карту.</div>
              <div className="flex gap-2 mt-3">
                <button className="ui-btn ui-btn-sm flex-1" onClick={() => setConfirmClose(false)}>Остаться</button>
                <button className="ui-btn ui-btn-sm ui-btn-danger flex-1" onClick={onClose}>Закрыть</button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Что уже есть на схеме: путь от пустого поля до работающей смены */}
      <div className="shrink-0 px-3 py-1.5 flex items-center gap-1.5 border-b overflow-x-auto" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        {readiness.map(step => (
          <button
            key={step.label}
            className="ui-btn ui-btn-sm shrink-0"
            style={step.state === 'bad' ? { borderColor: 'var(--danger)' } : undefined}
            title={step.hint}
            onClick={() => { if (step.tool) { setTool(step.tool); setRoadFromId(null); } else { setPanel('CHECK'); } }}
          >
            {step.state === 'ok' ? <CheckCircle2 className="w-3.5 h-3.5" style={{ color: 'var(--ok)' }} />
              : step.state === 'bad' ? <AlertCircle className="w-3.5 h-3.5" style={{ color: 'var(--danger)' }} />
              : <span className="w-3.5 h-3.5 rounded-full border" style={{ borderColor: 'var(--border-strong)' }} />}
            {step.label}{step.value ? <span className="num" style={{ color: 'var(--text-3)' }}>{step.value}</span> : null}
          </button>
        ))}
      </div>

      <div className="flex-1 min-h-0 flex">
        {/* Инструменты: узкая колонка, у каждого значок и подпись */}
        <aside className="w-[86px] shrink-0 py-2 px-1.5 border-r overflow-y-auto" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          {([
            ['SELECT', <MousePointer2 key="s" className="w-4 h-4" />, 'Выбор', 'Выбор, рамка, перемещение (V)'],
            ['ROAD', <Route key="r" className="w-4 h-4" />, 'Дорога', 'Дорога цепочкой кликов; клик по дороге — перекрёсток (R)'],
            ['ROW', <Rows3 key="t" className="w-4 h-4" />, 'Ряд', 'Протянуть линию: стоянки с шагом и дорога между ними (T)'],
            ['MEASURE', <Ruler key="m" className="w-4 h-4" />, 'Линейка', 'Расстояние и время пешком и на машине (M)']
          ] as [Tool, React.ReactNode, string, string][]).map(([id, icon, label, title]) => (
            <button key={id} className={`ui-btn w-full !h-auto flex-col gap-0.5 py-1.5 !px-0.5 text-[11px] mb-1 ${tool === id ? 'ui-btn-active' : ''}`} title={title} onClick={() => { setTool(id); setRoadFromId(null); }}>{icon}{label}</button>
          ))}
          <div className="my-2 border-t" style={{ borderColor: 'var(--border)' }} />
          {OBJECT_TOOLS.map(t => (
            <button key={t.kind} className={`ui-btn w-full !h-auto flex-col gap-0.5 py-1.5 !px-0.5 text-[11px] mb-1 leading-tight ${tool === t.kind ? 'ui-btn-active' : ''}`} title={`${t.hint} (${t.key})`} onClick={() => { setTool(t.kind); setRoadFromId(null); }}>
              <span style={{ color: tool === t.kind ? undefined : KIND_COLOR[t.kind] }}>{t.icon}</span>{t.label}
            </button>
          ))}
          <div className="my-2 border-t" style={{ borderColor: 'var(--border)' }} />
          <button className="ui-btn w-full !h-auto flex-col gap-0.5 py-1.5 !px-0.5 text-[11px] mb-1 leading-tight" onClick={autoConnect} title="Проложить дороги между всеми объектами (заменит текущие дороги)"><Wand2 className="w-4 h-4" />Дороги сами</button>
          <button className={`ui-btn w-full !h-auto flex-col gap-0.5 py-1.5 !px-0.5 text-[11px] mb-1 ${showAccess ? 'ui-btn-active' : ''}`} onClick={() => setShowAccess(v => !v)} title="Время пешком от ближайшей базы цветом на дорогах (A)"><Footprints className="w-4 h-4" />Пешком</button>
          <button className="ui-btn w-full !h-auto flex-col gap-0.5 py-1.5 !px-0.5 text-[11px]" onClick={() => setIsHelpOpen(v => !v)} title="Горячие клавиши"><Keyboard className="w-4 h-4" />Клавиши</button>
        </aside>

        {/* Холст */}
        <div
          ref={wrapRef}
          className="flex-1 min-w-0 relative overflow-hidden"
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={() => setCursor(null)}
          onContextMenu={e => e.preventDefault()}
        >
          <svg
            className="absolute inset-0 w-full h-full"
            viewBox={`${view.x} ${view.y} ${vbW} ${vbH}`}
            preserveAspectRatio="none"
            style={{ cursor: spaceRef.current ? 'grab' : tool === 'SELECT' ? 'default' : 'crosshair', touchAction: 'none' }}
            onPointerDown={onCanvasDown}
          >
            <defs>
              <pattern id="builder-grid-minor" width="6.25" height="6.25" patternUnits="userSpaceOnUse">
                <path d="M 6.25 0 L 0 0 0 6.25" fill="none" stroke="var(--border)" strokeWidth={0.5} vectorEffect="non-scaling-stroke" opacity="0.55" />
              </pattern>
              <pattern id="builder-grid" width="25" height="25" patternUnits="userSpaceOnUse">
                <path d="M 25 0 L 0 0 0 25" fill="none" stroke="var(--border-strong)" strokeWidth={0.8} vectorEffect="non-scaling-stroke" opacity="0.7" />
              </pattern>
            </defs>

            {/* Поле 4 × 2.8 км */}
            <rect x="0" y="0" width={FIELD_W} height={FIELD_H} fill="var(--surface)" stroke="var(--border-strong)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            {underlay?.visible && (
              <image href={underlay.src} x="0" y="0" width={FIELD_W} height={FIELD_H} preserveAspectRatio="xMidYMid meet" opacity={underlay.opacity} pointerEvents="none" />
            )}
            {gridMinor && <rect x="0" y="0" width={FIELD_W} height={FIELD_H} fill="url(#builder-grid-minor)" pointerEvents="none" />}
            <rect x="0" y="0" width={FIELD_W} height={FIELD_H} fill="url(#builder-grid)" pointerEvents="none" />

            {/* Дороги */}
            {connections.map(c => {
              const a = byId.get(c.from as string);
              const b = byId.get(c.to as string);
              if (!a || !b) return null;
              const isSel = selectedConnId === c.id;
              const bandColor = showAccess && !c.closed
                ? BAND_COLOR[walkBand(Math.max(accessDist?.get(a.id) ?? Infinity, accessDist?.get(b.id) ?? Infinity) === Infinity ? undefined : Math.max(accessDist!.get(a.id)!, accessDist!.get(b.id)!))]
                : null;
              return (
                <g key={c.id} style={{ cursor: tool === 'ROAD' ? 'copy' : 'pointer' }} onPointerDown={e => onConnDown(e, c)}>
                  <line x1={px(a.x)} y1={py(a.y)} x2={px(b.x)} y2={py(b.y)} stroke="transparent" strokeWidth={14} vectorEffect="non-scaling-stroke" />
                  <line x1={px(a.x)} y1={py(a.y)} x2={px(b.x)} y2={py(b.y)} stroke="var(--border-strong)" strokeWidth={8} strokeLinecap="round" />
                  <line
                    x1={px(a.x)} y1={py(a.y)} x2={px(b.x)} y2={py(b.y)}
                    stroke={isSel ? 'var(--accent)' : c.closed ? '#fb923c' : bandColor ?? 'var(--text-3)'}
                    strokeWidth={isSel ? 5.5 : 4.5}
                    strokeDasharray={c.closed ? '4 6' : undefined}
                    strokeLinecap="round"
                  />
                </g>
              );
            })}

            {/* Направляющая прокладываемой дороги */}
            {tool === 'ROAD' && roadFrom && cursorSnap && (
              <g pointerEvents="none">
                <line x1={px(roadFrom.x)} y1={py(roadFrom.y)} x2={px(cursorSnap.x)} y2={py(cursorSnap.y)}
                  stroke="var(--accent)" strokeWidth={2.5} vectorEffect="non-scaling-stroke" strokeDasharray="6 6" strokeLinecap="round" />
                <text x={px(cursorSnap.x) + scr(10)} y={py(cursorSnap.y) - scr(10)} fontSize={scr(12)} className="num" fill="var(--accent-text)">
                  {fmtMeters(distBetweenMeters(roadFrom, cursorSnap))}
                </text>
              </g>
            )}

            {/* Объекты: сначала ориентиры, поверх — стоянки, базы и узлы */}
            {elements.filter(e => e.kind === 'RUNWAY' || e.kind === 'TERMINAL').map(renderElement)}
            {elements.filter(e => e.kind !== 'RUNWAY' && e.kind !== 'TERMINAL').map(renderElement)}

            {/* Контур размещаемого объекта */}
            {ghostKind && cursorSnap && (() => {
              const { w, h } = sizeOf({ kind: ghostKind, ...DEFAULT_SIZE[ghostKind] });
              return (
                <rect x={px(cursorSnap.x) - w / 2} y={py(cursorSnap.y) - h / 2} width={w} height={h} rx="5"
                  fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeDasharray="5 4" pointerEvents="none" />
              );
            })()}

            {/* Предпросмотр ряда стоянок */}
            {rowDraft && (
              <g pointerEvents="none">
                <line x1={px(rowDraft.a.x)} y1={py(rowDraft.a.y)} x2={px(rowDraft.b.x)} y2={py(rowDraft.b.y)} stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeDasharray="6 5" />
                {rowPreview?.map(st => (
                  <rect key={st.id} x={px(st.x) - 28} y={py(st.y) - 17} width={56} height={34} rx="5" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                ))}
                <text x={px(rowDraft.b.x) + scr(12)} y={py(rowDraft.b.y) - scr(12)} fontSize={scr(13)} fontWeight="700" fill="var(--accent-text)">
                  {standRowCount(rowDraft.a, rowDraft.b, rowSpacing)} стоянок · {fmtMeters(distBetweenMeters(rowDraft.a, rowDraft.b))}
                </text>
              </g>
            )}

            {/* Линейка */}
            {measure && measureM > 0 && (
              <g pointerEvents="none">
                <line x1={px(measure.a.x)} y1={py(measure.a.y)} x2={px(measure.b.x)} y2={py(measure.b.y)} stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                <circle cx={px(measure.a.x)} cy={py(measure.a.y)} r={scr(4)} fill="var(--accent)" />
                <circle cx={px(measure.b.x)} cy={py(measure.b.y)} r={scr(4)} fill="var(--accent)" />
                <g transform={`translate(${px((measure.a.x + measure.b.x) / 2)} ${py((measure.a.y + measure.b.y) / 2) - scr(14)}) scale(${1 / s})`}>
                  <rect x={-118} y={-30} width={236} height={42} rx={8} fill="var(--surface)" stroke="var(--accent)" />
                  <text textAnchor="middle" y={-13} fontSize={13} fontWeight={700} fill="var(--text)" className="num">{fmtMeters(measureM)}</text>
                  <text textAnchor="middle" y={3} fontSize={11} fill="var(--text-2)" className="num">
                    пешком {walkMin(measureM).toFixed(1)} мин · машина {driveMin(measureM).toFixed(1)} мин
                  </text>
                </g>
              </g>
            )}

            {/* Рамка выделения */}
            {band && (
              <rect
                x={px(Math.min(band.a.x, band.b.x))} y={py(Math.min(band.a.y, band.b.y))}
                width={Math.abs(px(band.b.x) - px(band.a.x))} height={Math.abs(py(band.b.y) - py(band.a.y))}
                fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth={1} vectorEffect="non-scaling-stroke" strokeDasharray="4 3" pointerEvents="none"
              />
            )}
          </svg>

          {/* Настройки ряда стоянок, подложка и легенда доступности поверх холста */}
          <div className="absolute left-3 top-3 w-[210px] space-y-2" onPointerDown={e => e.stopPropagation()}>
            {tool === 'ROW' && (
              <div className="ui-panel p-2.5 space-y-2">
                <label className="block text-[12px]" style={{ color: 'var(--text-2)' }}>
                  Шаг между стоянками
                  <select className="ui-input mt-1" value={rowSpacing} onChange={e => setRowSpacing(Number(e.target.value))}>
                    {ROW_SPACINGS.map(v => <option key={v} value={v}>{v} м</option>)}
                  </select>
                </label>
                <label className="block text-[12px]" style={{ color: 'var(--text-2)' }}>
                  Тип ВС
                  <select className="ui-input mt-1" value={rowAircraft} onChange={e => setRowAircraft(e.target.value)}>
                    {AIRCRAFT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
              </div>
            )}
            {showAccess && (
              <div className="ui-panel p-2.5 space-y-1 text-[11.5px]" style={{ color: 'var(--text-2)' }}>
                <div className="flex items-center gap-1.5"><span className="w-3 h-1 rounded" style={{ background: BAND_COLOR.ok }} /> пешком ≤ 10 мин</div>
                <div className="flex items-center gap-1.5"><span className="w-3 h-1 rounded" style={{ background: BAND_COLOR.warn }} /> 10–15 мин</div>
                <div className="flex items-center gap-1.5"><span className="w-3 h-1 rounded" style={{ background: BAND_COLOR.bad }} /> дольше 15 мин</div>
              </div>
            )}
            {underlay && (
              <div className="ui-panel p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-[12px]">
                  <span style={{ color: 'var(--text-2)' }}>Подложка</span>
                  <span className="flex gap-1">
                    <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 26, height: 26 }} onClick={() => setUnderlay(u => u && { ...u, visible: !u.visible })} aria-label="Показать или скрыть подложку">
                      {underlay.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                    <button className="ui-btn ui-btn-sm ui-btn-icon ui-btn-danger" style={{ width: 26, height: 26 }} onClick={() => setUnderlay(null)} aria-label="Убрать подложку"><X className="w-3.5 h-3.5" /></button>
                  </span>
                </div>
                <input type="range" min="0.1" max="1" step="0.05" value={underlay.opacity} className="w-full"
                  onChange={e => setUnderlay(u => u && { ...u, opacity: Number(e.target.value) })} aria-label="Прозрачность подложки" />
              </div>
            )}
          </div>

          {/* Масштаб и вид */}
          <div className="absolute right-3 bottom-3 flex items-center gap-2" onPointerDown={e => e.stopPropagation()}>
            <div className="ui-panel px-2.5 py-1.5 flex items-center gap-3 text-[12px] num" style={{ color: 'var(--text-2)' }}>
              {cursor && <span>{Math.round(cursor.x * 40)} × {Math.round(cursor.y * 28)} м</span>}
              <span>{Math.round(s * 100)}%</span>
              <label className="flex items-center gap-1.5">
                шаг
                <select className="ui-input py-0 h-7 text-[12px]" style={{ width: 82 }} value={snapStep} onChange={e => setSnapStep(Number(e.target.value))} aria-label="Шаг привязки">
                  {SNAP_STEPS.map(v => <option key={v} value={v}>{v ? `${v} м` : 'нет'}</option>)}
                </select>
              </label>
            </div>
            <button className="ui-btn ui-btn-icon" onClick={() => zoomAt(size.w / 2, size.h / 2, 0.8)} title="Отдалить (−)" aria-label="Отдалить"><Minus className="w-4 h-4" /></button>
            <button className="ui-btn ui-btn-icon" onClick={() => zoomAt(size.w / 2, size.h / 2, 1.25)} title="Приблизить (+)" aria-label="Приблизить"><span className="text-[16px] leading-none">+</span></button>
            <button className="ui-btn" onClick={fitAll} title="Показать схему целиком (0)"><Maximize className="w-4 h-4" /> Вписать</button>
            <button className="ui-btn" onClick={fitField} title="Показать всё поле 4 × 2.8 км">Поле</button>
          </div>

          {elements.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="ui-panel p-5 max-w-[380px] text-center pointer-events-auto">
                <div className="text-[15px] font-semibold">Схема пуста</div>
                <div className="text-[13px] mt-1.5 leading-relaxed" style={{ color: 'var(--text-3)' }}>
                  Схема очищена. Возьмите за основу Шереметьево или шаблон, загрузите аэропорт по коду ИКАО или обведите картинку схемы.
                </div>
                <div className="flex gap-2 justify-center mt-3">
                  <button className="ui-btn ui-btn-primary" onClick={() => { const svo = svoAsLayout(); replaceLayout(svo, 'Шереметьево загружено. Правьте и запускайте.'); }}>Шереметьево</button>
                  <button className="ui-btn" onClick={() => applyPreset('TYPICAL')}>Типовой шаблон</button>
                  <button className="ui-btn" onClick={() => underlayRef.current?.click()}><ImagePlus className="w-4 h-4" /> Подложка</button>
                </div>
              </div>
            </div>
          )}

          {isHelpOpen && (
            <div className="ui-panel absolute top-3 right-3 w-[300px] p-3 text-[12.5px] z-10" onPointerDown={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-2">
                <span className="font-semibold">Горячие клавиши</span>
                <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 26, height: 26 }} onClick={() => setIsHelpOpen(false)} aria-label="Закрыть"><X className="w-3.5 h-3.5" /></button>
              </div>
              {[
                ['V / R / T / M', 'выбор / дорога / ряд / линейка'],
                ['1 … 6, 9, G', 'объекты'],
                ['Shift+клик, рамка', 'выбрать несколько'],
                ['Стрелки (+Shift)', 'сдвиг на шаг (×4)'],
                ['Ctrl+C / V / D', 'копировать / вставить / копия'],
                ['Ctrl+A', 'выбрать всё'],
                ['Delete', 'удалить'],
                ['Ctrl+Z / Ctrl+Shift+Z', 'отменить / повторить'],
                ['Колесо, + / −', 'масштаб'],
                ['Пробел + мышь, средняя кнопка', 'прокрутка'],
                ['0', 'вписать схему'],
                ['A', 'слой доступности'],
                ['Esc', 'закончить действие']
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 py-0.5">
                  <kbd className="num" style={{ color: 'var(--text)' }}>{k}</kbd>
                  <span className="text-right" style={{ color: 'var(--text-3)' }}>{v}</span>
                </div>
              ))}
            </div>
          )}

          {message && (
            <div className="ui-panel absolute top-3 left-1/2 -translate-x-1/2 px-4 py-2 text-[13px] font-medium" role="status">{message}</div>
          )}
        </div>

        {/* Свойства и проверка: две вкладки, выбор на схеме сам открывает свойства */}
        <aside className="w-[300px] shrink-0 border-l overflow-y-auto" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="p-2 border-b sticky top-0 z-10" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
            <div className="ui-seg w-full">
              <button className="flex-1" data-active={panel === 'PROPS'} onClick={() => setPanel('PROPS')}>Свойства</button>
              <button className="flex-1" data-active={panel === 'CHECK'} onClick={() => setPanel('CHECK')}>Проверка{errors.length + warnings.length ? ` · ${errors.length + warnings.length}` : ''}</button>
            </div>
          </div>
          {panel === 'PROPS' && !selected && selection.length <= 1 && !selectedConn && (
            <div className="p-4 text-[12.5px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
              Выберите объект или дорогу на схеме. Минимум для запуска: стоянка, пункт ПТО и дорога между ними.
            </div>
          )}
          {panel === 'PROPS' && selected && (
            <div className="p-3 border-b space-y-3" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between">
                <div className="ui-label">{KIND_NAME[selected.kind]}</div>
                <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 28 }} onClick={clearSelection} aria-label="Снять выделение"><X className="w-3.5 h-3.5" /></button>
              </div>

              {selected.kind !== 'WAYPOINT' && (
                <label className="block">
                  <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>{selected.kind === 'STAND' ? 'Номер стоянки' : 'Название'}</span>
                  <input className="ui-input mt-1" value={selected.label} onFocus={checkpoint} onChange={e => updateElement(selected.id, { label: e.target.value })} />
                </label>
              )}

              {selected.kind === 'STAND' && (
                <label className="block">
                  <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>Тип воздушного судна</span>
                  <select className="ui-input mt-1" value={normalizeAircraftType(selected.aircraftType || AIRCRAFT_TYPES[0])} onChange={e => { checkpoint(); updateElement(selected.id, { aircraftType: e.target.value }); }}>
                    {AIRCRAFT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
              )}

              {selected.kind === 'STORE' && (
                <label className="block">
                  <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>Шаттлов на складе</span>
                  <input className="ui-input num mt-1" type="number" min="0" max="20" step="1" value={selected.shuttles ?? 1}
                    onFocus={checkpoint} onChange={e => updateElement(selected.id, { shuttles: Math.max(0, Math.min(20, Math.round(Number(e.target.value) || 0))) })} />
                  <span className="block mt-1 text-[12px] leading-snug" style={{ color: 'var(--text-3)' }}>0 — деталь забирает сам инженер.</span>
                </label>
              )}

              {selected.kind === 'GEO_ANCHOR' && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>Широта</span>
                    <input className="ui-input num mt-1" type="number" step="0.0001" min="-90" max="90" value={selected.lat ?? ''}
                      onFocus={checkpoint} onChange={e => updateElement(selected.id, { lat: e.target.value === '' ? undefined : Number(e.target.value) })} />
                  </label>
                  <label className="block">
                    <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>Долгота</span>
                    <input className="ui-input num mt-1" type="number" step="0.0001" min="-180" max="180" value={selected.lon ?? ''}
                      onFocus={checkpoint} onChange={e => updateElement(selected.id, { lon: e.target.value === '' ? undefined : Number(e.target.value) })} />
                  </label>
                </div>
              )}

              {RESIZABLE.includes(selected.kind) && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>Длина, м</span>
                    <input className="ui-input num mt-1" type="number" step="40" min="80" max="4000"
                      value={Math.round((selected.width || DEFAULT_SIZE[selected.kind].width) * 40)}
                      onFocus={checkpoint}
                      onChange={e => updateElement(selected.id, { width: Math.max(2, Math.min(100, Number(e.target.value) / 40)) })} />
                  </label>
                  <label className="block">
                    <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>Ширина, м</span>
                    <input className="ui-input num mt-1" type="number" step="28" min="42" max="2800"
                      value={Math.round((selected.height || DEFAULT_SIZE[selected.kind].height) * 28)}
                      onFocus={checkpoint}
                      onChange={e => updateElement(selected.id, { height: Math.max(1.5, Math.min(100, Number(e.target.value) / 28)) })} />
                  </label>
                </div>
              )}

              {selected.kind === 'STAND' && report.standAccess[selected.id] && (
                <div className="ui-card p-2.5 text-[12.5px] space-y-1">
                  <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>От ближайшей базы</span><span className="num">{fmtMeters(report.standAccess[selected.id].meters)}</span></div>
                  <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>Пешком</span>
                    <span className="num" style={{ color: report.standAccess[selected.id].walkMin > 15 ? 'var(--warn)' : 'var(--ok)' }}>{report.standAccess[selected.id].walkMin.toFixed(1)} мин</span></div>
                  <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>На машине</span>
                    <span className="num" style={{ color: report.standAccess[selected.id].driveMin > 15 ? 'var(--danger)' : 'var(--ok)' }}>{report.standAccess[selected.id].driveMin.toFixed(1)} мин</span></div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>X, м</span>
                  <input className="ui-input num mt-1" type="number" step={snapStep || 10} min="0" max="4000" value={Math.round(selected.x * 40)}
                    onFocus={checkpoint} onChange={e => updateElement(selected.id, { x: Math.max(0, Math.min(100, Number(e.target.value) / 40)) })} />
                </label>
                <label className="block">
                  <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>Y, м</span>
                  <input className="ui-input num mt-1" type="number" step={snapStep || 10} min="0" max="2800" value={Math.round(selected.y * 28)}
                    onFocus={checkpoint} onChange={e => updateElement(selected.id, { y: Math.max(0, Math.min(100, Number(e.target.value) / 28)) })} />
                </label>
              </div>

              <div className="flex flex-wrap gap-2">
                {!isLandmark(selected) && (
                  <button className="ui-btn ui-btn-sm" onClick={() => { setTool('ROAD'); setRoadFromId(selected.id); }}><Route className="w-3.5 h-3.5" /> Дорога отсюда</button>
                )}
                {selected.kind !== 'WAYPOINT' && (
                  <button className="ui-btn ui-btn-sm" onClick={duplicate}><Copy className="w-3.5 h-3.5" /> Копия</button>
                )}
                <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={removeSelection}><Trash2 className="w-3.5 h-3.5" /> Удалить</button>
              </div>
            </div>
          )}

          {panel === 'PROPS' && selection.length > 1 && (
            <div className="p-3 border-b space-y-3" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between">
                <div className="ui-label">Выбрано: {selection.length}</div>
                <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 28 }} onClick={clearSelection} aria-label="Снять выделение"><X className="w-3.5 h-3.5" /></button>
              </div>
              <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                {Object.entries(selectedMany.reduce<Record<string, number>>((m, e) => ({ ...m, [KIND_NAME[e.kind]]: (m[KIND_NAME[e.kind]] ?? 0) + 1 }), {}))
                  .map(([k, n]) => `${k}: ${n}`).join(' · ')}
              </div>
              <div>
                <div className="text-[12px] mb-1" style={{ color: 'var(--text-2)' }}>Выровнять</div>
                <div className="grid grid-cols-4 gap-1">
                  {([
                    ['left', <AlignStartVertical key="l" className="w-4 h-4" />, 'По левому краю'],
                    ['centerX', <AlignCenterVertical key="cx" className="w-4 h-4" />, 'По центру по горизонтали'],
                    ['right', <AlignEndVertical key="r" className="w-4 h-4" />, 'По правому краю'],
                    ['distributeX', <AlignHorizontalDistributeCenter key="dx" className="w-4 h-4" />, 'Распределить по горизонтали'],
                    ['top', <AlignStartHorizontal key="t" className="w-4 h-4" />, 'По верхнему краю'],
                    ['centerY', <AlignCenterHorizontal key="cy" className="w-4 h-4" />, 'По центру по вертикали — в линию'],
                    ['bottom', <AlignEndHorizontal key="b" className="w-4 h-4" />, 'По нижнему краю'],
                    ['distributeY', <AlignVerticalDistributeCenter key="dy" className="w-4 h-4" />, 'Распределить по вертикали']
                  ] as [AlignMode, React.ReactNode, string][]).map(([mode, icon, title]) => (
                    <button key={mode} className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: '100%' }} title={title} aria-label={title}
                      disabled={mode.startsWith('distribute') && selection.length < 3} onClick={() => align(mode)}>{icon}</button>
                  ))}
                </div>
              </div>
              {selectedMany.some(e => e.kind === 'STAND') && (
                <label className="block">
                  <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>Тип ВС для выбранных стоянок</span>
                  <select className="ui-input mt-1" value="" onChange={e => {
                    const t = e.target.value;
                    if (!t) return;
                    commit({ ...layout, elements: elements.map(el => (selSet.has(el.id) && el.kind === 'STAND' ? { ...el, aircraftType: t } : el)) });
                  }}>
                    <option value="">— выбрать —</option>
                    {AIRCRAFT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <button className="ui-btn ui-btn-sm" onClick={duplicate}><Copy className="w-3.5 h-3.5" /> Копия группы</button>
                <button className="ui-btn ui-btn-sm" onClick={() => fitTo(boundsOf(selectedMany))}><Maximize className="w-3.5 h-3.5" /> Показать</button>
                <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={removeSelection}><Trash2 className="w-3.5 h-3.5" /> Удалить</button>
              </div>
            </div>
          )}

          {panel === 'PROPS' && selectedConn && (
            <div className="p-3 border-b space-y-3" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between">
                <div className="ui-label">Дорога</div>
                <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 28 }} onClick={() => setSelectedConnId(null)} aria-label="Снять выделение"><X className="w-3.5 h-3.5" /></button>
              </div>
              <div className="text-[13px] font-medium">
                {byId.get(selectedConn.from as string)?.label || 'узел'} — {byId.get(selectedConn.to as string)?.label || 'узел'}
              </div>
              <div className="ui-card p-2.5 text-[12.5px] space-y-1">
                <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>Длина</span><span className="num">{fmtMeters(connLength(selectedConn))}</span></div>
                <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>Пешком, 4.5 км/ч</span><span className="num">{walkMin(connLength(selectedConn)).toFixed(1)} мин</span></div>
                <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>На машине, 20 км/ч</span><span className="num">{driveMin(connLength(selectedConn)).toFixed(1)} мин</span></div>
              </div>
              <label className="flex items-start gap-2 text-[12.5px] leading-snug cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={!!selectedConn.closed}
                  onChange={e => commit({ elements, connections: connections.map(c => (c.id === selectedConn.id ? { ...c, closed: e.target.checked || undefined } : c)) })}
                />
                <span>
                  <span className="font-medium flex items-center gap-1"><Ban className="w-3.5 h-3.5" /> Дорога перекрыта</span>
                  <span style={{ color: 'var(--text-3)' }}>Ремонт или уборка снега: маршруты пойдут в объезд.</span>
                </span>
              </label>
              <div className="flex flex-wrap gap-2">
                <button className="ui-btn ui-btn-sm" onClick={() => {
                  const a = byId.get(selectedConn.from as string);
                  const b = byId.get(selectedConn.to as string);
                  if (!a || !b) return;
                  const split = splitConnection(layout, selectedConn.id, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
                  if (split) {
                    commit(split.layout);
                    setSelectedConnId(null);
                    setSelection([split.nodeId]);
                  }
                }}>Узел посередине</button>
                <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={removeSelection}><Trash2 className="w-3.5 h-3.5" /> Удалить дорогу</button>
              </div>
            </div>
          )}

          {/* Проверка схемы */}
          {panel === 'CHECK' && <div className="p-3 space-y-3">
            <div className="flex items-center justify-between">
              <div className="ui-label">Проверка схемы</div>
              <span className={`ui-tag ${errors.length ? 'ui-tag-danger' : warnings.length ? 'ui-tag-warn' : 'ui-tag-ok'}`}>
                {errors.length ? 'не готова' : warnings.length ? 'готова, есть замечания' : 'готова'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 text-[12.5px]">
              <div className="ui-card p-2"><div style={{ color: 'var(--text-3)' }}>Стоянок</div><div className="num text-[15px] font-semibold">{report.stands}</div></div>
              <div className="ui-card p-2"><div style={{ color: 'var(--text-3)' }}>Баз смены</div><div className="num text-[15px] font-semibold">{report.bases}</div></div>
              <div className="ui-card p-2"><div style={{ color: 'var(--text-3)' }}>Автопарков</div><div className="num text-[15px] font-semibold">{report.parkings}</div></div>
              <div className="ui-card p-2"><div style={{ color: 'var(--text-3)' }}>Дорог</div><div className="num text-[15px] font-semibold">{fmtMeters(report.roadMeters)}</div></div>
              <div className="ui-card p-2"><div style={{ color: 'var(--text-3)' }}>Складов / шаттлов</div><div className="num text-[15px] font-semibold">{report.stores} / {report.shuttles}</div></div>
              <div className="ui-card p-2"><div style={{ color: 'var(--text-3)' }}>GPS</div><div className="text-[13px] font-semibold">{report.geoReady ? 'привязан' : 'условно'}</div></div>
            </div>

            {report.issues.length === 0 ? (
              <div className="flex items-start gap-2 text-[12.5px] leading-snug" style={{ color: 'var(--ok)' }}>
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                <span>До каждой стоянки есть дорога от базы, регламент 15 минут выполним.</span>
              </div>
            ) : (
              <div className="space-y-1.5">
                {report.issues.map((issue, idx) => (
                  <button
                    key={idx}
                    className="ui-card w-full p-2.5 flex items-start gap-2 text-left text-[12.5px] leading-snug cursor-pointer"
                    style={{ borderColor: issue.level === 'error' ? 'var(--danger)' : 'var(--warn)' }}
                    onClick={() => {
                      setFocusIssueIds(issue.elementIds);
                      // Показать проблемные объекты на холсте
                      const items = issue.elementIds.map(id => byId.get(id)).filter(Boolean) as AirportElement[];
                      if (items.length) fitTo(boundsOf(items), 120);
                    }}
                    title={issue.elementIds.length ? 'Показать на схеме' : undefined}
                  >
                    {issue.level === 'error'
                      ? <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--danger)' }} />
                      : <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--warn)' }} />}
                    <span>{issue.text}</span>
                  </button>
                ))}
              </div>
            )}
          </div>}
        </aside>
      </div>
    </div>
  );
};

export default LocationBuilderWorkspace;
