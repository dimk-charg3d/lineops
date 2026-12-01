package store

import (
	"fmt"
	"time"
)

// postgresMigration is one ledger entry: the Node migration filename plus the
// statements that make up that version. Keeping the filenames means a database
// migrated by Node (server/pgStore.mjs) shares the same schema_migrations rows
// as one migrated by Go.
type postgresMigration struct {
	version    string
	statements []string
}

// postgresMigrations mirrors server/migrations/001..006 and adds the Go-only
// 007 chat update columns. Payload columns are JSONB exactly as in Node: the
// store wraps a sealed string with pgJSONParam (Node's sealer.pgJson) before
// writing, so the column always holds valid JSON, and openJSON accepts both the
// wrapped and the bare sealed form. Every column name and type matches Node, so
// CREATE TABLE IF NOT EXISTS/ADD COLUMN IF NOT EXISTS is a no-op on a
// Node-created database.
var postgresMigrations = []postgresMigration{
	{
		version: "001_init.sql",
		statements: []string{
			`CREATE TABLE IF NOT EXISTS users (login TEXT PRIMARY KEY, pass_hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('DISPATCHER', 'SHIFT_LEAD')))`,
			`CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, created_at BIGINT NOT NULL, last_desk_at BIGINT NOT NULL, closed_at BIGINT, close_reason TEXT)`,
			`CREATE TABLE IF NOT EXISTS events (id BIGSERIAL PRIMARY KEY, ts BIGINT NOT NULL, actor TEXT NOT NULL, type TEXT NOT NULL, data JSONB NOT NULL DEFAULT '{}'::jsonb, room TEXT)`,
			`CREATE TABLE IF NOT EXISTS commands (id BIGSERIAL PRIMARY KEY, ts BIGINT NOT NULL, sim_sec DOUBLE PRECISION NOT NULL, actor TEXT NOT NULL, role TEXT NOT NULL, type TEXT NOT NULL, payload JSONB NOT NULL DEFAULT '{}'::jsonb, room TEXT)`,
			`CREATE TABLE IF NOT EXISTS decisions (id BIGSERIAL PRIMARY KEY, ts BIGINT NOT NULL, sim_sec DOUBLE PRECISION NOT NULL, task_id TEXT NOT NULL, stand TEXT, priority TEXT, eta_min DOUBLE PRECISION, intuitive_eta_min DOUBLE PRECISION, audit_ok BOOLEAN, data JSONB NOT NULL DEFAULT '{}'::jsonb, room TEXT)`,
			`CREATE TABLE IF NOT EXISTS snapshots (id BIGSERIAL PRIMARY KEY, ts BIGINT NOT NULL, sim_sec DOUBLE PRECISION NOT NULL, data JSONB NOT NULL DEFAULT '{}'::jsonb, room TEXT)`,
			`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
			`CREATE TABLE IF NOT EXISTS tg_links (chat_id BIGINT PRIMARY KEY, kind TEXT NOT NULL, worker_id TEXT, title TEXT, linked_at BIGINT NOT NULL, room TEXT)`,
			`CREATE TABLE IF NOT EXISTS tg_msgs (chat_id BIGINT NOT NULL, message_id BIGINT NOT NULL, PRIMARY KEY (chat_id, message_id))`,
		},
	},
	{
		version: "002_indexes.sql",
		statements: []string{
			`CREATE INDEX IF NOT EXISTS idx_events_room_id ON events (room, id DESC)`,
			`CREATE INDEX IF NOT EXISTS idx_commands_room_id ON commands (room, id DESC)`,
			`CREATE INDEX IF NOT EXISTS idx_decisions_task ON decisions (task_id, room)`,
			`CREATE INDEX IF NOT EXISTS idx_decisions_room_id ON decisions (room, id DESC)`,
			`CREATE INDEX IF NOT EXISTS idx_snapshots_room_id ON snapshots (room, id DESC)`,
			`CREATE INDEX IF NOT EXISTS idx_rooms_closed ON rooms (closed_at)`,
		},
	},
	{
		version: "003_shift_archive.sql",
		statements: []string{
			`ALTER TABLE rooms ADD COLUMN IF NOT EXISTS summary JSONB`,
		},
	},
	{
		version: "004_room_owner.sql",
		statements: []string{
			`ALTER TABLE rooms ADD COLUMN IF NOT EXISTS owner TEXT`,
			`CREATE INDEX IF NOT EXISTS rooms_owner_closed ON rooms (owner, closed_at DESC)`,
		},
	},
	{
		version: "005_chat_messages.sql",
		statements: []string{
			`CREATE TABLE IF NOT EXISTS chat_messages (id TEXT PRIMARY KEY, room TEXT NOT NULL, sender_id TEXT NOT NULL, sender_name TEXT NOT NULL, sender_role TEXT NOT NULL, stand TEXT, tail TEXT, recipient_id TEXT NOT NULL, text TEXT NOT NULL, photo_url TEXT, video_url TEXT, file_url TEXT, file_name TEXT, file_size BIGINT, audio_url TEXT, audio_duration DOUBLE PRECISION, transcription TEXT, created_at BIGINT NOT NULL)`,
			`CREATE INDEX IF NOT EXISTS idx_chat_messages_room_created ON chat_messages (room, created_at)`,
		},
	},
	{
		version: "006_handled_cids.sql",
		statements: []string{
			`CREATE TABLE IF NOT EXISTS handled_cids (cid TEXT PRIMARY KEY, ts BIGINT NOT NULL, result TEXT NOT NULL, room TEXT)`,
			`CREATE INDEX IF NOT EXISTS idx_handled_cids_ts ON handled_cids (ts)`,
			`CREATE INDEX IF NOT EXISTS idx_handled_cids_room ON handled_cids (room, cid)`,
		},
	},
	{
		// Go-only follow-up to 005: Node's chat_messages has no edit/delete or
		// reaction columns yet. ADD COLUMN IF NOT EXISTS upgrades Node databases
		// that already store messages.
		version: "007_chat_updates.sql",
		statements: []string{
			`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS edited BOOLEAN NOT NULL DEFAULT FALSE`,
			`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS edited_at BIGINT`,
			`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_for_everyone BOOLEAN NOT NULL DEFAULT FALSE`,
			`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reactions TEXT NOT NULL DEFAULT '{}'`,
		},
	},
}

// postgresMigrationStatements is the flat sequence of every statement, in
// ledger order. It is what a caller or a test can inspect without walking the
// versioned groups.
var postgresMigrationStatements = func() []string {
	out := make([]string, 0)
	for _, migration := range postgresMigrations {
		out = append(out, migration.statements...)
	}
	return out
}()

// migrate applies every version whose ledger row is absent. Each version runs
// in one transaction together with its ledger insert, and every statement is
// idempotent, so re-running against a partially migrated database is safe.
func (s *postgresStore) migrate() error {
	if _, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)`); err != nil {
		return fmt.Errorf("store: postgres schema_migrations: %w", err)
	}
	for _, migration := range postgresMigrations {
		tx, err := s.db.Begin()
		if err != nil {
			return fmt.Errorf("store: postgres begin %s: %w", migration.version, err)
		}
		var applied int
		if err := tx.QueryRow(`SELECT count(*) FROM schema_migrations WHERE version = $1`, migration.version).Scan(&applied); err != nil {
			tx.Rollback()
			return fmt.Errorf("store: postgres ledger %s: %w", migration.version, err)
		}
		if applied > 0 {
			tx.Rollback()
			continue
		}
		for _, stmt := range migration.statements {
			if _, err := tx.Exec(stmt); err != nil {
				tx.Rollback()
				return fmt.Errorf("store: postgres %s: %w\nSQL: %s", migration.version, err, stmt)
			}
		}
		if _, err := tx.Exec(`INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING`,
			migration.version, time.Now().UnixMilli()); err != nil {
			tx.Rollback()
			return fmt.Errorf("store: postgres record %s: %w", migration.version, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("store: postgres commit %s: %w", migration.version, err)
		}
	}
	return nil
}
