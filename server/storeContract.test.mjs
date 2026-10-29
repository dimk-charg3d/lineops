import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { openStore, openPgStore, pageSql } from './store.mjs';
import { createSealer } from './seal.mjs';

const pgUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;

const sealer = createSealer('c'.repeat(64));
const backends = [
  { name: 'SQLite (:memory:)', open: async () => openStore(':memory:') },
  { name: 'SQLite (:memory:), данные зашифрованы', open: async () => openStore(':memory:', { sealer }) }
];

if (pgUrl) {
  backends.push({
    name: `PostgreSQL (${pgUrl.replace(/:[^:@]+@/, ':****@')})`,
    open: async () => openPgStore(pgUrl)
  });
  backends.push({
    name: 'PostgreSQL, данные зашифрованы',
    open: async () => openPgStore(pgUrl, { sealer })
  });
}

for (const backend of backends) {
  describe(`Контракт хранилища: ${backend.name}`, () => {
    let store;

    beforeAll(async () => {
      store = await backend.open();
    });

    afterAll(async () => {
      if (store) await store.close();
    });

    it('1. Строгий хронологический порядок событий (FIFO)', async () => {
      const room = `ROOM_FIFO_${Date.now()}`;
      store.addEvent(1000, 'actor1', 'e1', { val: 1 }, room);
      store.addEvent(1001, 'actor2', 'e2', { val: 2 }, room);
      store.addEvent(1002, 'actor3', 'e3', { val: 3 }, room);

      const events = await store.listEvents({ room });
      expect(events.length).toBe(3);
      // Новые первыми
      expect(events[0].type).toBe('e3');
      expect(events[1].type).toBe('e2');
      expect(events[2].type).toBe('e1');
      expect(events[0].id).toBeGreaterThan(events[1].id);
      expect(events[1].id).toBeGreaterThan(events[2].id);
    });

    it('1a. Страницы журнала: after — следующие без пропусков, before — предыдущие', async () => {
      const room = `ROOM_PAGE_${Date.now()}`;
      for (let i = 1; i <= 5; i++) store.addEvent(2000 + i, 'a', `p${i}`, {}, room);
      const all = await store.listEvents({ room });
      const id = n => all.find(e => e.type === `p${n}`).id;
      const types = rows => rows.map(e => e.type);
      expect(types(await store.listEvents({ room, limit: 2 }))).toEqual(['p5', 'p4']);
      // Раньше after отдавал самые новые (p5, p4) и p2, p3 терялись
      expect(types(await store.listEvents({ room, limit: 2, afterId: id(1) }))).toEqual(['p3', 'p2']);
      expect(types(await store.listEvents({ room, limit: 2, beforeId: id(4) }))).toEqual(['p3', 'p2']);
      expect(types(await store.listEvents({ room, limit: 10, afterId: id(2), beforeId: id(5) }))).toEqual(['p4', 'p3']);
      store.addCommand(3000, 1, 'a', 'DISPATCHER', 'X', {}, room);
      store.addCommand(3001, 2, 'a', 'DISPATCHER', 'Y', {}, room);
      const cmds = await store.listCommands({ room });
      expect((await store.listCommands({ room, afterId: cmds[1].id })).map(c => c.type)).toEqual(['Y']);
    });

    it('2. Синхронное сохранение и моментальное получение latestSnapshot', () => {
      const room = `ROOM_SNAP_${Date.now()}`;
      const fakeState = { simClockSec: 42, workers: [{ id: 'W1' }] };
      store.saveSnapshot(5000, 42, fakeState, 10, room);

      // Вызов СИНХРОННЫЙ — результат не должен быть Promise
      const snap = store.latestSnapshot(room);
      expect(snap).toBeDefined();
      expect(snap).not.toBeInstanceOf(Promise);
      expect(snap.simSec).toBe(42);
      expect(snap.snapshot.workers[0].id).toBe('W1');
    });

    it('3. Корректное закрытие смены без гонок (createRoom -> closeRoom)', async () => {
      const roomCode = `ROOM_C_${Date.now()}`;
      store.createRoom(roomCode, 1000);
      expect(store.openRooms().some(r => r.code === roomCode)).toBe(true);

      store.closeRoom(roomCode, 1500, 'shift_ended');

      // Смена должна стать закрытой синхронно и исчезнуть из openRooms
      expect(store.openRooms().some(r => r.code === roomCode)).toBe(false);
      const room = store.getRoom(roomCode);
      expect(room).toBeDefined();
      expect(room.closedAt).toBe(1500);
      expect(room.closeReason).toBe('shift_ended');
    });

    it('3a. Архив смен: закрытая смена хранит итоги и итоговый снимок, журналы остаются; лишние смены вычищаются целиком', async () => {
      const tag = `ARC${Date.now() % 1e7}`;
      const codes = [`${tag}A`, `${tag}B`, `${tag}C`];
      for (const [i, code] of codes.entries()) {
        store.createRoom(code, 10_000 + i);
        store.addEvent(10_001 + i, 'system', 'room_opened', {}, code);
        store.addCommand(10_002 + i, 1, 'd', 'DISPATCHER', 'CREATE_CALL', { n: i }, code);
        store.saveSnapshot(10_003 + i, 1, { step: 1, room: code }, 20, code);
        store.saveSnapshot(10_004 + i, 2, { step: 2, room: code }, 20, code);
        store.saveSnapshot(10_005 + i, 3, { step: 3, room: code }, 20, code);
        store.closeRoom(code, 20_000 + i * 1000, 'idle', { tasks: { total: i + 1 }, text: 'итоги' });
      }
      // итоги и причина закрытия — в закрытой смене, видны сразу
      expect(store.getRoom(codes[1]).summary).toEqual({ tasks: { total: 2 }, text: 'итоги' });
      // от снимков остался только последний: итоговое состояние, по которому смену можно открыть
      expect(store.latestSnapshot(codes[0]).snapshot).toEqual({ step: 3, room: codes[0] });
      // архив: закрытые, новые первыми, с итогами
      const mine = store.closedRooms(500).filter(r => codes.includes(r.code));
      expect(mine.map(r => r.code)).toEqual([codes[2], codes[1], codes[0]]);
      expect(mine[0]).toMatchObject({ closeReason: 'idle', summary: { tasks: { total: 3 } } });
      // журналы закрытой смены остаются и читаются
      expect((await store.listEvents({ room: codes[0] })).length).toBe(1);
      expect((await store.listCommands({ room: codes[0] })).length).toBe(1);
      // открытые смены в архив не попадают
      const live = `${tag}L`;
      store.createRoom(live, 30_000);
      expect(store.closedRooms(500).some(r => r.code === live)).toBe(false);
      // вычистка: оставить N последних закрытых; удалённая смена пропадает вместе с журналами и снимком
      const all = store.closedRooms(500);
      const keep = all.length - 1; // выкинуть самую старую закрытую смену во всей базе
      const gone = await store.pruneClosedRooms(keep);
      expect(gone.length).toBe(1);
      expect(store.getRoom(gone[0])).toBeFalsy();
      expect(store.latestSnapshot(gone[0])).toBeNull();
      expect((await store.listEvents({ room: gone[0] })).length).toBe(0);
      store.closeRoom(live, 31_000, 'closed_by_desk');
      await store.purgeRoom(live);
      expect(store.getRoom(live)).toBeFalsy();
    });

    it('4. Синхронный трекинг сообщений Telegram (tgTrack -> tgTrail)', () => {
      const chatId = Math.floor(Math.random() * 1000000);
      store.tgTrack(chatId, 101);
      store.tgTrack(chatId, 102);

      // tgTrail отдаёт массив синхронно
      const trail = store.tgTrail(chatId);
      expect(Array.isArray(trail)).toBe(true);
      expect(trail).toEqual([101, 102]);

      store.tgClearTrail(chatId);
      expect(store.tgTrail(chatId)).toEqual([]);
    });
  });
}

describe('SQLite: индексы журнала по смене', () => {
  it('чтение журнала одной смены идёт по индексу, а не перебором таблицы', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { DatabaseSync } = await import('node:sqlite');
    const dir = mkdtempSync(join(tmpdir(), 'lineops-idx-'));
    const file = join(dir, 'db.sqlite');
    openStore(file).close();
    const db = new DatabaseSync(file);
    for (const [table, index] of [['events', 'events_room'], ['commands', 'commands_room'], ['decisions', 'decisions_room']]) {
      // Тот же SQL, что выполняет хранилище, — с параметрами, как в работе
      for (const forward of [false, true]) {
        const plan = db.prepare(`EXPLAIN QUERY PLAN ${pageSql('id', table, { byRoom: true, forward })}`).all().map(r => r.detail).join(' ');
        expect(plan, `${table} forward=${forward}`).toContain(index);
      }
    }
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
