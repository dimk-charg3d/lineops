import { describe, it, expect } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
  SchemeArchive, MemorySchemeStore, IndexedDbSchemeStore, layoutHash, layoutStats, layoutThumb, pluralRu, MAX_VERSIONS, MAX_RECORDS, type SchemeStore
} from '../schemeArchive';
import type { AirfieldLayout } from '../airfieldLayout';
import type { AirportElement, AirportConnection } from '../../types';

/** Схема из n стоянок и дорог между ними; seed меняет содержимое */
const layout = (n = 3, seed = 0): AirfieldLayout => {
  const elements = [
    { id: 'DS1', kind: 'DUTY_STATION', x: 10, y: 10, label: 'ПТО' },
    ...Array.from({ length: n }, (_, i) => ({ id: `S${i}`, kind: 'STAND', x: 20 + i * 10 + seed, y: 40, label: String(100 + i) }))
  ] as AirportElement[];
  const connections = elements.slice(1).map((e, i) => ({ id: `C${i}`, from: 'DS1', to: e.id, kind: 'ROAD' })) as AirportConnection[];
  return { elements, connections };
};

const memory = (): { store: SchemeStore; ls: Map<string, string> } => ({ store: new MemorySchemeStore(), ls: new Map() });
const idb = (): { store: SchemeStore; ls: Map<string, string> } => ({ store: new IndexedDbSchemeStore(new IDBFactory()), ls: new Map() });

describe.each([['в памяти', memory], ['IndexedDB', idb]])('архив схем: хранилище «%s»', (_name, make) => {
  const setup = () => {
    const { store, ls } = make();
    let t = 1_000_000;
    const storage = { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => { ls.set(k, v); } };
    const archive = new SchemeArchive(store, storage, () => (t += 1000));
    return { archive, store, ls };
  };

  it('применённая схема попадает в архив со статистикой и становится последней', async () => {
    const { archive } = setup();
    const { meta, created } = await archive.archive(layout(3), { name: 'Тестовый перрон', kind: 'CUSTOM' });
    expect(created).toBe(true);
    expect(meta).toMatchObject({ name: 'Тестовый перрон', version: 1, kind: 'CUSTOM', pinned: false });
    expect(meta.stats).toEqual({ stands: 3, bases: 1, elements: 4, connections: 3, hasDecor: false });
    expect(archive.getLast()).toEqual({ mode: 'CUSTOM', id: meta.id });
    expect((await archive.list()).map(m => m.id)).toEqual([meta.id]);
  });

  it('то же содержимое не плодит дубли, а обновляет «открыта»', async () => {
    const { archive } = setup();
    const a = await archive.archive(layout(3), { name: 'A', kind: 'CUSTOM' });
    const b = await archive.archive(layout(3), { name: 'другое имя', kind: 'CUSTOM' });
    expect(b.created).toBe(false);
    expect(b.meta.id).toBe(a.meta.id);
    expect(b.meta.lastUsedAt).toBeGreaterThan(a.meta.lastUsedAt);
    expect(await archive.list()).toHaveLength(1);
  });

  it('правка схемы с тем же названием — новая версия, прежняя сохраняется; другое название — новая схема', async () => {
    const { archive } = setup();
    const v1 = await archive.archive(layout(3, 0), { name: 'Перрон', kind: 'CUSTOM' });
    const v2 = await archive.archive(layout(4, 0), { name: 'перрон', kind: 'CUSTOM' });
    const other = await archive.archive(layout(5, 0), { name: 'Другой', kind: 'CUSTOM' });
    expect(v2.meta).toMatchObject({ version: 2, lineage: v1.meta.lineage });
    expect(other.meta.lineage).not.toBe(v1.meta.lineage);
    expect(other.meta.version).toBe(1);
    expect((await archive.list()).length).toBe(3);
    // прежняя версия открывается и содержит прежнее
    const old = await archive.open(v1.meta.id);
    expect(old!.layout.elements.filter(e => e.kind === 'STAND')).toHaveLength(3);
  });

  it('открытие из архива делает схему последней; список — недавние первыми', async () => {
    const { archive } = setup();
    const a = await archive.archive(layout(3), { name: 'A', kind: 'CUSTOM' });
    const b = await archive.archive(layout(4), { name: 'B', kind: 'CUSTOM' });
    expect((await archive.list()).map(m => m.name)).toEqual(['B', 'A']);
    await archive.open(a.meta.id);
    expect((await archive.list()).map(m => m.name)).toEqual(['A', 'B']);
    expect(archive.getLast()).toEqual({ mode: 'CUSTOM', id: a.meta.id });
    expect(await archive.open('нет')).toBeNull();
    // peek читает схему и не меняет, какая открыта последней
    expect((await archive.peek(b.meta.id))!.elements.length).toBe(5);
    expect(archive.getLast()).toEqual({ mode: 'CUSTOM', id: a.meta.id });
  });

  it('при запуске открывается прошлая схема; если её нет или выбран Шереметьево — null', async () => {
    const { archive } = setup();
    expect(await archive.loadDefault()).toBeNull();
    const a = await archive.archive(layout(3), { name: 'A', kind: 'CUSTOM' });
    expect((await archive.loadDefault())!.meta.id).toBe(a.meta.id);
    archive.setLast({ mode: 'SVO' });
    expect(await archive.loadDefault()).toBeNull();
    archive.setLast({ mode: 'CUSTOM', id: 'удалена' });
    expect(await archive.loadDefault()).toBeNull();
  });

  it('удаление последней схемы возвращает указатель на Шереметьево', async () => {
    const { archive } = setup();
    const a = await archive.archive(layout(3), { name: 'A', kind: 'CUSTOM' });
    await archive.remove(a.meta.id);
    expect(archive.getLast()).toEqual({ mode: 'SVO' });
    expect(await archive.list()).toEqual([]);
  });

  it(`версий одной схемы хранится не больше ${MAX_VERSIONS}; закреплённая и последняя не вытесняются`, async () => {
    const { archive } = setup();
    const first = await archive.archive(layout(3, 0), { name: 'Перрон', kind: 'CUSTOM' });
    await archive.pin(first.meta.id, true);
    for (let i = 1; i <= MAX_VERSIONS + 4; i++) await archive.archive(layout(3, i), { name: 'Перрон', kind: 'CUSTOM' });
    const list = await archive.list();
    expect(list.length).toBe(MAX_VERSIONS + 1); // лимит + закреплённая первая
    expect(list.some(m => m.id === first.meta.id)).toBe(true);
    expect(Math.max(...list.map(m => m.version))).toBe(MAX_VERSIONS + 5);
  });

  it(`общий потолок ${MAX_RECORDS} записей: уходят давно не открывавшиеся, закреплённые остаются`, async () => {
    const { archive } = setup();
    const keep = await archive.archive(layout(3, 500), { name: 'Важная', kind: 'CUSTOM' });
    await archive.pin(keep.meta.id, true);
    for (let i = 0; i < MAX_RECORDS + 5; i++) await archive.archive(layout(3, i), { name: `Схема ${i}`, kind: 'CUSTOM' });
    const list = await archive.list();
    expect(list.length).toBe(MAX_RECORDS); // потолок считает и закреплённые, но вытесняет только незакреплённые
    expect(list.some(m => m.id === keep.meta.id)).toBe(true);
    expect(list.some(m => m.name === 'Схема 0')).toBe(false);
    expect(list.some(m => m.name === `Схема ${MAX_RECORDS + 4}`)).toBe(true);
  });

  it('переименование и закрепление; пустое имя игнорируется', async () => {
    const { archive } = setup();
    const a = await archive.archive(layout(3), { name: 'A', kind: 'CUSTOM' });
    await archive.rename(a.meta.id, '  Новое имя  ');
    await archive.rename(a.meta.id, '   ');
    await archive.pin(a.meta.id, true);
    expect((await archive.list())[0]).toMatchObject({ name: 'Новое имя', pinned: true });
  });

  it('экспорт и импорт файла: туда и обратно; битый файл — понятная ошибка', async () => {
    const { archive } = setup();
    const a = await archive.archive(layout(3), { name: 'A', kind: 'CUSTOM' });
    const json = await archive.exportJson(a.meta.id);
    expect(json).toContain('lineops-airfield');
    const { archive: other } = setup();
    const r = await other.importJson(json!, 'Из файла');
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.meta.kind).toBe('IMPORT'); expect(r.meta.stats.stands).toBe(3); }
    const bad = await other.importJson('{не json');
    expect(bad).toEqual({ ok: false, error: expect.stringContaining('JSON') });
    expect(await other.importJson(JSON.stringify({ elements: [], connections: [] }))).toMatchObject({ ok: false });
  });

  it('прежнее автосохранение переносится один раз и не меняет, что открывается по умолчанию', async () => {
    const { archive } = setup();
    const meta = await archive.importLegacy(layout(3));
    expect(meta?.name).toBe('Прежнее автосохранение');
    expect(archive.getLast()).toEqual({ mode: 'SVO' }); // раньше по умолчанию открывалось Шереметьево
    expect(await archive.importLegacy(layout(4))).toBeNull(); // архив уже не пуст
    expect(await archive.importLegacy(null)).toBeNull();
    expect(await archive.list()).toHaveLength(1);
  });

  it('повреждённый указатель не ломает запуск', async () => {
    const { archive, ls } = setup();
    ls.set('lineops.scheme.last.v1', '{не json');
    expect(archive.getLast()).toEqual({ mode: 'SVO' });
    expect(await archive.loadDefault()).toBeNull();
  });
});

describe('содержимое схемы', () => {
  it('хэш зависит от содержимого, но не от названия; оформление (decor) учитывается', () => {
    expect(layoutHash(layout(3))).toBe(layoutHash(layout(3)));
    expect(layoutHash(layout(3))).not.toBe(layoutHash(layout(4)));
    const d = { ...layout(3), decor: { aprons: [], taxiways: [], context: [], stands: {} } };
    expect(layoutHash(d)).not.toBe(layoutHash(layout(3)));
    expect(layoutStats(d).hasDecor).toBe(true);
  });

  it('миниатюра ограничена по числу линий и точек и укладывается в рамку 100 × 70', () => {
    const big = layout(3);
    big.elements = [big.elements[0], ...Array.from({ length: 2000 }, (_, i) => ({ id: `B${i}`, kind: 'STAND', x: (i % 50) * 2, y: (i % 40) * 2, label: String(i) }))] as AirportElement[];
    big.connections = big.elements.slice(1).map((e, i) => ({ id: `K${i}`, from: 'DS1', to: e.id, kind: 'ROAD' })) as AirportConnection[];
    const t = layoutThumb(big, 100, 50);
    expect(t.lines.length).toBeLessThanOrEqual(100);
    expect(t.dots.length).toBeLessThanOrEqual(50);
    expect(t.lines.flat().every(v => v >= 0 && v <= 100)).toBe(true);
    expect(layoutThumb(layout(3)).dots).toHaveLength(3);
  });
});

describe('склонение', () => {
  it('1 стоянка, 2 стоянки, 5 стоянок, 11–14 — «стоянок», 21 — «стоянка»', () => {
    const f = (n: number) => pluralRu(n, 'стоянка', 'стоянки', 'стоянок');
    expect([0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111].map(f)).toEqual([
      'стоянок', 'стоянка', 'стоянки', 'стоянки', 'стоянок', 'стоянок', 'стоянок', 'стоянок', 'стоянка', 'стоянки', 'стоянок', 'стоянка', 'стоянок'
    ]);
  });
});
