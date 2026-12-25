package httpapi

import (
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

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
	accessTTL          = 12 * time.Hour      // server/app.mjs:42
	refreshTTL         = 30 * 24 * time.Hour // server/app.mjs:50
	engineerAccessTTL  = 8 * time.Hour       // server/app.mjs:44
	engineerRefreshTTL = 12 * time.Hour      // server/app.mjs:51
	maxBody            = 4096                // server/app.mjs:161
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
		"unauthorized":           "Нужен вход: токен отсутствует, просрочен или не той роли",
		"invalid_credentials":    "Неверный логин или пароль",
		"too_many_attempts":      "Слишком много попыток входа, подождите минуту",
		"too_many_requests":      "Слишком много запросов с вашего адреса, подождите несколько минут",
		"bad_json":               "Тело запроса — не JSON",
		"too_large":              "Тело запроса больше 4 КБ",
		"bad_login":              "Логин: 3–32 знака — латинские буквы, цифры, точка, дефис, подчёркивание",
		"weak_password":          "Пароль: не короче 8 знаков, не совпадает с логином",
		"login_taken":            "Такой логин уже занят",
		"bad_role":               "Роль рабочего места: DISPATCHER или SHIFT_LEAD",
		"bad_shift_pin":          "Неверный код или PIN смены",
		"lead_only":              "Создать смену может только начальник смены; диспетчер подключается по коду и PIN",
		"shift_required":         "Укажите код и PIN смены: создаёт смену начальник смены",
		"bad_pin":                "PIN смены: от 4 до 8 цифр",
		"no_free_rooms":          "Все места для смен заняты, попробуйте позже",
		"room_closed":            "Смена уже закрыта",
		"forbidden":              "Эта смена принадлежит другому пользователю",
		"not_found":              "Такого адреса в API нет",
		"method_not_allowed":     "Этот адрес не принимает такой метод",
		"login_required":         "Стенд закрыт: войдите под учётной записью",
		"registration_closed":    "Регистрация на этом сервере выключена",
		"too_many_registrations": "С вашего адреса уже зарегистрировано много учётных записей, попробуйте позже",
		"bad_query":              "Неверный параметр запроса",
		"not_available":          "Функция на этом сервере не включена",
		"metar_unavailable":      "Сводка METAR сейчас недоступна",
		"internal":               "Внутренняя ошибка сервера; сообщите requestId",
	}
)

type credentials struct {
	Login    string `json:"login"`
	Password string `json:"password"`
	Role     string `json:"role"`
	Room     string `json:"room"`
	Resume   string `json:"resume"`
	Create   bool   `json:"create"`
	Pin      string `json:"pin"`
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

func (d *deps) login(w http.ResponseWriter, r *http.Request) {
	d.loginAttempt(w, r, false)
}

func (d *deps) register(w http.ResponseWriter, r *http.Request) {
	if !d.Runtime.Registration {
		writeError(w, r, http.StatusForbidden, "registration_closed")
		return
	}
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
		_, isShiftID := parseShiftID(login)
		if !loginIDPattern.MatchString(login) || reservedLogins[login] || isShiftID {
			writeError(w, r, http.StatusBadRequest, "bad_login")
			return
		}
		if len(body.Password) < 8 || len(body.Password) > 200 || strings.EqualFold(body.Password, login) {
			writeError(w, r, http.StatusBadRequest, "weak_password")
			return
		}
		if body.Role != "" && body.Role != hub.RoleDispatcher && body.Role != hub.RoleShiftLead {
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
	if register && d.registerLimit != nil && d.registerLimit.hit(clientIP(r, d.trusted)) {
		writeError(w, r, http.StatusTooManyRequests, "too_many_registrations")
		return
	}
	if user != nil {
		stored = user.PassHash
	}
	// A login that is not an account is an engineer entry: shift ID or bare
	// worker ID plus room, then the engineer PIN or the room PIN. Registration
	// never reaches this branch.
	if user == nil && !register {
		claims, apiErr := d.engineerLogin(body, login, clientIP(r, d.trusted))
		if apiErr != nil {
			writeError(w, r, apiErr.Status, apiErr.Code)
			return
		}
		d.addEvent(claims.Login, "login", map[string]any{"role": claims.Role, "ip": clientIP(r, d.trusted)}, claims.Room)
		issued, err := d.issue(claims)
		if err != nil {
			d.log.Printf("issue engineer token: %v", err)
			writeError(w, r, http.StatusInternalServerError, "internal")
			return
		}
		writeJSON(w, r, http.StatusOK, issued)
		return
	}
	// Registration has no existing password to check: the validation above is
	// the only gate. Login always verifies, including against a dummy hash for
	// unknown users, so unknown logins cost the same as wrong passwords.
	// On an open stand an existing account may log in with an empty password.
	passwordOK := auth.VerifyPassword(stored, body.Password)
	if d.Runtime.OpenStand && user != nil && body.Password == "" {
		passwordOK = true
	}
	if !register && !passwordOK {
		d.loginFailed(login, "password", clientIP(r, d.trusted))
		writeError(w, r, http.StatusUnauthorized, "invalid_credentials")
		return
	}
	// The desk role chosen for this entry wins over the stored default, as in
	// Node's deskRoleOf: a dispatcher account may enter as a shift lead.
	role := hub.RoleDispatcher
	if user != nil {
		role = user.Role
	}
	if body.Role == hub.RoleDispatcher || body.Role == hub.RoleShiftLead {
		role = body.Role
	}
	if d.Runtime.OpenStand {
		// server/app.mjs:1279,1315-1318: on an open stand registration always
		// makes a dispatcher, and login keeps the account's own role.
		if register {
			role = hub.RoleDispatcher
		} else {
			role = user.Role
		}
	}
	if role != hub.RoleDispatcher && role != hub.RoleShiftLead {
		writeError(w, r, http.StatusBadRequest, "bad_role")
		return
	}
	// A closed server has no anonymous stand: the room is resolved before the
	// account is written, so a failed PIN or a full server does not burn the
	// new login (server/app.mjs:1272-1292).
	var entered enteredShift
	var apiErr *apiError
	switch {
	case d.Runtime.OpenStand && register:
		// Built-in names cannot register (reserved logins), but resolve the
		// owner the same way as login so shared ownership stays consistent.
		entered, apiErr = d.openStandPick(openStandOwner(login), "")
	case d.Runtime.OpenStand:
		entered, apiErr = d.openStandEnter(login, body)
	default:
		entered, apiErr = d.enterShift(login, role, body, clientIP(r, d.trusted))
	}
	if apiErr != nil {
		writeError(w, r, apiErr.Status, apiErr.Code)
		return
	}
	if register {
		hash, err := auth.HashPassword(body.Password)
		if err != nil {
			writeError(w, r, http.StatusInternalServerError, "internal")
			return
		}
		if err := d.Users.PutUser(User{Login: login, PassHash: hash, Role: role}); err != nil {
			d.log.Printf("put user %q: %v", login, err)
			writeError(w, r, http.StatusInternalServerError, "internal")
			return
		}
	}
	event := "login"
	if register {
		event = "registered"
	}
	claims := auth.Claims{Role: role, Login: login, Room: entered.Room}
	devFrom(&claims, body.Device.ID, body.Device.Label)
	// Node's login row carries role/ip/device; registered carries ip/device
	// only (server/app.mjs:1290,1338). The integration journal redacts ip.
	eventData := map[string]any{"ip": clientIP(r, d.trusted)}
	if register {
		if claims.Dev != "" {
			eventData["device"] = claims.Dev
		}
	} else {
		eventData["role"] = role
		if claims.Dev != "" {
			eventData["device"] = claims.Dev
			if claims.DevName != "" {
				eventData["deviceName"] = claims.DevName
			} else {
				eventData["deviceName"] = nil
			}
		}
	}
	d.addEvent(login, event, eventData, entered.Room)
	issued, err := d.issue(claims)
	if err != nil {
		d.log.Printf("issue token: %v", err)
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	if register {
		issued["registered"] = true
	}
	if entered.Pin != "" {
		issued["pin"] = entered.Pin
	}
	if entered.Resumed != "" {
		issued["resumed"] = entered.Resumed
		issued["resumedFrom"] = entered.From
	}
	writeJSON(w, r, http.StatusOK, issued)
}

// access is the single authorization gate for desk endpoints. ParseAccessToken
// rejects refresh tokens (and any other typ) before a room is touched.
func (d *deps) access(w http.ResponseWriter, r *http.Request) (auth.Claims, bool) {
	claims, err := auth.ParseAccessToken(tokenFromRequest(r), d.Secret)
	if err != nil || d.isRevoked(claims.JTI, claims.SID) || (claims.Role != hub.RoleDispatcher && claims.Role != hub.RoleShiftLead) {
		writeError(w, r, http.StatusUnauthorized, "unauthorized")
		return auth.Claims{}, false
	}
	d.v1RegisterSession(claims, clientIP(r, d.trusted), r.UserAgent(), true)
	return claims, true
}

func (d *deps) anyAccess(w http.ResponseWriter, r *http.Request) (auth.Claims, bool) {
	claims, err := auth.ParseAccessToken(tokenFromRequest(r), d.Secret)
	if err != nil || d.isRevoked(claims.JTI, claims.SID) {
		writeError(w, r, http.StatusUnauthorized, "unauthorized")
		return auth.Claims{}, false
	}
	d.v1RegisterSession(claims, clientIP(r, d.trusted), r.UserAgent(), true)
	return claims, true
}

func (d *deps) loadRevoked() {
	if d.Store == nil {
		return
	}
	raw, err := d.Store.GetMeta("revoked_tokens")
	if err != nil || raw == "" {
		return
	}
	var m map[string]int64
	if json.Unmarshal([]byte(raw), &m) == nil {
		d.revokedMu.Lock()
		for k, v := range m {
			d.revoked[k] = v
		}
		d.revokedMu.Unlock()
	}
}

func (d *deps) isRevoked(jti, sid string) bool {
	d.revokedMu.RLock()
	defer d.revokedMu.RUnlock()
	if jti != "" {
		if _, ok := d.revoked["jti:"+jti]; ok {
			return true
		}
	}
	if sid != "" {
		if _, ok := d.revoked["sid:"+sid]; ok {
			return true
		}
	}
	return false
}

func (d *deps) revokeIDs(jti, sid string) {
	now := d.Now().UnixMilli()
	d.revokedMu.Lock()
	if jti != "" {
		d.revoked["jti:"+jti] = now
	}
	if sid != "" {
		d.revoked["sid:"+sid] = now
	}
	snap := make(map[string]int64, len(d.revoked))
	for k, v := range d.revoked {
		snap[k] = v
	}
	d.revokedMu.Unlock()
	if d.Store != nil {
		if b, err := json.Marshal(snap); err == nil {
			_ = d.Store.SetMeta("revoked_tokens", string(b))
		}
	}
}

// loginFailed mirrors loginFailed() in server/app.mjs:911-916: one global
// login_failed event (no room) with the attempted login and IP.
func (d *deps) loginFailed(login, reason, ip string) {
	actor := login
	if actor == "" {
		actor = "?"
	}
	d.addEvent(actor, "login_failed", map[string]any{"reason": reason, "ip": ip}, "")
}

func (d *deps) accountCheck(w http.ResponseWriter, r *http.Request) {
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
	user, err := d.Users.GetUser(login)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	stored := d.dummyHash
	if user != nil {
		stored = user.PassHash
	}
	passwordOK := auth.VerifyPassword(stored, body.Password)
	if d.Runtime.OpenStand && user != nil && body.Password == "" {
		// server/app.mjs:1356: an open stand accepts an empty password for any
		// existing account.
		passwordOK = true
	}
	if !passwordOK || user == nil {
		d.loginFailed(login, "password", clientIP(r, d.trusted))
		writeError(w, r, http.StatusUnauthorized, "invalid_credentials")
		return
	}
	shifts := d.shiftsOf(user.Login)
	writeJSON(w, r, http.StatusOK, map[string]any{"login": user.Login, "role": user.Role, "shifts": shifts})
}

func (d *deps) logout(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.anyAccess(w, r)
	if !ok {
		return
	}
	body, err := legacyReadJSON(r, maxBody)
	if err == nil {
		if refreshToken := v1Str(body["refreshToken"]); refreshToken != "" {
			if refresh, err := auth.ParseRefreshToken(refreshToken, d.Secret); err == nil && refresh.Sub == claims.Sub && refresh.JTI != "" {
				d.revokeIDs(refresh.JTI, "")
			}
		}
	}
	d.revokeIDs(claims.JTI, claims.SID)
	d.v1CloseSessionSockets(claims.SID)
	if d.sessions != nil {
		d.sessions.revoke(claims.SID)
	}
	if claims.JTI != "" {
		d.addEvent(claims.Login, "logout", map[string]any{"role": claims.Role}, claims.Room)
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

func (d *deps) switchRole(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	body, err := legacyReadJSON(r, maxBody)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, err.Error())
		return
	}
	role := v1Str(body["role"])
	if role != hub.RoleDispatcher && role != hub.RoleShiftLead {
		writeError(w, r, http.StatusBadRequest, "bad_role")
		return
	}
	room, ok := d.Rooms.Get(claims.Room)
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	if refreshToken := v1Str(body["refreshToken"]); refreshToken != "" {
		if refresh, err := auth.ParseRefreshToken(refreshToken, d.Secret); err == nil && refresh.Sub == claims.Sub && refresh.JTI != "" {
			d.revokeIDs(refresh.JTI, "")
		}
	}
	d.revokeIDs(claims.JTI, "")
	room.Host.ForceDisconnectJTI(claims.JTI)
	d.addEvent(claims.Login, "role_switched", map[string]any{"from": claims.Role, "to": role}, claims.Room)
	claims.Role = role
	issued, err := d.issue(claims)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	writeJSON(w, r, http.StatusOK, issued)
}

func (d *deps) refresh(w http.ResponseWriter, r *http.Request) {
	if retry, ok := d.limiter.allow(clientIP(r, d.trusted)); !ok {
		w.Header().Set("Retry-After", strconv.FormatInt(retry, 10))
		writeError(w, r, http.StatusTooManyRequests, "too_many_attempts")
		return
	}
	body, err := legacyReadJSON(r, maxBody)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, err.Error())
		return
	}
	refreshToken := v1Str(body["refreshToken"])
	if refreshToken == "" {
		writeError(w, r, http.StatusUnauthorized, "unauthorized")
		return
	}
	claims, err := auth.ParseRefreshToken(refreshToken, d.Secret)
	if err != nil || claims.SID == "" || claims.Room == "" || d.isRevoked(claims.JTI, claims.SID) {
		writeError(w, r, http.StatusUnauthorized, "unauthorized")
		return
	}
	room, ok := d.Rooms.Get(claims.Room)
	if !ok && (claims.Role == hub.RoleDispatcher || claims.Role == hub.RoleShiftLead) && d.Store != nil {
		if src, getErr := d.Store.GetRoom(claims.Room); getErr == nil && src != nil && src.ClosedAt != nil &&
			src.CloseReason != "closed_by_desk" &&
			(normalizedRoomOwner(src.Owner) == v1OwnerOf(claims.Login) || d.isShiftMember(src.Code, claims.Login)) {
			if reopened, ok2 := d.reopenClosedShift(claims.Room); ok2 {
				room = reopened
				ok = true
			}
		}
	}
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	if claims.Role == hub.RoleEngineer && !room.Host.HasWorker(claims.WorkerID) {
		writeError(w, r, http.StatusGone, "unknown_worker")
		return
	}
	d.revokeIDs(claims.JTI, "")
	claims.Room = room.Code
	issued, err := d.issue(claims)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	writeJSON(w, r, http.StatusOK, issued)
}

func (d *deps) sessionsList(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	names := map[string]string{}
	if room, ok := d.Rooms.Get(claims.Room); ok {
		for _, wk := range room.Host.State().Workers {
			names[wk.ID] = wk.Name
		}
	}
	var data map[string]any
	if d.sessions != nil {
		data = d.sessions.dataWithCurrent(claims.SID, names)
	} else {
		data = map[string]any{
			"summary": map[string]any{
				"totalSessions": 0, "onlineSessions": 0, "activeDesks": 0,
				"activeEngineers": 0, "activeApiClients": 0, "devicesCount": 0,
			},
			"sessions": []map[string]any{}, "devices": []map[string]any{},
		}
	}
	auditEvents := []map[string]any{}
	if d.Store != nil {
		if evs, err := d.Store.ListEvents(claims.Room, 40); err == nil {
			for _, e := range evs {
				switch e.Type {
				case "login", "connect", "session_revoked", "device_revoked", "registered":
				default:
					continue
				}
				row := map[string]any{
					"id": e.ID, "ts": e.TS, "actor": e.Actor, "type": e.Type,
				}
				var payload map[string]any
				if len(e.Data) > 0 && json.Unmarshal(e.Data, &payload) == nil {
					for _, key := range []string{"ip", "role", "device"} {
						if v, exists := payload[key]; exists && v != nil {
							row[key] = v
						}
					}
				}
				auditEvents = append(auditEvents, row)
			}
		}
	}
	data["auditEvents"] = auditEvents
	writeJSON(w, r, http.StatusOK, data)
}

func (d *deps) sessionsRevoke(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	body, err := legacyReadJSON(r, maxBody)
	if err != nil {
		body = map[string]any{}
	}
	var sid, dev string
	var sidValue any
	var devValue any
	if s, ok := body["sid"].(string); ok {
		sid = strings.TrimSpace(s)
		if sid != "" {
			sidValue = sid
		}
	}
	if s, ok := body["dev"].(string); ok {
		dev = strings.TrimSpace(s)
		if dev != "" {
			devValue = dev
		}
	}
	if sid == "" && dev == "" {
		writeError(w, r, http.StatusBadRequest, "missing_target")
		return
	}
	mayRevoke := func(s v1SessionRecord) bool {
		return s.Room == claims.Room && (claims.Role == hub.RoleShiftLead || s.SID == claims.SID)
	}
	revokedCount := 0
	if sid != "" {
		target, found := d.sessions.session(sid)
		if !found {
			writeError(w, r, http.StatusNotFound, "not_found")
			return
		}
		if !mayRevoke(target) {
			writeError(w, r, http.StatusForbidden, "forbidden")
			return
		}
		d.v1RevokeSession(sid)
		d.addEvent(claims.Login, "session_revoked", map[string]any{"sid": sid, "by": claims.Login}, claims.Room)
		revokedCount++
	}
	if dev != "" {
		targets := d.sessions.sessionsForDev(dev)
		for _, target := range targets {
			if !mayRevoke(target) {
				writeError(w, r, http.StatusForbidden, "forbidden")
				return
			}
		}
		for _, target := range targets {
			d.v1RevokeSession(target.SID)
			revokedCount++
		}
		d.addEvent(claims.Login, "device_revoked", map[string]any{"dev": dev, "by": claims.Login}, claims.Room)
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"ok": true, "revokedCount": revokedCount, "sid": sidValue, "dev": devValue,
	})
}

func tokenFromRequest(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if !strings.HasPrefix(h, "Bearer ") {
		return ""
	}
	return strings.TrimSpace(strings.TrimPrefix(h, "Bearer "))
}

func (d *deps) issue(c auth.Claims) (map[string]any, error) {
	// Node carries the existing sid across refresh, role switch and room
	// re-entry; only a genuinely new session mints one (app.mjs:385-387).
	sid := c.SID
	if sid == "" {
		sid = hex.EncodeToString(randomBytes(8))
	}
	access := c
	access.SID = sid
	access.Sub = c.Login
	access.JTI = hex.EncodeToString(randomBytes(8))
	access.Typ = "" // Node access tokens omit typ
	refresh := access
	refresh.Typ = "refresh"
	refresh.JTI = hex.EncodeToString(randomBytes(8))
	// Engineer phones get the shorter Node lifetimes (server/app.mjs:389-390).
	// Every issue() caller inherits this: login, refresh and room re-entry.
	accessLifetime, refreshLifetime := accessTTL, refreshTTL
	if c.Role == hub.RoleEngineer {
		accessLifetime, refreshLifetime = engineerAccessTTL, engineerRefreshTTL
	}
	token, err := auth.IssueJWT(access, d.Secret, accessLifetime)
	if err != nil {
		return nil, err
	}
	refreshToken, err := auth.IssueJWT(refresh, d.Secret, refreshLifetime)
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
	if d.sessions != nil {
		// Node registers the session when tokens are issued (app.mjs:387).
		session := c
		session.SID = sid
		d.v1RegisterSession(session, "", "", false)
	}
	if c.WorkerID != "" {
		out["workerId"] = c.WorkerID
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

// BootstrapUsers creates the built-in desk accounts. An explicitly configured
// password always wins; in production an absent password becomes a random one
// printed once to the log. There is no lineops/lineops default anywhere.
func BootstrapUsers(users store.UserStore, prod bool, logger *log.Logger) error {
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
