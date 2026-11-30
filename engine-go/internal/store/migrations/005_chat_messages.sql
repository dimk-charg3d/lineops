-- 005_chat_messages.sql — SQLite dialect of server/migrations/005_chat_messages.sql.
-- All media/transcription columns are present in the CREATE TABLE so a fresh
-- database never needs the per-column ALTERs used by older Node databases.

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  sender_role TEXT NOT NULL,
  stand TEXT,
  tail TEXT,
  recipient_id TEXT NOT NULL,
  text TEXT NOT NULL,
  photo_url TEXT,
  video_url TEXT,
  file_url TEXT,
  file_name TEXT,
  file_size INTEGER,
  audio_url TEXT,
  audio_duration REAL,
  transcription TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_room_created ON chat_messages (room, created_at);
