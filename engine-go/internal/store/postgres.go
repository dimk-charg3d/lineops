package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	_ "github.com/jackc/pgx/v5/stdlib" // pgx pool driver for database/sql
)

// Open opens either Postgres (when target starts with postgres:// or postgresql://)
// or SQLite (file path or :memory:).
func Open(target string) (Store, error) {
	if strings.HasPrefix(target, "postgres://") || strings.HasPrefix(target, "postgresql://") {
		return OpenPostgres(target)
	}
	return OpenSQLite(target)
}

type postgresStore struct {
	db  *sql.DB
	key []byte
}

// OpenPostgres connects to PostgreSQL via pgxpool/stdlib, runs migrations and
// returns a Store with zero in-memory write caches or silent error drops.
func OpenPostgres(dsn string) (Store, error) {
	key, err := auth.DeriveKey(os.Getenv("LINEOPS_DATA_KEY"))
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: open postgres: %w", err)
	}
	db.SetMaxOpenConns(16)
	db.SetMaxIdleConns(4)
	db.SetConnMaxLifetime(30 * time.Minute)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, fmt.Errorf("store: ping postgres: %w", err)
	}
	s := &postgresStore{db: db, key: key}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *postgresStore) Close() error { return s.db.Close() }

func (s *postgresStore) migrate() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS users (login TEXT PRIMARY KEY, pass_hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('DISPATCHER', 'SHIFT_LEAD')))`,
		`CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, created_at BIGINT NOT NULL, last_desk_at BIGINT NOT NULL, closed_at BIGINT, close_reason TEXT, owner TEXT, summary TEXT)`,
		`CREATE TABLE IF NOT EXISTS events (id BIGSERIAL PRIMARY KEY, ts BIGINT NOT NULL, actor TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', room TEXT)`,
		`CREATE TABLE IF NOT EXISTS commands (id BIGSERIAL PRIMARY KEY, ts BIGINT NOT NULL, sim_sec DOUBLE PRECISION NOT NULL, actor TEXT NOT NULL, role TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', room TEXT)`,
		`CREATE TABLE IF NOT EXISTS decisions (id BIGSERIAL PRIMARY KEY, ts BIGINT NOT NULL, sim_sec DOUBLE PRECISION NOT NULL, task_id TEXT NOT NULL, stand TEXT, priority TEXT, eta_min DOUBLE PRECISION, intuitive_eta_min DOUBLE PRECISION, audit_ok BOOLEAN, data TEXT NOT NULL DEFAULT '{}', room TEXT)`,
		`CREATE TABLE IF NOT EXISTS snapshots (id BIGSERIAL PRIMARY KEY, ts BIGINT NOT NULL, sim_sec DOUBLE PRECISION NOT NULL, data TEXT NOT NULL DEFAULT '{}', room TEXT)`,
		`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS tg_links (chat_id BIGINT PRIMARY KEY, kind TEXT NOT NULL, worker_id TEXT, title TEXT, linked_at BIGINT NOT NULL, room TEXT)`,
		`CREATE TABLE IF NOT EXISTS tg_msgs (chat_id BIGINT NOT NULL, message_id BIGINT NOT NULL, PRIMARY KEY (chat_id, message_id))`,
		`CREATE TABLE IF NOT EXISTS chat_messages (id TEXT PRIMARY KEY, room TEXT NOT NULL, sender_id TEXT NOT NULL, sender_name TEXT NOT NULL, sender_role TEXT NOT NULL, stand TEXT, tail TEXT, recipient_id TEXT NOT NULL, text TEXT NOT NULL, photo_url TEXT, video_url TEXT, file_url TEXT, file_name TEXT, file_size BIGINT, audio_url TEXT, audio_duration DOUBLE PRECISION, transcription TEXT, edited BOOLEAN NOT NULL DEFAULT FALSE, edited_at BIGINT, deleted_for_everyone BOOLEAN NOT NULL DEFAULT FALSE, reactions TEXT NOT NULL DEFAULT '{}', created_at BIGINT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS handled_cids (cid TEXT PRIMARY KEY, ts BIGINT NOT NULL, result TEXT NOT NULL, room TEXT)`,
		`CREATE INDEX IF NOT EXISTS idx_events_room_id ON events (room, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_commands_room_id ON commands (room, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_chat_messages_room_created ON chat_messages (room, created_at)`,
	}
	for _, stmt := range stmts {
		if _, err := s.db.Exec(stmt); err != nil {
			return fmt.Errorf("store: postgres migrate: %w", err)
		}
	}
	return nil
}

func (s *postgresStore) sealJSON(raw json.RawMessage, aad string) (string, error) {
	plain := "{}"
	if len(raw) > 0 {
		if !json.Valid(raw) {
			return "", fmt.Errorf("store: %s: некорректный JSON", aad)
		}
		plain = string(raw)
	}
	return auth.Seal([]byte(plain), aad, s.key)
}

func (s *postgresStore) openJSON(raw, aad string) (json.RawMessage, error) {
	plain, err := auth.Open(raw, aad, s.key)
	if err != nil {
		return nil, err
	}
	if !json.Valid(plain) {
		return nil, fmt.Errorf("store: %s: некорректный JSON", aad)
	}
	return json.RawMessage(plain), nil
}

func (s *postgresStore) GetUser(login string) (*User, error) {
	var u User
	err := s.db.QueryRow(`SELECT login, pass_hash, role FROM users WHERE LOWER(login) = LOWER($1) ORDER BY CASE WHEN login = $2 THEN 0 ELSE 1 END LIMIT 1`, login, login).
		Scan(&u.Login, &u.PassHash, &u.Role)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("store: GetUser(%q): %w", login, err)
	}
	return &u, nil
}

func (s *postgresStore) PutUser(u User) error {
	_, err := s.db.Exec(`INSERT INTO users (login, pass_hash, role) VALUES ($1, $2, $3) ON CONFLICT(login) DO UPDATE SET pass_hash = EXCLUDED.pass_hash, role = EXCLUDED.role`,
		strings.ToLower(u.Login), u.PassHash, u.Role)
	return err
}

func (s *postgresStore) AddEvent(ev Event) error {
	data, err := s.sealJSON(ev.Data, AADEventsData)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO events (ts, actor, type, data, room) VALUES ($1, $2, $3, $4, $5)`,
		ev.TS, ev.Actor, ev.Type, data, nullable(ev.Room))
	return err
}

func (s *postgresStore) ListEvents(room string, limit int) ([]Event, error) {
	q := `SELECT id, ts, actor, type, data, COALESCE(room, '') FROM events`
	args := []any{}
	if room != "" {
		q += ` WHERE room = $1 ORDER BY id DESC LIMIT $2`
		args = append(args, room, clampLimit(limit))
	} else {
		q += ` ORDER BY id DESC LIMIT $1`
		args = append(args, clampLimit(limit))
	}
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Event{}
	for rows.Next() {
		var e Event
		var data string
		if err := rows.Scan(&e.ID, &e.TS, &e.Actor, &e.Type, &data, &e.Room); err != nil {
			return nil, err
		}
		e.Data, err = s.openJSON(data, AADEventsData)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *postgresStore) AddCommand(cmd Command) error {
	payload, err := s.sealJSON(cmd.Payload, AADCommandsPayload)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO commands (ts, sim_sec, actor, role, type, payload, room) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		cmd.TS, cmd.SimSec, cmd.Actor, cmd.Role, cmd.Type, payload, nullable(cmd.Room))
	return err
}

func (s *postgresStore) ListCommands(room string, limit int) ([]Command, error) {
	q := `SELECT id, ts, sim_sec, actor, role, type, payload, COALESCE(room, '') FROM commands`
	args := []any{}
	if room != "" {
		q += ` WHERE room = $1 ORDER BY id DESC LIMIT $2`
		args = append(args, room, clampLimit(limit))
	} else {
		q += ` ORDER BY id DESC LIMIT $1`
		args = append(args, clampLimit(limit))
	}
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Command{}
	for rows.Next() {
		var c Command
		var payload string
		if err := rows.Scan(&c.ID, &c.TS, &c.SimSec, &c.Actor, &c.Role, &c.Type, &payload, &c.Room); err != nil {
			return nil, err
		}
		c.Payload, err = s.openJSON(payload, AADCommandsPayload)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *postgresStore) AddDecision(d Decision) error {
	data, err := s.sealJSON(d.Data, AADDecisionsData)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO decisions (ts, sim_sec, task_id, stand, priority, eta_min, intuitive_eta_min, audit_ok, data, room) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
		d.TS, d.SimSec, d.TaskID, nullable(d.Stand), nullable(d.Priority), d.EtaMin, d.IntuitiveEtaMin, d.AuditOK, data, nullable(d.Room))
	return err
}

func (s *postgresStore) ListDecisions(room string, limit int) ([]Decision, error) {
	q := `SELECT id, ts, sim_sec, task_id, COALESCE(stand, ''), COALESCE(priority, ''), COALESCE(eta_min, 0), COALESCE(intuitive_eta_min, 0), COALESCE(audit_ok, false), data, COALESCE(room, '') FROM decisions`
	args := []any{}
	if room != "" {
		q += ` WHERE room = $1 ORDER BY id DESC LIMIT $2`
		args = append(args, room, clampLimit(limit))
	} else {
		q += ` ORDER BY id DESC LIMIT $1`
		args = append(args, clampLimit(limit))
	}
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Decision{}
	for rows.Next() {
		var d Decision
		var data string
		if err := rows.Scan(&d.ID, &d.TS, &d.SimSec, &d.TaskID, &d.Stand, &d.Priority, &d.EtaMin, &d.IntuitiveEtaMin, &d.AuditOK, &data, &d.Room); err != nil {
			return nil, err
		}
		d.Data, err = s.openJSON(data, AADDecisionsData)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *postgresStore) SaveSnapshot(snap Snapshot) error {
	data, err := s.sealJSON(snap.Data, AADSnapshotsData)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO snapshots (ts, sim_sec, data, room) VALUES ($1, $2, $3, $4)`,
		snap.TS, snap.SimSec, data, nullable(snap.Room))
	return err
}

func (s *postgresStore) LatestSnapshot(room string) (*Snapshot, error) {
	var snap Snapshot
	var raw string
	err := s.db.QueryRow(`SELECT id, ts, sim_sec, data, COALESCE(room, '') FROM snapshots WHERE ($1 = '' OR room = $1) ORDER BY id DESC LIMIT 1`, room).
		Scan(&snap.ID, &snap.TS, &snap.SimSec, &raw, &snap.Room)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	snap.Data, err = s.openJSON(raw, AADSnapshotsData)
	if err != nil {
		return nil, err
	}
	return &snap, nil
}

func (s *postgresStore) GetRoom(code string) (*Room, error) {
	var r Room
	var closed sql.NullInt64
	var reason, owner, summary sql.NullString
	err := s.db.QueryRow(`SELECT code, created_at, last_desk_at, closed_at, close_reason, owner, summary FROM rooms WHERE code = $1`, code).
		Scan(&r.Code, &r.CreatedAt, &r.LastDeskAt, &closed, &reason, &owner, &summary)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if closed.Valid {
		v := closed.Int64
		r.ClosedAt = &v
	}
	r.CloseReason, r.Owner = reason.String, owner.String
	if summary.Valid && summary.String != "" {
		r.Summary, err = s.openJSON(summary.String, AADRoomsSummary)
		if err != nil {
			return nil, err
		}
	}
	return &r, nil
}

func (s *postgresStore) ListRooms(closedOnly bool, owner string, limit int) ([]Room, error) {
	q := `SELECT code, created_at, last_desk_at, closed_at, COALESCE(close_reason, ''), COALESCE(owner, ''), COALESCE(summary, '') FROM rooms WHERE 1=1`
	args := []any{}
	idx := 1
	if closedOnly {
		q += ` AND closed_at IS NOT NULL`
	}
	if owner != "" {
		q += fmt.Sprintf(` AND owner = $%d`, idx)
		args = append(args, owner)
		idx++
	}
	q += fmt.Sprintf(` ORDER BY COALESCE(closed_at, created_at) DESC LIMIT $%d`, idx)
	args = append(args, clampLimit(limit))
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Room{}
	for rows.Next() {
		var r Room
		var closed sql.NullInt64
		var summary string
		if err := rows.Scan(&r.Code, &r.CreatedAt, &r.LastDeskAt, &closed, &r.CloseReason, &r.Owner, &summary); err != nil {
			return nil, err
		}
		if closed.Valid {
			v := closed.Int64
			r.ClosedAt = &v
		}
		if summary != "" {
			r.Summary, err = s.openJSON(summary, AADRoomsSummary)
			if err != nil {
				return nil, err
			}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *postgresStore) UpsertRoom(r Room) error {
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
	_, err := s.db.Exec(`INSERT INTO rooms (code, created_at, last_desk_at, closed_at, close_reason, owner, summary) VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT(code) DO UPDATE SET created_at = EXCLUDED.created_at, last_desk_at = EXCLUDED.last_desk_at, closed_at = EXCLUDED.closed_at, close_reason = EXCLUDED.close_reason, owner = EXCLUDED.owner, summary = EXCLUDED.summary`,
		r.Code, r.CreatedAt, r.LastDeskAt, closed, nullable(r.CloseReason), nullable(r.Owner), summary)
	return err
}

func (s *postgresStore) GetMeta(key string) (string, error) {
	var raw string
	err := s.db.QueryRow(`SELECT value FROM meta WHERE key = $1`, key).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	plain, err := auth.Open(raw, AADMetaValue, s.key)
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

func (s *postgresStore) SetMeta(key, value string) error {
	sealed, err := auth.Seal([]byte(value), AADMetaValue, s.key)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value`, key, sealed)
	return err
}

func (s *postgresStore) SaveChatMessage(m ChatMessage) error {
	reactions, err := normalizeReactions(m.Reactions)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO chat_messages (id, room, sender_id, sender_name, sender_role, stand, tail, recipient_id, text, photo_url, video_url, file_url, file_name, file_size, audio_url, audio_duration, transcription, edited, edited_at, deleted_for_everyone, reactions, created_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
		ON CONFLICT(id) DO UPDATE SET text=EXCLUDED.text, edited=EXCLUDED.edited, edited_at=EXCLUDED.edited_at, deleted_for_everyone=EXCLUDED.deleted_for_everyone, reactions=EXCLUDED.reactions`,
		m.ID, m.Room, m.SenderID, m.SenderName, m.SenderRole, nullable(m.Stand), nullable(m.Tail), m.RecipientID, m.Text,
		nullable(m.PhotoURL), nullable(m.VideoURL), nullable(m.FileURL), nullable(m.FileName), m.FileSize, nullable(m.AudioURL), m.AudioDuration,
		nullable(m.Transcription), m.Edited, m.EditedAt, m.DeletedForEveryone, reactions, m.CreatedAt)
	return err
}

func (s *postgresStore) UpdateChatMessage(m ChatMessage) error {
	reactions, err := normalizeReactions(m.Reactions)
	if err != nil {
		return err
	}
	res, err := s.db.Exec(`UPDATE chat_messages SET text=$1, photo_url=$2, video_url=$3, file_url=$4, file_name=$5, file_size=$6, audio_url=$7, audio_duration=$8, transcription=$9, edited=$10, edited_at=$11, deleted_for_everyone=$12, reactions=$13 WHERE id=$14`,
		m.Text, nullable(m.PhotoURL), nullable(m.VideoURL), nullable(m.FileURL), nullable(m.FileName), m.FileSize, nullable(m.AudioURL), m.AudioDuration, nullable(m.Transcription), m.Edited, m.EditedAt, m.DeletedForEveryone, reactions, m.ID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return fmt.Errorf("store: UpdateChatMessage(%q): not found", m.ID)
	}
	return nil
}

func (s *postgresStore) ListChatMessages(room string, limit int) ([]ChatMessage, error) {
	rows, err := s.db.Query(`SELECT id, room, sender_id, sender_name, sender_role, COALESCE(stand,''), COALESCE(tail,''), recipient_id, text, COALESCE(photo_url,''), COALESCE(video_url,''), COALESCE(file_url,''), COALESCE(file_name,''), file_size, COALESCE(audio_url,''), audio_duration, COALESCE(transcription,''), COALESCE(edited,false), edited_at, COALESCE(deleted_for_everyone,false), COALESCE(reactions,'{}'), created_at FROM chat_messages WHERE ($1 = '' OR room = $1) ORDER BY created_at DESC, id DESC LIMIT $2`,
		room, clampLimit(limit))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ChatMessage{}
	for rows.Next() {
		var m ChatMessage
		var reactions string
		if err := rows.Scan(&m.ID, &m.Room, &m.SenderID, &m.SenderName, &m.SenderRole, &m.Stand, &m.Tail, &m.RecipientID, &m.Text, &m.PhotoURL, &m.VideoURL, &m.FileURL, &m.FileName, &m.FileSize, &m.AudioURL, &m.AudioDuration, &m.Transcription, &m.Edited, &m.EditedAt, &m.DeletedForEveryone, &reactions, &m.CreatedAt); err != nil {
			return nil, err
		}
		if reactions == "" {
			reactions = "{}"
		}
		m.Reactions = json.RawMessage(reactions)
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *postgresStore) SaveHandledCID(cid string, ts int64, result json.RawMessage, room string) error {
	sealed, err := s.sealJSON(result, AADHandledCIDResult)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO handled_cids (cid, ts, result, room) VALUES ($1, $2, $3, $4) ON CONFLICT(cid) DO UPDATE SET ts = EXCLUDED.ts, result = EXCLUDED.result, room = EXCLUDED.room`,
		cid, ts, sealed, nullable(room))
	return err
}

func (s *postgresStore) HandledCID(cid, room string) (json.RawMessage, error) {
	var raw string
	err := s.db.QueryRow(`SELECT result FROM handled_cids WHERE cid = $1 AND (room = $2 OR room IS NULL)`, cid, nullable(room)).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return s.openJSON(raw, AADHandledCIDResult)
}
