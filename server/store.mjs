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
 *   tg_links    — чаты Telegram, привязанные к сотруднику или начальнику смены.
 */
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';

export function openStore(path = ':memory:') {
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

  const getUser = db.prepare('SELECT login, pass_hash AS passHash, role FROM users WHERE login = ?');
  const putUser = db.prepare(
    'INSERT INTO users (login, pass_hash, role) VALUES (?, ?, ?) ON CONFLICT(login) DO UPDATE SET pass_hash = excluded.pass_hash, role = excluded.role'
  );
  const hasUser = db.prepare('SELECT 1 FROM users WHERE login = ?');
  const insertEvent = db.prepare('INSERT INTO events (ts, actor, type, data) VALUES (?, ?, ?, ?)');
  const selectEvents = db.prepare(
    'SELECT id, ts, actor, type, data FROM events WHERE id > ? ORDER BY id DESC LIMIT ?'
  );
  const insertCommand = db.prepare('INSERT INTO commands (ts, sim_sec, actor, role, type, payload) VALUES (?, ?, ?, ?, ?, ?)');
  const selectCommands = db.prepare('SELECT id, ts, sim_sec AS simSec, actor, role, type, payload FROM commands WHERE id > ? ORDER BY id DESC LIMIT ?');
  const insertDecision = db.prepare(
    'INSERT INTO decisions (ts, sim_sec, task_id, stand, priority, eta_min, intuitive_eta_min, audit_ok, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const selectDecisions = db.prepare(
    'SELECT id, ts, sim_sec AS simSec, task_id AS taskId, stand, priority, eta_min AS etaMin, intuitive_eta_min AS intuitiveEtaMin, audit_ok AS auditOk, data FROM decisions WHERE id > ? ORDER BY id DESC LIMIT ?'
  );
  const selectDecisionsByTask = db.prepare(
    'SELECT id, ts, sim_sec AS simSec, task_id AS taskId, stand, priority, eta_min AS etaMin, intuitive_eta_min AS intuitiveEtaMin, audit_ok AS auditOk, data FROM decisions WHERE task_id = ? ORDER BY id'
  );
  const insertSnapshot = db.prepare('INSERT INTO snapshots (ts, sim_sec, data) VALUES (?, ?, ?)');
  const latestSnapshot = db.prepare('SELECT id, ts, sim_sec AS simSec, data FROM snapshots ORDER BY id DESC LIMIT 1');
  const pruneSnapshots = db.prepare('DELETE FROM snapshots WHERE id NOT IN (SELECT id FROM snapshots ORDER BY id DESC LIMIT ?)');
  const getMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
  const putMeta = db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
  const setMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const delMeta = db.prepare('DELETE FROM meta WHERE key = ?');
  const putLink = db.prepare(
    'INSERT INTO tg_links (chat_id, kind, worker_id, title, linked_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET kind = excluded.kind, worker_id = excluded.worker_id, title = excluded.title, linked_at = excluded.linked_at'
  );
  const delLink = db.prepare('DELETE FROM tg_links WHERE chat_id = ?');
  const allLinks = db.prepare('SELECT chat_id AS chatId, kind, worker_id AS workerId, title, linked_at AS linkedAt FROM tg_links ORDER BY linked_at');

  return {
    getUser: login => getUser.get(login) ?? null,
    hasUser: login => !!hasUser.get(login),
    putUser: (login, passHash, role) => { putUser.run(login, passHash, role); },
    addEvent: (ts, actor, type, data = {}) => { insertEvent.run(ts, actor, type, JSON.stringify(data)); },
    /** Последние события, новые первыми */
    listEvents: ({ limit = 100, afterId = 0 } = {}) =>
      selectEvents.all(afterId, Math.min(Math.max(1, limit), 1000)).map(r => ({ ...r, data: JSON.parse(r.data) })),
    addCommand: (ts, simSec, actor, role, type, payload) => {
      insertCommand.run(ts, simSec, actor, role, type, JSON.stringify(payload ?? {}));
    },
    /** Последние команды, новые первыми */
    listCommands: ({ limit = 100, afterId = 0 } = {}) =>
      selectCommands.all(afterId, Math.min(Math.max(1, limit), 1000)).map(r => ({ ...r, payload: JSON.parse(r.payload) })),
    addDecision: (ts, simSec, d) => {
      insertDecision.run(ts, simSec, d.taskId, d.stand ?? null, d.priority ?? null, d.etaMin ?? null,
        d.intuitiveEtaMin ?? null, d.auditOk == null ? null : d.auditOk ? 1 : 0, JSON.stringify(d.data ?? {}));
    },
    listDecisions: ({ limit = 100, afterId = 0, taskId } = {}) => {
      const rows = taskId ? selectDecisionsByTask.all(taskId) : selectDecisions.all(afterId, Math.min(Math.max(1, limit), 1000));
      return rows.map(r => ({ ...r, auditOk: r.auditOk == null ? null : !!r.auditOk, data: JSON.parse(r.data) }));
    },
    /** Снимок смены; хранятся только последние keep штук */
    saveSnapshot: (ts, simSec, snapshot, keep = 20) => {
      insertSnapshot.run(ts, simSec, JSON.stringify(snapshot));
      pruneSnapshots.run(keep);
    },
    latestSnapshot: () => {
      const r = latestSnapshot.get();
      return r ? { id: r.id, ts: r.ts, simSec: r.simSec, snapshot: JSON.parse(r.data) } : null;
    },
    /** Значение из таблицы meta; если его нет, создаётся фабрикой и сохраняется */
    meta: (key, factory) => {
      putMeta.run(key, String(factory()));
      return getMeta.get(key).value;
    },
    /** Значение из meta без создания; null — нет */
    getMeta: key => getMeta.get(key)?.value ?? null,
    setMeta: (key, value) => { if (value == null) delMeta.run(key); else setMeta.run(key, String(value)); },
    /** Привязки чатов Telegram */
    tgLinks: () => allLinks.all(),
    tgLink: (chatId, kind, workerId, title, ts) => { putLink.run(chatId, kind, workerId ?? null, title ?? null, ts); },
    tgUnlink: chatId => { delLink.run(chatId); },
    /** Секрет подписи токенов: создаётся один раз и живёт в базе */
    secret: () => {
      putMeta.run('token_secret', randomBytes(32).toString('hex'));
      return getMeta.get('token_secret').value;
    },
    close: () => db.close()
  };
}
