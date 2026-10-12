/**
 * ============================================================================
 * РЕДАКТОР СОБСТВЕННОГО ПОЛИГОНА (LOCATION BUILDER)
 * ----------------------------------------------------------------------------
 * Позволяет собрать схему любого перрона и проверить на ней диспетчеризацию:
 *   - объекты: стоянки ВС, пункты ПТО и ангары (базы смены), автопарки,
 *     терминалы и ВПП (ориентиры);
 *   - дороги: цепочкой кликов, с автоматическими узлами поворота;
 *     дорогу можно перекрыть — маршруты пойдут в объезд;
 *   - проверка схемы в реальном времени: связность, базы, выполнимость
 *     регламента 15 минут пешком и на машине для каждой стоянки;
 *   - отмена/повтор, привязка к сетке, готовые шаблоны, обмен схемами (.json).
 *
 * Холст — SVG 1000 × 700 с сохранением пропорций: ровно та же проекция, что на
 * основной карте (4000 × 2800 м), поэтому схема выглядит так же после запуска.
 * Редактор работает с черновиком; на карту он попадает по кнопке «Применить».
 * ============================================================================
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AirportConnection, AirportElement, AirportElementKind } from '../types';
import { AIRFIELD_PRESETS } from '../constants/airfieldPresets';
import { distBetweenMeters, exportAirfieldJson, parseAirfieldJson, validateAirfield } from '../services';
import { IcaoImport } from './IcaoImport';
import {
  MousePointer2, Route, Plane, Wrench, ParkingCircle, Building2, Warehouse, Minus, Undo2, Redo2, Trash2, X,
  Download, Upload, LayoutTemplate, Play, Copy, AlertTriangle, CheckCircle2, AlertCircle, Wand2, Ban
} from 'lucide-react';

interface Props {
  initialElements: AirportElement[];
  initialConnections: AirportConnection[];
  onClose: () => void;
  /** Применить схему: полигон становится активным аэродромом, смена расставляется заново */
  onApply: (elements: AirportElement[], connections: AirportConnection[]) => void;
}

type Tool = 'SELECT' | 'ROAD' | AirportElementKind;
interface Layout { elements: AirportElement[]; connections: AirportConnection[] }

// Логический холст совпадает с основной картой
const VB_W = 1000;
const VB_H = 700;
const px = (x: number) => x * 10;
const py = (y: number) => y * 7;
const GRID = 2.5; // шаг привязки, условные единицы (100 × 70 м)

const OBJECT_TOOLS: { kind: AirportElementKind; label: string; hint: string; key: string; icon: React.ReactNode }[] = [
  { kind: 'STAND', label: 'Стоянка ВС', hint: 'Место, куда вызывают бригаду', key: '1', icon: <Plane className="w-4 h-4" /> },
  { kind: 'DUTY_STATION', label: 'Пункт ПТО', hint: 'База смены: здесь дежурят сотрудники', key: '2', icon: <Wrench className="w-4 h-4" /> },
  { kind: 'PARKING', label: 'Автопарк', hint: 'Общий пул спецтранспорта', key: '3', icon: <ParkingCircle className="w-4 h-4" /> },
  { kind: 'HANGAR', label: 'Ангар', hint: 'База смены при ангарном комплексе', key: '4', icon: <Warehouse className="w-4 h-4" /> },
  { kind: 'TERMINAL', label: 'Терминал', hint: 'Ориентир, в маршрутах не участвует', key: '5', icon: <Building2 className="w-4 h-4" /> },
  { kind: 'RUNWAY', label: 'ВПП', hint: 'Ориентир, в маршрутах не участвует', key: '6', icon: <Minus className="w-4 h-4" /> }
];

const KIND_NAME: Record<AirportElementKind, string> = {
  STAND: 'Стоянка ВС',
  DUTY_STATION: 'Пункт ПТО',
  PARKING: 'Автопарк',
  HANGAR: 'Ангар',
  TERMINAL: 'Терминал',
  RUNWAY: 'ВПП',
  WAYPOINT: 'Узел дороги'
};

const KIND_COLOR: Record<AirportElementKind, string> = {
  STAND: '#4c8dff',
  DUTY_STATION: '#f0a431',
  PARKING: '#e3c341',
  HANGAR: '#8b8ff5',
  TERMINAL: '#7a8594',
  RUNWAY: '#5b6776',
  WAYPOINT: '#7a8594'
};

const DEFAULT_SIZE: Record<AirportElementKind, { width: number; height: number }> = {
  STAND: { width: 5.8, height: 5.1 },
  DUTY_STATION: { width: 3, height: 4.3 },
  PARKING: { width: 10, height: 6 },
  HANGAR: { width: 12, height: 7 },
  TERMINAL: { width: 18, height: 8 },
  RUNWAY: { width: 60, height: 4 },
  WAYPOINT: { width: 1, height: 1 }
};

const AIRCRAFT_TYPES = ['Airbus A320-200', 'Boeing 737-800', 'Boeing 777-300ER', 'МС-21-300', 'SSJ-100'];
const RESIZABLE: AirportElementKind[] = ['PARKING', 'HANGAR', 'TERMINAL', 'RUNWAY'];

/** Размер объекта на холсте в пикселях логического холста (как на основной карте) */
const sizeOf = (e: AirportElement) => {
  if (e.kind === 'STAND') return { w: 58, h: 36 };
  if (e.kind === 'DUTY_STATION') return { w: 30, h: 30 };
  if (e.kind === 'WAYPOINT') return { w: 12, h: 12 };
  const d = DEFAULT_SIZE[e.kind];
  return { w: px(e.width || d.width), h: py(e.height || d.height) };
};

const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
const fmtMeters = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} км` : `${Math.round(m / 10) * 10} м`);

export const LocationBuilderWorkspace: React.FC<Props> = ({ initialElements, initialConnections, onClose, onApply }) => {
  const [layout, setLayout] = useState<Layout>({ elements: initialElements, connections: initialConnections });
  const { elements, connections } = layout;
  const undoRef = useRef<Layout[]>([]);
  const redoRef = useRef<Layout[]>([]);
  const [, bumpHistory] = useState(0);
  const [isDirty, setIsDirty] = useState(false);

  const [tool, setTool] = useState<Tool>('SELECT');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedConnId, setSelectedConnId] = useState<string | null>(null);
  const [roadFromId, setRoadFromId] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [snap, setSnap] = useState(true);
  const [isPresetOpen, setIsPresetOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [focusIssueIds, setFocusIssueIds] = useState<string[]>([]);

  const svgRef = useRef<SVGSVGElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null);

  const report = useMemo(() => validateAirfield(elements, connections), [elements, connections]);
  const errorIds = useMemo(() => new Set(report.issues.filter(i => i.level === 'error').flatMap(i => i.elementIds)), [report]);
  const warnIds = useMemo(() => new Set(report.issues.filter(i => i.level === 'warning').flatMap(i => i.elementIds)), [report]);

  const selected = elements.find(e => e.id === selectedId) || null;
  const selectedConn = connections.find(c => c.id === selectedConnId) || null;
  const roadFrom = elements.find(e => e.id === roadFromId) || null;
  const byId = useMemo(() => new Map(elements.map(e => [e.id, e])), [elements]);

  // ---------------------------------------------------------------------------
  // История изменений
  // ---------------------------------------------------------------------------
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  /** Запоминает текущее состояние перед изменением */
  const checkpoint = useCallback(() => {
    undoRef.current = [...undoRef.current.slice(-59), layoutRef.current];
    redoRef.current = [];
    setIsDirty(true);
    bumpHistory(n => n + 1);
  }, []);

  const commit = useCallback((next: Layout) => {
    checkpoint();
    setLayout(next);
  }, [checkpoint]);

  const undo = useCallback(() => {
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current.push(layoutRef.current);
    setLayout(prev);
    setSelectedId(null);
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
  const snapValue = (v: number) => {
    const s = snap ? Math.round(v / GRID) * GRID : Math.round(v * 10) / 10;
    return Math.max(1, Math.min(99, s));
  };

  const makeElement = (kind: AirportElementKind, x: number, y: number, all: AirportElement[]): AirportElement => {
    const count = all.filter(e => e.kind === kind).length + 1;
    const usedLabels = new Set(all.map(e => e.label));
    let label = kind === 'STAND' ? `${100 + count}` : kind === 'DUTY_STATION' ? `ПТО-${count}` : kind === 'WAYPOINT' ? '' : `${KIND_NAME[kind]} ${count}`;
    for (let n = count + 1; label && usedLabels.has(label); n++) {
      label = kind === 'STAND' ? `${100 + n}` : kind === 'DUTY_STATION' ? `ПТО-${n}` : `${KIND_NAME[kind]} ${n}`;
    }
    return {
      id: newId(kind === 'WAYPOINT' ? 'WP' : 'EL'),
      kind,
      label,
      x,
      y,
      ...DEFAULT_SIZE[kind],
      aircraftType: kind === 'STAND' ? AIRCRAFT_TYPES[(count - 1) % AIRCRAFT_TYPES.length] : undefined
    };
  };

  const hasRoad = (conns: AirportConnection[], a: string, b: string) =>
    conns.some(c => (c.from === a && c.to === b) || (c.from === b && c.to === a));

  const updateElement = (id: string, updates: Partial<AirportElement>) => {
    setLayout(prev => ({ ...prev, elements: prev.elements.map(e => (e.id === id ? { ...e, ...updates } : e)) }));
  };

  const removeSelection = useCallback(() => {
    const cur = layoutRef.current;
    if (selectedId) {
      commit({
        elements: cur.elements.filter(e => e.id !== selectedId),
        connections: cur.connections.filter(c => c.from !== selectedId && c.to !== selectedId)
      });
      setSelectedId(null);
      if (roadFromId === selectedId) setRoadFromId(null);
    } else if (selectedConnId) {
      commit({ ...cur, connections: cur.connections.filter(c => c.id !== selectedConnId) });
      setSelectedConnId(null);
    }
  }, [selectedId, selectedConnId, roadFromId, commit]);

  const duplicateSelected = () => {
    if (!selected) return;
    const copy = makeElement(selected.kind, snapValue(selected.x + GRID * 2), snapValue(selected.y + GRID * 2), elements);
    commit({ elements: [...elements, { ...copy, width: selected.width, height: selected.height, aircraftType: selected.aircraftType }], connections });
    setSelectedId(copy.id);
  };

  /**
   * Автоматическая дорожная сеть: минимальное остовное дерево (алгоритм Краскала)
   * между всеми объектами, кроме ориентиров, плюс связь каждого объекта с ближайшим
   * соседом — чтобы у маршрутов был объезд.
   */
  const autoConnect = () => {
    const nodes = elements.filter(e => e.kind !== 'RUNWAY' && e.kind !== 'TERMINAL');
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
      next.push({ id: newId('RD'), from: p.a.id, to: p.b.id, kind: 'ROAD' });
    }
    for (const n of nodes) {
      const near = pairs.find(p => (p.a.id === n.id || p.b.id === n.id) && !hasRoad(next, p.a.id, p.b.id));
      if (near && near.d < 1200) next.push({ id: newId('RD'), from: near.a.id, to: near.b.id, kind: 'ROAD' });
    }
    commit({ elements, connections: next });
    setMessage(`Дороги проложены автоматически: ${next.length} участков. Отменить — Ctrl+Z.`);
  };

  const applyPreset = (id: string) => {
    const preset = AIRFIELD_PRESETS.find(p => p.id === id);
    if (!preset) return;
    commit({ elements: preset.elements, connections: preset.connections });
    setSelectedId(null);
    setSelectedConnId(null);
    setRoadFromId(null);
    setIsPresetOpen(false);
  };

  const handleExport = () => {
    const blob = new Blob([exportAirfieldJson(layout)], { type: 'application/json' });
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
    if (result.layout) {
      commit(result.layout);
      setSelectedId(null);
      setSelectedConnId(null);
      setMessage(`Схема загружена: ${result.layout.elements.filter(e => e.kind === 'STAND').length} стоянок.`);
    } else {
      setMessage(result.error || 'Не удалось прочитать файл.');
    }
    if (fileRef.current) fileRef.current.value = '';
  };

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 4500);
    return () => clearTimeout(t);
  }, [message]);

  // ---------------------------------------------------------------------------
  // Мышь на холсте
  // ---------------------------------------------------------------------------
  /** Координаты указателя в условных единицах карты (0..100) */
  const toMap = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current;
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return { x: 50, y: 50 };
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const local = pt.matrixTransform(ctm.inverse());
    return { x: local.x / 10, y: local.y / 7 };
  };

  const onCanvasDown = (e: React.PointerEvent) => {
    const raw = toMap(e);
    const x = snapValue(raw.x);
    const y = snapValue(raw.y);
    setFocusIssueIds([]);

    if (tool === 'ROAD') {
      // Клик по пустому месту при прокладке дороги ставит узел поворота и продолжает цепочку
      if (!roadFromId) return;
      const wp = makeElement('WAYPOINT', x, y, elements);
      commit({
        elements: [...elements, wp],
        connections: [...connections, { id: newId('RD'), from: roadFromId, to: wp.id, kind: 'ROAD' }]
      });
      setRoadFromId(wp.id);
    } else if (tool !== 'SELECT') {
      const el = makeElement(tool, x, y, elements);
      commit({ elements: [...elements, el], connections });
      setSelectedId(el.id);
      setSelectedConnId(null);
    } else {
      setSelectedId(null);
      setSelectedConnId(null);
    }
  };

  const onElementDown = (e: React.PointerEvent, item: AirportElement) => {
    e.stopPropagation();
    setSelectedConnId(null);
    setFocusIssueIds([]);

    if (tool === 'ROAD') {
      if (item.kind === 'RUNWAY' || item.kind === 'TERMINAL') {
        setMessage('Дороги ведут к стоянкам, базам и автопаркам. Терминал и ВПП — ориентиры.');
        return;
      }
      if (!roadFromId) {
        setRoadFromId(item.id);
      } else if (roadFromId === item.id) {
        setRoadFromId(null);
      } else {
        if (!hasRoad(connections, roadFromId, item.id)) {
          commit({ elements, connections: [...connections, { id: newId('RD'), from: roadFromId, to: item.id, kind: 'ROAD' }] });
        }
        setRoadFromId(item.id);
      }
      return;
    }

    setSelectedId(item.id);
    if (tool !== 'SELECT') setTool('SELECT');
    const p = toMap(e);
    dragRef.current = { id: item.id, dx: item.x - p.x, dy: item.y - p.y, moved: false };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = toMap(e);
    setCursor(p);
    const drag = dragRef.current;
    if (!drag) return;
    const x = snapValue(p.x + drag.dx);
    const y = snapValue(p.y + drag.dy);
    const cur = layoutRef.current.elements.find(el => el.id === drag.id);
    if (!cur || (cur.x === x && cur.y === y)) return;
    if (!drag.moved) {
      checkpoint();
      drag.moved = true;
    }
    updateElement(drag.id, { x, y });
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  // ---------------------------------------------------------------------------
  // Клавиатура
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const key = e.key.toLowerCase();

      if ((e.ctrlKey || e.metaKey) && (key === 'z' || key === 'я')) {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
      } else if ((e.ctrlKey || e.metaKey) && (key === 'y' || key === 'н')) {
        e.preventDefault();
        redo();
      } else if (e.key === 'Escape') {
        if (roadFromId) setRoadFromId(null);
        else if (tool !== 'SELECT') setTool('SELECT');
        else if (selectedId || selectedConnId) { setSelectedId(null); setSelectedConnId(null); }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        removeSelection();
      } else if (key === 'v' || key === 'м') {
        setTool('SELECT');
        setRoadFromId(null);
      } else if (key === 'r' || key === 'к') {
        setTool('ROAD');
        setRoadFromId(selectedId && byId.get(selectedId)?.kind !== 'RUNWAY' && byId.get(selectedId)?.kind !== 'TERMINAL' ? selectedId : null);
      } else {
        const objTool = OBJECT_TOOLS.find(t => t.key === e.key);
        if (objTool) {
          setTool(objTool.kind);
          setRoadFromId(null);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tool, roadFromId, selectedId, selectedConnId, undo, redo, removeSelection, byId]);

  // ---------------------------------------------------------------------------
  // Подсказка текущего шага
  // ---------------------------------------------------------------------------
  const hint = tool === 'ROAD'
    ? roadFrom
      ? `Дорога от «${roadFrom.label || 'узла'}»: кликните следующий объект или пустое место для поворота. Esc — закончить.`
      : 'Дорога: кликните объект, от которого она начинается.'
    : tool !== 'SELECT'
      ? `${KIND_NAME[tool]}: кликните место на схеме. Esc — закончить.`
      : selected || selectedConn
        ? 'Свойства выбранного — справа. Delete — удалить.'
        : 'Выберите инструмент слева или объект на схеме. Перетаскивайте объекты мышью.';

  const connLength = (c: AirportConnection) => {
    const a = byId.get(c.from as string);
    const b = byId.get(c.to as string);
    return a && b ? distBetweenMeters(a, b) : 0;
  };

  // ---------------------------------------------------------------------------
  // Отрисовка объекта
  // ---------------------------------------------------------------------------
  const renderElement = (item: AirportElement) => {
    const { w, h } = sizeOf(item);
    const isSel = selectedId === item.id;
    const isFrom = roadFromId === item.id;
    const isFocus = focusIssueIds.includes(item.id);
    const problem = errorIds.has(item.id) ? 'var(--danger)' : warnIds.has(item.id) ? 'var(--warn)' : null;
    const color = KIND_COLOR[item.kind];
    const stroke = isSel || isFrom ? 'var(--accent)' : problem || color;
    const access = item.kind === 'STAND' ? report.standAccess[item.id] : undefined;

    return (
      <g
        key={item.id}
        transform={`translate(${px(item.x)} ${py(item.y)})`}
        onPointerDown={e => onElementDown(e, item)}
        style={{ cursor: tool === 'SELECT' ? 'move' : 'pointer' }}
      >
        {(isSel || isFrom || isFocus) && (
          <rect x={-w / 2 - 6} y={-h / 2 - 6} width={w + 12} height={h + 12} rx="8" fill="none"
            stroke={isFocus && !isSel ? (problem || 'var(--accent)') : 'var(--accent)'} strokeWidth="1.5" strokeDasharray="4 4" />
        )}
        {item.kind === 'WAYPOINT' ? (
          <circle r={isSel || isFrom ? 6 : 4.5} fill="var(--surface)" stroke={stroke} strokeWidth="2" />
        ) : item.kind === 'RUNWAY' ? (
          <>
            <rect x={-w / 2} y={-h / 2} width={w} height={h} rx="3" fill="var(--surface-3)" stroke={stroke} strokeWidth={isSel ? 2 : 1} />
            <line x1={-w / 2 + 14} x2={w / 2 - 14} y1="0" y2="0" stroke="var(--text-3)" strokeWidth="1.5" strokeDasharray="10 10" />
          </>
        ) : (
          <>
            {/* Непрозрачная подложка: дорога не должна просвечивать сквозь объект */}
            <rect x={-w / 2} y={-h / 2} width={w} height={h} rx="5" fill="var(--surface)" />
            <rect x={-w / 2} y={-h / 2} width={w} height={h} rx="5"
              fill={item.kind === 'TERMINAL' ? 'var(--surface-3)' : `${color}26`} stroke={stroke} strokeWidth={isSel || isFrom || problem ? 2.2 : 1.4} />
          </>
        )}

        {item.kind === 'STAND' && (
          <>
            <text textAnchor="middle" y="-3" fontSize="13" fontWeight="700" fill="var(--text)" className="num">{item.label}</text>
            <text textAnchor="middle" y="11" fontSize="8.5" fill="var(--text-3)">{(item.aircraftType || '').replace(/^(Airbus|Boeing)\s/, '')}</text>
            {access && (
              <text textAnchor="middle" y={h / 2 + 12} fontSize="9" className="num" fill={access.driveMin > 15 ? 'var(--danger)' : access.walkMin > 15 ? 'var(--warn)' : 'var(--text-3)'}>
                {fmtMeters(access.meters)}
              </text>
            )}
          </>
        )}
        {item.kind === 'DUTY_STATION' && (
          <>
            <text textAnchor="middle" y="4" fontSize="10" fontWeight="700" fill={color} className="num">ПТО</text>
            <text textAnchor="middle" y={h / 2 + 13} fontSize="10" fill="var(--text-2)">{item.label}</text>
          </>
        )}
        {(item.kind === 'PARKING' || item.kind === 'HANGAR' || item.kind === 'TERMINAL' || item.kind === 'RUNWAY') && (
          <text textAnchor="middle" y={item.kind === 'RUNWAY' ? -h / 2 - 6 : 4} fontSize="11" fontWeight="600"
            fill={item.kind === 'TERMINAL' || item.kind === 'RUNWAY' ? 'var(--text-3)' : 'var(--text)'}>
            {item.label}
          </text>
        )}
      </g>
    );
  };

  const errors = report.issues.filter(i => i.level === 'error');
  const warnings = report.issues.filter(i => i.level === 'warning');
  const ghostKind = tool !== 'SELECT' && tool !== 'ROAD' ? tool : null;

  return (
    <div className="absolute inset-0 z-40 flex flex-col select-none" style={{ background: 'var(--bg)' }}>
      {/* Верхняя панель */}
      <div className="h-14 shrink-0 px-3 flex items-center gap-2 border-b" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <div className="min-w-0 mr-2">
          <div className="text-[14px] font-bold leading-tight">Редактор полигона</div>
          <div className="text-[12px] truncate" style={{ color: 'var(--text-3)' }}>{hint}</div>
        </div>
        <div className="flex-1" />

        <div className="relative">
          <button className={`ui-btn ${isPresetOpen ? 'ui-btn-active' : ''}`} onClick={() => setIsPresetOpen(v => !v)} title="Загрузить готовую схему">
            <LayoutTemplate className="w-4 h-4" /> Шаблоны
          </button>
          {isPresetOpen && (
            <div className="ui-panel absolute top-full right-0 mt-2 w-[320px] p-1.5 z-50">
              {AIRFIELD_PRESETS.map(p => (
                <button key={p.id} onClick={() => applyPreset(p.id)} className="w-full px-2.5 py-2 rounded-lg text-left cursor-pointer hover:bg-[var(--surface-2)]">
                  <span className="block text-[13px] font-semibold">{p.label}</span>
                  <span className="block text-[12px]" style={{ color: 'var(--text-3)' }}>{p.description}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <IcaoImport
          onImported={result => {
            commit(result.layout);
            setSelectedId(null);
            setSelectedConnId(null);
            setMessage(`Загружено: ${result.meta.name} (${result.meta.icao}) — ${result.meta.stands} стоянок${result.meta.scale < 1 ? `, масштаб сжат до ${Math.round(result.meta.scale * 100)}%` : ''}.`);
          }}
        />
        <button className="ui-btn" onClick={autoConnect} title="Проложить дороги между всеми объектами автоматически (заменит текущие дороги)">
          <Wand2 className="w-4 h-4" /> <span className="hidden xl:inline">Дороги автоматически</span>
        </button>

        <div className="w-px h-6" style={{ background: 'var(--border)' }} />
        <button className="ui-btn ui-btn-icon" onClick={undo} disabled={undoRef.current.length === 0} title="Отменить (Ctrl+Z)" aria-label="Отменить"><Undo2 className="w-4 h-4" /></button>
        <button className="ui-btn ui-btn-icon" onClick={redo} disabled={redoRef.current.length === 0} title="Повторить (Ctrl+Shift+Z)" aria-label="Повторить"><Redo2 className="w-4 h-4" /></button>
        <div className="w-px h-6" style={{ background: 'var(--border)' }} />

        <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={e => handleImport(e.target.files?.[0])} />
        <button className="ui-btn ui-btn-icon" onClick={() => fileRef.current?.click()} title="Загрузить схему из файла .json" aria-label="Загрузить схему"><Upload className="w-4 h-4" /></button>
        <button className="ui-btn ui-btn-icon" onClick={handleExport} title="Сохранить схему в файл .json" aria-label="Сохранить схему"><Download className="w-4 h-4" /></button>
        <button
          className="ui-btn ui-btn-icon ui-btn-danger"
          onClick={() => { commit({ elements: [], connections: [] }); setSelectedId(null); setSelectedConnId(null); setRoadFromId(null); }}
          disabled={elements.length === 0}
          title="Очистить схему"
          aria-label="Очистить схему"
        >
          <Trash2 className="w-4 h-4" />
        </button>

        <div className="w-px h-6" style={{ background: 'var(--border)' }} />
        <button
          className="ui-btn ui-btn-primary"
          disabled={!report.ready}
          onClick={() => onApply(elements, connections)}
          title={report.ready ? 'Сделать схему активным аэродромом и расставить смену' : 'Сначала исправьте ошибки схемы (список справа)'}
        >
          <Play className="w-4 h-4" /> Применить и запустить
        </button>
        <div className="relative">
          <button className="ui-btn ui-btn-icon" onClick={() => (isDirty ? setConfirmClose(true) : onClose())} title="Закрыть редактор" aria-label="Закрыть редактор"><X className="w-4 h-4" /></button>
          {confirmClose && (
            <div className="ui-panel absolute top-full right-0 mt-2 w-[260px] p-3 z-50">
              <div className="text-[13px] font-semibold">Закрыть без применения?</div>
              <div className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>Изменения схемы не попадут на карту.</div>
              <div className="flex gap-2 mt-3">
                <button className="ui-btn ui-btn-sm flex-1" onClick={() => setConfirmClose(false)}>Остаться</button>
                <button className="ui-btn ui-btn-sm ui-btn-danger flex-1" onClick={onClose}>Закрыть</button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 flex">
        {/* Инструменты */}
        <aside className="w-[212px] shrink-0 p-3 border-r overflow-y-auto" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="ui-label mb-1.5">Инструменты</div>
          <div className="space-y-1">
            <button className={`ui-btn w-full justify-start ${tool === 'SELECT' ? 'ui-btn-active' : ''}`} onClick={() => { setTool('SELECT'); setRoadFromId(null); }} title="Выбор и перемещение объектов">
              <MousePointer2 className="w-4 h-4" /> <span className="flex-1 text-left">Выбор</span> <kbd className="num text-[11px]" style={{ color: 'var(--text-3)' }}>V</kbd>
            </button>
            <button className={`ui-btn w-full justify-start ${tool === 'ROAD' ? 'ui-btn-active' : ''}`} onClick={() => { setTool('ROAD'); setRoadFromId(null); }} title="Проложить дорогу цепочкой кликов">
              <Route className="w-4 h-4" /> <span className="flex-1 text-left">Дорога</span> <kbd className="num text-[11px]" style={{ color: 'var(--text-3)' }}>R</kbd>
            </button>
          </div>

          <div className="ui-label mt-4 mb-1.5">Объекты</div>
          <div className="space-y-1">
            {OBJECT_TOOLS.map(t => (
              <button
                key={t.kind}
                className={`ui-btn w-full justify-start ${tool === t.kind ? 'ui-btn-active' : ''}`}
                onClick={() => { setTool(t.kind); setRoadFromId(null); }}
                title={t.hint}
              >
                <span style={{ color: tool === t.kind ? undefined : KIND_COLOR[t.kind] }}>{t.icon}</span>
                <span className="flex-1 text-left">{t.label}</span>
                <kbd className="num text-[11px]" style={{ color: 'var(--text-3)' }}>{t.key}</kbd>
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 mt-4 text-[12.5px] cursor-pointer" style={{ color: 'var(--text-2)' }}>
            <input type="checkbox" checked={snap} onChange={e => setSnap(e.target.checked)} />
            Привязка к сетке 100 м
          </label>

          <div className="mt-4 text-[12px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
            Минимум для запуска: стоянка, пункт ПТО и дорога между ними.
          </div>
        </aside>

        {/* Холст */}
        <div className="flex-1 min-w-0 relative" onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={() => { onPointerUp(); setCursor(null); }}>
          <svg
            ref={svgRef}
            className="absolute inset-0 w-full h-full"
            viewBox={`-20 -20 ${VB_W + 40} ${VB_H + 40}`}
            preserveAspectRatio="xMidYMid meet"
            style={{ cursor: tool === 'SELECT' ? 'default' : 'crosshair', touchAction: 'none' }}
          >
            <defs>
              <pattern id="builder-grid" width="25" height="17.5" patternUnits="userSpaceOnUse">
                <path d="M 25 0 L 0 0 0 17.5" fill="none" stroke="var(--border)" strokeWidth="0.6" />
              </pattern>
            </defs>
            <rect x="0" y="0" width={VB_W} height={VB_H} rx="6" fill="var(--surface)" stroke="var(--border-strong)" strokeWidth="1" />
            <rect x="0" y="0" width={VB_W} height={VB_H} fill="url(#builder-grid)" onPointerDown={onCanvasDown} />

            {/* Дороги */}
            {connections.map(c => {
              const a = byId.get(c.from as string);
              const b = byId.get(c.to as string);
              if (!a || !b) return null;
              const isSel = selectedConnId === c.id;
              return (
                <g
                  key={c.id}
                  style={{ cursor: 'pointer' }}
                  onPointerDown={e => {
                    e.stopPropagation();
                    if (tool !== 'SELECT') return;
                    setSelectedConnId(c.id);
                    setSelectedId(null);
                  }}
                >
                  <line x1={px(a.x)} y1={py(a.y)} x2={px(b.x)} y2={py(b.y)} stroke="transparent" strokeWidth="16" />
                  <line
                    x1={px(a.x)} y1={py(a.y)} x2={px(b.x)} y2={py(b.y)}
                    stroke={isSel ? 'var(--accent)' : c.closed ? 'var(--danger)' : 'var(--text-3)'}
                    strokeWidth={isSel ? 5 : 4}
                    strokeDasharray={c.closed ? '4 8' : undefined}
                    strokeLinecap="round"
                    opacity={c.closed && !isSel ? 0.75 : 1}
                  />
                </g>
              );
            })}

            {/* Направляющая прокладываемой дороги */}
            {tool === 'ROAD' && roadFrom && cursor && (
              <line x1={px(roadFrom.x)} y1={py(roadFrom.y)} x2={px(snapValue(cursor.x))} y2={py(snapValue(cursor.y))}
                stroke="var(--accent)" strokeWidth="3" strokeDasharray="6 6" strokeLinecap="round" pointerEvents="none" />
            )}

            {/* Объекты: сначала ориентиры, поверх — стоянки, базы и узлы */}
            {elements.filter(e => e.kind === 'RUNWAY' || e.kind === 'TERMINAL').map(renderElement)}
            {elements.filter(e => e.kind !== 'RUNWAY' && e.kind !== 'TERMINAL').map(renderElement)}

            {/* Контур размещаемого объекта */}
            {ghostKind && cursor && (() => {
              const { w, h } = sizeOf({ id: '', kind: ghostKind, label: '', x: 0, y: 0, ...DEFAULT_SIZE[ghostKind] });
              return (
                <rect x={px(snapValue(cursor.x)) - w / 2} y={py(snapValue(cursor.y)) - h / 2} width={w} height={h} rx="5"
                  fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="5 4" pointerEvents="none" />
              );
            })()}

            {/* Масштабная линейка: 12.5 ед. по горизонтали = 500 м */}
            <g transform={`translate(${VB_W - 150} ${VB_H - 18})`} pointerEvents="none">
              <path d="M0 -5 V0 H125 V-5" fill="none" stroke="var(--text-3)" strokeWidth="1.5" />
              <text x="62.5" y="-7" textAnchor="middle" fontSize="10" fill="var(--text-3)" className="num">500 м</text>
            </g>
          </svg>

          {elements.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="ui-panel p-5 max-w-[360px] text-center pointer-events-auto">
                <div className="text-[15px] font-semibold">Схема пуста</div>
                <div className="text-[13px] mt-1.5 leading-relaxed" style={{ color: 'var(--text-3)' }}>
                  Начните с готового шаблона или поставьте первую стоянку: клавиша 1, затем клик по схеме.
                </div>
                <button className="ui-btn ui-btn-primary mt-3" onClick={() => applyPreset('TYPICAL')}>Загрузить типовой шаблон</button>
              </div>
            </div>
          )}

          {message && (
            <div className="ui-panel absolute top-3 left-1/2 -translate-x-1/2 px-4 py-2 text-[13px] font-medium" role="status">{message}</div>
          )}
        </div>

        {/* Свойства и проверка */}
        <aside className="w-[300px] shrink-0 border-l overflow-y-auto" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          {selected && (
            <div className="p-3 border-b space-y-3" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between">
                <div className="ui-label">{KIND_NAME[selected.kind]}</div>
                <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 28 }} onClick={() => setSelectedId(null)} aria-label="Снять выделение"><X className="w-3.5 h-3.5" /></button>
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
                  <select className="ui-input mt-1" value={selected.aircraftType || AIRCRAFT_TYPES[0]} onChange={e => { checkpoint(); updateElement(selected.id, { aircraftType: e.target.value }); }}>
                    {AIRCRAFT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
              )}

              {RESIZABLE.includes(selected.kind) && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>Длина, м</span>
                    <input className="ui-input num mt-1" type="number" step="40" min="80" max="3600"
                      value={Math.round((selected.width || DEFAULT_SIZE[selected.kind].width) * 40)}
                      onFocus={checkpoint}
                      onChange={e => updateElement(selected.id, { width: Math.max(2, Math.min(90, Number(e.target.value) / 40)) })} />
                  </label>
                  <label className="block">
                    <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>Ширина, м</span>
                    <input className="ui-input num mt-1" type="number" step="28" min="56" max="1400"
                      value={Math.round((selected.height || DEFAULT_SIZE[selected.kind].height) * 28)}
                      onFocus={checkpoint}
                      onChange={e => updateElement(selected.id, { height: Math.max(2, Math.min(50, Number(e.target.value) / 28)) })} />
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

              <div className="text-[12px] num" style={{ color: 'var(--text-3)' }}>
                Положение: {Math.round(selected.x * 40)} м × {Math.round(selected.y * 28)} м
              </div>

              <div className="flex flex-wrap gap-2">
                {selected.kind !== 'RUNWAY' && selected.kind !== 'TERMINAL' && (
                  <button className="ui-btn ui-btn-sm" onClick={() => { setTool('ROAD'); setRoadFromId(selected.id); }}><Route className="w-3.5 h-3.5" /> Дорога отсюда</button>
                )}
                {selected.kind !== 'WAYPOINT' && (
                  <button className="ui-btn ui-btn-sm" onClick={duplicateSelected}><Copy className="w-3.5 h-3.5" /> Копия</button>
                )}
                <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={removeSelection}><Trash2 className="w-3.5 h-3.5" /> Удалить</button>
              </div>
            </div>
          )}

          {selectedConn && (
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
                <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>Пешком, 4.5 км/ч</span><span className="num">{(connLength(selectedConn) / 75).toFixed(1)} мин</span></div>
                <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>На машине, 20 км/ч</span><span className="num">{(connLength(selectedConn) / 333.3).toFixed(1)} мин</span></div>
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
              <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={removeSelection}><Trash2 className="w-3.5 h-3.5" /> Удалить дорогу</button>
            </div>
          )}

          {/* Проверка схемы */}
          <div className="p-3 space-y-3">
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
                    onClick={() => setFocusIssueIds(issue.elementIds)}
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
          </div>
        </aside>
      </div>
    </div>
  );
};

export default LocationBuilderWorkspace;
