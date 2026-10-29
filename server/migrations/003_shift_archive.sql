-- 003_shift_archive.sql: архив смен — итоги закрытой смены хранятся вместе с ней

ALTER TABLE rooms ADD COLUMN IF NOT EXISTS summary JSONB;
