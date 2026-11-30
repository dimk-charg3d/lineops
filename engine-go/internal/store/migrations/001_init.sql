-- 001_init.sql — SQLite dialect of server/migrations/001_init.sql.
-- BIGSERIAL -> INTEGER PRIMARY KEY AUTOINCREMENT, JSONB -> TEXT,
-- DOUBLE PRECISION -> REAL, BOOLEAN -> INTEGER, VARCHAR -> TEXT.
-- Every statement is re-runnable: an existing database keeps its own schema.

CREATE TABLE IF NOT EXISTS users (
  login TEXT PRIMARY KEY,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('DISPATCHER', 'SHIFT_LEAD'))
);

CREATE TABLE IF NOT EXISTS rooms (
  code TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  last_desk_at INTEGER NOT NULL,
  closed_at INTEGER,
  close_reason TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  room TEXT
);

CREATE TABLE IF NOT EXISTS commands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  sim_sec REAL NOT NULL,
  actor TEXT NOT NULL,
  role TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  room TEXT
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
  data TEXT NOT NULL DEFAULT '{}',
  room TEXT
);

CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  sim_sec REAL NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  room TEXT
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tg_links (
  chat_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  worker_id TEXT,
  title TEXT,
  linked_at INTEGER NOT NULL,
  room TEXT
);

CREATE TABLE IF NOT EXISTS tg_msgs (
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);
