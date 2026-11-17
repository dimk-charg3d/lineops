-- 005_chat_messages.sql: Таблица сообщений LineTime чата
CREATE TABLE IF NOT EXISTS chat_messages (
  id VARCHAR(64) PRIMARY KEY,
  room VARCHAR(32) NOT NULL,
  sender_id VARCHAR(64) NOT NULL,
  sender_name VARCHAR(128) NOT NULL,
  sender_role VARCHAR(32) NOT NULL,
  stand VARCHAR(32),
  tail VARCHAR(32),
  recipient_id VARCHAR(64) NOT NULL,
  text TEXT NOT NULL,
  photo_url TEXT,
  video_url TEXT,
  file_url TEXT,
  file_name VARCHAR(255),
  file_size BIGINT,
  audio_url TEXT,
  audio_duration DOUBLE PRECISION,
  transcription TEXT,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_room_created ON chat_messages (room, created_at);
