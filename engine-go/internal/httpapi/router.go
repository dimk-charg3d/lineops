// Package httpapi is the live HTTP surface of the Go backend. It mirrors the
// routes used by the front end in server/app.mjs: every response carries
// X-Request-Id, every error is {error, message, requestId}, and authorization
// always goes through auth.ParseAccessToken (refresh tokens are never accepted
// as bearer credentials).
package httpapi

import (
	"context"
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

	// TestTick registers POST /api/test/tick for differential tests only.
	// The room clock is stopped by the caller in this mode.
	TestTick bool

	// LoginLimit is the number of login/register attempts per IP per
	// LoginWindow. Zero selects 5 attempts per minute.
	LoginLimit  int
	LoginWindow time.Duration

	// TrustedProxies is a list of CIDRs allowed to set X-Forwarded-For.
	// Default: none — a direct client cannot spoof its rate-limit bucket.
	TrustedProxies []string

	// Logger is optional; it receives startup and panic diagnostics.
	Logger *log.Logger

	// Runtime is the deployment configuration (env flags, version, room cap).
	// Callers that need registration/docs enabled must set it explicitly;
	// cmd/lineops-server passes RuntimeFromEnv().
	Runtime RuntimeConfig

	// MetarFetch overrides the aviationweather.gov request in tests.
	MetarFetch func(context.Context) (string, error)
}

type deps struct {
	Deps
	limiter    *loginLimiter
	metrics    *metrics
	trusted    []*net.IPNet
	owned      *ownerRooms
	dummyHash  string
	log        *log.Logger
	revokedMu  sync.RWMutex
	revoked    map[string]int64
	accessMu   sync.Mutex
	anomalyMu  sync.Mutex
	anomaly    map[string]map[string]v1RouteWatch
	feedMu     sync.Mutex
	eventFeeds map[string]*v1EventFeed
	idemMu     sync.Mutex
	idem       map[string]v1IdemEntry
	// Integration admin state: key/webhook rate limits and the session registry
	// behind GET /api/v1/sessions (server/app.mjs:419-454).
	keyUseLimiter *loginLimiter
	badKeyLimiter *loginLimiter
	sessions      *v1SessionRegistry
	// Node's per-IP and per-room sliding limits (server/app.mjs:558-579).
	workersLimit  *slidingLimiter
	workersMisses *slidingLimiter
	pinMisses     *slidingLimiter
	registerLimit *slidingLimiter
	metarMu       sync.Mutex
	metarCache    *metarCacheEntry
	metarInflight *metarFlight
	// keyMu serialises integration key read-modify-write cycles (lastUsedAt,
	// rotate, create, delete, room migration) so a concurrent lastUsedAt write
	// cannot resurrect a rotated hash.
	keyMu sync.Mutex

	lastFixMu sync.Mutex
	lastFixes map[string]v1LastFixRecord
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
	if r.Runtime.MaxRooms <= 0 {
		r.Runtime.MaxRooms = DefaultMaxRooms
	}
	if r.Rooms == nil {
		// A manager supplied by a caller (tests, cmd/lineops-server) keeps its
		// own options; only the router-built default inherits Runtime.MaxRooms.
		r.Rooms = hub.NewRoomManagerWith(hub.Options{MaxRooms: r.Runtime.MaxRooms})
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
	if r.Runtime.Version == "" {
		r.Runtime.Version = "dev"
	}
	if r.Logger == nil {
		r.Logger = log.Default()
	}
	r.limiter = &loginLimiter{limit: r.LoginLimit, window: r.LoginWindow, now: r.Now}
	r.keyUseLimiter = &loginLimiter{limit: 600, window: time.Minute, now: r.Now}
	r.badKeyLimiter = &loginLimiter{limit: 30, window: time.Minute, now: r.Now}
	r.workersLimit = newSlidingLimiter(time.Minute, 120, r.Now)
	r.workersMisses = newSlidingLimiter(10*time.Minute, 30, r.Now)
	r.pinMisses = newSlidingLimiter(10*time.Minute, 30, r.Now)
	r.registerLimit = newSlidingLimiter(time.Hour, 10, r.Now)
	r.sessions = newV1SessionRegistry(r.Now)
	r.metrics = newMetrics(r.Now)
	r.log = r.Logger
	r.trusted = parseTrustedProxies(r.TrustedProxies, r.Logger)
	r.owned = &ownerRooms{byOwner: map[string]string{}}
	r.revoked = map[string]int64{}
	r.anomaly = map[string]map[string]v1RouteWatch{}
	r.eventFeeds = map[string]*v1EventFeed{}
	r.loadRevoked()
	r.Rooms.SetOnClose(func(room *hub.Room, reason string) {
		r.persistRoomClose(room, reason)
		r.dropEventFeed(room.Code)
	})
	r.Rooms.SetTickObserver(r.observeV1RoomTick)
	if hash, err := auth.HashPassword("x"); err == nil {
		r.dummyHash = hash // constant work for unknown logins
	}

	mux := http.NewServeMux()
	if r.TestTick {
		mux.HandleFunc("POST /api/test/tick", func(w http.ResponseWriter, req *http.Request) {
			codes := r.Rooms.ListOpenCodes()
			for _, code := range codes {
				if room, ok := r.Rooms.Get(code); ok {
					room.Host.Tick()
				}
			}
			writeJSON(w, req, http.StatusOK, map[string]any{"ok": true, "ticks": len(codes)})
		})
	}
	mux.HandleFunc("GET /healthz", r.healthz)
	mux.HandleFunc("GET /api/health", r.health)
	mux.HandleFunc("POST /api/login", r.login)
	mux.HandleFunc("POST /api/register", r.register)
	mux.HandleFunc("POST /api/account/check", r.accountCheck)
	mux.HandleFunc("POST /api/refresh", r.refresh)
	mux.HandleFunc("POST /api/logout", r.logout)
	mux.HandleFunc("POST /api/role", r.switchRole)
	mux.HandleFunc("GET /api/shift/access", r.shiftAccess)
	mux.HandleFunc("POST /api/rooms", r.createRoom)
	mux.HandleFunc("POST /api/rooms/airport", r.roomsAirport)
	mux.HandleFunc("POST /api/rooms/close", r.closeRoom)
	mux.HandleFunc("GET /api/workers", r.workersList)
	mux.HandleFunc("GET /api/scene", r.scene)
	mux.HandleFunc("GET /api/journal", r.journal)
	mux.HandleFunc("GET /api/commands", r.commandsList)
	mux.HandleFunc("GET /api/decisions", r.decisionsList)
	mux.HandleFunc("GET /api/timeline", r.timeline)
	mux.HandleFunc("GET /api/shifts", r.shiftsList)
	mux.HandleFunc("GET /api/shifts/timeline", r.shiftsTimeline)
	mux.HandleFunc("GET /api/shifts/export", r.shiftsExport)
	mux.HandleFunc("GET /api/shifts/export.csv", r.shiftsCSV)
	mux.HandleFunc("GET /api/shift/export.csv", r.shiftsCSV)
	mux.HandleFunc("GET /api/shift/events.csv", r.eventsCSV)
	mux.HandleFunc("GET /api/v1/events/export.csv", r.eventsCSV)
	mux.HandleFunc("POST /api/shifts/resume", r.shiftsResume)
	mux.HandleFunc("POST /api/weather/metar", r.weatherMetar)
	mux.HandleFunc("GET /api/requests/form", r.requestsForm)
	mux.HandleFunc("POST /api/requests", r.requestsSubmit)
	mux.HandleFunc("GET /api/requests/status", r.requestsStatus)
	mux.HandleFunc("GET /api/sessions", r.sessionsList)
	mux.HandleFunc("POST /api/sessions/revoke", r.sessionsRevoke)
	mux.HandleFunc("POST /api/ai/parse-call", r.aiParseCall)
	mux.HandleFunc("POST /api/ai/mel-advice", r.aiMelAdvice)
	mux.HandleFunc("POST /api/ai/explain-dispatch", r.aiExplainDispatch)
	mux.HandleFunc("POST /api/ai/shift-summary", r.aiShiftSummary)
	mux.HandleFunc("POST /api/ai/copilot", r.aiCopilot)
	mux.HandleFunc("GET /api/docs", r.docsUI)
	mux.HandleFunc("GET /api/openapi.json", r.openapiJSON)
	mux.HandleFunc("GET /api/metrics", r.metricsHandler)

	// Minimal /api/v1 contract actually used by UI/EngineerApp.
	mux.HandleFunc("POST /api/v1/track", r.v1Track)
	r.registerV1Admin(mux)
	r.registerV1Identity(mux)
	r.registerV1Emergency(mux)
	r.registerV1Calls(mux)
	r.registerV1Vehicles(mux)
	r.registerV1Faults(mux)
	r.registerV1Workers(mux)
	r.registerV1Parts(mux)

	// APK & idsig static paths with native Range support.
	for _, apkPath := range []string{"/LineOps.apk", "/dist-apk/LineOps.apk", "/api/apk", "/LineOps.apk.idsig"} {
		mux.HandleFunc("GET "+apkPath, r.apkServe)
		mux.HandleFunc("HEAD "+apkPath, r.apkServe)
	}

	for _, path := range []string{
		"/api/health", "/api/login", "/api/register", "/api/account/check",
		"/api/refresh", "/api/logout", "/api/role", "/api/rooms", "/api/rooms/close",
		"/api/metrics", "/api/v1/track", "/api/ai/parse-call",
		"/api/ai/mel-advice", "/api/ai/explain-dispatch", "/api/ai/shift-summary", "/api/ai/copilot",
	} {
		mux.HandleFunc(path, r.methodNotAllowed)
	}
	mux.HandleFunc("/api/", func(w http.ResponseWriter, req *http.Request) {
		writeError(w, req, http.StatusNotFound, "not_found")
	})
	wsOpts := hub.DefaultOptions()
	wsOpts.IsRevoked = r.isRevoked
	wsOpts.OnSessionOpen = r.v1SessionSocketOpen
	wsOpts.OnSessionClose = r.v1SessionSocketClose
	hub.RegisterWSWith(mux, r.Rooms, r.Secret, wsOpts)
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
	writeErrorDetail(w, r, status, code, "")
}

func writeErrorDetail(w http.ResponseWriter, r *http.Request, status int, code, detail string) {
	message := errorText[code]
	if message == "" {
		message = hub.CommandErrors[code]
	}
	if message == "" {
		message = code
	}
	body := map[string]any{
		"error":     code,
		"message":   message,
		"requestId": requestID(r),
	}
	if detail != "" {
		body["detail"] = detail
	}
	writeJSON(w, r, status, body)
}

func (d *deps) methodNotAllowed(w http.ResponseWriter, r *http.Request) {
	writeError(w, r, http.StatusMethodNotAllowed, "method_not_allowed")
}
