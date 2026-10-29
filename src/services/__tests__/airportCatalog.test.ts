import { describe, it, expect } from 'vitest';
import { parseAerodromeList, loadLocalAirport, loadAirportIndex, searchAirports, localAirportUrl, type CatalogAirport } from '../airportCatalog';
import { importAirport } from '../osmImport';
import UUWW from '../__fixtures__/UUWW.osm.json';

describe('каталог аэропортов России', () => {
  it('список: один аэродром на код, без заброшенных, русское название', () => {
    const list = parseAerodromeList({ elements: [
      { type: 'way', id: 1, center: { lat: 55.6, lon: 37.3 }, tags: { aeroway: 'aerodrome', icao: 'UUWW', iata: 'VKO', name: 'Vnukovo', 'name:ru': 'Внуково' } },
      { type: 'node', id: 2, lat: 55.6, lon: 37.3, tags: { aeroway: 'aerodrome', icao: 'uuww' } },
      { type: 'node', id: 3, lat: 50, lon: 40, tags: { aeroway: 'aerodrome', icao: 'XXXX', 'disused:aeroway': 'aerodrome' } },
      { type: 'node', id: 4, lat: 50, lon: 40, tags: { aeroway: 'aerodrome', icao: 'BAD' } },
      { type: 'node', id: 5, lat: 59.8, lon: 30.2, tags: { aeroway: 'aerodrome', icao: 'ULLI', name: 'Пулково' } }
    ] });
    expect(list.map(a => a.icao)).toEqual(['UUWW', 'ULLI']);
    expect(list[0]).toMatchObject({ name: 'Внуково', iata: 'VKO' });
  });

  it('снимок и список берутся по относительному адресу; нет каталога — null, без исключений', async () => {
    expect(localAirportUrl('uuww')).toBe('airports/UUWW.json');
    const seen: string[] = [];
    const ok = async (u: string) => { seen.push(u); return { ok: true, json: async () => (u.endsWith('index.json') ? { generatedAt: 'x', airports: [] } : UUWW) }; };
    expect((await loadLocalAirport('UUWW', ok))?.elements.length).toBeGreaterThan(0);
    expect(await loadAirportIndex(ok)).toEqual({ generatedAt: 'x', airports: [] });
    expect(seen).toEqual(['airports/UUWW.json', 'airports/index.json']);
    expect(await loadLocalAirport('UUWW', async () => ({ ok: false, json: async () => null }))).toBeNull();
    expect(await loadLocalAirport('UUWW', async () => { throw new Error('offline'); })).toBeNull();
  });

  it('импорт берёт аэропорт из каталога и не ходит в Overpass', async () => {
    let network = 0;
    const model = await importAirport('Внуково', {
      localFetch: async () => ({ ok: true, json: async () => UUWW }),
      fetchImpl: async () => { network++; throw new Error('сеть не нужна'); }
    });
    expect(network).toBe(0);
    expect(model.report.counts.stands).toBeGreaterThan(20);
  });

  it('без снимка в каталоге импорт идёт в сеть', async () => {
    let network = 0;
    await expect(importAirport('UUWW', {
      localFetch: async () => ({ ok: false, json: async () => null }),
      fetchImpl: async () => { network++; return { ok: true, status: 200, json: async () => UUWW }; },
      rounds: 1, pauseMs: 0
    })).resolves.toBeTruthy();
    expect(network).toBe(1);
  });

  it('поиск по коду и названию', () => {
    const list = [{ icao: 'UUWW', iata: 'VKO', name: 'Внуково' }, { icao: 'ULLI', iata: 'LED', name: 'Пулково' }] as CatalogAirport[];
    expect(searchAirports(list, 'вну').map(a => a.icao)).toEqual(['UUWW']);
    expect(searchAirports(list, 'led').map(a => a.icao)).toEqual(['ULLI']);
    expect(searchAirports(list, '').length).toBe(2);
  });
});
