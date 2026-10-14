/**
 * Хранилище: пользователи и журнал смены в SQLite (встроенный node:sqlite,
 * нативных зависимостей нет). Журнал только дописывается.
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
  const getMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
  const putMeta = db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');

  return {
    getUser: login => getUser.get(login) ?? null,
    hasUser: login => !!hasUser.get(login),
    putUser: (login, passHash, role) => { putUser.run(login, passHash, role); },
    addEvent: (ts, actor, type, data = {}) => { insertEvent.run(ts, actor, type, JSON.stringify(data)); },
    /** Последние события, новые первыми */
    listEvents: ({ limit = 100, afterId = 0 } = {}) =>
      selectEvents.all(afterId, Math.min(Math.max(1, limit), 1000)).map(r => ({ ...r, data: JSON.parse(r.data) })),
    /** Значение из таблицы meta; если его нет, создаётся фабрикой и сохраняется */
    meta: (key, factory) => {
      putMeta.run(key, String(factory()));
      return getMeta.get(key).value;
    },
    /** Секрет подписи токенов: создаётся один раз и живёт в базе */
    secret: () => {
      putMeta.run('token_secret', randomBytes(32).toString('hex'));
      return getMeta.get('token_secret').value;
    },
    close: () => db.close()
  };
}
