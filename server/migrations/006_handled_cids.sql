-- 006_handled_cids.sql: Персистентная дедупликация команд по cid
CREATE TABLE IF NOT EXISTS handled_cids (
  cid VARCHAR(64) PRIMARY KEY,
  ts BIGINT NOT NULL,
  result TEXT NOT NULL,
  room VARCHAR(32)
);

CREATE INDEX IF NOT EXISTS idx_handled_cids_ts ON handled_cids (ts);
CREATE INDEX IF NOT EXISTS idx_handled_cids_room ON handled_cids (room, cid);
