// Package httpapi is the live HTTP surface of the Go backend. It mirrors the
// routes used by the front end in server/app.mjs: every response carries
// X-Request-Id, every error is {error, message, requestId}, and authorization
// always goes through auth.ParseAccessToken (refresh tokens are never accepted
// as bearer credentials).
package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

// User is one login record. PassHash is the Node-compatible scrypt string;
// plaintext passwords are never stored.
type User struct {
	Login    string `json:"login"`
	PassHash string `json:"passHash"`
	Role     string `json:"role"`
}

// UserStore is the account boundary. store.Store deliberately has no user
// methods, so this slice keeps accounts in its own small JSON-backed store.
type UserStore interface {
	GetUser(login string) (*User, error)
	PutUser(User) error
}

// Deps are the runtime dependencies of NewRouter. Zero values get sane
// defaults; production code supplies all of them.
type Deps struct {
	Users     UserStore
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

// defaultSnapshot is produced by the live ShiftEngine (see
// src/services/__tests__/goDefaultSnapshot.test.ts) and checked in under
// testdata. Embedding it keeps the server's default state byte-compatible
// with what the frontend's restore() expects: non-nil vehiclePool, sane
// regulation values, and an empty-but-present fault catalog.
//
//go:embed testdata/default_snapshot.json
var defaultSnapshot []byte

// DefaultSnapshot is the v1 snapshot a room starts from. A deployment can
// supply a different ShiftEngine snapshot through Deps.Snapshot / -snapshot.
var DefaultSnapshot = string(defaultSnapshot)

const (
	accessTTL  = 12 * time.Hour      // server/app.mjs:42
	refreshTTL = 30 * 24 * time.Hour // server/app.mjs:50
	maxBody    = 4096                // server/app.mjs:161
)

var (
	errUnauthorized = errors.New("httpapi: unauthorized")
	loginIDPattern  = regexp.MustCompile(`^[a-z0-9._-]{3,32}$`)
	requestIDOK     = regexp.MustCompile(`^[\w.-]{6,64}$`)
	deviceIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)
	reservedLogins  = map[string]bool{
		"dispatcher": true, "chief": true, "admin": true, "root": true,
		"system": true, "lineops": true, "engineer": true, "support": true, "api": true,
	}
	errorText = map[string]string{
		"unauthorized":        "Нужен вход: токен отсутствует, просрочен или не той роли",
		"invalid_credentials": "Неверный логин или пароль",
		"too_many_attempts":   "Слишком много попыток входа, подождите минуту",
		"too_many_requests":   "Слишком много запросов с вашего адреса, подождите несколько минут",
		"bad_json":            "Тело запроса — не JSON",
		"too_large":           "Тело запроса больше 4 КБ",
		"bad_login":           "Логин: 3–32 знака — латинские буквы, цифры, точка, дефис, подчёркивание",
		"weak_password":       "Пароль: не короче 8 знаков, не совпадает с логином",
		"login_taken":         "Такой логин уже занят",
		"bad_role":            "Роль рабочего места: DISPATCHER или SHIFT_LEAD",
		"no_free_rooms":       "Все места для смен заняты, попробуйте позже",
		"room_closed":         "Смена уже закрыта",
		"forbidden":           "Эта смена принадлежит другому пользователю",
		"not_found":           "Адрес не найден",
		"method_not_allowed":  "Этот адрес не принимает такой метод",
		"login_required":      "Стенд закрыт: войдите под учётной записью",
		"internal":            "Внутренняя ошибка сервера; сообщите requestId",
	}
)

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
		r.Users = newMemoryUsers()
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

// --- middleware -----------------------------------------------------------

type requestIDKey struct{}

func requestID(r *http.Request) string {
	if id, ok := r.Context().Value(requestIDKey{}).(string); ok {
		return id
	}
	return ""
}

func withRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get("X-Request-Id")
		if !requestIDOK.MatchString(id) {
			id = hex.EncodeToString(randomBytes(8))
		}
		w.Header().Set("X-Request-Id", id)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), requestIDKey{}, id)))
	})
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, PATCH, OPTIONS")
		h.Set("Access-Control-Allow-Headers", "Content-Type, Authorization, x-room, x-request-id")
		h.Set("Cache-Control", "no-store")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func withRecovery(logger *log.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				logger.Printf("http panic requestId=%s: %v", requestID(r), v)
				writeError(w, r, http.StatusInternalServerError, "internal")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func withMetrics(m *metrics, mux *http.ServeMux, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK, reqID: requestID(r)}
		next.ServeHTTP(rec, r)
		m.observe(r.Method, routeLabel(mux, r), rec.status)
	})
}

// routeLabel uses ServeMux's matched pattern, never the raw URL path: an
// attacker-controlled path must not create an unbounded metric series.
func routeLabel(mux *http.ServeMux, r *http.Request) string {
	_, pattern := mux.Handler(r)
	switch pattern {
	case "":
		return "unmatched"
	case "/":
		return "SPA"
	case "/api/":
		return "unmatched"
	default:
		return pattern
	}
}

// statusRecorder keeps the response status for metrics while preserving the
// interfaces gorilla/websocket needs to upgrade /ws through the middleware.
type statusRecorder struct {
	http.ResponseWriter
	status int
	reqID  string
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(p []byte) (int, error) {
	return s.ResponseWriter.Write(p)
}

func (s *statusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (s *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	h, ok := s.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, http.ErrNotSupported
	}
	conn, buf, err := h.Hijack()
	if err == nil {
		s.status = http.StatusSwitchingProtocols
		// gorilla writes the 101 handshake straight to the hijacked
		// connection, bypassing w.Header(). Inject the id into those raw
		// bytes so even the upgrade response carries X-Request-Id.
		return &handshakeIDConn{Conn: conn, id: s.reqID}, buf, nil
	}
	return conn, buf, err
}

type handshakeIDConn struct {
	net.Conn
	id    string
	first bool
}

func (c *handshakeIDConn) Write(p []byte) (int, error) {
	if !c.first {
		c.first = true
		if i := bytes.Index(p, []byte("\r\n\r\n")); i >= 0 {
			withID := make([]byte, 0, len(p)+64)
			// p[i:i+2] is the CRLF ending the previous header; p[i+2:]
			// keeps the original terminating blank line. Inserting before
			// p[i] would leave an extra CRLF that strict WS clients reject.
			withID = append(withID, p[:i+2]...)
			withID = append(withID, "X-Request-Id: "...)
			withID = append(withID, c.id...)
			withID = append(withID, "\r\n"...)
			withID = append(withID, p[i+2:]...)
			if _, err := c.Conn.Write(withID); err != nil {
				return 0, err
			}
			return len(p), nil
		}
	}
	return c.Conn.Write(p)
}

// --- responses ------------------------------------------------------------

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

type credentials struct {
	Login    string `json:"login"`
	Password string `json:"password"`
	Role     string `json:"role"`
	Room     string `json:"room"`
	Resume   string `json:"resume"`
	Device   struct {
		ID    string `json:"id"`
		Label string `json:"label"`
	} `json:"device"`
}

func readCredentials(r *http.Request) (credentials, error) {
	var body credentials
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxBody+1))
	if err != nil || len(raw) > maxBody {
		return body, fmt.Errorf("too_large")
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return body, nil
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		return body, fmt.Errorf("bad_json")
	}
	return body, nil
}

// parseTrustedProxies turns configured CIDRs into networks whose
// X-Forwarded-For may be trusted. Bad entries are ignored with a warning.
func parseTrustedProxies(cidrs []string, logger *log.Logger) []*net.IPNet {
	var out []*net.IPNet
	for _, entry := range cidrs {
		_, network, err := net.ParseCIDR(strings.TrimSpace(entry))
		if err != nil {
			if logger != nil {
				logger.Printf("LINEOPS_TRUSTED_PROXIES: неверный CIDR %q: %v", entry, err)
			}
			continue
		}
		out = append(out, network)
	}
	return out
}

// clientIP derives the rate-limit key from the TCP peer. X-Forwarded-For is
// consulted only when that peer belongs to an explicitly configured proxy
// CIDR; a direct client cannot rotate the header to evade the limit.
func clientIP(r *http.Request, trusted []*net.IPNet) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		// RemoteAddr without a port can still be a bare IPv6 address.
		host = strings.Trim(r.RemoteAddr, "[]")
	}
	peer := net.ParseIP(host)
	if peer == nil {
		if host == "" {
			return "?"
		}
		return host
	}
	trustedPeer := false
	for _, network := range trusted {
		if network.Contains(peer) {
			trustedPeer = true
			break
		}
	}
	if !trustedPeer {
		return peer.String()
	}
	// The rightmost hop was appended by the trusted proxy and cannot be
	// forged by the original caller.
	chain := strings.Split(r.Header.Get("X-Forwarded-For"), ",")
	for i := len(chain) - 1; i >= 0; i-- {
		if ip := net.ParseIP(strings.TrimSpace(chain[i])); ip != nil {
			return ip.String()
		}
	}
	return peer.String()
}

// --- endpoints ------------------------------------------------------------

func (d *deps) health(w http.ResponseWriter, r *http.Request) {
	claims, err := auth.ParseAccessToken(tokenFromRequest(r), d.Secret)
	if err != nil || claims.Room == "" {
		claims = auth.Claims{}
	}
	body := map[string]any{
		"ok":        true,
		"openStand": false,
		"uptimeSec": int64(d.metrics.uptime().Seconds()),
	}
	if claims.Role == hub.RoleDispatcher || claims.Role == hub.RoleShiftLead {
		asked := strings.ToUpper(r.URL.Query().Get("room"))
		if asked != "" && asked == claims.Room {
			if room, ok := d.Rooms.Get(claims.Room); ok {
				body["room"] = room.Code
			}
		}
	}
	writeJSON(w, r, http.StatusOK, body)
}

func (d *deps) login(w http.ResponseWriter, r *http.Request) {
	d.loginAttempt(w, r, false)
}

func (d *deps) register(w http.ResponseWriter, r *http.Request) {
	d.loginAttempt(w, r, true)
}

func (d *deps) loginAttempt(w http.ResponseWriter, r *http.Request, register bool) {
	if retry, ok := d.limiter.allow(clientIP(r, d.trusted)); !ok {
		w.Header().Set("Retry-After", strconv.FormatInt(retry, 10))
		writeError(w, r, http.StatusTooManyRequests, "too_many_attempts")
		return
	}
	body, err := readCredentials(r)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, err.Error())
		return
	}
	login := strings.TrimSpace(body.Login)
	if register {
		login = strings.ToLower(login)
		if !loginIDPattern.MatchString(login) || reservedLogins[login] {
			writeError(w, r, http.StatusBadRequest, "bad_login")
			return
		}
		if len(body.Password) < 8 || len(body.Password) > 200 || strings.EqualFold(body.Password, login) {
			writeError(w, r, http.StatusBadRequest, "weak_password")
			return
		}
		// Self-assigned SHIFT_LEAD is refused: an unauthenticated caller must
		// not be able to create a shift with a lead role.
		if body.Role != "" && body.Role != hub.RoleDispatcher && body.Role != hub.RoleShiftLead {
			writeError(w, r, http.StatusBadRequest, "bad_role")
			return
		}
		if body.Role == hub.RoleShiftLead {
			writeError(w, r, http.StatusBadRequest, "bad_role")
			return
		}
	}
	user, err := d.Users.GetUser(login)
	if err != nil {
		d.log.Printf("get user %q: %v", login, err)
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	stored := d.dummyHash
	if user != nil && register {
		writeError(w, r, http.StatusConflict, "login_taken")
		return
	}
	if user != nil {
		stored = user.PassHash
	}
	// Registration has no existing password to check: the validation above is
	// the only gate. Login always verifies, including against a dummy hash for
	// unknown users, so unknown logins cost the same as wrong passwords.
	if !register && !auth.VerifyPassword(stored, body.Password) {
		writeError(w, r, http.StatusUnauthorized, "invalid_credentials")
		return
	}
	role := hub.RoleDispatcher
	if user != nil {
		role = user.Role
	}
	if register {
		hash, err := auth.HashPassword(body.Password)
		if err != nil {
			writeError(w, r, http.StatusInternalServerError, "internal")
			return
		}
		role = hub.RoleDispatcher
		if err := d.Users.PutUser(User{Login: login, PassHash: hash, Role: role}); err != nil {
			d.log.Printf("put user %q: %v", login, err)
			writeError(w, r, http.StatusInternalServerError, "internal")
			return
		}
	}
	if role != hub.RoleDispatcher && role != hub.RoleShiftLead {
		writeError(w, r, http.StatusBadRequest, "bad_role")
		return
	}
	code, err := d.newRoom(login)
	if err != nil {
		d.log.Printf("create room: %v", err)
		writeError(w, r, http.StatusServiceUnavailable, "no_free_rooms")
		return
	}
	d.addEvent(login, "registered", map[string]any{"role": role}, code)
	claims := auth.Claims{Role: role, Login: login, Room: code}
	devFrom(&claims, body.Device.ID, body.Device.Label)
	issued, err := d.issue(claims)
	if err != nil {
		d.log.Printf("issue token: %v", err)
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	if register {
		issued["registered"] = true
	}
	writeJSON(w, r, http.StatusOK, issued)
}

func (d *deps) createRoom(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	if retry, ok := d.limiter.allow(clientIP(r, d.trusted)); !ok {
		w.Header().Set("Retry-After", strconv.FormatInt(retry, 10))
		writeError(w, r, http.StatusTooManyRequests, "too_many_attempts")
		return
	}
	code, err := d.newRoom(claims.Login)
	if err != nil {
		d.log.Printf("create room: %v", err)
		writeError(w, r, http.StatusServiceUnavailable, "no_free_rooms")
		return
	}
	claims.Room = code
	issued, err := d.issue(claims)
	if err != nil {
		d.log.Printf("issue token: %v", err)
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	writeJSON(w, r, http.StatusOK, issued)
}

func (d *deps) closeRoom(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	if !d.Rooms.Close(claims.Room) {
		writeError(w, r, http.StatusNotFound, "room_closed")
		return
	}
	d.owned.forget(claims.Login, claims.Room)
	if d.Store != nil {
		if room, err := d.Store.GetRoom(claims.Room); err == nil && room != nil {
			now := d.Now().UnixMilli()
			room.ClosedAt = &now
			room.CloseReason = "closed_by_desk"
			if err := d.Store.UpsertRoom(*room); err != nil {
				d.log.Printf("close room %s in store: %v", claims.Room, err)
			}
		}
	}
	d.addEvent(claims.Login, "room_closed", map[string]any{"reason": "closed_by_desk"}, claims.Room)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

// access is the single authorization gate for desk endpoints. ParseAccessToken
// rejects refresh tokens (and any other typ) before a room is touched.
func (d *deps) access(w http.ResponseWriter, r *http.Request) (auth.Claims, bool) {
	claims, err := auth.ParseAccessToken(tokenFromRequest(r), d.Secret)
	if err != nil || (claims.Role != hub.RoleDispatcher && claims.Role != hub.RoleShiftLead) {
		writeError(w, r, http.StatusUnauthorized, "unauthorized")
		return auth.Claims{}, false
	}
	return claims, true
}

func tokenFromRequest(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if !strings.HasPrefix(h, "Bearer ") {
		return ""
	}
	return strings.TrimSpace(strings.TrimPrefix(h, "Bearer "))
}

// --- helpers --------------------------------------------------------------

func (d *deps) newRoom(login string) (string, error) {
	d.owned.mu.Lock()
	defer d.owned.mu.Unlock()
	// A returning login reuses its still-open shift instead of accumulating
	// rooms (server/app.mjs:1298-1345 pickRoomFor).
	if code := d.owned.byOwner[login]; code != "" {
		if _, ok := d.Rooms.Get(code); ok {
			return code, nil
		}
		delete(d.owned.byOwner, login)
	}
	var last error
	for i := 0; i < 8; i++ {
		code := randomRoomCode()
		if _, exists := d.Rooms.Get(code); exists {
			continue
		}
		if _, err := d.Rooms.Create(code, d.Snapshot, d.Store); err != nil {
			last = err
			if strings.Contains(err.Error(), "already exists") {
				continue
			}
			return "", err
		}
		if d.Store != nil {
			now := d.Now().UnixMilli()
			if err := d.Store.UpsertRoom(store.Room{Code: code, CreatedAt: now, LastDeskAt: now, Owner: login}); err != nil {
				d.Rooms.Close(code)
				return "", err
			}
		}
		d.owned.byOwner[login] = code
		return code, nil
	}
	if last != nil {
		return "", last
	}
	return "", errors.New("httpapi: no free room code")
}

func (d *deps) addEvent(actor, typ string, data any, room string) {
	if d.Store == nil {
		return
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return
	}
	_ = d.Store.AddEvent(store.Event{
		TS: d.Now().UnixMilli(), Actor: actor, Type: typ, Data: raw, Room: room,
	})
}

func (d *deps) issue(c auth.Claims) (map[string]any, error) {
	sid := hex.EncodeToString(randomBytes(8))
	access := c
	access.SID = sid
	access.Sub = c.Login
	access.JTI = hex.EncodeToString(randomBytes(8))
	access.Typ = "" // Node access tokens omit typ
	refresh := access
	refresh.Typ = "refresh"
	refresh.JTI = hex.EncodeToString(randomBytes(8))
	token, err := auth.IssueJWT(access, d.Secret, accessTTL)
	if err != nil {
		return nil, err
	}
	refreshToken, err := auth.IssueJWT(refresh, d.Secret, refreshTTL)
	if err != nil {
		return nil, err
	}
	out := map[string]any{
		"token": token, "refreshToken": refreshToken,
		"role": c.Role, "login": c.Login, "room": c.Room, "sid": sid,
	}
	if c.Dev != "" {
		out["dev"] = c.Dev
	}
	if c.DevName != "" {
		out["devName"] = c.DevName
	}
	if c.DeviceID != "" {
		out["deviceId"] = c.DeviceID
	}
	return out, nil
}

func devFrom(c *auth.Claims, id, label string) {
	if !deviceIDPattern.MatchString(id) {
		return
	}
	sum := sha256.Sum256([]byte("lineops-device:" + id))
	c.Dev = strings.ToUpper(hex.EncodeToString(sum[:])[:4])
	c.DeviceID = id
	var name strings.Builder
	for _, r := range label {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') ||
			strings.ContainsRune(" .,·/()_+-", r) {
			name.WriteRune(r)
		}
	}
	clean := strings.TrimSpace(name.String())
	if len(clean) > 48 {
		clean = clean[:48]
	}
	c.DevName = clean
}

func randomBytes(n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return b
}

const roomAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func randomRoomCode() string {
	b := randomBytes(4)
	out := make([]byte, 4)
	for i, v := range b {
		out[i] = roomAlphabet[int(v)%len(roomAlphabet)]
	}
	return string(out)
}

// --- static SPA fallback --------------------------------------------------

func (d *deps) static(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeError(w, r, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	index := filepath.Join(d.StaticDir, "index.html")
	if r.URL.Path == "/" || !strings.Contains(filepath.Base(r.URL.Path), ".") {
		serveFile(w, r, index)
		return
	}
	rel := strings.TrimPrefix(r.URL.Path, "/")
	clean := filepath.Clean(rel)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	path := filepath.Join(d.StaticDir, clean)
	if info, err := os.Stat(path); err == nil && !info.IsDir() {
		serveFile(w, r, path)
		return
	}
	serveFile(w, r, index)
}

func serveFile(w http.ResponseWriter, r *http.Request, path string) {
	if info, err := os.Stat(path); err != nil || info.IsDir() {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	http.ServeFile(w, r, path)
}

// --- rate limit -----------------------------------------------------------

type loginLimiter struct {
	mu     sync.Mutex
	hits   map[string]*attemptWindow
	limit  int
	window time.Duration
	now    func() time.Time
}

type attemptWindow struct {
	start time.Time
	count int
}

// allow returns (retryAfterSeconds, true) when the attempt is permitted.
func (l *loginLimiter) allow(ip string) (int64, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if l.hits == nil {
		l.hits = make(map[string]*attemptWindow)
	}
	for key, w := range l.hits {
		if now.Sub(w.start) >= l.window {
			delete(l.hits, key)
		}
	}
	w := l.hits[ip]
	if w == nil {
		w = &attemptWindow{start: now}
		l.hits[ip] = w
	}
	if w.count >= l.limit {
		retry := int64((l.window - now.Sub(w.start)).Seconds()) + 1
		if retry < 1 {
			retry = 1
		}
		return retry, false
	}
	w.count++
	return 0, true
}

// --- metrics --------------------------------------------------------------

type metrics struct {
	mu       sync.Mutex
	started  time.Time
	now      func() time.Time
	requests map[string]int64
}

func newMetrics(now func() time.Time) *metrics {
	return &metrics{started: now(), now: now, requests: map[string]int64{}}
}

func (m *metrics) uptime() time.Duration { return m.now().Sub(m.started) }

func (m *metrics) observe(method, route string, status int) {
	key := fmt.Sprintf("%s\x00%s\x00%d", method, route, status)
	m.mu.Lock()
	m.requests[key]++
	m.mu.Unlock()
}

func (m *metrics) render() string {
	m.mu.Lock()
	counts := make(map[string]int64, len(m.requests))
	for k, v := range m.requests {
		counts[k] = v
	}
	m.mu.Unlock()
	keys := make([]string, 0, len(counts))
	for k := range counts {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	b.WriteString("# HELP lineops_http_requests_total HTTP-запросы\n")
	b.WriteString("# TYPE lineops_http_requests_total counter\n")
	for _, key := range keys {
		parts := strings.Split(key, "\x00")
		fmt.Fprintf(&b, "lineops_http_requests_total{method=%s,route=%s,status=%q} %d\n",
			strconv.Quote(parts[0]), strconv.Quote(parts[1]), parts[2], counts[key])
	}
	uptime := int64(m.uptime().Seconds())
	b.WriteString("# HELP lineops_uptime_seconds Время работы процесса\n")
	b.WriteString("# TYPE lineops_uptime_seconds gauge\n")
	fmt.Fprintf(&b, "lineops_uptime_seconds %d\n", uptime)
	return b.String()
}

func (d *deps) metricsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, d.metrics.render())
}

// --- user store -----------------------------------------------------------

type fileUsers struct {
	mu     sync.Mutex
	path   string
	byID   map[string]User
	memory bool
}

// OpenUserStore opens (or creates) a JSON account file. An empty path yields
// an in-memory store, which is useful for tests and ephemeral stands.
func OpenUserStore(path string) (UserStore, error) {
	s := &fileUsers{path: path, byID: map[string]User{}, memory: path == ""}
	if s.memory {
		return s, nil
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, fmt.Errorf("httpapi: read users: %w", err)
	}
	if len(strings.TrimSpace(string(raw))) > 0 {
		if err := json.Unmarshal(raw, &s.byID); err != nil {
			return nil, fmt.Errorf("httpapi: decode users %s: %w", path, err)
		}
	}
	if s.byID == nil {
		s.byID = map[string]User{}
	}
	return s, nil
}

func newMemoryUsers() UserStore {
	s, _ := OpenUserStore("")
	return s
}

func (s *fileUsers) GetUser(login string) (*User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	u, ok := s.byID[strings.ToLower(login)]
	if !ok {
		return nil, nil
	}
	copy := u
	return &copy, nil
}

func (s *fileUsers) PutUser(u User) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.byID[strings.ToLower(u.Login)] = u
	if s.memory {
		return nil
	}
	raw, err := json.MarshalIndent(s.byID, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.path), ".users-*")
	if err != nil {
		return fmt.Errorf("httpapi: temp users file: %w", err)
	}
	name := tmp.Name()
	defer os.Remove(name)
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(raw); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(name, s.path); err != nil {
		return fmt.Errorf("httpapi: save users: %w", err)
	}
	return nil
}

// BootstrapUsers creates the built-in desk accounts. An explicitly configured
// password always wins; in production an absent password becomes a random one
// printed once to the log. There is no lineops/lineops default anywhere.
func BootstrapUsers(users UserStore, prod bool, logger *log.Logger) error {
	if logger == nil {
		logger = log.Default()
	}
	accounts := []struct {
		login, env, role string
	}{
		{"dispatcher", "LINEOPS_DISPATCHER_PASSWORD", hub.RoleDispatcher},
		{"chief", "LINEOPS_CHIEF_PASSWORD", hub.RoleShiftLead},
		{"lineops", "LINEOPS_PASSWORD", hub.RoleShiftLead},
	}
	for _, a := range accounts {
		existing, err := users.GetUser(a.login)
		if err != nil {
			return err
		}
		if pass := os.Getenv(a.env); pass != "" {
			hash, err := auth.HashPassword(pass)
			if err != nil {
				return err
			}
			if err := users.PutUser(User{Login: a.login, PassHash: hash, Role: a.role}); err != nil {
				return err
			}
			continue
		}
		// Keep an already persisted password unless it is the publicly known
		// dev default and we are now in production: that would leave a
		// SHIFT_LEAD account open to anyone.
		if existing != nil && (!prod || !auth.VerifyPassword(existing.PassHash, "demo")) {
			continue
		}
		pass := "demo"
		if prod {
			pass = base64.RawURLEncoding.EncodeToString(randomBytes(12))
		} else {
			logger.Printf("%s: пароль по умолчанию «demo», задайте %s", a.login, a.env)
		}
		hash, err := auth.HashPassword(pass)
		if err != nil {
			return err
		}
		if err := users.PutUser(User{Login: a.login, PassHash: hash, Role: a.role}); err != nil {
			return err
		}
		if prod {
			// The only place the secret is printed: first start or demo→prod rotation.
			logger.Printf("%s: сгенерирован пароль %s (показан один раз, задайте %s, чтобы выбрать свой)", a.login, pass, a.env)
		}
	}
	return nil
}
