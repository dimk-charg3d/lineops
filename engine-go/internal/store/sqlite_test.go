package store

import (
	"bytes"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
)

// knownKeyHex matches the fixed 32-byte key used by the auth vectors; it keeps
// the encryption tests independent of the machine's LINEOPS_DATA_KEY.
const knownKeyHex = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

func mustJSON(t *testing.T, v any) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func mustStore(t *testing.T) *sqliteStore {
	t.Helper()
	st, err := OpenSQLite(filepath.Join(t.TempDir(), "store.db"))
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	s, ok := st.(*sqliteStore)
	if !ok {
		t.Fatalf("OpenSQLite returned %T, want *sqliteStore", st)
	}
	return s
}

// tableNames reads the live schema, so the test proves the tables are really
// present in the opened database rather than trusting a hard-coded list.
func tableNames(t *testing.T, s *sqliteStore) map[string]bool {
	t.Helper()
	rows, err := s.db.Query(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	names := map[string]bool{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		names[name] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return names
}

func columnNames(t *testing.T, s *sqliteStore, table string) map[string]bool {
	t.Helper()
	rows, err := s.db.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	cols := map[string]bool{}
	for rows.Next() {
		var cid, notnull, pk int
		var name, typ string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notnull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		cols[name] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return cols
}

// Tables introduced by migrations 001..006 (plus the migration ledger).
var schemaTables = []string{
	"users", "rooms", "events", "commands", "decisions", "snapshots", "meta",
	"tg_links", "tg_msgs", "chat_messages", "handled_cids", "schema_migrations",
}

func assertSchema(t *testing.T, s *sqliteStore) {
	t.Helper()
	names := tableNames(t, s)
	for _, table := range schemaTables {
		if !names[table] {
			t.Errorf("table %q missing (have %v)", table, names)
		}
	}
	cols := columnNames(t, s, "chat_messages")
	for _, col := range []string{"id", "room", "text", "video_url", "file_url", "audio_url", "transcription", "created_at"} {
		if !cols[col] {
			t.Errorf("chat_messages.%s missing", col)
		}
	}
	cols = columnNames(t, s, "handled_cids")
	for _, col := range []string{"cid", "ts", "result", "room"} {
		if !cols[col] {
			t.Errorf("handled_cids.%s missing", col)
		}
	}
	cols = columnNames(t, s, "rooms")
	for _, col := range []string{"summary", "owner"} {
		if !cols[col] {
			t.Errorf("rooms.%s missing", col)
		}
	}
}

func TestOpenSQLite_CreatesSchemaOnEmptyDB(t *testing.T) {
	s := mustStore(t)
	defer s.Close()
	assertSchema(t, s)

	// Re-opening the same file must be idempotent: migrations are recorded and
	// applied once, not repeated on every process start.
	path := filepath.Join(t.TempDir(), "again.db")
	for i := 0; i < 2; i++ {
		st, err := OpenSQLite(path)
		if err != nil {
			t.Fatalf("open #%d: %v", i+1, err)
		}
		st.Close()
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err := db.QueryRow(`SELECT count(*) FROM schema_migrations`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != len(migrationOrder) {
		t.Fatalf("schema_migrations: got %d applied, want %d", n, len(migrationOrder))
	}
}

func TestSQLiteStore_WriteRoundTrip(t *testing.T) {
	s := mustStore(t)
	defer s.Close()

	data := mustJSON(t, map[string]any{"fio": "Иванов И. И.", "b": 1})
	if err := s.AddEvent(Event{TS: 1000, Actor: "a1", Type: "join", Data: data, Room: "R1"}); err != nil {
		t.Fatal(err)
	}
	events, err := s.ListEvents("R1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 {
		t.Fatalf("events: got %d, want 1", len(events))
	}
	got := events[0]
	if got.TS != 1000 || got.Actor != "a1" || got.Type != "join" || got.Room != "R1" || got.ID == 0 {
		t.Fatalf("event fields: %+v", got)
	}
	if !bytes.Equal(got.Data, data) {
		t.Fatalf("event data: got %s want %s", got.Data, data)
	}
	// Room filter must not leak events from another room.
	if err := s.AddEvent(Event{TS: 1001, Actor: "a2", Type: "leave", Data: mustJSON(t, map[string]any{}), Room: "R2"}); err != nil {
		t.Fatal(err)
	}
	if all, err := s.ListEvents("", 10); err != nil || len(all) != 2 {
		t.Fatalf("all events: %d, %v", len(all), err)
	}
	if r2, err := s.ListEvents("R2", 10); err != nil || len(r2) != 1 || r2[0].Actor != "a2" {
		t.Fatalf("room R2 events: %+v, %v", r2, err)
	}

	payload := mustJSON(t, map[string]any{"cmd": "START"})
	if err := s.AddCommand(Command{TS: 1002, SimSec: 12.5, Actor: "a1", Role: "DISPATCHER", Type: "RUN", Payload: payload, Room: "R1"}); err != nil {
		t.Fatal(err)
	}
	var cmdTS, simSec float64
	var cmdPayload string
	if err := s.db.QueryRow(`SELECT ts, sim_sec, payload FROM commands`).Scan(&cmdTS, &simSec, &cmdPayload); err != nil {
		t.Fatal(err)
	}
	if cmdTS != 1002 || simSec != 12.5 || cmdPayload != string(payload) {
		t.Fatalf("command row: ts=%v sim=%v payload=%s", cmdTS, simSec, cmdPayload)
	}

	summary := mustJSON(t, map[string]any{"closed": true})
	closed := int64(5000)
	in := Room{Code: "R1", CreatedAt: 100, LastDeskAt: 200, ClosedAt: &closed, CloseReason: "shift end", Owner: "chief", Summary: summary}
	if err := s.UpsertRoom(in); err != nil {
		t.Fatal(err)
	}
	room, err := s.GetRoom("R1")
	if err != nil {
		t.Fatal(err)
	}
	if room == nil || room.Code != "R1" || room.CreatedAt != 100 || room.LastDeskAt != 200 ||
		room.ClosedAt == nil || *room.ClosedAt != 5000 || room.CloseReason != "shift end" ||
		room.Owner != "chief" || !bytes.Equal(room.Summary, summary) {
		t.Fatalf("room: %+v", room)
	}
	if missing, err := s.GetRoom("NOPE"); err != nil || missing != nil {
		t.Fatalf("missing room: %+v, %v", missing, err)
	}
	// Upsert must update the existing row, not insert a duplicate.
	in.LastDeskAt = 999
	if err := s.UpsertRoom(in); err != nil {
		t.Fatal(err)
	}
	room, err = s.GetRoom("R1")
	if err != nil || room.LastDeskAt != 999 {
		t.Fatalf("upsert did not update: %+v, %v", room, err)
	}
	var rooms int
	if err := s.db.QueryRow(`SELECT count(*) FROM rooms`).Scan(&rooms); err != nil || rooms != 1 {
		t.Fatalf("rooms: %d, %v", rooms, err)
	}

	size := int64(2048)
	dur := 3.5
	msg := ChatMessage{
		ID: "m1", Room: "R1", SenderID: "u1", SenderName: "Иванов", SenderRole: "SHIFT_LEAD",
		Stand: "B1", Tail: "T2", RecipientID: "u2", Text: "привет",
		PhotoURL: "p", VideoURL: "v", FileURL: "f", FileName: "a.pdf", FileSize: &size,
		AudioURL: "au", AudioDuration: &dur, Transcription: "текст", CreatedAt: 7000,
	}
	if err := s.SaveChatMessage(msg); err != nil {
		t.Fatal(err)
	}
	msgs, err := s.ListChatMessages("R1", 10)
	if err != nil || len(msgs) != 1 {
		t.Fatalf("chat messages: %+v, %v", msgs, err)
	}
	if got := msgs[0]; got.ID != "m1" || got.Room != "R1" || got.SenderID != "u1" ||
		got.SenderName != "Иванов" || got.SenderRole != "SHIFT_LEAD" || got.Stand != "B1" ||
		got.Tail != "T2" || got.RecipientID != "u2" || got.Text != "привет" ||
		got.PhotoURL != "p" || got.VideoURL != "v" || got.FileURL != "f" ||
		got.FileName != "a.pdf" || got.FileSize == nil || *got.FileSize != 2048 ||
		got.AudioURL != "au" || got.AudioDuration == nil || *got.AudioDuration != 3.5 ||
		got.Transcription != "текст" || got.CreatedAt != 7000 {
		t.Fatalf("chat message round-trip: %+v", got)
	}
	// SaveChatMessage is an upsert: editing an existing id must not duplicate it.
	msg.Text = "изменено"
	if err := s.SaveChatMessage(msg); err != nil {
		t.Fatal(err)
	}
	msgs, err = s.ListChatMessages("R1", 10)
	if err != nil || len(msgs) != 1 || msgs[0].Text != "изменено" {
		t.Fatalf("chat upsert: %+v, %v", msgs, err)
	}

	// handled_cids is keyed by cid and normalized by room; a global record
	// (empty room) is visible to every room, a room record only to its room.
	result := mustJSON(t, map[string]any{"ok": true})
	if err := s.SaveHandledCID("global", 10, result, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveHandledCID("scoped", 11, result, "R1"); err != nil {
		t.Fatal(err)
	}
	if got, err := s.HandledCID("global", "R2"); err != nil || !bytes.Equal(got, result) {
		t.Fatalf("global cid from R2: %s, %v", got, err)
	}
	if got, err := s.HandledCID("scoped", "R1"); err != nil || !bytes.Equal(got, result) {
		t.Fatalf("scoped cid from R1: %s, %v", got, err)
	}
	if got, err := s.HandledCID("scoped", "R2"); err != nil || got != nil {
		t.Fatalf("scoped cid leaked into R2: %s, %v", got, err)
	}
	if got, err := s.HandledCID("missing", "R1"); err != nil || got != nil {
		t.Fatalf("missing cid: %s, %v", got, err)
	}
	var nullRoom int
	if err := s.db.QueryRow(`SELECT count(*) FROM handled_cids WHERE room IS NULL`).Scan(&nullRoom); err != nil || nullRoom != 1 {
		t.Fatalf("global room not normalized to NULL: %d, %v", nullRoom, err)
	}
}

// The Store contract says "empty room = all rooms" and "newest first" for
// every List* method. Pin both behaviors for chat messages, which used to
// filter room = ” (zero rows) and sort by created_at ASC.
func TestSQLiteStore_ListChatMessagesContract(t *testing.T) {
	s := mustStore(t)
	defer s.Close()

	msg := func(id, room string, createdAt int64) ChatMessage {
		return ChatMessage{
			ID: id, Room: room, SenderID: "u", SenderName: "n", SenderRole: "SHIFT_LEAD",
			RecipientID: "r", Text: id, CreatedAt: createdAt,
		}
	}
	for _, m := range []ChatMessage{
		msg("r1-old", "R1", 100),
		msg("r2", "R2", 200),
		msg("r1-new", "R1", 300),
	} {
		if err := s.SaveChatMessage(m); err != nil {
			t.Fatal(err)
		}
	}

	all, err := s.ListChatMessages("", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 3 {
		t.Fatalf("empty room: got %d messages, want all 3: %+v", len(all), all)
	}
	want := []string{"r1-new", "r2", "r1-old"}
	for i, id := range want {
		if all[i].ID != id {
			t.Fatalf("empty room order: got %q at %d, want %q (all: %+v)", all[i].ID, i, id, all)
		}
	}

	scoped, err := s.ListChatMessages("R1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(scoped) != 2 || scoped[0].ID != "r1-new" || scoped[1].ID != "r1-old" {
		t.Fatalf("R1 room/order: %+v", scoped)
	}
}

func TestSQLiteStore_SealsFieldsWithDerivedKey(t *testing.T) {
	t.Setenv("LINEOPS_DATA_KEY", knownKeyHex)
	s := mustStore(t)
	defer s.Close()

	data := mustJSON(t, map[string]any{"secret": "секрет"})
	if err := s.AddEvent(Event{TS: 1, Actor: "a", Type: "t", Data: data}); err != nil {
		t.Fatal(err)
	}
	var sealed string
	if err := s.db.QueryRow(`SELECT data FROM events`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sealed, "enc1:") {
		t.Fatalf("events.data not sealed: %q", sealed)
	}
	plain, err := auth.Open(sealed, "events.data", mustKeyFromHex(t, knownKeyHex))
	if err != nil || !bytes.Equal(plain, data) {
		t.Fatalf("open events.data: %s, %v", plain, err)
	}
	events, err := s.ListEvents("", 10)
	if err != nil || len(events) != 1 || !bytes.Equal(events[0].Data, data) {
		t.Fatalf("sealed round-trip: %+v, %v", events, err)
	}

	payload := mustJSON(t, map[string]any{"secret": 1})
	if err := s.AddCommand(Command{TS: 2, SimSec: 1, Actor: "a", Role: "R", Type: "t", Payload: payload}); err != nil {
		t.Fatal(err)
	}
	if err := s.db.QueryRow(`SELECT payload FROM commands`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sealed, "enc1:") {
		t.Fatalf("commands.payload not sealed: %q", sealed)
	}

	summary := mustJSON(t, map[string]any{"secret": 2})
	if err := s.UpsertRoom(Room{Code: "R1", CreatedAt: 1, LastDeskAt: 1, Summary: summary}); err != nil {
		t.Fatal(err)
	}
	if err := s.db.QueryRow(`SELECT summary FROM rooms`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sealed, "enc1:") {
		t.Fatalf("rooms.summary not sealed: %q", sealed)
	}

	result := mustJSON(t, map[string]any{"secret": 3})
	if err := s.SaveHandledCID("c1", 3, result, "R1"); err != nil {
		t.Fatal(err)
	}
	if err := s.db.QueryRow(`SELECT result FROM handled_cids`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sealed, "enc1:") {
		t.Fatalf("handled_cids.result not sealed: %q", sealed)
	}
	if _, err := s.HandledCID("c1", "R1"); err != nil {
		t.Fatalf("HandledCID: %v", err)
	}
}

func mustKeyFromHex(t *testing.T, h string) []byte {
	t.Helper()
	key, err := hex.DecodeString(h)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func TestSQLiteStore_ErrorsAreReturned(t *testing.T) {
	// The key must be derived at open time, before the wrong-AAD value is
	// inserted, so the read failure is an AAD mismatch and not a missing key.
	t.Setenv("LINEOPS_DATA_KEY", knownKeyHex)
	s := mustStore(t)
	defer s.Close()

	// An aborted INSERT must reach the caller, not be logged and forgotten.
	if _, err := s.db.Exec(`CREATE TRIGGER fail_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'disk full'); END`); err != nil {
		t.Fatal(err)
	}
	err := s.AddEvent(Event{TS: 1, Actor: "a", Type: "t", Data: mustJSON(t, map[string]any{})})
	if err == nil || !strings.Contains(err.Error(), "disk full") {
		t.Fatalf("AddEvent swallowed write error: %v", err)
	}
	if _, err := s.db.Exec(`DROP TRIGGER fail_event`); err != nil {
		t.Fatal(err)
	}

	// A sealed value with the wrong AAD must fail the read instead of being
	// silently skipped or returned as garbage.
	key := mustKeyFromHex(t, knownKeyHex)
	wrong, err := auth.Seal([]byte(`{"x":1}`), "commands.payload", key)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.AddEvent(Event{TS: 2, Actor: "a", Type: "t", Data: mustJSON(t, map[string]any{})}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`UPDATE events SET data = ? WHERE ts = 2`, wrong); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ListEvents("", 10); err == nil {
		t.Fatal("ListEvents accepted a value sealed with the wrong AAD")
	}

	// Writing after Close must fail loudly as well.
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if err := s.AddEvent(Event{TS: 3, Actor: "a", Type: "t", Data: mustJSON(t, map[string]any{})}); err == nil {
		t.Fatal("AddEvent after Close returned nil")
	}
}

// copyRealDB copies the read-only symlink target into t.TempDir(). The original
// is never opened for writing. Any access failure is fatal with the exact error
// rather than being turned into a skip.
func copyRealDB(t *testing.T) string {
	t.Helper()
	src := filepath.Join("..", "..", "..", "data", "lineops.db")
	if _, err := os.Lstat(src); err != nil {
		if os.IsNotExist(err) {
			t.Skipf("real DB unavailable at %s: %v", src, err)
		}
		t.Fatalf("real DB unavailable at %s: %v", src, err)
	}
	before, err := os.Stat(src) // follow the symlink: the target DB must not change
	if err != nil {
		t.Fatalf("stat real DB %s: %v", src, err)
	}
	in, err := os.Open(src)
	if err != nil {
		t.Fatalf("open real DB %s: %v", src, err)
	}
	defer in.Close()
	dst := filepath.Join(t.TempDir(), "lineops.db")
	out, err := os.Create(dst)
	if err != nil {
		t.Fatalf("create DB copy: %v", err)
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		t.Fatalf("copy real DB: %v", err)
	}
	if err := out.Close(); err != nil {
		t.Fatalf("close DB copy: %v", err)
	}
	after, err := os.Stat(src)
	if err != nil {
		t.Fatalf("stat real DB after copy %s: %v", src, err)
	}
	if after.Size() != before.Size() || !after.ModTime().Equal(before.ModTime()) {
		t.Fatalf("real DB changed during copy: before size=%d mtime=%s, after size=%d mtime=%s",
			before.Size(), before.ModTime(), after.Size(), after.ModTime())
	}
	return dst
}

func TestGetUser_ExistingDB(t *testing.T) {
	st, err := OpenSQLite(copyRealDB(t))
	if err != nil {
		t.Fatalf("OpenSQLite on existing DB: %v", err)
	}
	s := st.(*sqliteStore)
	defer s.Close()

	// Pick a real account from the copy so the test proves compatibility with
	// the production table rather than with a fixture we wrote ourselves.
	var login, passHash, role string
	if err := s.db.QueryRow(`SELECT login, pass_hash, role FROM users ORDER BY login LIMIT 1`).Scan(&login, &passHash, &role); err != nil {
		t.Fatalf("read existing user from real DB copy: %v", err)
	}
	u, err := s.GetUser(login)
	if err != nil {
		t.Fatalf("GetUser(%q): %v", login, err)
	}
	if u == nil {
		t.Fatalf("GetUser(%q) = nil, want stored user", login)
	}
	if u.Login != login || u.PassHash != passHash || u.Role != role {
		t.Fatalf("GetUser(%q) = %+v, want passHash=%q role=%q", login, u, passHash, role)
	}
	// Logins are normalized to lower case, as in the old JSON account store.
	upper, err := s.GetUser(strings.ToUpper(login))
	if err != nil || upper == nil || upper.PassHash != passHash {
		t.Fatalf("GetUser(%q) = %+v, err = %v", strings.ToUpper(login), upper, err)
	}
}

func TestPutUserGetUser_EmptyDB(t *testing.T) {
	s := mustStore(t)
	defer s.Close()

	const hash = "scrypt$0123456789abcdef$0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	if err := s.PutUser(User{Login: "Ivanov", PassHash: hash, Role: "DISPATCHER"}); err != nil {
		t.Fatalf("PutUser: %v", err)
	}
	u, err := s.GetUser("ivanov")
	if err != nil {
		t.Fatalf("GetUser: %v", err)
	}
	if u == nil || u.Login != "ivanov" || u.PassHash != hash || u.Role != "DISPATCHER" {
		t.Fatalf("stored user = %+v, err = %v", u, err)
	}
	// A repeated login must update the row, not create a second account.
	if err := s.PutUser(User{Login: "ivanov", PassHash: "other-hash", Role: "SHIFT_LEAD"}); err != nil {
		t.Fatalf("PutUser again: %v", err)
	}
	u, err = s.GetUser("Ivanov")
	if err != nil || u == nil || u.PassHash != "other-hash" || u.Role != "SHIFT_LEAD" {
		t.Fatalf("updated user = %+v, err = %v", u, err)
	}
	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM users WHERE login = 'ivanov'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("users rows for ivanov = %d, want 1", count)
	}
}

func TestGetUser_MixedCaseLegacyLogin(t *testing.T) {
	s := mustStore(t)
	defer s.Close()

	// Legacy rows were written by Node without a case-insensitive collation,
	// so insert the mixed-case login directly and read it back in any case.
	if _, err := s.db.Exec(`INSERT INTO users (login, pass_hash, role) VALUES ('Ivanov', 'upper-hash', 'DISPATCHER')`); err != nil {
		t.Fatal(err)
	}
	for _, lookup := range []string{"Ivanov", "ivanov", "IVANOV"} {
		u, err := s.GetUser(lookup)
		if err != nil || u == nil {
			t.Fatalf("GetUser(%q) = %+v, err = %v", lookup, u, err)
		}
		if u.Login != "Ivanov" || u.PassHash != "upper-hash" || u.Role != "DISPATCHER" {
			t.Fatalf("GetUser(%q) = %+v, want the mixed-case row", lookup, u)
		}
	}

	// If both spellings exist, an exact-case match must win over NOCASE.
	if _, err := s.db.Exec(`INSERT INTO users (login, pass_hash, role) VALUES ('ivanov', 'lower-hash', 'SHIFT_LEAD')`); err != nil {
		t.Fatal(err)
	}
	u, err := s.GetUser("ivanov")
	if err != nil || u == nil || u.PassHash != "lower-hash" || u.Role != "SHIFT_LEAD" {
		t.Fatalf("exact-case match lost: %+v, err = %v", u, err)
	}
}

func TestOpenSQLite_ExistingDBSmoke(t *testing.T) {
	path := copyRealDB(t)
	st, err := OpenSQLite(path)
	if err != nil {
		t.Fatalf("OpenSQLite on existing DB: %v", err)
	}
	s := st.(*sqliteStore)
	defer s.Close()
	assertSchema(t, s)

	// At least one pre-existing row must be readable through the Store API.
	events, err := s.ListEvents("", 5)
	if err != nil {
		t.Fatalf("ListEvents on existing DB: %v", err)
	}
	if len(events) == 0 {
		t.Fatal("no pre-existing events found in the copied DB")
	}
	for _, ev := range events {
		if ev.ID == 0 || ev.Actor == "" || ev.Type == "" || len(ev.Data) == 0 {
			t.Fatalf("suspicious event row: %+v", ev)
		}
		if !json.Valid(ev.Data) {
			t.Fatalf("event data is not valid JSON: %s", ev.Data)
		}
	}

	// Pick an existing room and a room with chat messages from the copy with
	// plain read-only SQL, then read them through Store methods.
	var code string
	if err := s.db.QueryRow(`SELECT code FROM rooms ORDER BY created_at DESC LIMIT 1`).Scan(&code); err != nil {
		t.Fatalf("read room code: %v", err)
	}
	room, err := s.GetRoom(code)
	if err != nil || room == nil || room.Code != code {
		t.Fatalf("GetRoom(%q): %+v, %v", code, room, err)
	}
	var chatRoom string
	if err := s.db.QueryRow(`SELECT room FROM chat_messages LIMIT 1`).Scan(&chatRoom); err != nil {
		t.Fatalf("read chat room: %v", err)
	}
	msgs, err := s.ListChatMessages(chatRoom, 5)
	if err != nil || len(msgs) == 0 {
		t.Fatalf("ListChatMessages(%q): %d, %v", chatRoom, len(msgs), err)
	}
}

func TestSQLiteStore_DecisionsSnapshotsAndChatUpdates(t *testing.T) {
	t.Setenv("LINEOPS_DATA_KEY", knownKeyHex)
	dbPath := filepath.Join(t.TempDir(), "s3.db")
	st, err := OpenSQLite(dbPath)
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	s := st.(*sqliteStore)

	// (a) AddDecision + sealed data under AAD decisions.data.
	if err := s.AddDecision(Decision{
		TS: 100, SimSec: 12.5, TaskID: "T1", Stand: "104", Priority: "AOG",
		EtaMin: 4.5, IntuitiveEtaMin: 7.2, AuditOK: true,
		Data: mustJSON(t, map[string]any{"workerId": "W1"}), Room: "R1",
	}); err != nil {
		t.Fatalf("AddDecision: %v", err)
	}
	var sealed string
	if err := s.db.QueryRow(`SELECT data FROM decisions WHERE task_id = 'T1'`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sealed, "enc1:") {
		t.Fatalf("decisions.data not sealed: %q", sealed)
	}
	plain, err := auth.Open(sealed, AADDecisionsData, s.key)
	if err != nil || !strings.Contains(string(plain), "W1") {
		t.Fatalf("open decisions.data: %v, %s", err, plain)
	}

	// (b) SaveSnapshot twice + LatestSnapshot returns the latest one, sealed under snapshots.data.
	if err := s.SaveSnapshot(Snapshot{TS: 10, SimSec: 1.0, Data: mustJSON(t, map[string]any{"v": 1, "rev": 1}), Room: "R1"}); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveSnapshot(Snapshot{TS: 20, SimSec: 2.0, Data: mustJSON(t, map[string]any{"v": 1, "rev": 2}), Room: "R1"}); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveSnapshot(Snapshot{TS: 30, SimSec: 3.0, Data: mustJSON(t, map[string]any{"v": 1, "rev": 9}), Room: "R2"}); err != nil {
		t.Fatal(err)
	}
	if err := s.db.QueryRow(`SELECT data FROM snapshots WHERE room = 'R1' ORDER BY id DESC LIMIT 1`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sealed, "enc1:") {
		t.Fatalf("snapshots.data not sealed: %q", sealed)
	}
	latest, err := s.LatestSnapshot("R1")
	if err != nil || latest == nil {
		t.Fatalf("LatestSnapshot(R1): %+v, %v", latest, err)
	}
	if latest.SimSec != 2.0 || !strings.Contains(string(latest.Data), `"rev":2`) {
		t.Fatalf("LatestSnapshot(R1) wrong row: %+v (%s)", latest, latest.Data)
	}
	missing, err := s.LatestSnapshot("NOPE")
	if err != nil || missing != nil {
		t.Fatalf("LatestSnapshot(NOPE): %+v, %v", missing, err)
	}

	// (c) SaveChatMessage -> UpdateChatMessage survives reopen without creating a duplicate row.
	if err := s.SaveChatMessage(ChatMessage{
		ID: "m-1", Room: "R1", SenderID: "W1", SenderName: "Иван", SenderRole: "ENGINEER",
		RecipientID: "desk", Text: "initial", CreatedAt: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	editedAt := int64(2000)
	if err := s.UpdateChatMessage(ChatMessage{
		ID: "m-1", Text: "updated", Edited: true, EditedAt: &editedAt,
		Reactions: mustJSON(t, map[string][]string{"👍": {"desk"}}),
	}); err != nil {
		t.Fatalf("UpdateChatMessage: %v", err)
	}
	if err := s.UpdateChatMessage(ChatMessage{ID: "missing", Text: "x"}); err == nil {
		t.Fatal("UpdateChatMessage on missing id succeeded")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	st2, err := OpenSQLite(dbPath)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	msgs, err := st2.ListChatMessages("R1", 10)
	if err != nil || len(msgs) != 1 {
		t.Fatalf("reopen ListChatMessages: %d, %v", len(msgs), err)
	}
	if msgs[0].Text != "updated" || !msgs[0].Edited || msgs[0].EditedAt == nil || *msgs[0].EditedAt != 2000 {
		t.Fatalf("updated message not persisted: %+v", msgs[0])
	}
	if !strings.Contains(string(msgs[0].Reactions), "desk") {
		t.Fatalf("reactions not persisted: %s", msgs[0].Reactions)
	}
}
