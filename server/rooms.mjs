/**
 * Смены-комнаты: у каждой вкладки диспетчерской своя симуляция со своим
 * кодом, своими людьми и своим журналом. Ядра изолированы (ShiftEngine.enter),
 * поэтому смены живут в одном процессе и не мешают друг другу.
 *
 * Жизненный цикл: create → (работа) → close(reason) → reopen (тот же код). Закрывается:
 *   — по кнопке «Завершить смену» (closed_by_desk);
 *   — без открытой диспетчерской дольше idleMs (idle, 5 минут): вкладку закрыли —
 *     смена закрывается сама; перезагрузка страницы её не теряет;
 *   — когда нужна новая смена, а мест нет: вытесняется самая давно брошенная (evicted);
 *   — диспетчер ушёл на другой аэропорт (parked), как только у смены не осталось диспетчерских.
 * Закрытая не кнопкой смена поднимается обратно под тем же кодом (reopen): у аэропорта свой код.
 * При закрытии слушатели (бот) получают смену ещё живой — чтобы подвести
 * итоги, — затем клиенты отключаются, снимки удаляются, в журнале остаётся запись.
 * После перезапуска сервера открытые смены поднимаются из снимков.
 */
import { ShiftHost } from './host.mjs';
import { newRoomCode } from './ids.mjs';
import { silentLogger } from './log.mjs';
import { summarizeShift, isResumable } from './shiftSummary.mjs';

export const CLOSE_REASON_TEXT = {
  closed_by_desk: 'диспетчер завершил смену',
  idle: 'вкладку диспетчерской закрыли больше 5 минут назад',
  evicted: 'место понадобилось новой смене',
  parked: 'диспетчер перешёл на другой аэропорт: смена ждёт его возвращения',
  shutdown: 'сервер остановлен'
};

export class RoomManager {
  /**
   * @param {{
   *   store: any, createEngine: () => any, restoreEngine: (s: any) => any,
   *   now?: () => number, publishMs?: number, snapshotMs?: number,
   *   maxRooms?: number, idleMs?: number, log?: any, metrics?: any
   * }} opts
   */
  constructor({ store, createEngine, restoreEngine, now = Date.now, publishMs, snapshotMs, maxRooms = 5, idleMs = 5 * 60_000, archiveKeep = 100, log = silentLogger, metrics }) {
    this.store = store;
    this.log = log;
    this.metrics = metrics;
    this.createEngine = createEngine;
    this.restoreEngine = restoreEngine;
    this.now = now;
    this.hostOpts = { publishMs, snapshotMs };
    this.maxRooms = maxRooms;
    this.idleMs = idleMs;
    /** Сколько закрытых смен хранится в архиве; старшие удаляются целиком */
    this.archiveKeep = archiveKeep;
    /** @type {Map<string, { code: string, host: ShiftHost, createdAt: number, lastDeskAt: number }>} */
    this.rooms = new Map();
    this.closeListeners = new Set();
    this.openListeners = new Set();
    this.running = false;
    this.sweepTimer = null;
  }

  onClose(fn) { this.closeListeners.add(fn); return () => this.closeListeners.delete(fn); }
  onOpen(fn) { this.openListeners.add(fn); return () => this.openListeners.delete(fn); }

  #host(code) {
    return new ShiftHost({
      roomCode: code,
      store: this.store.scope(code), createEngine: this.createEngine, restoreEngine: this.restoreEngine, now: this.now, ...this.hostOpts,
      onEvent: e => this.onEvent?.(code, e),
      log: this.log.child({ room: code }), metrics: this.metrics
    });
  }

  /** Поднять открытые смены после перезапуска */
  restoreAll() {
    for (const r of this.store.openRooms()) {
      if (this.rooms.has(r.code)) continue;
      // Время простоя считается заново: пока сервер лежал, диспетчер не мог вернуться
      const isPermanent = r.code === 'ДЕМО' || r.code === 'DEMO';
      const room = { code: r.code, host: this.#host(r.code), createdAt: r.createdAt, lastDeskAt: this.now(), owner: r.owner ?? null, isPermanent };
      if (isPermanent) room.host.isDemo = true;
      this.rooms.set(r.code, room);
    }
  }

  get(code) {
    if (!code) return null;
    const c = String(code).toUpperCase();
    if (c === 'ДЕМО' || c === 'DEMO') {
      return this.rooms.get('ДЕМО') || null;
    }
    return this.rooms.get(c) ?? null;
  }

  list() { return [...new Set(this.rooms.values())]; }

  /** Диспетчерских (веб) в смене: бот начальника смену живой не держит */
  deskCount(room) {
    return [...room.host.clients].filter(c => (c.role === 'DISPATCHER' || c.role === 'SHIFT_LEAD') && !String(c.login).startsWith('tg:')).length;
  }

  /**
   * Новая смена; null — мест нет и вытеснить некого.
   * fromArchive — код закрытой смены: новая начинается с её итогового состояния (продолжение)
   */
  /** Освободить место под смену: закрыть самую давно брошенную; false — все заняты */
  #makeRoom() {
    if (this.list().length < this.maxRooms) return true;
    const idle = this.list().filter(r => !r.isPermanent && r.code !== 'ДЕМО' && r.code !== 'DEMO' && this.deskCount(r) === 0).sort((a, b) => a.lastDeskAt - b.lastDeskAt)[0];
    if (!idle) return false;
    this.close(idle.code, 'evicted');
    return true;
  }

  create({ fromArchive = null, owner = null } = {}) {
    if (!this.#makeRoom()) return null;
    const code = newRoomCode(new Set([...this.rooms.keys(), ...this.store.openRooms().map(r => r.code)]));
    const ts = this.now();
    this.store.createRoom(code, ts, owner);
    // Продолжение: итоговое состояние архивной смены кладётся в снимок новой до того, как хост её поднимет
    if (fromArchive) {
      const snap = this.store.latestSnapshot(fromArchive);
      if (snap) this.store.saveSnapshot(ts, snap.simSec, snap.snapshot, 20, code);
    }
    this.store.addEvent(ts, 'system', 'room_opened', fromArchive ? { resumedFrom: fromArchive } : {}, code);
    const room = { code, host: this.#host(code), createdAt: ts, lastDeskAt: ts, owner };
    this.rooms.set(code, room);
    if (this.running) room.host.start();
    this.log.info('room_opened', { room: code, rooms: this.rooms.size });
    for (const fn of this.openListeners) fn(room);
    return room;
  }

  /** Закрыть смену: итоги слушателям, отключение клиентов, удаление снимков */
  close(code, reason) {
    const room = this.get(code);
    if (!room) return false;
    if (room.isPermanent || room.code === 'ДЕМО' || room.code === 'DEMO') return false;
    for (const fn of this.closeListeners) {
      try { fn(room, reason); } catch (e) { this.log.error('room_close_listener_failed', { room: room.code, err: e }); }
    }
    // Итоговое состояние и сводка — для архива: по ним смену можно просмотреть и продолжить
    let summary = null;
    try {
      room.host.saveSnapshot();
      summary = summarizeShift(room.host.engine.getState(), { createdAt: room.createdAt, closedAt: this.now(), reason, ...room.host.archiveInfo() });
    } catch (e) { this.log.error('shift_summary_failed', { room: room.code, err: e }); }
    room.host.closeClients(reason);
    try { room.host.stop(); } catch (e) { this.log.error('room_host_stop_failed', { room: room.code, err: e }); }
    this.rooms.delete(room.code);
    const ts = this.now();
    this.store.addEvent(ts, 'system', 'room_closed', { reason, simSec: Math.round(room.host.engine.getState().simClockSec) }, room.code);
    this.store.closeRoom(room.code, ts, reason, summary);
    for (const gone of this.store.pruneClosedRooms(this.archiveKeep) ?? []) this.log.info('archive_pruned', { room: gone });
    this.log.info('room_closed', { room: room.code, reason, lifetimeMin: Math.round((ts - room.createdAt) / 60_000) });
    return true;
  }

  /**
   * Продолжить закрытую смену: новая смена начинается с её итогового состояния.
   * Нет такой смены, нет снимка или нет мест — null.
   */
  resume(code) {
    const src = this.store.getRoom(String(code ?? '').toUpperCase());
    if (!src || src.closedAt == null || !this.store.latestSnapshot(src.code)) return null;
    const room = this.create({ fromArchive: src.code });
    if (room) this.log.info('room_resumed', { room: room.code, from: src.code });
    return room;
  }

  /**
   * Поднять закрытую смену под тем же кодом: с последнего снимка, с теми же людьми и вызовами.
   * Закрытая кнопкой «Завершить смену», без снимка или без мест — null.
   */
  reopen(code) {
    const src = this.store.getRoom(String(code ?? '').toUpperCase());
    if (!src || src.closedAt == null || src.closeReason === 'closed_by_desk') return null;
    if (this.rooms.has(src.code) || !this.store.latestSnapshot(src.code)) return null;
    if (!this.#makeRoom()) return null;
    const ts = this.now();
    this.store.reopenRoom(src.code, ts);
    this.store.addEvent(ts, 'system', 'room_reopened', { closedAt: src.closedAt, reason: src.closeReason }, src.code);
    const room = { code: src.code, host: this.#host(src.code), createdAt: src.createdAt, lastDeskAt: ts, owner: src.owner ?? null };
    this.rooms.set(src.code, room);
    if (this.running) room.host.start();
    this.log.info('room_reopened', { room: src.code, rooms: this.rooms.size });
    for (const fn of this.openListeners) fn(room);
    return room;
  }

  /** Закрытая смена, которую по умолчанию стоит продолжить этому рабочему месту (код смены из его памяти) */
  resumable(code) {
    const src = this.store.getRoom(String(code ?? '').toUpperCase());
    return isResumable(src, this.now()) ? src : null;
  }

  /**
   * Вечная дневная смена ДЕМО (DEMO):
   * не зависит от подключений, не закрывается по таймауту и не вытесняется.
   * Длится и копит метрики 24 часа от начала смены (00:00–24:00 по часам смены).
   */
  ensureDemoRoom() {
    const code = 'ДЕМО';
    let room = this.rooms.get(code);
    const ts = this.now();
    if (!room) {
      if (!this.store.getRoom(code)) {
        this.store.createRoom(code, ts, 'lineops');
      }
      room = {
        code,
        host: this.#host(code),
        createdAt: ts,
        lastDeskAt: ts,
        owner: 'lineops',
        isPermanent: true
      };
      room.host.isDemo = true;
      this.rooms.set(code, room);
      if (this.running) room.host.start();
      this.log.info('demo_room_ready', { room: code });
    } else {
      room.isPermanent = true;
      room.host.isDemo = true;
    }
    return room;
  }

  /** Простой: диспетчерская открыта — смена жива; нет дольше idleMs — закрыть */
  sweep() {
    const now = this.now();
    for (const room of this.list()) {
      if (room.isPermanent || room.code === 'ДЕМО' || room.code === 'DEMO') {
        // Вечная смена ДЕМО: не закрывается при отсутствии клиентов
        continue;
      }
      if (this.deskCount(room) > 0) {
        if (now - room.lastDeskAt > 60_000) this.store.touchRoom(room.code, now);
        room.lastDeskAt = now;
      } else if (room.parked) {
        // Диспетчер ушёл на другой аэропорт: смена сохраняется и ждёт его под тем же кодом
        this.close(room.code, 'parked');
      } else if (now - room.lastDeskAt > this.idleMs) {
        this.close(room.code, 'idle');
      }
    }
  }

  start(tickMs = 100, sweepMs = 15_000) {
    this.running = true;
    for (const r of this.list()) r.host.start(tickMs);
    this.sweepTimer = setInterval(() => this.sweep(), sweepMs);
  }

  /** Остановка сервера: смены сохраняются снимком и остаются открытыми */
  stop() {
    this.running = false;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    for (const r of this.list()) r.host.stop();
  }

  health() {
    let engineers = 0, desks = 0;
    for (const r of this.list()) {
      const h = r.host.health();
      engineers += h.engineers;
      desks += h.desks;
    }
    return { rooms: this.list().length, maxRooms: this.maxRooms, engineers, desks };
  }
}
