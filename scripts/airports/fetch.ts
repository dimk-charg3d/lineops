/**
 * Выкачивает снимки OSM всех российских аэропортов в public/airports (каталог для сайта и контейнера).
 *
 *   npm run airports:fetch                      # все аэропорты; уже выкачанные пропускаются, можно прервать и продолжить
 *   npm run airports:fetch -- --only UUEE,UUWW  # только эти
 *   npm run airports:fetch -- --limit 20 --pause 6000 --refresh
 *
 * Overpass — общий бесплатный сервис: запросы идут по одному с паузой между ними (по умолчанию 4 с),
 * при отказе — повтор с нарастающей паузой. Данные © участники OpenStreetMap (ODbL).
 * Сборка: vite build --config vite.airports.config.ts (см. npm-скрипты).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAirportModel, type OverpassGeomResponse } from '../../src/services/airportBuilder';
import { OVERPASS_MIRRORS, OsmImportError, fetchAirportSnapshot, fetchRussiaAerodromes } from '../../src/services/osmImport';
import { RUSSIA_AERODROMES_QUERY, parseAerodromeList, type AirportIndex, type CatalogAirport } from '../../src/services/airportCatalog';

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const OUT = opt('out') ?? 'public/airports';
const PAUSE = Number(opt('pause') ?? 4000);
const LIMIT = Number(opt('limit') ?? Infinity);
const ONLY = opt('only')?.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
const REFRESH = args.includes('--refresh');

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const UA = 'LineOps-airport-prefetch (https://github.com/dimk-charg3d/lineops)';

/** fetch с честным User-Agent: Overpass отвечает 406 на безымянных клиентов */
const fetchImpl = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) =>
  fetch(url, { ...init, headers: { ...init.headers, 'User-Agent': UA, Accept: 'application/json' } });

mkdirSync(OUT, { recursive: true });
const write = (file: string, text: string) => { const tmp = `${file}.tmp`; writeFileSync(tmp, text); renameSync(tmp, file); };

async function withBackoff<T>(label: string, run: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try { return await run(); } catch (err) {
      if (err instanceof OsmImportError && err.code === 'NOT_FOUND') throw err;
      lastErr = err;
      const wait = PAUSE * attempt * 3;
      console.warn(`  ${label}: ${err instanceof Error ? err.message : err} — повтор через ${Math.round(wait / 1000)} с`);
      await sleep(wait);
    }
  }
  throw lastErr;
}

const listFile = join(OUT, 'list.json');
let stubs = existsSync(listFile) && !REFRESH ? JSON.parse(readFileSync(listFile, 'utf8')) as ReturnType<typeof parseAerodromeList> : null;
if (!stubs) {
  console.log('Список аэродромов России…');
  const resp = await withBackoff('список', () => fetchRussiaAerodromes(RUSSIA_AERODROMES_QUERY, { fetchImpl, mirrors: OVERPASS_MIRRORS, rounds: 1, pauseMs: 0 }));
  stubs = parseAerodromeList(resp as never);
  write(listFile, JSON.stringify(stubs));
}
console.log(`Аэродромов с кодом ИКАО: ${stubs.length}`);

let todo = ONLY ? stubs.filter(s => ONLY.includes(s.icao)) : stubs;
todo = todo.slice(0, LIMIT);

const indexFile = join(OUT, 'index.json');
const prev: Record<string, CatalogAirport> = existsSync(indexFile)
  ? Object.fromEntries((JSON.parse(readFileSync(indexFile, 'utf8')) as AirportIndex).airports.map(a => [a.icao, a]))
  : {};
const done: Record<string, CatalogAirport> = { ...prev };
const saveIndex = () => {
  const airports = Object.values(done).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  const index: AirportIndex = { generatedAt: new Date().toISOString(), airports };
  write(indexFile, JSON.stringify(index));
};

let n = 0, ok = 0, skipped = 0, empty = 0;
for (const s of todo) {
  n++;
  const file = join(OUT, `${s.icao}.json`);
  const label = `[${n}/${todo.length}] ${s.icao} ${s.name}`;
  let snapshot: OverpassGeomResponse | null = null;
  let fetched = false;
  if (existsSync(file) && !REFRESH) {
    try { snapshot = JSON.parse(readFileSync(file, 'utf8')) as OverpassGeomResponse; skipped++; } catch { snapshot = null; }
  } else if (prev[s.icao] && !prev[s.icao].mapped && !REFRESH) {
    skipped++; empty++; continue;                    // уже знаем, что схемы у него нет
  }
  if (!snapshot) {
    try {
      snapshot = await withBackoff(label, () => fetchAirportSnapshot(s.icao, { fetchImpl, mirrors: OVERPASS_MIRRORS, rounds: 1, pauseMs: 0 }));
      fetched = true;
    } catch (err) {
      console.log(`${label}: схемы нет (${err instanceof Error ? err.message : err})`);
      done[s.icao] = { ...s, mapped: false, stands: 0, roadKm: 0, kb: 0 };
      empty++;
      saveIndex();
      await sleep(PAUSE);
      continue;
    }
  }
  try {
    const model = buildAirportModel(snapshot, s.icao);
    const text = JSON.stringify(snapshot);
    if (fetched) write(file, text);
    done[s.icao] = { ...s, name: model.report.name && model.report.name !== s.icao ? model.report.name : s.name, iata: model.report.iata || s.iata, mapped: true, stands: model.report.counts.stands, roadKm: model.report.counts.roadKm, kb: Math.round(text.length / 1024) };
    ok++;
    console.log(`${label}: ${done[s.icao].stands} стоянок, ${done[s.icao].roadKm} км дорог, ${done[s.icao].kb} КБ`);
  } catch (err) {
    console.log(`${label}: схема не строится (${err instanceof Error ? err.message : err})`);
    done[s.icao] = { ...s, mapped: false, stands: 0, roadKm: 0, kb: 0 };
    empty++;
  }
  if (n % 10 === 0) saveIndex();
  if (fetched) await sleep(PAUSE);
}
saveIndex();
console.log(`Готово: со схемой ${Object.values(done).filter(a => a.mapped).length}, без схемы ${Object.values(done).filter(a => !a.mapped).length}; в этом запуске: построено ${ok}, пропущено ${skipped}, без схемы ${empty}`);
