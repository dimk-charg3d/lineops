import { Worker } from '../types/index';

// ============================================================================
// РАСКЛАДКА МАРКЕРОВ СОТРУДНИКОВ
// ----------------------------------------------------------------------------
// Работающие у борта собираются плотным шестиугольным кольцом под плашкой
// стоянки. Места раздаются по категории и ID — группа не «прыгает».
// ============================================================================

export const ringSlot = (idx: number, spacing: number) => {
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

export interface ClusterIndexes {
  baseSlotIndex: Map<string, number>;
  siteSlotIndex: Map<string, number>;
  /** Плашки с подписями (стоянки, базы), координаты 0..100: маркеры сотрудников не должны их закрывать */
  standPts: LabelBox[];
  /** Размер значков на густой карте (1 — обычная): зазоры и кольца вокруг плашек уменьшаются вместе с ними */
  md: number;
}

/** Плашка объекта на карте: центр и полуразмеры в процентах карты */
export interface LabelBox { x: number; y: number; hw: number; hh: number }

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
export const dropBelowLabel = (x: number, y: number, boxes: LabelBox[], scale = 1) => {
  const box = boxes.find(b => Math.abs(b.x - x) < b.hw && Math.abs(b.y - y) < b.hh);
  return box ? box.y + box.hh + 2.6 * scale - y : 0;
};

/** Центры баз в процентах карты: по ним видно, что сотрудник стоит не на своей базе */
export type BaseCenters = Map<string, { x: number; y: number }>;

/** Свободный стоит не на базе (его перетащили): рисуется отдельно, а не в счётчике базы */
export function isParkedAway(w: Worker, bases?: BaseCenters): boolean {
  if (w.status !== 'FREE_STATIONARY' || !bases) return false;
  const b = bases.get(w.baseId);
  return !!b && Math.hypot(w.x - b.x, w.y - b.y) > 2;
}

export function buildClusterIndexes(workers: Worker[], standPts: LabelBox[] = [], bases?: BaseCenters, md = 1): ClusterIndexes {
  const baseGroups = new Map<string, Worker[]>();
  const siteGroups = new Map<string, Worker[]>();

  for (const w of workers) {
    if (w.status === 'FREE_STATIONARY') {
      const key = (w.gps?.live || isParkedAway(w, bases)) ? `@${w.id}` : w.baseId;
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
export function workerClusterPos(worker: Worker, idx: ClusterIndexes) {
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

const CATEGORY_ORDER: Record<string, number> = { B1: 0, B2: 1, A: 2 };

/** Кто сейчас на базе: те же люди, что в плашке «свободно N»; сначала B1 и B2, затем A */
export function workersAtBase(workers: Worker[], baseId: string, baseCenters: BaseCenters): Worker[] {
  return workers
    .filter(w => w.baseId === baseId && w.status === 'FREE_STATIONARY' && !w.offShift && !w.gps?.live && !isParkedAway(w, baseCenters))
    .sort((a, b) => (CATEGORY_ORDER[a.categoryCode] ?? 3) - (CATEGORY_ORDER[b.categoryCode] ?? 3) || a.name.localeCompare(b.name, 'ru'));
}
