/**
 * ============================================================================
 * КАТАЛОГ АЭРОПОРТОВ РОССИИ, ВЫКАЧАННЫХ ЗАРАНЕЕ
 * ----------------------------------------------------------------------------
 * В контейнер вместе с сайтом кладутся снимки OSM всех российских аэропортов:
 *   airports/index.json     — список: код, название, координаты, что нашлось;
 *   airports/<ИКАО>.json    — снимок OSM (ответ Overpass с геометрией) для одного аэропорта.
 * Их делает `npm run airports:fetch` (при сборке образа — автоматически), а приложение
 * строит схему перрона из снимка теми же правилами, что и из сети. Так выпадающий список
 * работает без интернета, а Overpass не нагружается каждым открытием схемы.
 *
 * Модуль не зависит от React и DOM; `fetch` передаётся параметром.
 * ============================================================================
 */

import type { OverpassGeomResponse } from './airportBuilder';

export interface CatalogAirport {
  icao: string;
  iata: string;
  /** Название: русское, если есть в OSM */
  name: string;
  lat: number;
  lon: number;
  /** Схема построена: есть рулёжки или стоянки. Без этого снимок лежит, но схемы нет */
  mapped: boolean;
  stands: number;
  roadKm: number;
  /** Размер снимка, КБ */
  kb: number;
}

export interface AirportIndex {
  /** Когда выкачано (ISO) */
  generatedAt: string;
  airports: CatalogAirport[];
}

export type LocalFetch = (url: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/** Список аэродромов России с кодом ИКАО: теги и центр, без геометрии */
export const RUSSIA_AERODROMES_QUERY = [
  '[out:json][timeout:180];',
  'area["ISO3166-1"="RU"][admin_level=2]->.ru;',
  'nwr["aeroway"="aerodrome"]["icao"~"^[A-Z]{4}$"](area.ru);',
  'out tags center;'
].join('\n');

interface ListElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

export interface AerodromeStub { icao: string; iata: string; name: string; lat: number; lon: number }

/** Разбор ответа со списком: по одной записи на код ИКАО, без закрытых и заброшенных аэродромов */
export function parseAerodromeList(resp: { elements: ListElement[] }): AerodromeStub[] {
  const byIcao = new Map<string, AerodromeStub>();
  for (const e of resp.elements) {
    const t = e.tags ?? {};
    const icao = (t.icao ?? '').trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(icao)) continue;
    if (t['disused:aeroway'] || t['abandoned:aeroway'] || t.disused === 'yes' || t.abandoned === 'yes') continue;
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (lat === undefined || lon === undefined) continue;
    const name = (t['name:ru'] ?? t.name ?? t['name:en'] ?? icao).trim();
    const prev = byIcao.get(icao);
    // дубли (территория и точка): берём ту запись, у которой есть название
    if (prev && prev.name !== icao) continue;
    byIcao.set(icao, { icao, iata: (t.iata ?? '').trim().toUpperCase(), name, lat, lon });
  }
  return [...byIcao.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

/** Адрес снимка: относительный, чтобы работало и по /lineops/, и в корне, и в подпапке */
export const localAirportUrl = (icao: string) => `airports/${icao.toUpperCase()}.json`;
export const AIRPORT_INDEX_URL = 'airports/index.json';

/** Снимок аэропорта из каталога; null — каталога нет или такого аэропорта в нём нет */
export async function loadLocalAirport(icao: string, fetchImpl?: LocalFetch): Promise<OverpassGeomResponse | null> {
  const doFetch = fetchImpl ?? (typeof fetch === 'function' && typeof window !== 'undefined' ? ((u: string) => fetch(u)) as LocalFetch : null);
  if (!doFetch) return null;
  try {
    const res = await doFetch(localAirportUrl(icao));
    if (!res.ok) return null;
    const json = (await res.json()) as OverpassGeomResponse;
    return json && Array.isArray(json.elements) && json.elements.length > 0 ? json : null;
  } catch {
    return null;
  }
}

/** Список аэропортов каталога; пустой — каталога нет */
export async function loadAirportIndex(fetchImpl?: LocalFetch): Promise<AirportIndex | null> {
  const doFetch = fetchImpl ?? (typeof fetch === 'function' && typeof window !== 'undefined' ? ((u: string) => fetch(u)) as LocalFetch : null);
  if (!doFetch) return null;
  try {
    const res = await doFetch(AIRPORT_INDEX_URL);
    if (!res.ok) return null;
    const json = (await res.json()) as AirportIndex;
    return json && Array.isArray(json.airports) ? json : null;
  } catch {
    return null;
  }
}

/** Поиск по списку: код ИКАО/ИАТА или часть названия без учёта регистра и «ё» */
export function searchAirports(list: CatalogAirport[], query: string): CatalogAirport[] {
  const q = query.trim().toLowerCase().replace(/ё/g, 'е');
  if (!q) return list;
  return list.filter(a => a.icao.toLowerCase().includes(q) || a.iata.toLowerCase() === q || a.name.toLowerCase().replace(/ё/g, 'е').includes(q));
}
