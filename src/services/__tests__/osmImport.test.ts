import { describe, it, expect } from 'vitest';
import fixture from '../__fixtures__/UUEE.overpass.json';
import {
  buildLayoutFromOverpass,
  fetchAirportOverpass,
  importAirportByIcao,
  buildOverpassQuery,
  isValidIcao,
  OsmImportError,
  type FetchLike,
  type OverpassResponse
} from '../osmImport';
import { parseAirfieldJson, exportAirfieldJson } from '../airfieldLayout';
import { buildCustomScene } from '../mapScene';

const data = fixture as unknown as OverpassResponse;

const okFetch = (payload: unknown): FetchLike => async () => ({ ok: true, status: 200, json: async () => payload });

describe('osmImport: построение схемы из ответа Overpass', () => {
  const result = buildLayoutFromOverpass(data, 'UUEE');
  const { layout, meta, report } = result;

  it('находит название аэродрома и стоянки', () => {
    expect(meta.name).toBe('Шереметьево');
    expect(layout.elements.filter(e => e.kind === 'STAND').map(e => e.label).sort()).toEqual(['101', '102', '103', '104']);
    expect(meta.stands).toBe(4);
  });

  it('ВПП — ориентир и не входит в дорожный граф', () => {
    const runway = layout.elements.find(e => e.kind === 'RUNWAY');
    expect(runway).toBeDefined();
    expect(meta.runways).toBe(1);
    const runwayId = runway!.id;
    expect(layout.connections.some(c => c.from === runwayId || c.to === runwayId)).toBe(false);
  });

  it('оторванный обрывок рулёжки отсечён (наибольшая связная компонента)', () => {
    expect(meta.droppedFragments).toBeGreaterThanOrEqual(2);
    const ids = new Set(layout.elements.map(e => e.id));
    expect(ids.has('OSM-40')).toBe(false);
    expect(ids.has('OSM-41')).toBe(false);
  });

  it('граф связный: все вершины достижимы друг из друга', () => {
    const verts = layout.elements.filter(e => e.kind !== 'RUNWAY').map(e => e.id);
    const adj = new Map<string, string[]>(verts.map(v => [v, []]));
    for (const c of layout.connections) {
      adj.get(c.from as string)?.push(c.to as string);
      adj.get(c.to as string)?.push(c.from as string);
    }
    const seen = new Set<string>([verts[0]]);
    const stack = [verts[0]];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const n of adj.get(cur) ?? []) if (!seen.has(n)) { seen.add(n); stack.push(n); }
    }
    expect(seen.size).toBe(verts.length);
  });

  it('координаты в пределах карты 0..100', () => {
    for (const e of layout.elements) {
      expect(e.x).toBeGreaterThanOrEqual(0);
      expect(e.x).toBeLessThanOrEqual(100);
      expect(e.y).toBeGreaterThanOrEqual(0);
      expect(e.y).toBeLessThanOrEqual(100);
    }
  });

  it('создаётся база смены, схема проходит проверку без ошибок «нет стоянок/базы»', () => {
    expect(layout.elements.some(e => e.kind === 'DUTY_STATION')).toBe(true);
    expect(report.stands).toBe(4);
    expect(report.bases).toBeGreaterThanOrEqual(1);
    const errors = report.issues.filter(i => i.level === 'error').map(i => i.text);
    expect(errors.join(' | ')).not.toMatch(/Нет ни одной стоянки|Нет базы смены/);
  });

  it('метры сохранены: фикстура помещается в карту без сжатия', () => {
    expect(meta.scale).toBe(1);
  });

  it('результат переживает экспорт и импорт редактора', () => {
    const parsed = parseAirfieldJson(exportAirfieldJson(layout));
    expect(parsed.error).toBeUndefined();
    expect(parsed.layout?.elements.length).toBe(layout.elements.length);
  });

  it('пустая сеть рулёжек — понятная ошибка', () => {
    const only = { elements: data.elements.filter(e => e.tags?.aeroway === 'runway' || e.type === 'node') };
    expect(() => buildLayoutFromOverpass(only as OverpassResponse, 'UUEE')).toThrowError(OsmImportError);
  });

  it('стоянка вне дорог подключается к ближайшей вершине, дальняя отбрасывается', () => {
    const extra: OverpassResponse = {
      elements: [
        ...data.elements,
        // ~20 м от узла 20 — подключается
        { type: 'node', id: 900, lat: 55.97016, lon: 37.41500, tags: { aeroway: 'parking_position', ref: '900' } },
        // далеко от сети — отбрасывается
        { type: 'node', id: 901, lat: 55.9900, lon: 37.4300, tags: { aeroway: 'parking_position', ref: '901' } }
      ]
    };
    const r = buildLayoutFromOverpass(extra, 'UUEE');
    expect(r.layout.elements.some(e => e.id === 'OSM-900')).toBe(true);
    expect(r.layout.elements.some(e => e.id === 'OSM-901')).toBe(false);
    expect(r.meta.droppedStands).toBe(1);
  });
});

describe('osmImport: здания и ВПП под углом', () => {
  const lat = 55.9702;
  const lon = 37.4140;
  const d = 0.0004;
  const withBuildings: OverpassResponse = {
    elements: [
      ...data.elements,
      { type: 'node', id: 3001, lat: lat + d, lon: lon - d },
      { type: 'node', id: 3002, lat: lat + d, lon: lon + d },
      { type: 'node', id: 3003, lat: lat - d, lon: lon + d },
      { type: 'node', id: 3004, lat: lat - d, lon: lon - d },
      { type: 'way', id: 3100, nodes: [3001, 3002, 3003, 3004, 3001], tags: { aeroway: 'terminal', building: 'terminal', name: 'Терминал B' } },
      { type: 'way', id: 3101, nodes: [3001, 3002, 3003, 3004, 3001], tags: { building: 'hangar' } },
      { type: 'way', id: 3102, nodes: [3001, 3002, 3003], tags: { building: 'terminal' } }
    ]
  };
  const r = buildLayoutFromOverpass(withBuildings, 'UUEE');

  it('запрос просит терминалы и ангары', () => {
    expect(buildOverpassQuery('UUEE')).toContain('terminal|hangar');
  });

  it('терминал и ангар становятся контурами; незамкнутая линия пропускается', () => {
    const term = r.layout.elements.find(e => e.id === 'BLD-3100')!;
    expect(term.kind).toBe('TERMINAL');
    expect(term.label).toBe('Терминал B');
    expect(term.points!.length).toBe(4);
    expect(r.layout.elements.find(e => e.id === 'BLD-3101')!.label).toBe('');
    expect(r.layout.elements.some(e => e.id === 'BLD-3102')).toBe(false);
    expect(r.meta.buildings).toBe(2);
  });

  it('карта рисует контур здания как у Шереметьево, а ВПП — по двум концам', () => {
    const scene = buildCustomScene(r.layout.elements, r.layout.connections);
    const term = scene.terminals.find(t => t.id === 'BLD-3100')!;
    expect(term.points!.length).toBe(4);
    expect(term.labelAt).not.toBeNull();
    expect(scene.terminals.find(t => t.id === 'BLD-3101')!.labelAt).toBeNull();
    const rwy = r.layout.elements.find(e => e.kind === 'RUNWAY')!;
    const sr = scene.runways.find(x => x.id === rwy.id)!;
    expect(Math.round(sr.a.x)).toBe(Math.round((rwy.points![0].x / 100) * 1000));
    expect(Math.round(sr.b.y)).toBe(Math.round((rwy.points![1].y / 100) * 700));
  });

  it('контуры переживают сохранение и загрузку файла схемы', () => {
    const back = parseAirfieldJson(exportAirfieldJson(r.layout));
    expect(back.layout?.elements.find(e => e.id === 'BLD-3100')?.points?.length).toBe(4);
  });
});

describe('osmImport: загрузка из Overpass', () => {
  it('проверка кода ИКАО', () => {
    expect(isValidIcao('UUEE')).toBe(true);
    expect(isValidIcao('uuee')).toBe(false);
    expect(isValidIcao('UUE')).toBe(false);
  });

  it('запрос ограничивает область аэродрома и содержит ИКАО', () => {
    const q = buildOverpassQuery('UUEE');
    expect(q).toContain('"icao"="UUEE"');
    expect(q).toContain('out body');
  });

  it('неверный код — BAD_ICAO без обращения к сети', async () => {
    let calls = 0;
    const f: FetchLike = async () => { calls++; return { ok: true, status: 200, json: async () => ({}) }; };
    await expect(fetchAirportOverpass('XX', { fetchImpl: f })).rejects.toMatchObject({ code: 'BAD_ICAO' });
    expect(calls).toBe(0);
  });

  it('при сбое первого зеркала переходит ко второму', async () => {
    const urls: string[] = [];
    const retries: string[] = [];
    const f: FetchLike = async (url) => {
      urls.push(url);
      if (urls.length === 1) throw new Error('EOF');
      return { ok: true, status: 200, json: async () => data };
    };
    const res = await fetchAirportOverpass('UUEE', {
      fetchImpl: f, mirrors: ['https://a', 'https://b'], pauseMs: 0, onRetry: r => retries.push(r.mirror)
    });
    expect(res.elements.length).toBeGreaterThan(0);
    expect(urls).toEqual(['https://a', 'https://b']);
    expect(retries).toEqual(['https://a']);
  });

  it('HTTP 429 на всех зеркалах — NETWORK', async () => {
    const f: FetchLike = async () => ({ ok: false, status: 429, json: async () => ({}) });
    await expect(
      fetchAirportOverpass('UUEE', { fetchImpl: f, mirrors: ['https://a'], rounds: 2, pauseMs: 0 })
    ).rejects.toMatchObject({ code: 'NETWORK' });
  });

  it('аэродром не найден — NOT_FOUND, остальные зеркала не опрашиваются', async () => {
    let calls = 0;
    const f: FetchLike = async () => { calls++; return { ok: true, status: 200, json: async () => ({ elements: [] }) }; };
    await expect(
      fetchAirportOverpass('ZZZZ', { fetchImpl: f, mirrors: ['https://a', 'https://b'], pauseMs: 0 })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(calls).toBe(1);
  });

  it('importAirportByIcao: нормализует регистр и строит схему', async () => {
    const r = await importAirportByIcao(' uuee ', { fetchImpl: okFetch(data) });
    expect(r.meta.icao).toBe('UUEE');
    expect(r.meta.stands).toBe(4);
  });
});
