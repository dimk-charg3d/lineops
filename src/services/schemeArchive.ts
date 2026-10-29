/**
 * ============================================================================
 * АРХИВ СХЕМ ПОЛИГОНА (SCHEME ARCHIVE)
 * ----------------------------------------------------------------------------
 * Раньше схема своего полигона жила в одной ячейке автосохранения: новая
 * затирала прежнюю, а при следующем запуске открывалось Шереметьево. Теперь
 * каждая применённая схема уходит в архив:
 *   • версии: правка схемы с тем же названием — новая версия, прежние сохраняются;
 *   • одинаковое содержимое не плодит записей, а только обновляет «открыта»;
 *   • закреплённые схемы не вытесняются лимитами;
 *   • последняя использованная схема открывается при запуске по умолчанию.
 *
 * Хранилище — IndexedDB: настоящие аэропорты из OSM с оформлением весят
 * мегабайты и не помещаются в localStorage. Метаданные лежат отдельно от самих
 * схем, поэтому список открывается мгновенно. Без IndexedDB (приватный режим,
 * тесты) работает хранилище в памяти. Модуль без React, покрыт тестами.
 * ============================================================================
 */
import { exportAirfieldJson, parseAirfieldJson, type AirfieldLayout } from './airfieldLayout';

export type SchemeKind = 'CUSTOM' | 'OSM' | 'KATL' | 'IMPORT';

/** Склонение по числу: 1 стоянка, 2 стоянки, 5 стоянок */
export const pluralRu = (n: number, one: string, few: string, many: string): string => {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
};

export const SCHEME_KIND_LABEL: Record<SchemeKind, string> = {
  CUSTOM: 'Нарисована в редакторе',
  OSM: 'Аэропорт из OpenStreetMap',
  KATL: 'Модель Атланты',
  IMPORT: 'Загружена из файла'
};

export interface SchemeMeta {
  id: string;
  /** Одна схема в разных правках: у всех версий общий lineage */
  lineage: string;
  version: number;
  name: string;
  kind: SchemeKind;
  icao?: string;
  createdAt: number;
  /** Когда схему открывали в последний раз: по нему сортируется архив */
  lastUsedAt: number;
  pinned: boolean;
  hash: string;
  stats: { stands: number; bases: number; elements: number; connections: number; hasDecor: boolean };
  /** Размер записи, байт (для подсказки «сколько занимает архив») */
  bytes: number;
}

export interface SchemeStore {
  listMeta(): Promise<SchemeMeta[]>;
  getLayout(id: string): Promise<AirfieldLayout | null>;
  put(meta: SchemeMeta, layout: AirfieldLayout): Promise<void>;
  putMeta(meta: SchemeMeta): Promise<void>;
  remove(id: string): Promise<void>;
}

// ── Хранилища ────────────────────────────────────────────────────────────────

export class MemorySchemeStore implements SchemeStore {
  private metas = new Map<string, SchemeMeta>();
  private layouts = new Map<string, AirfieldLayout>();
  async listMeta() { return [...this.metas.values()].map(m => ({ ...m })); }
  async getLayout(id: string) { const l = this.layouts.get(id); return l ? structuredCloneSafe(l) : null; }
  async put(meta: SchemeMeta, layout: AirfieldLayout) { this.metas.set(meta.id, { ...meta }); this.layouts.set(meta.id, structuredCloneSafe(layout)); }
  async putMeta(meta: SchemeMeta) { if (this.metas.has(meta.id)) this.metas.set(meta.id, { ...meta }); }
  async remove(id: string) { this.metas.delete(id); this.layouts.delete(id); }
}

const structuredCloneSafe = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const DB_NAME = 'lineops-schemes';
const META = 'meta';
const LAYOUTS = 'layouts';

const req = <T,>(r: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const done = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });

export class IndexedDbSchemeStore implements SchemeStore {
  private db: Promise<IDBDatabase> | null = null;
  constructor(private factory: IDBFactory) {}

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = new Promise((resolve, reject) => {
        const r = this.factory.open(DB_NAME, 1);
        r.onupgradeneeded = () => {
          r.result.createObjectStore(META, { keyPath: 'id' });
          r.result.createObjectStore(LAYOUTS);
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return this.db;
  }

  async listMeta() {
    const db = await this.open();
    return (await req(db.transaction(META).objectStore(META).getAll())) as SchemeMeta[];
  }
  async getLayout(id: string) {
    const db = await this.open();
    return ((await req(db.transaction(LAYOUTS).objectStore(LAYOUTS).get(id))) as AirfieldLayout | undefined) ?? null;
  }
  async put(meta: SchemeMeta, layout: AirfieldLayout) {
    const db = await this.open();
    const tx = db.transaction([META, LAYOUTS], 'readwrite');
    tx.objectStore(META).put(meta);
    tx.objectStore(LAYOUTS).put(layout, meta.id);
    await done(tx);
  }
  async putMeta(meta: SchemeMeta) {
    const db = await this.open();
    const tx = db.transaction(META, 'readwrite');
    tx.objectStore(META).put(meta);
    await done(tx);
  }
  async remove(id: string) {
    const db = await this.open();
    const tx = db.transaction([META, LAYOUTS], 'readwrite');
    tx.objectStore(META).delete(id);
    tx.objectStore(LAYOUTS).delete(id);
    await done(tx);
  }
}

// ── Содержимое схемы ─────────────────────────────────────────────────────────

/** Быстрый хэш строки (cyrb53): для сравнения содержимого схем, не для безопасности */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export const layoutHash = (layout: AirfieldLayout): string => hashText(JSON.stringify({ e: layout.elements, c: layout.connections, d: layout.decor ?? null }));

export function layoutStats(layout: AirfieldLayout): SchemeMeta['stats'] {
  return {
    stands: layout.elements.filter(e => e.kind === 'STAND').length,
    bases: layout.elements.filter(e => e.kind === 'DUTY_STATION' || e.kind === 'PARKING' || e.kind === 'HANGAR').length,
    elements: layout.elements.length,
    connections: layout.connections.length,
    hasDecor: !!layout.decor
  };
}

const defaultName = (kind: SchemeKind, now: number) => {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
  return kind === 'OSM' ? `Аэропорт ${stamp}` : kind === 'IMPORT' ? `Из файла ${stamp}` : `Схема ${stamp}`;
};

const newId = () => `sch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

// ── Архив ────────────────────────────────────────────────────────────────────

/** Версий одной схемы, которые хранятся (не считая закреплённых) */
export const MAX_VERSIONS = 10;
/** Всего записей в архиве (не считая закреплённых) */
export const MAX_RECORDS = 60;

export type LastScheme = { mode: 'SVO' } | { mode: 'CUSTOM'; id: string };
const LAST_KEY = 'lineops.scheme.last.v1';

export interface Opened { meta: SchemeMeta; layout: AirfieldLayout }

export class SchemeArchive {
  constructor(
    private store: SchemeStore,
    private storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null,
    private now: () => number = Date.now
  ) {}

  /** Список для экрана архива: сначала открытые недавно */
  async list(): Promise<SchemeMeta[]> {
    return (await this.store.listMeta()).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  }

  /**
   * Положить применяемую схему в архив. Та же по содержимому — не дубль, а «открыта сейчас»;
   * с тем же названием, но другая — новая версия; иначе — новая схема.
   */
  async archive(layout: AirfieldLayout, opts: { name?: string; kind: SchemeKind; icao?: string }): Promise<{ meta: SchemeMeta; created: boolean }> {
    const hash = layoutHash(layout);
    const all = await this.store.listMeta();
    const same = all.find(m => m.hash === hash);
    const t = this.now();
    if (same) {
      const meta = { ...same, lastUsedAt: t };
      await this.store.putMeta(meta);
      this.setLast({ mode: 'CUSTOM', id: meta.id });
      return { meta, created: false };
    }
    const name = (opts.name ?? layout.decor?.name ?? defaultName(opts.kind, t)).trim().slice(0, 60) || defaultName(opts.kind, t);
    const sibling = all.filter(m => m.name.toLowerCase() === name.toLowerCase());
    const lineage = sibling[0]?.lineage ?? newId();
    const version = sibling.reduce((v, m) => Math.max(v, m.version), 0) + 1;
    const bytes = JSON.stringify(layout).length;
    const meta: SchemeMeta = {
      id: newId(), lineage, version, name, kind: opts.kind, ...(opts.icao ? { icao: opts.icao } : {}),
      createdAt: t, lastUsedAt: t, pinned: false, hash, stats: layoutStats(layout), bytes
    };
    await this.store.put(meta, layout);
    this.setLast({ mode: 'CUSTOM', id: meta.id });
    await this.prune();
    return { meta, created: true };
  }

  /** Открыть схему из архива: она становится «последней» и откроется при запуске */
  async open(id: string): Promise<Opened | null> {
    const meta = (await this.store.listMeta()).find(m => m.id === id);
    const layout = meta ? await this.store.getLayout(id) : null;
    if (!meta || !layout) return null;
    const next = { ...meta, lastUsedAt: this.now() };
    await this.store.putMeta(next);
    this.setLast({ mode: 'CUSTOM', id });
    return { meta: next, layout };
  }

  /** Содержимое схемы без отметки «открыта» (для миниатюр и экспорта) */
  peek(id: string): Promise<AirfieldLayout | null> { return this.store.getLayout(id); }

  async rename(id: string, name: string) {
    const meta = (await this.store.listMeta()).find(m => m.id === id);
    const clean = name.trim().slice(0, 60);
    if (meta && clean) await this.store.putMeta({ ...meta, name: clean });
  }

  async pin(id: string, pinned: boolean) {
    const meta = (await this.store.listMeta()).find(m => m.id === id);
    if (meta) await this.store.putMeta({ ...meta, pinned });
  }

  async remove(id: string) {
    await this.store.remove(id);
    if (this.getLast().mode === 'CUSTOM' && (this.getLast() as { id: string }).id === id) this.setLast({ mode: 'SVO' });
  }

  async exportJson(id: string): Promise<string | null> {
    const layout = await this.store.getLayout(id);
    return layout ? exportAirfieldJson(layout) : null;
  }

  /** Схема из файла .json: проверяется, как и раньше, и кладётся в архив */
  async importJson(text: string, name?: string): Promise<{ ok: true; meta: SchemeMeta; layout: AirfieldLayout } | { ok: false; error: string }> {
    const r = parseAirfieldJson(text);
    if (!r.layout) return { ok: false, error: r.error ?? 'Не удалось прочитать схему' };
    const { meta } = await this.archive(r.layout, { name, kind: 'IMPORT' });
    return { ok: true, meta, layout: r.layout };
  }

  // ── Что открывать при запуске ──────────────────────────────────────────────
  getLast(): LastScheme {
    try {
      const v = JSON.parse(this.storage?.getItem(LAST_KEY) ?? 'null');
      if (v?.mode === 'CUSTOM' && typeof v.id === 'string') return { mode: 'CUSTOM', id: v.id };
    } catch { /* повреждённая запись — как будто её нет */ }
    return { mode: 'SVO' };
  }

  setLast(v: LastScheme) {
    try { this.storage?.setItem(LAST_KEY, JSON.stringify(v)); } catch { /* без хранилища указатель не запоминается */ }
  }

  /** Схема, с которой стартует приложение: прошлая из архива; если её нет — null (тогда Шереметьево) */
  async loadDefault(): Promise<Opened | null> {
    const last = this.getLast();
    if (last.mode !== 'CUSTOM') return null;
    const meta = (await this.store.listMeta()).find(m => m.id === last.id);
    const layout = meta ? await this.store.getLayout(last.id) : null;
    return meta && layout ? { meta, layout } : null;
  }

  /**
   * Перенос прежнего автосохранения в архив (один раз): схема, которую приложение хранило до архива,
   * не пропадает. Указатель «последней» при этом не трогается: раньше по умолчанию открывалось Шереметьево.
   */
  async importLegacy(legacy: AirfieldLayout | null): Promise<SchemeMeta | null> {
    if (!legacy || legacy.elements.length === 0) return null;
    if ((await this.store.listMeta()).length > 0) return null;
    const before = this.getLast();
    const { meta } = await this.archive(legacy, { name: 'Прежнее автосохранение', kind: legacy.decor ? 'OSM' : 'CUSTOM' });
    this.setLast(before);
    return meta;
  }

  /** Лимиты: лишние версии одной схемы, затем общий потолок. Закреплённые и текущая последняя не удаляются */
  private async prune() {
    const last = this.getLast();
    const keep = (m: SchemeMeta) => m.pinned || (last.mode === 'CUSTOM' && last.id === m.id);
    let all = await this.store.listMeta();
    for (const lineage of new Set(all.map(m => m.lineage))) {
      const versions = all.filter(m => m.lineage === lineage).sort((a, b) => b.version - a.version);
      for (const old of versions.slice(MAX_VERSIONS).filter(m => !keep(m))) await this.store.remove(old.id);
    }
    all = await this.store.listMeta();
    const overflow = all.length - MAX_RECORDS;
    if (overflow > 0) {
      const victims = all.filter(m => !keep(m)).sort((a, b) => a.lastUsedAt - b.lastUsedAt).slice(0, overflow);
      for (const v of victims) await this.store.remove(v.id);
    }
  }
}

// ── Экземпляр приложения ─────────────────────────────────────────────────────

let shared: SchemeArchive | null = null;
export function schemeArchive(): SchemeArchive {
  if (!shared) {
    const idb = typeof indexedDB !== 'undefined' ? new IndexedDbSchemeStore(indexedDB) : null;
    shared = new SchemeArchive(idb ?? new MemorySchemeStore());
  }
  return shared;
}

// ── Миниатюра схемы ──────────────────────────────────────────────────────────

export interface Thumb {
  /** Дороги: пары точек в рамке 100 × 70 */
  lines: [number, number, number, number][];
  /** Стоянки */
  dots: [number, number][];
}

/** Лёгкий контур схемы для карточки архива: дороги линиями, стоянки точками; ограничено по числу */
export function layoutThumb(layout: AirfieldLayout, maxLines = 500, maxDots = 400): Thumb {
  const pos = new Map(layout.elements.map(e => [e.id, e]));
  const sx = (x: number) => Math.round(x * 10) / 10;
  const sy = (y: number) => Math.round(y * 0.7 * 10) / 10;
  const lines: Thumb['lines'] = [];
  const step = Math.max(1, Math.ceil(layout.connections.length / maxLines));
  layout.connections.forEach((c, i) => {
    if (i % step !== 0) return;
    const a = pos.get(c.from as string), b = pos.get(c.to as string);
    if (a && b) lines.push([sx(a.x), sy(a.y), sx(b.x), sy(b.y)]);
  });
  const stands = layout.elements.filter(e => e.kind === 'STAND');
  const dstep = Math.max(1, Math.ceil(stands.length / maxDots));
  const dots = stands.filter((_, i) => i % dstep === 0).map(e => [sx(e.x), sy(e.y)] as [number, number]);
  return { lines, dots };
}
