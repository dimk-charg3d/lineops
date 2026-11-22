/**
 * ============================================================================
 * ХРАНИЛИЩЕ LINEOPS В POSTGRESQL (ДРАЙВЕР PG)
 * ----------------------------------------------------------------------------
 * Архитектурные гарантии:
 *   1. 100% синхронный контракт для критических методов ядра:
 *      latestSnapshot, openRooms, getRoom, getUser, hasUser, tgTrail, meta, secret.
 *      Все эти методы отдают данные моментально ($0$ мс) из согласованного кэша.
 *   2. Строгая последовательная очередь записи (Serial FIFO Write Queue):
 *      Все операции INSERT/UPDATE связываются в одну цепочку промисов.
 *      Исключены гонки пула соединений: e1, e2, e3 пишутся строго по порядку,
 *      а createRoom гарантированно завершается в БД до closeRoom.
 *   3. Версионированные миграции (schema_migrations):
 *      Файлы миграций выполняются строго однократно с записью версии.
 * ============================================================================
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createSealer } from './seal.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

export async function openPgStore(connectionString, { log, sealer = createSealer(null) } = {}) {
  let pg;
  try {
    const mod = await import('pg');
    pg = mod.default || mod;
  } catch (err) {
    throw new Error("Драйвер 'pg' не установлен. Установите 'npm install pg' для работы с PostgreSQL.", { cause: err });
  }

  const pool = new pg.Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  });

  // 1. Таблица учета версий миграций
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(64) PRIMARY KEY,
      applied_at BIGINT NOT NULL
    );
  `);

  const { rows: appliedRows } = await pool.query('SELECT version FROM schema_migrations');
  const appliedVersions = new Set(appliedRows.map(r => r.version));

  // Накат новых миграций
  const migrationsDir = join(__dirname, 'migrations');
  const files = readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (!appliedVersions.has(file)) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      await pool.query(sql);
      log?.info('migration_applied', { file });
      await pool.query('INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)', [file, Date.now()]);
    }
  }

  // 2. Локальные кэши для мгновенного синхронного чтения
  const userCache = new Map();
  const roomCache = new Map();
  const metaCache = new Map();
  const tgLinksCache = new Map();
  const tgMsgsCache = new Map();     // chatId -> Set of messageId
  const snapshotCache = new Map();   // roomCode (или '__root__') -> { id, ts, simSec, snapshot }
  const handledCidsCache = new Map(); // cid -> { cid, ts, result, room }
  let cidWriteCount = 0;
  const roomKey = r => r ?? '__root__';

  // 3. Загрузка исходного состояния из PostgreSQL
  const { rows: users } = await pool.query('SELECT login, pass_hash, role FROM users');
  for (const u of users) userCache.set(u.login, { login: u.login, passHash: u.pass_hash, role: u.role });

  const { rows: rms } = await pool.query('SELECT code, created_at, last_desk_at, closed_at, close_reason, summary, owner FROM rooms');
  for (const r of rms) {
    roomCache.set(r.code, {
      code: r.code,
      createdAt: Number(r.created_at),
      lastDeskAt: Number(r.last_desk_at),
      closedAt: r.closed_at ? Number(r.closed_at) : null,
      closeReason: r.close_reason,
      summary: r.summary == null ? null : sealer.openJson(r.summary, 'rooms.summary'),
      owner: r.owner ?? null
    });
  }

  const { rows: metaRows } = await pool.query('SELECT key, value FROM meta');
  for (const m of metaRows) metaCache.set(m.key, sealer.open(m.value, 'meta.value'));

  const { rows: links } = await pool.query('SELECT chat_id, kind, worker_id, title, linked_at, room FROM tg_links');
  for (const l of links) {
    tgLinksCache.set(String(l.chat_id), {
      chatId: Number(l.chat_id),
      kind: l.kind,
      workerId: l.worker_id,
      title: l.title == null ? null : sealer.open(l.title, 'tg_links.title'),
      linkedAt: Number(l.linked_at),
      room: l.room
    });
  }

  const { rows: msgs } = await pool.query('SELECT chat_id, message_id FROM tg_msgs');
  for (const m of msgs) {
    const cid = Number(m.chat_id);
    if (!tgMsgsCache.has(cid)) tgMsgsCache.set(cid, new Set());
    tgMsgsCache.get(cid).add(Number(m.message_id));
  }

  // Загружаем последний снимок для каждой смены
  const { rows: snaps } = await pool.query(`
    SELECT DISTINCT ON (COALESCE(room, '__root__')) id, ts, sim_sec, data, room
    FROM snapshots
    ORDER BY COALESCE(room, '__root__'), id DESC
  `);
  for (const s of snaps) {
    snapshotCache.set(roomKey(s.room), {
      id: Number(s.id),
      ts: Number(s.ts),
      simSec: Number(s.sim_sec),
      snapshot: sealer.openJson(s.data, 'snapshots.data')
    });
  }

  // Загружаем недавние записи handled_cids для дедупликации команд
  try {
    const { rows: cids } = await pool.query('SELECT cid, ts, result, room FROM handled_cids WHERE ts > $1 ORDER BY ts DESC LIMIT 5000', [Date.now() - 24 * 3600 * 1000]);
    for (const c of cids) {
      handledCidsCache.set(c.cid, {
        cid: c.cid,
        ts: Number(c.ts),
        result: sealer.openJson(c.result, 'handled_cids.result'),
        room: c.room
      });
    }
  } catch (err) {
    log?.warn('pg_load_handled_cids_error', { err: String(err) });
  }

  // 4. Последовательная FIFO очередь записи в PostgreSQL
  let writeQueue = Promise.resolve();
  // Очередь не растёт без предела: если база отстала, новые записи журнала отбрасываются и это видно в журнале работы
  const MAX_PENDING = 5000;
  let pending = 0, dropped = 0;
  const enqueue = fn => {
    if (pending >= MAX_PENDING) {
      if (++dropped === 1 || dropped % 1000 === 0) log?.error('pg_write_dropped', { pending, dropped });
      return writeQueue;
    }
    pending++;
    writeQueue = writeQueue.then(fn).catch(e => {
      // Запись не прошла — данные журнала потеряны: это ошибка, а не предупреждение
      if (log) log.error('pg_write_failed', { err: e }); else console.error('[pgStore write error]', e);
    }).finally(() => { pending--; });
    return writeQueue;
  };

  let tempId = Date.now();

  /** Страница журнала, новые первыми; after — следующие после after, before — предыдущие до before */
  const page = async (cols, table, { limit = 100, afterId = 0, beforeId = 0, room = null }) => {
    await writeQueue; // Ждём запись отложенных событий перед выборкой
    // Фильтр смены — отдельным условием, чтобы планировщик брал индекс (room, id DESC)
    const byRoom = room != null;
    const q = `SELECT ${cols} FROM ${table} WHERE ${byRoom ? 'room = $4 AND ' : ''}id > $1 AND id < $2 ORDER BY id ${afterId > 0 ? 'ASC' : 'DESC'} LIMIT $3`;
    const args = [afterId, beforeId > 0 ? beforeId : Number.MAX_SAFE_INTEGER, Math.min(Math.max(1, limit), 1000)];
    const { rows } = await pool.query(q, byRoom ? [...args, room] : args);
    return afterId > 0 ? rows.reverse() : rows;
  };

  const api = {
    getUser: login => userCache.get(login) ?? null,
    hasUser: login => userCache.has(login),
    putUser: (login, passHash, role) => {
      userCache.set(login, { login, passHash, role });
      enqueue(() => pool.query(
        'INSERT INTO users (login, pass_hash, role) VALUES ($1, $2, $3) ON CONFLICT (login) DO UPDATE SET pass_hash = $2, role = $3',
        [login, passHash, role]
      ));
    },

    addEvent: (ts, actor, type, data = {}, room = null) => {
      enqueue(() => pool.query(
        'INSERT INTO events (ts, actor, type, data, room) VALUES ($1, $2, $3, $4, $5)',
        [ts, actor, type, sealer.pgJson(sealer.sealJson(data, 'events.data')), room]
      ));
    },
    listEvents: async (q = {}) => {
      const rows = await page('id, ts, actor, type, data, room', 'events', q);
      return rows.map(r => ({ ...r, id: Number(r.id), ts: Number(r.ts), data: sealer.openJson(r.data, 'events.data') }));
    },

    addCommand: (ts, simSec, actor, role, type, payload, room = null) => {
      enqueue(() => pool.query(
        'INSERT INTO commands (ts, sim_sec, actor, role, type, payload, room) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [ts, simSec, actor, role, type, sealer.pgJson(sealer.sealJson(payload ?? {}, 'commands.payload')), room]
      ));
    },
    listCommands: async (q = {}) => {
      const rows = await page('id, ts, sim_sec AS "simSec", actor, role, type, payload, room', 'commands', q);
      return rows.map(r => ({ ...r, id: Number(r.id), ts: Number(r.ts), payload: sealer.openJson(r.payload, 'commands.payload') }));
    },

    addDecision: (ts, simSec, d, room = null) => {
      enqueue(() => pool.query(
        'INSERT INTO decisions (ts, sim_sec, task_id, stand, priority, eta_min, intuitive_eta_min, audit_ok, data, room) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [ts, simSec, d.taskId, d.stand ?? null, d.priority ?? null, d.etaMin ?? null, d.intuitiveEtaMin ?? null, d.auditOk == null ? null : !!d.auditOk, sealer.pgJson(sealer.sealJson(d.data ?? {}, 'decisions.data')), room]
      ));
    },
    listDecisions: async ({ taskId, room = null, ...q } = {}) => {
      const cols = 'id, ts, sim_sec AS "simSec", task_id AS "taskId", stand, priority, eta_min AS "etaMin", intuitive_eta_min AS "intuitiveEtaMin", audit_ok AS "auditOk", data';
      let rows;
      if (taskId) {
        await writeQueue;
        ({ rows } = room != null
          ? await pool.query(`SELECT ${cols} FROM decisions WHERE task_id = $1 AND room = $2 ORDER BY id`, [taskId, room])
          : await pool.query(`SELECT ${cols} FROM decisions WHERE task_id = $1 ORDER BY id`, [taskId]));
      } else rows = await page(cols, 'decisions', { ...q, room });
      return rows.map(r => ({ ...r, id: Number(r.id), ts: Number(r.ts), data: sealer.openJson(r.data, 'decisions.data') }));
    },

    // Синхронный возврат снимка для ShiftHost и моментальное обновление кэша
    saveSnapshot: (ts, simSec, snapshot, keep = 20, room = null) => {
      const snapObj = { id: ++tempId, ts, simSec, snapshot };
      snapshotCache.set(roomKey(room), snapObj);

      enqueue(async () => {
        const { rows } = await pool.query(
          'INSERT INTO snapshots (ts, sim_sec, data, room) VALUES ($1, $2, $3, $4) RETURNING id',
          [ts, simSec, sealer.pgJson(sealer.sealJson(snapshot, 'snapshots.data')), room]
        );
        if (rows[0]) snapObj.id = Number(rows[0].id);
        await pool.query(
          'DELETE FROM snapshots WHERE room IS NOT DISTINCT FROM $1 AND id NOT IN (SELECT id FROM snapshots WHERE room IS NOT DISTINCT FROM $1 ORDER BY id DESC LIMIT $2)',
          [room, keep]
        );
      });
    },
    latestSnapshot: (room = null) => {
      return snapshotCache.get(roomKey(room)) ?? null;
    },

    createRoom: (code, ts, owner = null) => {
      roomCache.set(code, { code, createdAt: ts, lastDeskAt: ts, closedAt: null, closeReason: null, summary: null, owner });
      enqueue(() => pool.query(
        'INSERT INTO rooms (code, created_at, last_desk_at, owner) VALUES ($1, $2, $3, $4)',
        [code, ts, ts, owner]
      ));
    },
    touchRoom: (code, ts) => {
      const r = roomCache.get(code);
      if (r) r.lastDeskAt = ts;
      enqueue(() => pool.query('UPDATE rooms SET last_desk_at = $1 WHERE code = $2', [ts, code]));
    },
    /** Закрытая смена снова идёт под тем же кодом: снимки и журнал у неё прежние */
    reopenRoom: (code, ts) => {
      const r = roomCache.get(code);
      if (r) { r.closedAt = null; r.closeReason = null; r.summary = null; r.lastDeskAt = ts; }
      enqueue(() => pool.query('UPDATE rooms SET closed_at = NULL, close_reason = NULL, summary = NULL, last_desk_at = $1 WHERE code = $2', [ts, code]));
    },
    /** summary — итоги смены для архива; снимки смены, кроме последнего, не нужны */
    closeRoom: (code, ts, reason, summary = null) => {
      const r = roomCache.get(code);
      if (r) { r.closedAt = ts; r.closeReason = reason; r.summary = summary; }
      // Итоговое состояние остаётся в кэше и в базе: по нему смену можно открыть и продолжить

      enqueue(async () => {
        await pool.query(
          'UPDATE rooms SET closed_at = $1, close_reason = $2, summary = $3 WHERE code = $4 AND closed_at IS NULL',
          [ts, reason, summary == null ? null : sealer.pgJson(sealer.sealJson(summary, 'rooms.summary')), code]
        );
        await pool.query('DELETE FROM snapshots WHERE room = $1 AND id NOT IN (SELECT id FROM snapshots WHERE room = $1 ORDER BY id DESC LIMIT 1)', [code]);
      });
    },
    /** Закрытые смены, новые первыми */
    closedRooms: (limit = 50, owner) => Array.from(roomCache.values())
      .filter(r => r.closedAt !== null && (owner === undefined || r.owner === owner))
      .sort((a, b) => b.closedAt - a.closedAt)
      .slice(0, Math.min(Math.max(1, limit), 500)),
    /** Удалить смену целиком: журналы, снимок и саму запись */
    purgeRoom: code => {
      roomCache.delete(code);
      snapshotCache.delete(roomKey(code));
      enqueue(async () => {
        for (const t of ['events', 'commands', 'decisions', 'snapshots', 'chat_messages', 'handled_cids']) await pool.query(`DELETE FROM ${t} WHERE room = $1`, [code]);
        await pool.query('DELETE FROM rooms WHERE code = $1', [code]);
      });
    },
    /** В архиве остаются keep последних закрытых смен; возвращает коды удалённых */
    pruneClosedRooms: (keep = 100) => {
      const gone = Array.from(roomCache.values()).filter(r => r.closedAt !== null).sort((a, b) => b.closedAt - a.closedAt).slice(keep).map(r => r.code);
      for (const code of gone) api.purgeRoom(code);
      return gone;
    },
    openRooms: () => Array.from(roomCache.values()).filter(r => r.closedAt === null),
    getRoom: code => roomCache.get(code) ?? null,

    addChatMessage: (room, msg) => {
      enqueue(() => pool.query(
        `INSERT INTO chat_messages (
          id, room, sender_id, sender_name, sender_role, stand, tail,
          recipient_id, text, photo_url, video_url, file_url, file_name, file_size,
          audio_url, audio_duration, transcription, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
        ON CONFLICT (id) DO NOTHING`,
        [
          msg.id,
          room,
          msg.senderId,
          msg.senderName,
          msg.senderRole,
          msg.stand ?? null,
          msg.tail ?? null,
          msg.recipientId,
          msg.text ?? '',
          msg.photoUrl ?? null,
          msg.videoUrl ?? null,
          msg.fileUrl ?? null,
          msg.fileName ?? null,
          msg.fileSize ?? null,
          msg.audioUrl ?? null,
          msg.audioDuration ?? null,
          msg.transcription ?? null,
          msg.timestamp || Date.now()
        ]
      ));
    },

    getChatMessages: async (room, limit = 300) => {
      const { rows } = await pool.query(
        `SELECT id, room, sender_id, sender_name, sender_role, stand, tail,
                recipient_id, text, photo_url, video_url, file_url, file_name, file_size,
                audio_url, audio_duration, transcription, created_at
         FROM chat_messages
         WHERE room = $1
         ORDER BY created_at ASC
         LIMIT $2`,
        [room, limit]
      );
      return rows.map(r => ({
        id: r.id,
        room: r.room,
        senderId: r.sender_id,
        senderName: r.sender_name,
        senderRole: r.sender_role,
        stand: r.stand,
        tail: r.tail,
        recipientId: r.recipient_id,
        text: r.text,
        photoUrl: r.photo_url,
        videoUrl: r.video_url,
        fileUrl: r.file_url,
        fileName: r.file_name,
        fileSize: r.file_size != null ? Number(r.file_size) : null,
        audioUrl: r.audio_url,
        audioDuration: r.audio_duration != null ? Number(r.audio_duration) : null,
        transcription: r.transcription,
        timestamp: Number(r.created_at)
      }));
    },

    getHandledCid: (cid, room = null) => {
      const entry = handledCidsCache.get(cid);
      if (!entry) return null;
      if (room != null && entry.room != null && entry.room !== room) return null;
      return entry.result;
    },
    saveHandledCid: (cid, result, ts = Date.now(), room = null) => {
      handledCidsCache.set(cid, { cid, ts, result, room });
      if (handledCidsCache.size > 5000) {
        const oldestKey = handledCidsCache.keys().next().value;
        handledCidsCache.delete(oldestKey);
      }
      enqueue(async () => {
        await pool.query(
          'INSERT INTO handled_cids (cid, ts, result, room) VALUES ($1, $2, $3, $4) ON CONFLICT (cid) DO UPDATE SET ts = $2, result = $3',
          [cid, ts, sealer.pgJson(sealer.sealJson(result, 'handled_cids.result')), room]
        );
        if (++cidWriteCount % 50 === 0) {
          await pool.query('DELETE FROM handled_cids WHERE ts < $1', [ts - 24 * 3600 * 1000]);
          await pool.query('DELETE FROM handled_cids WHERE cid NOT IN (SELECT cid FROM handled_cids ORDER BY ts DESC LIMIT 5000)');
        }
      });
    },
    pruneHandledCids: (olderThanMs = 24 * 3600 * 1000, keep = 5000) => {
      const cutoff = Date.now() - olderThanMs;
      for (const [k, v] of handledCidsCache) {
        if (v.ts < cutoff) handledCidsCache.delete(k);
      }
      enqueue(async () => {
        await pool.query('DELETE FROM handled_cids WHERE ts < $1', [cutoff]);
        await pool.query('DELETE FROM handled_cids WHERE cid NOT IN (SELECT cid FROM handled_cids ORDER BY ts DESC LIMIT $1)', [keep]);
      });
    },

    scope: room => ({
      ...api,
      addEvent: (ts, actor, type, data = {}) => api.addEvent(ts, actor, type, data, room),
      addCommand: (ts, simSec, actor, role, type, payload) => api.addCommand(ts, simSec, actor, role, type, payload, room),
      addDecision: (ts, simSec, d) => api.addDecision(ts, simSec, d, room),
      listEvents: (q = {}) => api.listEvents({ ...q, room }),
      listCommands: (q = {}) => api.listCommands({ ...q, room }),
      listDecisions: (q = {}) => api.listDecisions({ ...q, room }),
      saveSnapshot: (ts, simSec, snapshot, keep = 20) => api.saveSnapshot(ts, simSec, snapshot, keep, room),
      latestSnapshot: () => api.latestSnapshot(room),
      addChatMessage: msg => api.addChatMessage(room, msg),
      getChatMessages: (limit = 300) => api.getChatMessages(room, limit),
      getHandledCid: cid => api.getHandledCid(cid, room),
      saveHandledCid: (cid, result, ts) => api.saveHandledCid(cid, result, ts, room),
      pruneHandledCids: (olderThanMs, keep) => api.pruneHandledCids(olderThanMs, keep)
    }),

    meta: (key, factory) => {
      if (metaCache.has(key)) return metaCache.get(key);
      const val = String(factory());
      metaCache.set(key, val);
      const stored = sealer.seal(val, 'meta.value');
      enqueue(() => pool.query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, stored]));
      return val;
    },
    getMeta: key => metaCache.get(key) ?? null,
    setMeta: (key, value) => {
      if (value == null) {
        metaCache.delete(key);
        enqueue(() => pool.query('DELETE FROM meta WHERE key = $1', [key]));
      } else {
        const str = String(value);
        metaCache.set(key, str);
        const stored = sealer.seal(str, 'meta.value');
        enqueue(() => pool.query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2', [key, stored]));
      }
    },

    tgLinks: () => Array.from(tgLinksCache.values()),
    tgLink: (chatId, kind, workerId, title, ts, room = null) => {
      const obj = { chatId, kind, workerId: workerId ?? null, title: title ?? null, linkedAt: ts, room };
      tgLinksCache.set(String(chatId), obj);
      enqueue(() => pool.query(
        'INSERT INTO tg_links (chat_id, kind, worker_id, title, linked_at, room) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (chat_id) DO UPDATE SET kind = $2, worker_id = $3, title = $4, linked_at = $5, room = $6',
        [chatId, kind, workerId ?? null, title == null ? null : sealer.seal(title, 'tg_links.title'), ts, room]
      ));
    },
    tgUnlink: chatId => {
      tgLinksCache.delete(String(chatId));
      enqueue(() => pool.query('DELETE FROM tg_links WHERE chat_id = $1', [chatId]));
    },

    tgTrack: (chatId, messageId) => {
      const cid = Number(chatId);
      if (!tgMsgsCache.has(cid)) tgMsgsCache.set(cid, new Set());
      tgMsgsCache.get(cid).add(Number(messageId));

      enqueue(() => pool.query(
        'INSERT INTO tg_msgs (chat_id, message_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [chatId, messageId]
      ));
    },
    tgTrail: chatId => {
      const s = tgMsgsCache.get(Number(chatId));
      return s ? Array.from(s).sort((a, b) => a - b) : [];
    },
    tgClearTrail: chatId => {
      tgMsgsCache.delete(Number(chatId));
      enqueue(() => pool.query('DELETE FROM tg_msgs WHERE chat_id = $1', [chatId]));
    },

    secret: () => {
      if (metaCache.has('token_secret')) return metaCache.get('token_secret');
      const s = randomBytes(32).toString('hex');
      metaCache.set('token_secret', s);
      const stored = sealer.seal(s, 'meta.value');
      enqueue(() => pool.query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', ['token_secret', stored]));
      return s;
    },

    /** Ожидание завершения всех фоновых записей (для тестов и graceful shutdown) */
    flush: () => writeQueue,

    close: async () => {
      await writeQueue;
      await pool.end();
    }
  };

  return api;
}
