package store

import (
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	_ "modernc.org/sqlite" // pure-Go driver; no CGO
)

// migrations contains the SQLite dialect of server/migrations/001..006. They
// are never executed verbatim: BIGSERIAL/JSONB/::jsonb and ADD COLUMN IF NOT
// EXISTS are Postgres-only and would fail on SQLite.
//
//go:embed migrations/*.sql
var migrations embed.FS

var migrationOrder = []string{
	"migrations/001_init.sql",
	"migrations/002_indexes.sql",
	"migrations/003_shift_archive.sql",
	"migrations/004_room_owner.sql",
	"migrations/005_chat_messages.sql",
	"migrations/006_handled_cids.sql",
	"migrations/007_chat_updates.sql",
}

type sqliteStore struct {
	db  *sql.DB
	key []byte // nil when LINEOPS_DATA_KEY is unset (Node createSealer(null))
}

func openSQLite(path string, key []byte) (*sqliteStore, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("store: open %q: %w", path, err)
	}
	// One connection serializes writes and makes PRAGMA state deterministic.
	// Every method closes its rows before returning, so no caller can starve it.
	db.SetMaxOpenConns(1)
	for _, pragma := range []string{"PRAGMA journal_mode = WAL", "PRAGMA busy_timeout = 5000"} {
		if _, err := db.Exec(pragma); err != nil {
			db.Close()
			return nil, fmt.Errorf("store: %s: %w", pragma, err)
		}
	}
	s := &sqliteStore{db: db, key: key}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *sqliteStore) Close() error { return s.db.Close() }

// --- migrations -----------------------------------------------------------

type columnSpec struct {
	table, column, decl string
}

// parseMigration splits a .sql file into executable statements and
// `-- ensure-column: <table> <column> <decl>` directives. SQLite has no
// ALTER TABLE ... ADD COLUMN IF NOT EXISTS, so those are applied by
// ensureColumn only when PRAGMA table_info says the column is absent.
func parseMigration(src string) ([]string, []columnSpec, error) {
	var body strings.Builder
	var columns []columnSpec
	for _, line := range strings.Split(src, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "-- ensure-column:") {
			fields := strings.Fields(strings.TrimPrefix(trimmed, "-- ensure-column:"))
			if len(fields) < 3 {
				return nil, nil, fmt.Errorf("store: ensure-column needs table, column and declaration: %q", line)
			}
			columns = append(columns, columnSpec{fields[0], fields[1], strings.Join(fields[2:], " ")})
			continue
		}
		if trimmed == "" || strings.HasPrefix(trimmed, "--") {
			continue
		}
		body.WriteString(line)
		body.WriteByte('\n')
	}
	var statements []string
	for _, part := range strings.Split(body.String(), ";") {
		if p := strings.TrimSpace(part); p != "" {
			statements = append(statements, p)
		}
	}
	return statements, columns, nil
}

func ensureColumn(tx *sql.Tx, c columnSpec) error {
	rows, err := tx.Query("PRAGMA table_info(" + c.table + ")")
	if err != nil {
		return err
	}
	defer rows.Close()
	found := false
	for rows.Next() {
		var cid, notNull, pk int
		var name, typ string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			return err
		}
		if name == c.column {
			found = true
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if found {
		return nil
	}
	_, err = tx.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", c.table, c.column, c.decl))
	return err
}

func (s *sqliteStore) migrate() error {
	if _, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
		version TEXT PRIMARY KEY,
		applied_at INTEGER NOT NULL
	)`); err != nil {
		return fmt.Errorf("store: schema_migrations: %w", err)
	}
	for _, name := range migrationOrder {
		var applied int
		if err := s.db.QueryRow(`SELECT count(*) FROM schema_migrations WHERE version = ?`, name).Scan(&applied); err != nil {
			return fmt.Errorf("store: migration ledger: %w", err)
		}
		if applied > 0 {
			continue
		}
		src, err := migrations.ReadFile(name)
		if err != nil {
			return fmt.Errorf("store: read %s: %w", name, err)
		}
		statements, columns, err := parseMigration(string(src))
		if err != nil {
			return fmt.Errorf("store: parse %s: %w", name, err)
		}
		tx, err := s.db.Begin()
		if err != nil {
			return fmt.Errorf("store: begin %s: %w", name, err)
		}
		// Column additions run before the statements, like the Postgres
		// originals: 004's index needs the owner column added by its ALTER.
		for _, col := range columns {
			if err := ensureColumn(tx, col); err != nil {
				tx.Rollback()
				return fmt.Errorf("store: %s: add %s.%s: %w", name, col.table, col.column, err)
			}
		}
		for _, stmt := range statements {
			if _, err := tx.Exec(stmt); err != nil {
				tx.Rollback()
				return fmt.Errorf("store: %s: %w\nSQL: %s", name, err, stmt)
			}
		}
		if _, err := tx.Exec(`INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`, name, time.Now().UnixMilli()); err != nil {
			tx.Rollback()
			return fmt.Errorf("store: record %s: %w", name, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("store: commit %s: %w", name, err)
		}
	}
	return nil
}

// --- value helpers --------------------------------------------------------

// nullable turns an empty optional text field into SQL NULL, matching the
// Node store's `?? null` convention.
func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func clampLimit(limit int) int {
	if limit <= 0 {
		return 100
	}
	if limit > 1000 {
		return 1000
	}
	return limit
}

// sealJSON stores a JSON object with the field-name AAD; an empty value gets
// the same `{}` fallback as Node's sealer.sealJson(data = {}).
func (s *sqliteStore) sealJSON(raw json.RawMessage, aad string) (string, error) {
	plain := "{}"
	if len(raw) > 0 {
		if !json.Valid(raw) {
			return "", fmt.Errorf("store: %s: некорректный JSON: %s", aad, raw)
		}
		plain = string(raw)
	}
	return auth.Seal([]byte(plain), aad, s.key)
}

func (s *sqliteStore) openJSON(raw, aad string) (json.RawMessage, error) {
	plain, err := auth.Open(raw, aad, s.key)
	if err != nil {
		return nil, err
	}
	if !json.Valid(plain) {
		return nil, fmt.Errorf("store: %s: некорректный JSON: %s", aad, plain)
	}
	return json.RawMessage(plain), nil
}

// --- events / commands ----------------------------------------------------

func (s *sqliteStore) AddEvent(ev Event) error {
	data, err := s.sealJSON(ev.Data, AADEventsData)
	if err != nil {
		return err
	}
	if _, err := s.db.Exec(`INSERT INTO events (ts, actor, type, data, room) VALUES (?, ?, ?, ?, ?)`,
		ev.TS, ev.Actor, ev.Type, data, nullable(ev.Room)); err != nil {
		return fmt.Errorf("store: AddEvent: %w", err)
	}
	return nil
}

func (s *sqliteStore) ListEvents(room string, limit int) ([]Event, error) {
	q := `SELECT id, ts, actor, type, data, COALESCE(room, '') FROM events`
	args := []any{}
	if room != "" {
		q += ` WHERE room = ?`
		args = append(args, room)
	}
	q += ` ORDER BY id DESC LIMIT ?`
	args = append(args, clampLimit(limit))
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, fmt.Errorf("store: ListEvents: %w", err)
	}
	defer rows.Close()
	out := []Event{}
	for rows.Next() {
		var e Event
		var data string
		if err := rows.Scan(&e.ID, &e.TS, &e.Actor, &e.Type, &data, &e.Room); err != nil {
			return nil, fmt.Errorf("store: ListEvents: %w", err)
		}
		e.Data, err = s.openJSON(data, AADEventsData)
		if err != nil {
			return nil, fmt.Errorf("store: events.id=%d: %w", e.ID, err)
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: ListEvents: %w", err)
	}
	return out, nil
}

func (s *sqliteStore) AddCommand(cmd Command) error {
	payload, err := s.sealJSON(cmd.Payload, AADCommandsPayload)
	if err != nil {
		return err
	}
	if _, err := s.db.Exec(`INSERT INTO commands (ts, sim_sec, actor, role, type, payload, room) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		cmd.TS, cmd.SimSec, cmd.Actor, cmd.Role, cmd.Type, payload, nullable(cmd.Room)); err != nil {
		return fmt.Errorf("store: AddCommand: %w", err)
	}
	return nil
}

func (s *sqliteStore) ListCommands(room string, limit int) ([]Command, error) {
	q := `SELECT id, ts, sim_sec, actor, role, type, payload, COALESCE(room, '') FROM commands`
	args := []any{}
	if room != "" {
		q += ` WHERE room = ?`
		args = append(args, room)
	}
	q += ` ORDER BY id DESC LIMIT ?`
	args = append(args, clampLimit(limit))
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, fmt.Errorf("store: ListCommands: %w", err)
	}
	defer rows.Close()
	out := []Command{}
	for rows.Next() {
		var c Command
		var payload string
		if err := rows.Scan(&c.ID, &c.TS, &c.SimSec, &c.Actor, &c.Role, &c.Type, &payload, &c.Room); err != nil {
			return nil, fmt.Errorf("store: ListCommands: %w", err)
		}
		c.Payload, err = s.openJSON(payload, AADCommandsPayload)
		if err != nil {
			return nil, fmt.Errorf("store: commands.id=%d: %w", c.ID, err)
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *sqliteStore) AddDecision(d Decision) error {
	data, err := s.sealJSON(d.Data, AADDecisionsData)
	if err != nil {
		return err
	}
	audit := 0
	if d.AuditOK {
		audit = 1
	}
	if _, err := s.db.Exec(`
		INSERT INTO decisions (ts, sim_sec, task_id, stand, priority, eta_min, intuitive_eta_min, audit_ok, data, room)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		d.TS, d.SimSec, d.TaskID, nullable(d.Stand), nullable(d.Priority),
		d.EtaMin, d.IntuitiveEtaMin, audit, data, nullable(d.Room)); err != nil {
		return fmt.Errorf("store: AddDecision: %w", err)
	}
	return nil
}

func (s *sqliteStore) ListDecisions(room string, limit int) ([]Decision, error) {
	q := `SELECT id, ts, sim_sec, task_id, COALESCE(stand, ''), COALESCE(priority, ''), COALESCE(eta_min, 0), COALESCE(intuitive_eta_min, 0), COALESCE(audit_ok, 0), data, COALESCE(room, '') FROM decisions`
	args := []any{}
	if room != "" {
		q += ` WHERE room = ?`
		args = append(args, room)
	}
	q += ` ORDER BY id DESC LIMIT ?`
	args = append(args, clampLimit(limit))
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, fmt.Errorf("store: ListDecisions: %w", err)
	}
	defer rows.Close()
	out := []Decision{}
	for rows.Next() {
		var d Decision
		var audit int
		var data string
		if err := rows.Scan(&d.ID, &d.TS, &d.SimSec, &d.TaskID, &d.Stand, &d.Priority, &d.EtaMin, &d.IntuitiveEtaMin, &audit, &data, &d.Room); err != nil {
			return nil, fmt.Errorf("store: ListDecisions: %w", err)
		}
		d.AuditOK = audit != 0
		d.Data, err = s.openJSON(data, AADDecisionsData)
		if err != nil {
			return nil, fmt.Errorf("store: decisions.id=%d: %w", d.ID, err)
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *sqliteStore) SaveSnapshot(snap Snapshot) error {
	data, err := s.sealJSON(snap.Data, AADSnapshotsData)
	if err != nil {
		return err
	}
	if _, err := s.db.Exec(`INSERT INTO snapshots (ts, sim_sec, data, room) VALUES (?, ?, ?, ?)`,
		snap.TS, snap.SimSec, data, nullable(snap.Room)); err != nil {
		return fmt.Errorf("store: SaveSnapshot: %w", err)
	}
	return nil
}

func (s *sqliteStore) LatestSnapshot(room string) (*Snapshot, error) {
	var snap Snapshot
	var raw string
	err := s.db.QueryRow(`
		SELECT id, ts, sim_sec, data, COALESCE(room, '')
		FROM snapshots WHERE (? = '' OR room = ?)
		ORDER BY id DESC LIMIT 1`, room, room).
		Scan(&snap.ID, &snap.TS, &snap.SimSec, &raw, &snap.Room)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("store: LatestSnapshot(%q): %w", room, err)
	}
	snap.Data, err = s.openJSON(raw, AADSnapshotsData)
	if err != nil {
		return nil, fmt.Errorf("store: snapshots.id=%d: %w", snap.ID, err)
	}
	return &snap, nil
}

// --- rooms ----------------------------------------------------------------

func (s *sqliteStore) GetRoom(code string) (*Room, error) {
	var r Room
	var closed sql.NullInt64
	var reason, owner, summary sql.NullString
	err := s.db.QueryRow(`SELECT code, created_at, last_desk_at, closed_at, close_reason, owner, summary FROM rooms WHERE code = ?`, code).
		Scan(&r.Code, &r.CreatedAt, &r.LastDeskAt, &closed, &reason, &owner, &summary)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("store: GetRoom(%q): %w", code, err)
	}
	if closed.Valid {
		v := closed.Int64
		r.ClosedAt = &v
	}
	r.CloseReason, r.Owner = reason.String, owner.String
	if summary.Valid && summary.String != "" {
		r.Summary, err = s.openJSON(summary.String, AADRoomsSummary)
		if err != nil {
			return nil, fmt.Errorf("store: rooms.%s: %w", code, err)
		}
	}
	return &r, nil
}

func (s *sqliteStore) UpsertRoom(r Room) error {
	var summary any
	if len(r.Summary) > 0 {
		sealed, err := s.sealJSON(r.Summary, AADRoomsSummary)
		if err != nil {
			return err
		}
		summary = sealed
	}
	var closed any
	if r.ClosedAt != nil {
		closed = *r.ClosedAt
	}
	_, err := s.db.Exec(`
		INSERT INTO rooms (code, created_at, last_desk_at, closed_at, close_reason, owner, summary)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(code) DO UPDATE SET
		  created_at = excluded.created_at, last_desk_at = excluded.last_desk_at,
		  closed_at = excluded.closed_at, close_reason = excluded.close_reason,
		  owner = excluded.owner, summary = excluded.summary`,
		r.Code, r.CreatedAt, r.LastDeskAt, closed, nullable(r.CloseReason), nullable(r.Owner), summary)
	if err != nil {
		return fmt.Errorf("store: UpsertRoom(%q): %w", r.Code, err)
	}
	return nil
}

func (s *sqliteStore) ListRooms(closedOnly bool, owner string, limit int) ([]Room, error) {
	q := `SELECT code, created_at, last_desk_at, closed_at, COALESCE(close_reason, ''), COALESCE(owner, ''), COALESCE(summary, '') FROM rooms WHERE 1=1`
	args := []any{}
	if closedOnly {
		q += ` AND closed_at IS NOT NULL`
	}
	if owner != "" {
		q += ` AND owner = ?`
		args = append(args, owner)
	}
	q += ` ORDER BY COALESCE(closed_at, created_at) DESC LIMIT ?`
	args = append(args, clampLimit(limit))
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, fmt.Errorf("store: ListRooms: %w", err)
	}
	defer rows.Close()
	out := []Room{}
	for rows.Next() {
		var r Room
		var closed sql.NullInt64
		var summary string
		if err := rows.Scan(&r.Code, &r.CreatedAt, &r.LastDeskAt, &closed, &r.CloseReason, &r.Owner, &summary); err != nil {
			return nil, fmt.Errorf("store: ListRooms: %w", err)
		}
		if closed.Valid {
			v := closed.Int64
			r.ClosedAt = &v
		}
		if summary != "" {
			r.Summary, err = s.openJSON(summary, AADRoomsSummary)
			if err != nil {
				return nil, fmt.Errorf("store: rooms.%s: %w", r.Code, err)
			}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *sqliteStore) ListOpenRooms() ([]Room, error) {
	rows, err := s.db.Query(`
		SELECT code, created_at, last_desk_at, closed_at, COALESCE(close_reason, ''),
		       COALESCE(owner, ''), COALESCE(summary, '')
		FROM rooms WHERE closed_at IS NULL
		ORDER BY created_at DESC, code DESC`)
	if err != nil {
		return nil, fmt.Errorf("store: ListOpenRooms: %w", err)
	}
	defer rows.Close()
	out := []Room{}
	for rows.Next() {
		var r Room
		var closed sql.NullInt64
		var summary string
		if err := rows.Scan(&r.Code, &r.CreatedAt, &r.LastDeskAt, &closed, &r.CloseReason, &r.Owner, &summary); err != nil {
			return nil, fmt.Errorf("store: ListOpenRooms: %w", err)
		}
		if closed.Valid {
			v := closed.Int64
			r.ClosedAt = &v
		}
		if summary != "" {
			r.Summary, err = s.openJSON(summary, AADRoomsSummary)
			if err != nil {
				return nil, fmt.Errorf("store: rooms.%s: %w", r.Code, err)
			}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *sqliteStore) GetMeta(key string) (string, error) {
	var raw string
	err := s.db.QueryRow(`SELECT value FROM meta WHERE key = ?`, key).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("store: GetMeta(%q): %w", key, err)
	}
	plain, err := auth.Open(raw, AADMetaValue, s.key)
	if err != nil {
		return "", fmt.Errorf("store: meta.%s: %w", key, err)
	}
	return string(plain), nil
}

func (s *sqliteStore) SetMeta(key, value string) error {
	sealed, err := auth.Seal([]byte(value), AADMetaValue, s.key)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, sealed)
	if err != nil {
		return fmt.Errorf("store: SetMeta(%q): %w", key, err)
	}
	return nil
}

// --- chat messages --------------------------------------------------------

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func normalizeReactions(raw json.RawMessage) (string, error) {
	if len(raw) == 0 {
		return "{}", nil
	}
	if !json.Valid(raw) {
		return "", fmt.Errorf("store: chat_messages.reactions: некорректный JSON")
	}
	return string(raw), nil
}

func (s *sqliteStore) SaveChatMessage(m ChatMessage) error {
	// INSERT OR REPLACE is the same upsert Node uses: editing an existing id
	// updates the row instead of creating a duplicate. Chat text is not sealed
	// by server/store.mjs, so it is stored verbatim here too.
	reactions, err := normalizeReactions(m.Reactions)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`
		INSERT OR REPLACE INTO chat_messages
		  (id, room, sender_id, sender_name, sender_role, stand, tail, recipient_id,
		   text, photo_url, video_url, file_url, file_name, file_size, audio_url,
		   audio_duration, transcription, edited, edited_at, deleted_for_everyone, reactions, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		m.ID, m.Room, m.SenderID, m.SenderName, m.SenderRole, nullable(m.Stand), nullable(m.Tail),
		m.RecipientID, m.Text, nullable(m.PhotoURL), nullable(m.VideoURL), nullable(m.FileURL),
		nullable(m.FileName), m.FileSize, nullable(m.AudioURL), m.AudioDuration,
		nullable(m.Transcription), boolInt(m.Edited), m.EditedAt, boolInt(m.DeletedForEveryone),
		reactions, m.CreatedAt)
	if err != nil {
		return fmt.Errorf("store: SaveChatMessage(%q): %w", m.ID, err)
	}
	return nil
}

func (s *sqliteStore) UpdateChatMessage(m ChatMessage) error {
	reactions, err := normalizeReactions(m.Reactions)
	if err != nil {
		return err
	}
	res, err := s.db.Exec(`
		UPDATE chat_messages SET
		  text = ?, photo_url = ?, video_url = ?, file_url = ?, file_name = ?,
		  file_size = ?, audio_url = ?, audio_duration = ?, transcription = ?,
		  edited = ?, edited_at = ?, deleted_for_everyone = ?, reactions = ?
		WHERE id = ?`,
		m.Text, nullable(m.PhotoURL), nullable(m.VideoURL), nullable(m.FileURL),
		nullable(m.FileName), m.FileSize, nullable(m.AudioURL), m.AudioDuration,
		nullable(m.Transcription), boolInt(m.Edited), m.EditedAt, boolInt(m.DeletedForEveryone),
		reactions, m.ID)
	if err != nil {
		return fmt.Errorf("store: UpdateChatMessage(%q): %w", m.ID, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("store: UpdateChatMessage(%q): %w", m.ID, err)
	}
	if n == 0 {
		return fmt.Errorf("store: UpdateChatMessage(%q): not found", m.ID)
	}
	return nil
}

func (s *sqliteStore) ListChatMessages(room string, limit int) ([]ChatMessage, error) {
	rows, err := s.db.Query(`
		SELECT id, room, sender_id, sender_name, sender_role,
		       COALESCE(stand, ''), COALESCE(tail, ''), recipient_id, text,
		       COALESCE(photo_url, ''), COALESCE(video_url, ''), COALESCE(file_url, ''),
		       COALESCE(file_name, ''), file_size, COALESCE(audio_url, ''),
		       audio_duration, COALESCE(transcription, ''),
		       COALESCE(edited, 0), edited_at, COALESCE(deleted_for_everyone, 0),
		       COALESCE(reactions, '{}'), created_at
		FROM chat_messages WHERE (? = '' OR room = ?)
		ORDER BY created_at DESC, id DESC LIMIT ?`, room, room, clampLimit(limit))
	if err != nil {
		return nil, fmt.Errorf("store: ListChatMessages: %w", err)
	}
	defer rows.Close()
	out := []ChatMessage{}
	for rows.Next() {
		var m ChatMessage
		var edited, deleted int
		var reactions string
		if err := rows.Scan(&m.ID, &m.Room, &m.SenderID, &m.SenderName, &m.SenderRole,
			&m.Stand, &m.Tail, &m.RecipientID, &m.Text, &m.PhotoURL, &m.VideoURL,
			&m.FileURL, &m.FileName, &m.FileSize, &m.AudioURL, &m.AudioDuration,
			&m.Transcription, &edited, &m.EditedAt, &deleted, &reactions, &m.CreatedAt); err != nil {
			return nil, fmt.Errorf("store: ListChatMessages: %w", err)
		}
		m.Edited = edited != 0
		m.DeletedForEveryone = deleted != 0
		if reactions == "" {
			reactions = "{}"
		}
		m.Reactions = json.RawMessage(reactions)
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: ListChatMessages: %w", err)
	}
	return out, nil
}

// --- handled cids ---------------------------------------------------------

func (s *sqliteStore) SaveHandledCID(cid string, ts int64, result json.RawMessage, room string) error {
	sealed, err := s.sealJSON(result, AADHandledCIDResult)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`
		INSERT INTO handled_cids (cid, ts, result, room) VALUES (?, ?, ?, ?)
		ON CONFLICT(cid) DO UPDATE SET ts = excluded.ts, result = excluded.result, room = excluded.room`,
		cid, ts, sealed, nullable(room))
	if err != nil {
		return fmt.Errorf("store: SaveHandledCID(%q): %w", cid, err)
	}
	return nil
}

func (s *sqliteStore) HandledCID(cid, room string) (json.RawMessage, error) {
	var raw string
	err := s.db.QueryRow(`SELECT result FROM handled_cids WHERE cid = ? AND (room = ? OR room IS NULL)`,
		cid, nullable(room)).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("store: HandledCID(%q): %w", cid, err)
	}
	return s.openJSON(raw, AADHandledCIDResult)
}

// --- users -----------------------------------------------------------------

// GetUser reads one account from the users table created by 001_init.sql.
// The column has BINARY collation, so the lookup uses NOCASE explicitly to
// reach legacy mixed-case logins; when both spellings exist, the exact-case
// row wins. A missing login is not an error: callers decide whether to create it.
func (s *sqliteStore) GetUser(login string) (*User, error) {
	var u User
	err := s.db.QueryRow(`
		SELECT login, pass_hash, role FROM users
		WHERE login = ? COLLATE NOCASE
		ORDER BY CASE WHEN login = ? THEN 0 ELSE 1 END
		LIMIT 1`, login, login).
		Scan(&u.Login, &u.PassHash, &u.Role)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("store: GetUser(%q): %w", login, err)
	}
	return &u, nil
}

// PutUser inserts or replaces one account. The scrypt pass_hash is written
// verbatim: applying an AAD seal here would make Node-created hashes unreadable.
func (s *sqliteStore) PutUser(u User) error {
	_, err := s.db.Exec(`
		INSERT INTO users (login, pass_hash, role) VALUES (?, ?, ?)
		ON CONFLICT(login) DO UPDATE SET pass_hash = excluded.pass_hash, role = excluded.role`,
		strings.ToLower(u.Login), u.PassHash, u.Role)
	if err != nil {
		return fmt.Errorf("store: PutUser(%q): %w", u.Login, err)
	}
	return nil
}
