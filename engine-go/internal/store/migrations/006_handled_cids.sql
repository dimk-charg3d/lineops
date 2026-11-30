-- 006_handled_cids.sql — SQLite dialect of server/migrations/006_handled_cids.sql.
-- cid is the deduplication key; room is normalized to NULL for global records.

CREATE TABLE IF NOT EXISTS handled_cids (
  cid TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  result TEXT NOT NULL,
  room TEXT
);

CREATE INDEX IF NOT EXISTS idx_handled_cids_ts ON handled_cids (ts);
CREATE INDEX IF NOT EXISTS idx_handled_cids_room ON handled_cids (room, cid);
