-- 004_room_owner.sql — SQLite dialect of server/migrations/004_room_owner.sql.
-- The column is PRAGMA-guarded by the migrator (SQLite has no ADD COLUMN IF
-- NOT EXISTS); the index is plain SQL and safe to re-run.
-- ensure-column: rooms owner TEXT

CREATE INDEX IF NOT EXISTS rooms_owner_closed ON rooms (owner, closed_at DESC);
