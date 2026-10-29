-- 004_room_owner.sql: регистрация — у смены есть владелец, архив показывает ему его смены

ALTER TABLE rooms ADD COLUMN IF NOT EXISTS owner TEXT;
CREATE INDEX IF NOT EXISTS rooms_owner_closed ON rooms (owner, closed_at DESC);
