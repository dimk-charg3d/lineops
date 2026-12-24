// Package store is the persistence boundary of the Go backend. Store is the
// dialect-independent contract: SQLite is the first implementation, the
// Postgres implementation will satisfy the same interface. There are no
// in-memory caches and no write queues with silent drops — every failed write
// is returned to the caller.
package store

import (
	"encoding/json"
	"os"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
)

// AAD labels used by server/seal.mjs for the encrypted columns. A value sealed
// under one label cannot be read from a column with another label.
const (
	AADEventsData       = "events.data"
	AADCommandsPayload  = "commands.payload"
	AADDecisionsData    = "decisions.data"
	AADSnapshotsData    = "snapshots.data"
	AADRoomsSummary     = "rooms.summary"
	AADTgLinksTitle     = "tg_links.title"
	AADMetaValue        = "meta.value"
	AADHandledCIDResult = "handled_cids.result"
)

// Event is one row of the events journal. Data is a JSON object.
type Event struct {
	ID    int64
	TS    int64
	Actor string
	Type  string
	Data  json.RawMessage
	Room  string // empty means the global (unscoped) record, stored as NULL
}

// Command is one row of the command audit log. Payload is a JSON object.
type Command struct {
	ID      int64
	TS      int64
	SimSec  float64
	Actor   string
	Role    string
	Type    string
	Payload json.RawMessage
	Room    string
}

// Room is a shift (симуляция). ClosedAt nil means the room is still open.
// Summary is an archived JSON object; nil means no summary yet.
type Room struct {
	Code        string
	CreatedAt   int64
	LastDeskAt  int64
	ClosedAt    *int64
	CloseReason string
	Owner       string
	Summary     json.RawMessage
}

// ChatMessage is one LineTime chat message. Optional media fields use pointers
// where NULL and zero are meaningfully different (file size, audio duration).
type ChatMessage struct {
	ID                 string
	Room               string
	SenderID           string
	SenderName         string
	SenderRole         string
	Stand              string
	Tail               string
	RecipientID        string
	Text               string
	PhotoURL           string
	VideoURL           string
	FileURL            string
	FileName           string
	FileSize           *int64
	AudioURL           string
	AudioDuration      *float64
	Transcription      string
	Edited             bool
	EditedAt           *int64
	DeletedForEveryone bool
	Reactions          json.RawMessage
	CreatedAt          int64
	// Live chat fields (Node chatMessages memory): not persisted in SQL.
	Timestamp int64   `json:"timestamp,omitempty"`
	SimTime   float64 `json:"simTime,omitempty"`
	Read      bool    `json:"read"`
}

// Decision is one dispatch decision row from the decisions table. Data is a JSON object.
type Decision struct {
	ID              int64
	TS              int64
	SimSec          float64
	TaskID          string
	Stand           string
	Priority        string
	EtaMin          float64
	IntuitiveEtaMin float64
	AuditOK         bool
	Data            json.RawMessage
	Room            string
}

// Snapshot is one persisted ShiftEngine snapshot row. Data is a JSON object.
type Snapshot struct {
	ID     int64
	TS     int64
	SimSec float64
	Data   json.RawMessage
	Room   string
}

// User is one account row. PassHash is the Node-compatible scrypt string;
// plaintext passwords are never stored. Values are stored verbatim — account
// hashes are not sealed, so no AAD label applies to them.
type User struct {
	Login    string `json:"login"`
	PassHash string `json:"passHash"`
	Role     string `json:"role"`
}

// UserStore is the account boundary shared with httpapi. The same Store value
// is passed as both the persistence layer and the account store: there is no
// second (JSON-file) account storage.
type UserStore interface {
	GetUser(login string) (*User, error)
	PutUser(User) error
}

// Store is the dialect-independent persistence contract. List* methods return
// the newest rows first and clamp limit to [1, 1000]. An empty room argument
// means "all rooms" for listings and "global record" for HandledCID.
type Store interface {
	// Accounts live in the same users table as the rest of the data.
	GetUser(login string) (*User, error)
	PutUser(User) error

	AddEvent(Event) error
	ListEvents(room string, limit int) ([]Event, error)
	AddCommand(Command) error
	ListCommands(room string, limit int) ([]Command, error)
	AddDecision(Decision) error
	ListDecisions(room string, limit int) ([]Decision, error)
	SaveSnapshot(Snapshot) error
	LatestSnapshot(room string) (*Snapshot, error)
	GetRoom(code string) (*Room, error)
	ListRooms(closedOnly bool, owner string, limit int) ([]Room, error)
	// ListOpenRooms returns every room with closed_at IS NULL, newest first.
	// RestoreAll uses it to bring live shifts back after a restart; unlike
	// ListRooms it is never limited, because every open room must return.
	ListOpenRooms() ([]Room, error)
	UpsertRoom(Room) error
	GetMeta(key string) (string, error)
	SetMeta(key, value string) error
	SaveChatMessage(ChatMessage) error
	UpdateChatMessage(ChatMessage) error
	ListChatMessages(room string, limit int) ([]ChatMessage, error)

	// Handled CID deduplication, normalized by room: a record with an empty
	// room is global and visible from every room; a scoped record is visible
	// only from its own room.
	SaveHandledCID(cid string, ts int64, result json.RawMessage, room string) error
	HandledCID(cid string, room string) (json.RawMessage, error)

	Close() error
}

// OpenSQLite opens path (":memory:" is allowed), applies the SQLite migrations
// and returns a Store. LINEOPS_DATA_KEY is read here via auth.DeriveKey so the
// encryption setting is resolved once, at open time. An unset key means values
// are stored verbatim, matching createSealer(null) in server/seal.mjs.
func OpenSQLite(path string) (Store, error) {
	key, err := auth.DeriveKey(os.Getenv("LINEOPS_DATA_KEY"))
	if err != nil {
		return nil, err
	}
	return openSQLite(path, key)
}
