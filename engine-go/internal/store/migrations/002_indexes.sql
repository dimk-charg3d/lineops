-- 002_indexes.sql — SQLite dialect of server/migrations/002_indexes.sql.
-- Index names and column order mirror the Postgres originals; SQLite's
-- DESC in an index is supported and is left verbatim.

CREATE INDEX IF NOT EXISTS idx_events_room_id ON events (room, id DESC);
CREATE INDEX IF NOT EXISTS idx_commands_room_id ON commands (room, id DESC);
CREATE INDEX IF NOT EXISTS idx_decisions_task ON decisions (task_id, room);
CREATE INDEX IF NOT EXISTS idx_decisions_room_id ON decisions (room, id DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_room_id ON snapshots (room, id DESC);
CREATE INDEX IF NOT EXISTS idx_rooms_closed ON rooms (closed_at);
