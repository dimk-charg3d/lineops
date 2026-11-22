/**
 * Хранилище LineOps в SQLite (встроенный node:sqlite, нативных зависимостей нет).
 *
 * Здесь нет таблиц «сотрудники» и «вызовы»: состояние смены живёт в ядре на
 * сервере, а база хранит то, что нужно для доверия к нему:
 *   commands  — журнал команд: кто, когда и что приказал (только дописывается);
 *   decisions — каждое решение назначения с кандидатами и аудитом;
 *   snapshots — периодические снимки смены: после перезапуска она поднимается
 *               с последнего снимка;
 *   events    — входы, подключения, служебные события;
 *   users, meta — учётные записи, секреты;
 *   tg_links    — чаты Telegram, привязанные к сотруднику или начальнику смены;
 *   tg_msgs     — сообщения сессии в чате бота: удаляются при выходе из смены;
 *   rooms       — смены (симуляции) со своим кодом: открыта, закрыта, почему.
 *
 * Журналы, решения и снимки помечены кодом смены (room); store.scope(code)
 * отдаёт те же функции, привязанные к одной смене.
 */
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { createSealer } from './seal.mjs';

/**
 * SQL страницы журнала. Фильтр смены — отдельным вариантом запроса, а не
 * «(? IS NULL OR room = ?)»: с таким условием SQLite не берёт индекс (room, id)
 * и перебирает таблицу целиком.
 */
export function pageSql(cols, table, { byRoom, forward }) {
  return `SELECT ${cols} FROM ${table} WHERE ${byRoom ? 'room = ? AND ' : ''}id > ? AND id < ? ORDER BY id ${forward ? 'ASC' : 'DESC'} LIMIT ?`;
}

/**
 * @param {string} [path]
 * @param {{ sealer?: ReturnType<typeof createSealer> }} [opts] шифрование данных в базе (seal.mjs); без него данные хранятся открыто
 */
export function openStore(path = ':memory:', { sealer = createSealer(null) } = {}) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      login TEXT PRIMARY KEY,
      pass_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('DISPATCHER', 'SHIFT_LEAD'))
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      actor TEXT NOT NULL,
      type TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS commands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      sim_sec REAL NOT NULL,
      actor TEXT NOT NULL,
      role TEXT NOT NULL,
      type TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      sim_sec REAL NOT NULL,
      task_id TEXT NOT NULL,
      stand TEXT,
      priority TEXT,
      eta_min REAL,
      intuitive_eta_min REAL,
      audit_ok INTEGER,
      data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS decisions_task ON decisions (task_id);
    CREATE TABLE IF NOT EXISTS tg_links (
      chat_id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('WORKER', 'LEAD')),
      worker_id TEXT,
      title TEXT,
      linked_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      sim_sec REAL NOT NULL,
      data TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS tg_msgs (
      chat_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      PRIMARY KEY (chat_id, message_id)
    );
    CREATE TABLE IF NOT EXISTS rooms (
      code TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      last_desk_at INTEGER NOT NULL,
      closed_at INTEGER,
      close_reason TEXT
    );
    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      room TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      sender_role TEXT NOT NULL,
      stand TEXT,
      tail TEXT,
      recipient_id TEXT NOT NULL,
      text TEXT,
      photo_url TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_messages_room ON chat_messages (room, created_at);
    CREATE TABLE IF NOT EXISTS handled_cids (
      cid TEXT PRIMARY KEY,
      ts INTEGER NOT NULL,
      result TEXT NOT NULL,
      room TEXT
    );
    CREATE INDEX IF NOT EXISTS handled_cids_ts ON handled_cids (ts);
    CREATE INDEX IF NOT EXISTS handled_cids_room ON handled_cids (room, cid);
  `);
  // Архив смен: итоги закрытой смены (сводка) хранятся рядом с самой сменой
  if (!db.prepare('PRAGMA table_info(rooms)').all().some(c => c.name === 'summary')) db.exec('ALTER TABLE rooms ADD COLUMN summary TEXT');
  // Регистрация: у смены есть владелец — тот, кто её открыл; архив показывает ему его смены
  if (!db.prepare('PRAGMA table_info(rooms)').all().some(c => c.name === 'owner')) db.exec('ALTER TABLE rooms ADD COLUMN owner TEXT');
  // Миграция таблицы сообщений чата: поддержка видео, файлов и голосовых с расшифровкой
  const chatCols = db.prepare('PRAGMA table_info(chat_messages)').all().map(c => c.name);
  if (!chatCols.includes('video_url')) db.exec('ALTER TABLE chat_messages ADD COLUMN video_url TEXT');
  if (!chatCols.includes('file_url')) db.exec('ALTER TABLE chat_messages ADD COLUMN file_url TEXT');
  if (!chatCols.includes('file_name')) db.exec('ALTER TABLE chat_messages ADD COLUMN file_name TEXT');
  if (!chatCols.includes('file_size')) db.exec('ALTER TABLE chat_messages ADD COLUMN file_size INTEGER');
  if (!chatCols.includes('audio_url')) db.exec('ALTER TABLE chat_messages ADD COLUMN audio_url TEXT');
  if (!chatCols.includes('audio_duration')) db.exec('ALTER TABLE chat_messages ADD COLUMN audio_duration REAL');
  if (!chatCols.includes('transcription')) db.exec('ALTER TABLE chat_messages ADD COLUMN transcription TEXT');
  // Миграция прежних баз: колонка смены в журналах, снимках и привязках
  for (const t of ['events', 'commands', 'decisions', 'snapshots', 'tg_links']) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
    if (!cols.includes('room')) db.exec(`ALTER TABLE ${t} ADD COLUMN room TEXT`);
  }
  // Журнал читается всегда по одной смене: без индекса (room, id) чтение перебирало бы всю таблицу
  db.exec(`
    CREATE INDEX IF NOT EXISTS snapshots_room ON snapshots (room, id);
    CREATE INDEX IF NOT EXISTS events_room ON events (room, id);
    CREATE INDEX IF NOT EXISTS commands_room ON commands (room, id);
    CREATE INDEX IF NOT EXISTS decisions_room ON decisions (room, id);
    CREATE INDEX IF NOT EXISTS decisions_task_room ON decisions (task_id, room);
  `);

  const getUser = db.prepare('SELECT login, pass_hash AS passHash, role FROM users WHERE login = ?');
  const putUser = db.prepare(
    'INSERT INTO users (login, pass_hash, role) VALUES (?, ?, ?) ON CONFLICT(login) DO UPDATE SET pass_hash = excluded.pass_hash, role = excluded.role'
  );
  const hasUser = db.prepare('SELECT 1 FROM users WHERE login = ?');
  /**
   * Страница журнала, новые первыми:
   *   без after/before — последние limit записей;
   *   after  — следующие limit записей после after (дозагрузка без пропусков);
   *   before — предыдущие limit записей до before (листание назад).
   */
  const pager = (cols, table) => {
    const stmt = {};
    for (const byRoom of [false, true]) for (const forward of [false, true]) stmt[`${byRoom}${forward}`] = db.prepare(pageSql(cols, table, { byRoom, forward }));
    return ({ limit = 100, afterId = 0, beforeId = 0, room = null }) => {
      const forward = afterId > 0;
      const args = [afterId, beforeId > 0 ? beforeId : Number.MAX_SAFE_INTEGER, Math.min(Math.max(1, limit), 1000)];
      const rows = stmt[`${room != null}${forward}`].all(...(room != null ? [room, ...args] : args));
      return forward ? rows.reverse() : rows;
    };
  };
  const insertEvent = db.prepare('INSERT INTO events (ts, actor, type, data, room) VALUES (?, ?, ?, ?, ?)');
  const selectEvents = pager('id, ts, actor, type, data, room', 'events');
  const insertCommand = db.prepare('INSERT INTO commands (ts, sim_sec, actor, role, type, payload, room) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const selectCommands = pager('id, ts, sim_sec AS simSec, actor, role, type, payload, room', 'commands');
  const insertDecision = db.prepare(
    'INSERT INTO decisions (ts, sim_sec, task_id, stand, priority, eta_min, intuitive_eta_min, audit_ok, data, room) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const selectDecisions = pager('id, ts, sim_sec AS simSec, task_id AS taskId, stand, priority, eta_min AS etaMin, intuitive_eta_min AS intuitiveEtaMin, audit_ok AS auditOk, data', 'decisions');
  const decisionCols = 'id, ts, sim_sec AS simSec, task_id AS taskId, stand, priority, eta_min AS etaMin, intuitive_eta_min AS intuitiveEtaMin, audit_ok AS auditOk, data';
  const decisionsByTask = db.prepare(`SELECT ${decisionCols} FROM decisions WHERE task_id = ? ORDER BY id`);
  const decisionsByTaskRoom = db.prepare(`SELECT ${decisionCols} FROM decisions WHERE task_id = ? AND room = ? ORDER BY id`);
  const insertSnapshot = db.prepare('INSERT INTO snapshots (ts, sim_sec, data, room) VALUES (?, ?, ?, ?)');
  const latestSnapshot = db.prepare('SELECT id, ts, sim_sec AS simSec, data FROM snapshots WHERE room IS ? ORDER BY id DESC LIMIT 1');
  const pruneSnapshots = db.prepare('DELETE FROM snapshots WHERE room IS ? AND id NOT IN (SELECT id FROM snapshots WHERE room IS ? ORDER BY id DESC LIMIT ?)');
  // Закрытая смена остаётся в архиве: от снимков хранится только последний (итоговое состояние)
  const keepLastSnapshot = db.prepare('DELETE FROM snapshots WHERE room = ? AND id NOT IN (SELECT id FROM snapshots WHERE room = ? ORDER BY id DESC LIMIT 1)');
  const dropRoomRows = ['events', 'commands', 'decisions', 'snapshots', 'chat_messages', 'handled_cids'].map(t => db.prepare(`DELETE FROM ${t} WHERE room = ?`));
  const dropRoom = db.prepare('DELETE FROM rooms WHERE code = ?');

  const insertHandledCid = db.prepare('INSERT OR REPLACE INTO handled_cids (cid, ts, result, room) VALUES (?, ?, ?, ?)');
  const selectHandledCid = db.prepare('SELECT result FROM handled_cids WHERE cid = ?');
  const selectHandledCidRoom = db.prepare('SELECT result FROM handled_cids WHERE cid = ? AND (room = ? OR room IS NULL)');
  const pruneHandledCidsTime = db.prepare('DELETE FROM handled_cids WHERE ts < ?');
  const pruneHandledCidsLimit = db.prepare('DELETE FROM handled_cids WHERE cid NOT IN (SELECT cid FROM handled_cids ORDER BY ts DESC LIMIT ?)');
  const CID_RETENTION_MS = 24 * 60 * 60 * 1000;
  const CID_MAX_RECORDS = 5000;
  let cidWriteCount = 0;

  const insertChatMsg = db.prepare(`
    INSERT OR REPLACE INTO chat_messages (id, room, sender_id, sender_name, sender_role, stand, tail, recipient_id, text, photo_url, video_url, file_url, file_name, file_size, audio_url, audio_duration, transcription, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const listChatMsgs = db.prepare(`
    SELECT id, room, sender_id, sender_name, sender_role, stand, tail, recipient_id, text, photo_url, video_url, file_url, file_name, file_size, audio_url, audio_duration, transcription, created_at
    FROM chat_messages
    WHERE room = ?
    ORDER BY created_at ASC
    LIMIT ?
  `);
  const getMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
  const putMeta = db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
  const setMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const delMeta = db.prepare('DELETE FROM meta WHERE key = ?');
  const putLink = db.prepare(
    'INSERT INTO tg_links (chat_id, kind, worker_id, title, linked_at, room) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET kind = excluded.kind, worker_id = excluded.worker_id, title = excluded.title, linked_at = excluded.linked_at, room = excluded.room'
  );
  const delLink = db.prepare('DELETE FROM tg_links WHERE chat_id = ?');
  const allLinks = db.prepare('SELECT chat_id AS chatId, kind, worker_id AS workerId, title, linked_at AS linkedAt, room FROM tg_links ORDER BY linked_at');
  const putMsg = db.prepare('INSERT OR IGNORE INTO tg_msgs (chat_id, message_id) VALUES (?, ?)');
  const chatMsgs = db.prepare('SELECT message_id AS id FROM tg_msgs WHERE chat_id = ? ORDER BY message_id');
  const dropMsgs = db.prepare('DELETE FROM tg_msgs WHERE chat_id = ?');
  const putRoom = db.prepare('INSERT INTO rooms (code, created_at, last_desk_at, owner) VALUES (?, ?, ?, ?)');
  const touchRoom = db.prepare('UPDATE rooms SET last_desk_at = ? WHERE code = ?');
  const closeRoom = db.prepare('UPDATE rooms SET closed_at = ?, close_reason = ?, summary = ? WHERE code = ? AND closed_at IS NULL');
  const reopenRoom = db.prepare('UPDATE rooms SET closed_at = NULL, close_reason = NULL, summary = NULL, last_desk_at = ? WHERE code = ?');
  const ROOM_COLS = 'code, created_at AS createdAt, last_desk_at AS lastDeskAt, closed_at AS closedAt, close_reason AS closeReason, summary, owner';
  const closedRooms = db.prepare(`SELECT ${ROOM_COLS} FROM rooms WHERE closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT ?`);
  const closedRoomsOf = db.prepare(`SELECT ${ROOM_COLS} FROM rooms WHERE closed_at IS NOT NULL AND owner IS ? ORDER BY closed_at DESC LIMIT ?`);
  const staleClosed = db.prepare('SELECT code FROM rooms WHERE closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT -1 OFFSET ?');
  const openRooms = db.prepare('SELECT code, created_at AS createdAt, last_desk_at AS lastDeskAt, owner FROM rooms WHERE closed_at IS NULL ORDER BY created_at');
  const getRoom = db.prepare(`SELECT ${ROOM_COLS} FROM rooms WHERE code = ?`);
  const withSummary = r => (r ? { ...r, summary: r.summary == null ? null : sealer.openJson(r.summary, 'rooms.summary') } : null);

  const api = {
    getUser: login => getUser.get(login) ?? null,
    hasUser: login => !!hasUser.get(login),
    putUser: (login, passHash, role) => { putUser.run(login, passHash, role); },
    addEvent: (ts, actor, type, data = {}, room = null) => { insertEvent.run(ts, actor, type, sealer.sealJson(data, 'events.data'), room); },
    /** События, новые первыми (страницы — см. pager); room — только этой смены */
    listEvents: (q = {}) => selectEvents(q).map(r => ({ ...r, data: sealer.openJson(r.data, 'events.data') })),
    addCommand: (ts, simSec, actor, role, type, payload, room = null) => {
      insertCommand.run(ts, simSec, actor, role, type, sealer.sealJson(payload ?? {}, 'commands.payload'), room);
    },
    /** Команды, новые первыми */
    listCommands: (q = {}) => selectCommands(q).map(r => ({ ...r, payload: sealer.openJson(r.payload, 'commands.payload') })),
    addDecision: (ts, simSec, d, room = null) => {
      insertDecision.run(ts, simSec, d.taskId, d.stand ?? null, d.priority ?? null, d.etaMin ?? null,
        d.intuitiveEtaMin ?? null, d.auditOk == null ? null : d.auditOk ? 1 : 0, sealer.sealJson(d.data ?? {}, 'decisions.data'), room);
    },
    listDecisions: ({ taskId, room = null, ...q } = {}) => {
      const rows = !taskId ? selectDecisions({ ...q, room }) : room != null ? decisionsByTaskRoom.all(taskId, room) : decisionsByTask.all(taskId);
      return rows.map(r => ({ ...r, auditOk: r.auditOk == null ? null : !!r.auditOk, data: sealer.openJson(r.data, 'decisions.data') }));
    },
    /** Снимок смены; хранятся только последние keep штук на смену */
    saveSnapshot: (ts, simSec, snapshot, keep = 20, room = null) => {
      insertSnapshot.run(ts, simSec, sealer.sealJson(snapshot, 'snapshots.data'), room);
      pruneSnapshots.run(room, room, keep);
    },
    latestSnapshot: (room = null) => {
      const r = latestSnapshot.get(room);
      return r ? { id: r.id, ts: r.ts, simSec: r.simSec, snapshot: sealer.openJson(r.data, 'snapshots.data') } : null;
    },
    addChatMessage: (room, msg) => {
      insertChatMsg.run(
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
      );
    },
    getChatMessages: (room, limit = 300) => {
      const rows = listChatMsgs.all(room, limit);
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
        fileSize: r.file_size,
        audioUrl: r.audio_url,
        audioDuration: r.audio_duration,
        transcription: r.transcription,
        timestamp: r.created_at
      }));
    },
    /** Смены */
    /** owner — логин того, кто открыл смену (null — открытый стенд или служебная) */
    createRoom: (code, ts, owner = null) => { putRoom.run(code, ts, ts, owner); },
    touchRoom: (code, ts) => { touchRoom.run(ts, code); },
    /** Закрытая смена снова идёт под тем же кодом: снимки и журнал у неё прежние */
    reopenRoom: (code, ts) => { reopenRoom.run(ts, code); },
    /** summary — итоги смены для архива; снимки смены, кроме последнего, не нужны */
    closeRoom: (code, ts, reason, summary = null) => {
      closeRoom.run(ts, reason, summary == null ? null : sealer.sealJson(summary, 'rooms.summary'), code);
      keepLastSnapshot.run(code, code);
    },
    /** Закрытые смены, новые первыми */
    /** owner задан — только его смены (undefined — все) */
    closedRooms: (limit = 50, owner) => (owner === undefined
      ? closedRooms.all(Math.min(Math.max(1, limit), 500))
      : closedRoomsOf.all(owner, Math.min(Math.max(1, limit), 500))).map(withSummary),
    /** Удалить смену целиком: журналы, снимок и саму запись */
    purgeRoom: code => { for (const s of dropRoomRows) s.run(code); dropRoom.run(code); },
    /** В архиве остаются keep последних закрытых смен; возвращает коды удалённых */
    pruneClosedRooms: (keep = 100) => {
      const gone = staleClosed.all(keep).map(r => r.code);
      for (const code of gone) { for (const s of dropRoomRows) s.run(code); dropRoom.run(code); }
      return gone;
    },
    openRooms: () => openRooms.all(),
    getRoom: code => withSummary(getRoom.get(code) ?? null),
    /** Дедупликация команд по cid */
    getHandledCid: (cid, room = null) => {
      const row = room != null ? selectHandledCidRoom.get(cid, room) : selectHandledCid.get(cid);
      return row ? sealer.openJson(row.result, 'handled_cids.result') : null;
    },
    saveHandledCid: (cid, result, ts = Date.now(), room = null) => {
      insertHandledCid.run(cid, ts, sealer.sealJson(result, 'handled_cids.result'), room);
      if (++cidWriteCount % 50 === 0) {
        pruneHandledCidsTime.run(ts - CID_RETENTION_MS);
        pruneHandledCidsLimit.run(CID_MAX_RECORDS);
      }
    },
    pruneHandledCids: (olderThanMs = CID_RETENTION_MS, keep = CID_MAX_RECORDS) => {
      pruneHandledCidsTime.run(Date.now() - olderThanMs);
      pruneHandledCidsLimit.run(keep);
    },
    /** Те же функции журнала и снимков, привязанные к одной смене (для хоста смены) */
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
    /** Значение из таблицы meta; если его нет, создаётся фабрикой и сохраняется */
    meta: (key, factory) => {
      putMeta.run(key, sealer.seal(String(factory()), 'meta.value'));
      return sealer.open(getMeta.get(key).value, 'meta.value');
    },
    /** Значение из meta без создания; null — нет */
    getMeta: key => { const v = getMeta.get(key)?.value; return v == null ? null : sealer.open(v, 'meta.value'); },
    setMeta: (key, value) => { if (value == null) delMeta.run(key); else setMeta.run(key, sealer.seal(String(value), 'meta.value')); },
    /** Привязки чатов Telegram */
    tgLinks: () => allLinks.all().map(l => ({ ...l, title: l.title == null ? null : sealer.open(l.title, 'tg_links.title') })),
    tgLink: (chatId, kind, workerId, title, ts, room = null) => { putLink.run(chatId, kind, workerId ?? null, title == null ? null : sealer.seal(title, 'tg_links.title'), ts, room); },
    tgUnlink: chatId => { delLink.run(chatId); },
    /** Сообщения сессии в чате бота (свои и человека) — для очистки при выходе */
    tgTrack: (chatId, messageId) => { putMsg.run(chatId, messageId); },
    tgTrail: chatId => chatMsgs.all(chatId).map(r => r.id),
    tgClearTrail: chatId => { dropMsgs.run(chatId); },
    /** Секрет подписи токенов: создаётся один раз и живёт в базе */
    secret: () => {
      putMeta.run('token_secret', sealer.seal(randomBytes(32).toString('hex'), 'meta.value'));
      return sealer.open(getMeta.get('token_secret').value, 'meta.value');
    },
    close: () => db.close()
  };
  return api;
}

export { openPgStore } from './pgStore.mjs';
