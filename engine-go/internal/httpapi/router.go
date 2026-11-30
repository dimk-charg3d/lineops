// Package httpapi is the live HTTP surface of the Go backend. It mirrors the
// routes used by the front end in server/app.mjs: every response carries
// X-Request-Id, every error is {error, message, requestId}, and authorization
// always goes through auth.ParseAccessToken (refresh tokens are never accepted
// as bearer credentials).
package httpapi

import (
	"encoding/json"
	"log"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

// User and UserStore alias the store package: accounts live in the users table
// of the same SQLite database, and there is no separate JSON account file.
type User = store.User
type UserStore = store.UserStore

// Deps are the runtime dependencies of NewRouter. Users, Store, Rooms and
// Secret are required for a production server; NewRouter still supplies Rooms
// and other optional fields when they are zero, but panics on a nil Users —
// there is no in-process account store to fall back to.
type Deps struct {
	Users     store.UserStore
	Store     store.Store
	Rooms     *hub.RoomManager
	Secret    []byte
	Snapshot  []byte
	StaticDir string
	Now       func() time.Time

	// LoginLimit is the number of login/register attempts per IP per
	// LoginWindow. Zero selects 5 attempts per minute.
	LoginLimit  int
	LoginWindow time.Duration

	// TrustedProxies is a list of CIDRs allowed to set X-Forwarded-For.
	// Default: none — a direct client cannot spoof its rate-limit bucket.
	TrustedProxies []string

	// Logger is optional; it receives startup and panic diagnostics.
	Logger *log.Logger
}

type deps struct {
	Deps
	limiter   *loginLimiter
	metrics   *metrics
	trusted   []*net.IPNet
	owned     *ownerRooms
	dummyHash string
	log       *log.Logger
}

// ownerRooms maps a login to its open room. hub.RoomManager has no listing
// API, so this process-local index is how a returning login reuses its shift.
type ownerRooms struct {
	mu      sync.Mutex
	byOwner map[string]string
}

func (o *ownerRooms) forget(login, code string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.byOwner[login] == code {
		delete(o.byOwner, login)
	}
}

// NewRouter builds the full HTTP handler: API routes, /ws and the SPA
// fallback. All cross-cutting concerns (request id, CORS, metrics, panic
// recovery) are applied as middleware so they also cover errors and static
// responses.
func NewRouter(d Deps) http.Handler {
	r := deps{Deps: d}
	if r.Users == nil {
		// No in-process account fallback: an unauthenticated stand would be
		// indistinguishable from a real deployment. Fail loudly at wiring time.
		panic("httpapi: Deps.Users is required (use store.OpenSQLite)")
	}
	if r.Rooms == nil {
		r.Rooms = hub.NewRoomManager()
	}
	if len(r.Secret) == 0 {
		// Tokens signed with a per-process key cannot survive a restart; log it
		// rather than silently using a public constant in production.
		r.Secret = randomBytes(32)
		if r.Logger != nil {
			r.Logger.Println("LINEOPS_JWT_SECRET не задан: ключ сгенерирован заново, токены не переживут перезапуск")
		}
	}
	if len(r.Snapshot) == 0 {
		r.Snapshot = []byte(DefaultSnapshot)
	}
	if r.Now == nil {
		r.Now = time.Now
	}
	if r.LoginLimit <= 0 {
		r.LoginLimit = 5
	}
	if r.LoginWindow <= 0 {
		r.LoginWindow = time.Minute
	}
	if r.StaticDir == "" {
		r.StaticDir = "dist"
	}
	if r.Logger == nil {
		r.Logger = log.Default()
	}
	r.limiter = &loginLimiter{limit: r.LoginLimit, window: r.LoginWindow, now: r.Now}
	r.metrics = newMetrics(r.Now)
	r.trusted = parseTrustedProxies(r.TrustedProxies, r.Logger)
	r.owned = &ownerRooms{byOwner: map[string]string{}}
	if hash, err := auth.HashPassword("x"); err == nil {
		r.dummyHash = hash // constant work for unknown logins
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", r.health)
	mux.HandleFunc("POST /api/login", r.login)
	mux.HandleFunc("POST /api/register", r.register)
	mux.HandleFunc("POST /api/rooms", r.createRoom)
	mux.HandleFunc("POST /api/rooms/close", r.closeRoom)
	mux.HandleFunc("GET /api/metrics", r.metricsHandler)
	for _, path := range []string{"/api/health", "/api/login", "/api/register", "/api/rooms", "/api/rooms/close", "/api/metrics"} {
		mux.HandleFunc(path, r.methodNotAllowed)
	}
	mux.HandleFunc("/api/", func(w http.ResponseWriter, req *http.Request) {
		writeError(w, req, http.StatusNotFound, "not_found")
	})
	hub.RegisterWS(mux, r.Rooms, r.Secret)
	mux.HandleFunc("/", r.static)

	var h http.Handler = mux
	h = withCORS(h)
	h = withMetrics(r.metrics, mux, h)
	h = withRecovery(r.Logger, h)
	h = withRequestID(h)
	return h
}

func writeJSON(w http.ResponseWriter, r *http.Request, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, r *http.Request, status int, code string) {
	message := errorText[code]
	if message == "" {
		message = code
	}
	writeJSON(w, r, status, map[string]any{
		"error":     code,
		"message":   message,
		"requestId": requestID(r),
	})
}

func (d *deps) methodNotAllowed(w http.ResponseWriter, r *http.Request) {
	writeError(w, r, http.StatusMethodNotAllowed, "method_not_allowed")
}
