import { describe, expect, it } from 'vitest';
import {
  alignElements, cloneSelection, makeElement, moveElements, nextStandNumber, removeElements, snapCoord,
  splitConnection, standRow, walkBand
} from '../builderOps';
import { validateAirfield } from '../airfieldLayout';
import { distBetweenMeters } from '../airfieldGraph';
import type { AirportElement } from '../../types';

const stand = (id: string, label: string, x: number, y: number): AirportElement => ({ id, kind: 'STAND', label, x, y, aircraftType: 'Airbus A320-200' });

describe('привязка к сетке', () => {
  it('шаг 100 м по X — 2.5 % карты, по Y — 100/28 %', () => {
    expect(snapCoord(26.1, 'x', 100)).toBe(25);
    expect(snapCoord(10, 'y', 100)).toBeCloseTo(100 / 28 * 3, 1);
  });
  it('без привязки — точность 0.1 %, за поле не выходит', () => {
    expect(snapCoord(33.333, 'x', 0)).toBe(33.3);
    expect(snapCoord(104, 'x', 50)).toBe(100);
    expect(snapCoord(-3, 'y', 0)).toBe(0);
  });
});

describe('ряд стоянок', () => {
  it('стоянки идут с заданным шагом, номера продолжают схему, между ними дорога', () => {
    const existing = [stand('s1', '105', 10, 10)];
    const row = standRow({ x: 10, y: 50 }, { x: 40, y: 50 }, 300, existing, 'Boeing 737-800');
    // 30 % по X = 1200 м → 5 стоянок с шагом 300 м
    expect(row.elements.map(e => e.label)).toEqual(['106', '107', '108', '109', '110']);
    expect(distBetweenMeters(row.elements[0], row.elements[1])).toBeCloseTo(300, 0);
    expect(row.connections).toHaveLength(4);
    expect(row.elements.every(e => e.aircraftType === 'Boeing 737-800')).toBe(true);
  });
  it('короткий отрезок — всё равно две стоянки', () => {
    expect(standRow({ x: 10, y: 10 }, { x: 12, y: 10 }, 300, [], 'SSJ-100').elements).toHaveLength(2);
  });
});

describe('врезка дороги', () => {
  it('дорога делится узлом на проекции точки, перекрытие наследуется', () => {
    const layout = {
      elements: [stand('a', '1', 10, 10), stand('b', '2', 30, 10)],
      connections: [{ id: 'r', from: 'a', to: 'b', kind: 'ROAD' as const, closed: true }]
    };
    const res = splitConnection(layout, 'r', { x: 20, y: 13 })!;
    const node = res.layout.elements.find(e => e.id === res.nodeId)!;
    expect(node.kind).toBe('WAYPOINT');
    expect(node.x).toBeCloseTo(20, 5);
    expect(node.y).toBeCloseTo(10, 5);
    expect(res.layout.connections).toHaveLength(2);
    expect(res.layout.connections.every(c => c.closed)).toBe(true);
  });

  it('примыкание через врезку делает стоянку достижимой от базы', () => {
    const base: AirportElement = { id: 'pto', kind: 'DUTY_STATION', label: 'ПТО-1', x: 20, y: 40 };
    const top: AirportElement = stand('t', '101', 20, 10);
    const side: AirportElement = stand('s', '102', 5, 25);
    const layout = { elements: [base, top, side], connections: [{ id: 'r', from: 'pto', to: 't', kind: 'ROAD' as const }] };
    expect(validateAirfield(layout.elements, layout.connections).ready).toBe(false);
    const split = splitConnection(layout, 'r', { x: 20, y: 25 })!;
    split.layout.connections.push({ id: 'x', from: 's', to: split.nodeId, kind: 'ROAD' });
    expect(validateAirfield(split.layout.elements, split.layout.connections).ready).toBe(true);
  });
});

describe('группы объектов', () => {
  const els = [stand('a', '101', 10, 20), stand('b', '102', 25, 24), stand('c', '103', 50, 22)];

  it('выравнивание в линию по центру', () => {
    const out = alignElements(els, ['a', 'b', 'c'], 'centerY');
    expect(new Set(out.map(e => e.y)).size).toBe(1);
    expect(out[0].y).toBe(22);
  });
  it('равномерное распределение по горизонтали', () => {
    const out = alignElements(els, ['a', 'b', 'c'], 'distributeX');
    expect(out.find(e => e.id === 'b')!.x).toBe(30);
  });
  it('копия: новые номера, дороги между копиями, сдвиг', () => {
    const layout = { elements: els, connections: [{ id: 'r', from: 'a', to: 'b', kind: 'ROAD' as const }, { id: 'q', from: 'b', to: 'c', kind: 'ROAD' as const }] };
    const { added, newIds } = cloneSelection(layout, ['a', 'b'], { x: 0, y: 10 });
    expect(added.elements.map(e => e.label)).toEqual(['104', '105']);
    expect(added.elements[0].y).toBe(30);
    // Дорога b—c не копируется: c не выбран
    expect(added.connections).toHaveLength(1);
    expect(newIds).toHaveLength(2);
  });
  it('группа у края поля упирается целиком, а не сплющивается', () => {
    const out = moveElements(els, ['a', 'c'], -20, 0);
    expect(out.find(e => e.id === 'a')!.x).toBe(0);
    expect(out.find(e => e.id === 'c')!.x).toBe(40);
  });
  it('удаление вместе с дорогами', () => {
    const layout = { elements: els, connections: [{ id: 'r', from: 'a', to: 'b', kind: 'ROAD' as const }] };
    expect(removeElements(layout, ['a']).connections).toHaveLength(0);
  });
});

it('нумерация и подписи новых объектов', () => {
  expect(nextStandNumber([])).toBe(101);
  expect(nextStandNumber([stand('a', '210', 0, 0), stand('b', 'St-5', 0, 0)])).toBe(211);
  const pto = makeElement('DUTY_STATION', 10, 10, [{ id: 'p', kind: 'DUTY_STATION', label: 'ПТО-1', x: 0, y: 0 }]);
  expect(pto.label).toBe('ПТО-2');
});

it('доступность пешком: 10 и 15 минут — границы', () => {
  expect(walkBand(750)).toBe('ok');
  expect(walkBand(1100)).toBe('warn');
  expect(walkBand(1200)).toBe('bad');
  expect(walkBand(undefined)).toBe('none');
});
