import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { openStore, openPgStore } from './store.mjs';

const pgUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;

const backends = [
  { name: 'SQLite (:memory:)', open: async () => openStore(':memory:') }
];

if (pgUrl) {
  backends.push({
    name: `PostgreSQL (${pgUrl.replace(/:[^:@]+@/, ':****@')})`,
    open: async () => openPgStore(pgUrl)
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
