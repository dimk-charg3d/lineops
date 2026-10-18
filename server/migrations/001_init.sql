-- 001_init.sql: Базовая схема реляционного хранилища LineOps

CREATE TABLE IF NOT EXISTS users (
  login VARCHAR(64) PRIMARY KEY,
  pass_hash VARCHAR(255) NOT NULL,
  role VARCHAR(32) NOT NULL CHECK (role IN ('DISPATCHER', 'SHIFT_LEAD'))
);

CREATE TABLE IF NOT EXISTS rooms (
  code VARCHAR(32) PRIMARY KEY,
  created_at BIGINT NOT NULL,
  last_desk_at BIGINT NOT NULL,
  closed_at BIGINT,
  close_reason VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS events (
  id BIGSERIAL PRIMARY KEY,
  ts BIGINT NOT NULL,
  actor VARCHAR(64) NOT NULL,
  type VARCHAR(64) NOT NULL,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  room VARCHAR(32)
);

CREATE TABLE IF NOT EXISTS commands (
  id BIGSERIAL PRIMARY KEY,
  ts BIGINT NOT NULL,
  sim_sec DOUBLE PRECISION NOT NULL,
  actor VARCHAR(64) NOT NULL,
  role VARCHAR(32) NOT NULL,
  type VARCHAR(64) NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  room VARCHAR(32)
);

CREATE TABLE IF NOT EXISTS decisions (
  id BIGSERIAL PRIMARY KEY,
  ts BIGINT NOT NULL,
  sim_sec DOUBLE PRECISION NOT NULL,
  task_id VARCHAR(64) NOT NULL,
  stand VARCHAR(64),
  priority VARCHAR(32),
  eta_min DOUBLE PRECISION,
  intuitive_eta_min DOUBLE PRECISION,
  audit_ok BOOLEAN,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  room VARCHAR(32)
);

CREATE TABLE IF NOT EXISTS snapshots (
  id BIGSERIAL PRIMARY KEY,
  ts BIGINT NOT NULL,
  sim_sec DOUBLE PRECISION NOT NULL,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  room VARCHAR(32)
);

CREATE TABLE IF NOT EXISTS meta (
  key VARCHAR(64) PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tg_links (
  chat_id BIGINT PRIMARY KEY,
  kind VARCHAR(32) NOT NULL,
  worker_id VARCHAR(64),
  title VARCHAR(255),
  linked_at BIGINT NOT NULL,
  room VARCHAR(32)
);

CREATE TABLE IF NOT EXISTS tg_msgs (
  chat_id BIGINT NOT NULL,
  message_id BIGINT NOT NULL,
  PRIMARY KEY(chat_id, message_id)
);
