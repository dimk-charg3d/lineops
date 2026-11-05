/**
 * Шереметьево как схема конструктора: те же стоянки, узлы, базы и дороги, что у действующей карты.
 * Склады ЗИП стоят там же, где у Шереметьево: у ангарных комплексов; база смены при этом остаётся,
 * поэтому в схему добавляется отдельный склад рядом с ангаром.
 */
import type { AirportConnection, AirportElement } from '../types';
import { SVO_EDGES, SVO_FACILITIES, SVO_NODES } from '../constants/index';
import { mapToLatLon } from '../constants/svo/geo';
import { SVO_PARTS_STORES } from './partsLogistics';

const clampPct = (v: number) => Math.max(0, Math.min(100, v));

export function svoAsLayout(): { elements: AirportElement[]; connections: AirportConnection[] } {
  const elements: AirportElement[] = [];
  for (const n of SVO_NODES) {
    if (n.type === 'STAND') elements.push({ id: n.id, kind: 'STAND', label: n.label, x: clampPct(n.x), y: clampPct(n.y), aircraftType: n.aircraftType, width: 3, height: 3 });
    else elements.push({ id: n.id, kind: 'WAYPOINT', label: '', x: clampPct(n.x), y: clampPct(n.y), width: 1, height: 1 });
  }
  for (const f of SVO_FACILITIES) {
    elements.push({ id: f.id, kind: f.type === 'PARKING' ? 'PARKING' : f.type === 'HANGAR' ? 'HANGAR' : 'DUTY_STATION', label: f.code, code: f.code, x: clampPct(f.x), y: clampPct(f.y), ...(f.type === 'PARKING' ? { width: 6, height: 4 } : f.type === 'HANGAR' ? { width: 6, height: 4 } : {}) });
  }
  const connections: AirportConnection[] = SVO_EDGES.map((e, i) => ({ id: `SVO-RD-${i}`, from: e.from, to: e.to, kind: e.type === 'TUNNEL' ? 'TUNNEL' : 'ROAD' }));
  // Склад соседним объектом с дорогой до ангара: у конструктора один объект — один тип
  for (const store of SVO_PARTS_STORES) {
    const f = SVO_FACILITIES.find(x => x.id === store.id);
    if (!f) continue;
    const id = `STORE-${store.id}`;
    elements.push({ id, kind: 'STORE', label: store.label, x: clampPct(f.x), y: clampPct(f.y + 2.2), width: 6, height: 4.5, shuttles: 1 });
    connections.push({ id: `SVO-RD-${id}`, from: f.id, to: id, kind: 'ROAD' });
  }
  const stands = elements.filter(e => e.kind === 'STAND');
  const west = stands.reduce((a, b) => (b.x < a.x ? b : a));
  const east = stands.reduce((a, b) => (b.x > a.x ? b : a));
  for (const [i, s] of [west, east].entries()) {
    const { lat, lon } = mapToLatLon(s.x, s.y);
    elements.push({ id: `GEO_${i + 1}`, kind: 'GEO_ANCHOR', label: `GPS ${i + 1}`, x: s.x, y: s.y, lat, lon });
  }
  return { elements, connections };
}
