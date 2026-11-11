/**
 * Запасная модель Шереметьево из OpenStreetMap (constants/svo/uuee_osm.ts) как схема режима CUSTOM.
 * Основная модель — официальная схема АО «МАШ» — вшита в ядро; эта открывается кнопкой в шапке
 * и живёт как любой другой аэропорт: своя смена, свой архив, тот же расчёт маршрутов.
 * Данные лежат отдельным куском сборки и грузятся только по нажатию.
 */
import type { AirportConnection, AirportElement } from '../types/index';
import type { AirfieldDecor, DecorStand } from './airportBuilder';

/** Название в шапке: по нему же шапка узнаёт, что открыта запасная модель */
export const SVO_OSM_NAME = 'Шереметьево (OSM)';

export interface SvoOsmModel { elements: AirportElement[]; connections: AirportConnection[]; decor: AirfieldDecor }

type XY = { x: number; y: number };

function bbox(points: XY[]) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, width: Math.max(0.5, maxX - minX), height: Math.max(0.5, maxY - minY) };
}

/** Часть отрезка внутри кадра 0..100: схема хранит точки только в его пределах */
function clip(a: XY, b: XY): [XY, XY] | null {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x], [dx, 100 - a.x], [-dy, a.y], [dy, 100 - a.y]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
  }
  if (t0 >= t1) return null;
  return [{ x: a.x + t0 * dx, y: a.y + t0 * dy }, { x: a.x + t1 * dx, y: a.y + t1 * dy }];
}

interface SvoOsmBuilding { id: string; name: string; points: XY[] }
interface SvoOsmFacilityDef { id: string; code: string; x: number; y: number; type: 'DUTY_STATION' | 'PARKING' | 'HANGAR' }
interface SvoOsmNodeDef { id: string; label: string; x: number; y: number; type: 'STAND' | 'WAYPOINT'; aircraftType?: string }
interface SvoOsmEdgeDef { from: string; to: string; type: 'ROAD' | 'TUNNEL'; distance: number }
interface SvoOsmStandGeom { heading: number; wide: boolean; lead: XY[] }
interface SvoOsmTaxiway { ref?: string; points: XY[] }

interface SvoOsmRawData {
  SVO_RUNWAY_MID_Y: number;
  SVO_BUILDINGS: SvoOsmBuilding[];
  SVO_CONTEXT_BUILDINGS: XY[][];
  SVO_APRONS: XY[][];
  SVO_TAXIWAYS: SvoOsmTaxiway[];
  SVO_FACILITY_DEFS: SvoOsmFacilityDef[];
  SVO_NODE_DEFS: SvoOsmNodeDef[];
  SVO_EDGE_DEFS: SvoOsmEdgeDef[];
  SVO_STAND_GEOMS: Record<string, SvoOsmStandGeom>;
  SVO_STAND_GROUPS: Record<string, string[]>;
  SVO_BASE_POSTS: Record<string, string[]>;
}

async function getOsmRawData(): Promise<SvoOsmRawData> {
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const base = (import.meta as any).env?.BASE_URL ?? './';
    const cleanBase = base.endsWith('/') ? base : `${base}/`;
    const res = await fetch(`${cleanBase}data/uuee_osm.json`);
    if (!res.ok) throw new Error(`Не удалось загрузить данные OSM: ${res.status}`);
    return res.json();
  }
  // В окружении Node.js (автотесты Vitest)
  const fsMod = 'node:fs/promises';
  const pathMod = 'node:path';
  const fs = await import(/* @vite-ignore */ fsMod);
  const path = await import(/* @vite-ignore */ pathMod);
  const filePath = path.resolve(process.cwd(), 'public/data/uuee_osm.json');
  return JSON.parse(await fs.readFile(filePath, 'utf-8'));
}

export async function loadSvoOsmModel(): Promise<SvoOsmModel> {
  const d = await getOsmRawData();
  const elements: AirportElement[] = [];
  const stands: Record<string, DecorStand> = {};
  const runways: NonNullable<AirfieldDecor['runways']> = {};
  for (const b of d.SVO_BUILDINGS) {
    if (b.id.startsWith('RWY_')) {
      const cut = clip(b.points[0], b.points[1]);
      if (!cut) continue;
      elements.push({ id: b.id, kind: 'RUNWAY', label: b.name, ...bbox(cut), points: cut });
      runways[b.id] = { a: b.points[0], b: b.points[1], width: 60 };
    } else if (b.points.every(p => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100)) {
      elements.push({ id: b.id, kind: 'TERMINAL', label: b.id.startsWith('HANGAR_') ? '' : b.name, ...bbox(b.points), points: b.points });
    }
  }
  for (const n of d.SVO_NODE_DEFS) {
    if (n.type === 'STAND') {
      elements.push({ id: n.id, kind: 'STAND', label: n.label, x: n.x, y: n.y, width: 3, height: 3, aircraftType: n.aircraftType });
      stands[n.id] = { x: n.x, y: n.y, ...d.SVO_STAND_GEOMS[n.id] };
    } else {
      elements.push({ id: n.id, kind: 'WAYPOINT', label: n.label, x: n.x, y: n.y });
    }
  }
  for (const f of d.SVO_FACILITY_DEFS) {
    elements.push({ id: f.id, kind: f.type, label: f.code, code: f.code, x: f.x, y: f.y, ...(f.type === 'PARKING' ? { width: 6, height: 4 } : {}) });
  }
  const connections: AirportConnection[] = d.SVO_EDGE_DEFS.map((e, i) => ({ id: `R${i + 1}`, from: e.from, to: e.to, kind: e.type }));
  return {
    elements,
    connections,
    decor: {
      name: SVO_OSM_NAME,
      aprons: d.SVO_APRONS,
      taxiways: d.SVO_TAXIWAYS.map(t => t.points),
      context: d.SVO_CONTEXT_BUILDINGS,
      stands,
      runways
    }
  };
}
