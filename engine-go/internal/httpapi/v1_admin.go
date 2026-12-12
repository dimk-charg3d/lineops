package httpapi

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

// The Node integration API enforces both caps per shift
// (server/integration/api.mjs:35-36).
const (
	v1MaxKeys  = 20
	v1MaxHooks = 10
)

// v1RouteInventoryJSON is a build-time copy of scripts/contract/route-inventory.json
// (Task 1). It is embedded so GET /api/openapi.json reflects the registered Node
// route inventory inside the scratch container, where the repository is absent.
// v1_admin_test.go fails if the copy drifts from the script output.
//
//go:embed testdata/route-inventory.json
var v1RouteInventoryJSON []byte

type v1RouteInventory struct {
	API []string `json:"api"`
	V1  []string `json:"v1"`
}

type v1WebhookRecord struct {
	ID         string   `json:"id"`
	URL        string   `json:"url"`
	Secret     string   `json:"secret"`
	Events     []string `json:"events"`
	CreatedAt  int64    `json:"createdAt"`
	Room       string   `json:"room,omitempty"`
	Failures   int      `json:"failures,omitempty"`
	Disabled   bool     `json:"disabled,omitempty"`
	LastAt     int64    `json:"lastAt,omitempty"`
	LastStatus *int     `json:"lastStatus,omitempty"`
	LastError  *string  `json:"lastError,omitempty"`
}

// registerV1Admin wires the integration administration surface: keys,
// webhooks, access, sessions and the self-contained Swagger assets.
func (d *deps) registerV1Admin(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/keys", d.v1Keys)
	mux.HandleFunc("POST /api/v1/keys", d.v1Keys)
	mux.HandleFunc("POST /api/v1/keys/{id}/rotate", d.v1KeyRotate)
	mux.HandleFunc("DELETE /api/v1/keys/{id}", d.v1KeyDelete)
	mux.HandleFunc("GET /api/v1/webhooks", d.v1Webhooks)
	mux.HandleFunc("POST /api/v1/webhooks", d.v1Webhooks)
	mux.HandleFunc("POST /api/v1/webhooks/{id}/test", d.v1WebhookTest)
	mux.HandleFunc("DELETE /api/v1/webhooks/{id}", d.v1WebhookDelete)
	mux.HandleFunc("GET /api/v1/access", d.v1Access)
	mux.HandleFunc("POST /api/v1/access", d.v1Access)
	mux.HandleFunc("GET /api/v1/sessions", d.v1Sessions)
	mux.HandleFunc("POST /api/v1/sessions/{id}/revoke", d.v1SessionsRevoke)
	mux.HandleFunc("GET /api/docs/swagger-ui.css", d.docsCSS)
	mux.HandleFunc("GET /api/docs/swagger-ui-bundle.js", d.docsJS)
}

// v1AdminKeyView mirrors the GET /api/v1/keys projection: the hash, room and
// owner never leave the server (server/integration/api.mjs:1984-1987).
func v1AdminKeyView(k v1KeyRecord) map[string]any {
	out := map[string]any{
		"id":        k.ID,
		"name":      k.displayName(),
		"scopes":    v1StringList(k.Scopes),
		"createdAt": v1ISO(k.CreatedAt),
	}
	if k.Airport != "" {
		out["airport"] = k.Airport
	}
	if k.CreatedBy != "" {
		out["createdBy"] = k.CreatedBy
	}
	if k.LastUsed > 0 {
		out["lastUsedAt"] = v1ISO(k.LastUsed)
	}
	if k.ExpiresAt > 0 {
		out["expiresAt"] = v1ISO(k.ExpiresAt)
	}
	if k.Disabled {
		out["disabled"] = true
	}
	return out
}

func (d *deps) v1Keys(w http.ResponseWriter, r *http.Request) {
	_, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "manage") {
		return
	}
	keys := d.v1LoadKeys()
	if r.Method == http.MethodGet {
		items := make([]map[string]any, 0, len(keys))
		for _, k := range keys {
			if !strings.EqualFold(k.Room, claims.Room) {
				continue
			}
			items = append(items, v1AdminKeyView(k))
		}
		body := v1List(items)
		body["scopes"] = v1AllScopes
		d.v1JSON(w, http.StatusOK, body)
		return
	}

	var in struct {
		Name          string   `json:"name"`
		Scopes        []string `json:"scopes"`
		ExpiresInDays *float64 `json:"expiresInDays"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&in); err != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return
	}
	name := v1CleanText(in.Name, 60)
	if len([]rune(name)) < 2 {
		d.v1Error(w, r, http.StatusBadRequest, "bad_key_name", nil)
		return
	}
	scopes := []string{"read"}
	if len(in.Scopes) > 0 {
		seen := map[string]bool{"read": true}
		scopes = []string{"read"}
		for _, s := range in.Scopes {
			if !seen[s] {
				seen[s] = true
				scopes = append(scopes, s)
			}
		}
	}
	for _, s := range scopes {
		if !v1ScopeAllowed(s) {
			d.v1Error(w, r, http.StatusBadRequest, "bad_scope", nil)
			return
		}
	}
	var expiresAt int64
	if in.ExpiresInDays != nil {
		days := *in.ExpiresInDays
		if days != math.Trunc(days) || days < 1 || days > 3650 {
			d.v1Error(w, r, http.StatusBadRequest, "bad_key_expiry", nil)
			return
		}
		expiresAt = d.Now().UnixMilli() + int64(days)*86_400_000
	}
	roomKeys := 0
	for _, k := range keys {
		if strings.EqualFold(k.Room, claims.Room) {
			roomKeys++
		}
	}
	if roomKeys >= v1MaxKeys {
		d.v1Error(w, r, http.StatusConflict, "too_many_keys", nil)
		return
	}
	st := roomStateFor(d, claims.Room)
	id := hex.EncodeToString(randomBytes(6))
	secret := base64.RawURLEncoding.EncodeToString(randomBytes(24))
	sum := sha256.Sum256([]byte(secret))
	rec := v1KeyRecord{
		ID: id, Name: name, Room: claims.Room, Airport: v1Airport(st),
		Scopes: scopes, Hash: hex.EncodeToString(sum[:]),
		CreatedAt: d.Now().UnixMilli(), CreatedBy: claims.Login, ExpiresAt: expiresAt,
	}
	keys = append(keys, rec)
	if err := d.saveMetaJSON("integration_keys", keys); err != nil {
		d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
		return
	}
	d.addEvent(claims.Login, "api_key_created", map[string]any{"id": id, "name": name, "scopes": scopes}, claims.Room)
	d.v1JSON(w, http.StatusCreated, map[string]any{
		"id": id, "name": name, "scopes": scopes, "key": "lops_" + id + "." + secret,
	})
}

func (d *deps) v1KeyRotate(w http.ResponseWriter, r *http.Request) {
	_, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "manage") {
		return
	}
	id := r.PathValue("id")
	keys := d.v1LoadKeys()
	for i := range keys {
		if keys[i].ID != id || !strings.EqualFold(keys[i].Room, claims.Room) {
			continue
		}
		secret := base64.RawURLEncoding.EncodeToString(randomBytes(24))
		sum := sha256.Sum256([]byte(secret))
		keys[i].Hash = hex.EncodeToString(sum[:])
		if err := d.saveMetaJSON("integration_keys", keys); err != nil {
			d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
			return
		}
		d.addEvent(claims.Login, "api_key_rotated", map[string]any{"id": keys[i].ID, "name": keys[i].displayName()}, claims.Room)
		d.v1JSON(w, http.StatusOK, map[string]any{
			"id": keys[i].ID, "name": keys[i].displayName(), "scopes": v1StringList(keys[i].Scopes),
			"key": "lops_" + keys[i].ID + "." + secret,
		})
		return
	}
	d.v1Error(w, r, http.StatusNotFound, "unknown_key", nil)
}

func (d *deps) v1KeyDelete(w http.ResponseWriter, r *http.Request) {
	_, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "manage") {
		return
	}
	id := r.PathValue("id")
	keys := d.v1LoadKeys()
	kept := make([]v1KeyRecord, 0, len(keys))
	var removed v1KeyRecord
	found := false
	for _, k := range keys {
		if k.ID == id && strings.EqualFold(k.Room, claims.Room) {
			removed = k
			found = true
			continue
		}
		kept = append(kept, k)
	}
	if !found {
		d.v1Error(w, r, http.StatusNotFound, "unknown_key", nil)
		return
	}
	if err := d.saveMetaJSON("integration_keys", kept); err != nil {
		d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
		return
	}
	d.addEvent(claims.Login, "api_key_revoked", map[string]any{"id": removed.ID, "name": removed.displayName()}, claims.Room)
	d.v1JSON(w, http.StatusOK, map[string]any{"id": removed.ID, "removed": true})
}

func (d *deps) v1LoadHooks() []v1WebhookRecord {
	var hooks []v1WebhookRecord
	d.loadMetaJSON("integration_webhooks", &hooks)
	return hooks
}

func v1AdminHookView(h v1WebhookRecord) map[string]any {
	out := map[string]any{
		"id": h.ID, "url": h.URL, "events": v1StringList(h.Events),
		"createdAt": h.CreatedAt, "failures": h.Failures,
	}
	if h.LastAt > 0 {
		out["lastAt"] = h.LastAt
	}
	if h.LastStatus != nil {
		out["lastStatus"] = *h.LastStatus
	}
	if h.LastError != nil {
		out["lastError"] = *h.LastError
	}
	if h.Disabled {
		out["disabled"] = true
	}
	return out
}

func (d *deps) v1Webhooks(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "webhooks") {
		return
	}
	hooks := d.v1LoadHooks()
	if r.Method == http.MethodGet {
		items := make([]map[string]any, 0, len(hooks))
		for _, h := range hooks {
			if !strings.EqualFold(h.Room, claims.Room) {
				continue
			}
			items = append(items, v1AdminHookView(h))
		}
		body := v1List(items)
		body["eventTypes"] = v1WebhookEvents
		d.v1JSON(w, http.StatusOK, body)
		return
	}

	var in struct {
		URL    string   `json:"url"`
		Events []string `json:"events"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&in); err != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return
	}
	roomHooks := 0
	for _, h := range hooks {
		if strings.EqualFold(h.Room, claims.Room) {
			roomHooks++
		}
	}
	if roomHooks >= v1MaxHooks {
		d.v1Error(w, r, http.StatusConflict, "too_many_webhooks", nil)
		return
	}
	allowPrivate := os.Getenv("LINEOPS_WEBHOOK_ALLOW_PRIVATE") == "1"
	urlValue := v1TrimRunes(strings.TrimSpace(in.URL), 500)
	if code := v1CheckWebhookURL(urlValue, allowPrivate); code != "" {
		d.v1Error(w, r, http.StatusBadRequest, code, nil)
		return
	}
	events := in.Events
	if len(events) == 0 {
		events = []string{"*"}
	}
	for _, e := range events {
		if e != "*" && !v1ContainsString(v1WebhookEvents, e) {
			d.v1Error(w, r, http.StatusBadRequest, "bad_webhook_events", nil)
			return
		}
	}
	rec := v1WebhookRecord{
		ID:        hex.EncodeToString(randomBytes(6)),
		URL:       urlValue,
		Secret:    hex.EncodeToString(randomBytes(24)),
		Events:    events,
		CreatedAt: d.Now().UnixMilli(),
		Room:      room.Code,
	}
	hooks = append(hooks, rec)
	if err := d.saveMetaJSON("integration_webhooks", hooks); err != nil {
		d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
		return
	}
	// The secret is shown exactly once, like the one-time API key display.
	d.v1JSON(w, http.StatusCreated, map[string]any{
		"id": rec.ID, "url": rec.URL, "events": events, "secret": rec.Secret,
	})
}

func (d *deps) v1WebhookTest(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "webhooks") {
		return
	}
	id := r.PathValue("id")
	hooks := d.v1LoadHooks()
	for i := range hooks {
		h := &hooks[i]
		if h.ID != id || !strings.EqualFold(h.Room, claims.Room) {
			continue
		}
		h.Disabled = false
		now := d.Now().UnixMilli()
		eventBody, _ := json.Marshal(map[string]any{
			"id": now * 1000, "type": "ping", "at": v1ISO(now), "shift": room.Code, "data": map[string]any{},
		})
		allowPrivate := os.Getenv("LINEOPS_WEBHOOK_ALLOW_PRIVATE") == "1"
		blocked := v1CheckWebhookURL(h.URL, allowPrivate)
		status := 0
		errText := blocked
		if blocked == "" {
			target, err := resolveWebhookTarget(r.Context(), h.URL, net.DefaultResolver, allowPrivate)
			if err != nil {
				errText = "network"
			} else {
				ts := strconv.FormatInt(now/1000, 10)
				mac := hmac.New(sha256.New, []byte(h.Secret))
				mac.Write([]byte(ts + "." + string(eventBody)))
				req, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, target.URL.String(), bytes.NewReader(eventBody))
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("User-Agent", "LineOps-Webhook/1")
				req.Header.Set("X-LineOps-Event", "ping")
				req.Header.Set("X-LineOps-Event-Id", strconv.FormatInt(now*1000, 10))
				req.Header.Set("X-LineOps-Timestamp", ts)
				req.Header.Set("X-LineOps-Signature", "sha256="+hex.EncodeToString(mac.Sum(nil)))
				client := webhookHTTPClient(target, nil)
				resp, err := client.Do(req)
				if resp != nil {
					status = resp.StatusCode
					resp.Body.Close()
				}
				client.CloseIdleConnections()
				if err != nil {
					errText = "network"
				} else if status < 200 || status >= 300 {
					errText = "http_" + strconv.Itoa(status)
				}
			}
		}
		h.LastAt = now
		h.LastStatus = nil
		if status > 0 {
			s := status
			h.LastStatus = &s
		}
		h.LastError = nil
		if errText != "" {
			e := errText
			h.LastError = &e
			h.Failures++
			if h.Failures >= 20 {
				h.Disabled = true
			}
		} else {
			h.Failures = 0
		}
		_ = d.saveMetaJSON("integration_webhooks", hooks)
		var statusOut any
		if status > 0 {
			statusOut = status
		}
		var errOut any
		if errText != "" {
			errOut = errText
		}
		d.v1JSON(w, http.StatusOK, map[string]any{
			"delivered": errText == "", "status": statusOut, "error": errOut,
		})
		return
	}
	d.v1Error(w, r, http.StatusNotFound, "unknown_webhook", nil)
}

func (d *deps) v1WebhookDelete(w http.ResponseWriter, r *http.Request) {
	_, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "webhooks") {
		return
	}
	id := r.PathValue("id")
	hooks := d.v1LoadHooks()
	kept := make([]v1WebhookRecord, 0, len(hooks))
	found := false
	for _, h := range hooks {
		if h.ID == id && strings.EqualFold(h.Room, claims.Room) {
			found = true
			continue
		}
		kept = append(kept, h)
	}
	if !found {
		d.v1Error(w, r, http.StatusNotFound, "unknown_webhook", nil)
		return
	}
	if err := d.saveMetaJSON("integration_webhooks", kept); err != nil {
		d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
		return
	}
	d.v1JSON(w, http.StatusOK, map[string]any{"id": id, "removed": true})
}

func (d *deps) v1LoadOpenAccess() bool {
	if d.Store == nil {
		return false
	}
	raw, err := d.Store.GetMeta("integration_open_access")
	if err != nil {
		return false
	}
	// Node stores the plain string "true"/"false"; the legacy Go handler stored
	// a JSON object, so both spellings are honoured.
	return raw == "true" || strings.Contains(raw, `"openAccess":true`)
}

func (d *deps) v1Access(w http.ResponseWriter, r *http.Request) {
	_, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	scope := "read"
	if r.Method == http.MethodPost {
		scope = "manage"
	}
	if !d.v1RequireScope(w, r, claims, scope) {
		return
	}
	openAccess := d.v1LoadOpenAccess()
	if r.Method == http.MethodPost {
		var in struct {
			OpenAccess *bool `json:"openAccess"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&in); err != nil {
			d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
			return
		}
		if in.OpenAccess != nil {
			openAccess = *in.OpenAccess
			if d.Store != nil {
				val := "false"
				if openAccess {
					val = "true"
				}
				_ = d.Store.SetMeta("integration_open_access", val)
			}
			d.addEvent(claims.Login, "integration_open_access_changed", map[string]any{"openAccess": openAccess}, claims.Room)
		}
		d.v1JSON(w, http.StatusOK, map[string]any{"openAccess": openAccess})
		return
	}
	d.v1JSON(w, http.StatusOK, map[string]any{
		"openAccess":      openAccess,
		"activeKeysCount": len(d.v1LoadKeys()),
		"allowedScopes":   v1AllScopes,
	})
}

func (d *deps) v1Sessions(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	names := make(map[string]string, len(st.Workers))
	for _, worker := range st.Workers {
		names[worker.ID] = worker.Name
	}
	clients := room.Host.ClientsInfo()
	sessions := make([]map[string]any, 0, len(clients))
	devicesByID := map[string]map[string]any{}
	desks, engineers, apiClients := 0, 0, 0
	nowMs := d.Now().UnixMilli()
	for _, c := range clients {
		role := v1Str(c["role"])
		login := v1Str(c["login"])
		workerID := v1Str(c["workerId"])
		dev := v1Str(c["dev"])
		var workerName any
		if workerID != "" {
			if name, found := names[workerID]; found {
				workerName = name
			}
		}
		sessions = append(sessions, map[string]any{
			"sid": v1Str(c["sid"]), "role": role, "login": login,
			"workerId": emptyToNil(workerID), "workerName": workerName,
			"room": room.Code, "dev": emptyToNil(dev), "deviceId": emptyToNil(v1Str(c["deviceId"])),
			"status": "ONLINE", "isOnline": true, "isCurrent": false, "activeSockets": 1,
			"createdAt": nowMs, "lastSeenAt": nowMs,
		})
		switch role {
		case hub.RoleDispatcher, hub.RoleShiftLead:
			desks++
		case hub.RoleEngineer:
			engineers++
		case "API_SERVICE":
			apiClients++
		}
		if dev != "" {
			device, exists := devicesByID[dev]
			if !exists {
				device = map[string]any{
					"dev": dev, "devName": nil, "kind": "DESKTOP", "firstSeenAt": nowMs,
					"lastSeenAt": nowMs, "sessionsCount": 0, "lastLogin": login, "isOnline": true,
				}
				devicesByID[dev] = device
			}
			device["sessionsCount"] = device["sessionsCount"].(int) + 1
		}
	}
	devices := make([]map[string]any, 0, len(devicesByID))
	for _, dev := range devicesByID {
		devices = append(devices, dev)
	}
	sort.Slice(devices, func(i, j int) bool {
		return v1Str(devices[i]["dev"]) < v1Str(devices[j]["dev"])
	})
	d.v1JSON(w, http.StatusOK, map[string]any{
		"summary": map[string]any{
			"totalSessions": len(sessions), "onlineSessions": len(sessions),
			"activeDesks": desks, "activeEngineers": engineers,
			"activeApiClients": apiClients, "devicesCount": len(devices),
		},
		"sessions": sessions,
		"devices":  devices,
	})
}

func (d *deps) v1SessionsRevoke(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "shift:write") {
		return
	}
	sid := r.PathValue("id")
	d.revokeIDs("", sid)
	room.Host.ForceDisconnectSID(sid)
	d.addEvent(claims.Login, "session_revoked", map[string]any{"sid": sid, "via": "api"}, claims.Room)
	d.v1JSON(w, http.StatusOK, map[string]any{"ok": true, "sid": sid})
}

// v1CheckWebhookURL mirrors WebhookSender.checkUrl() in
// server/integration/webhooks.mjs:73-86.
func v1CheckWebhookURL(raw string, allowPrivate bool) string {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return "bad_webhook_url"
	}
	if allowPrivate {
		return ""
	}
	host := strings.TrimSuffix(strings.ToLower(strings.Trim(u.Hostname(), "[]")), ".")
	if host == "localhost" {
		return "webhook_private_address"
	}
	ips := []net.IP{}
	if ip := net.ParseIP(host); ip != nil {
		ips = append(ips, ip)
	} else {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		addrs, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return "webhook_unresolved"
		}
		for _, addr := range addrs {
			ips = append(ips, addr.IP)
		}
	}
	if len(ips) == 0 {
		return "webhook_unresolved"
	}
	for _, ip := range ips {
		if !isPublicWebhookIP(ip) {
			return "webhook_private_address"
		}
	}
	return ""
}

func v1ScopeAllowed(scope string) bool {
	return v1ContainsString(v1AllScopes, scope)
}

func v1ContainsString(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}

func v1TrimRunes(v string, max int) string {
	runes := []rune(v)
	if len(runes) <= max {
		return v
	}
	return string(runes[:max])
}

func emptyToNil(v string) any {
	if v == "" {
		return nil
	}
	return v
}

// roomStateFor returns the engine state of a shift for airport derivation.
func roomStateFor(d *deps, code string) engine.State {
	if room, ok := d.Rooms.Get(code); ok {
		return room.Host.State()
	}
	return engine.State{}
}

// ---- OpenAPI -------------------------------------------------------------

func (d *deps) openapiSpec() map[string]any {
	inv := v1RouteInventory{}
	_ = json.Unmarshal(v1RouteInventoryJSON, &inv)
	paths := map[string]map[string]any{}
	add := func(route string, auth bool) {
		parts := strings.SplitN(route, " ", 2)
		if len(parts) != 2 {
			return
		}
		method, path := strings.ToUpper(parts[0]), parts[1]
		op := map[string]any{
			"tags":    []string{v1OpenAPITag(path)},
			"summary": method + " " + path,
			"responses": map[string]any{
				"200": map[string]any{"description": "OK"},
			},
		}
		if auth {
			op["security"] = []map[string]any{{"bearer": []string{}}}
			op["responses"].(map[string]any)["401"] = map[string]any{
				"description": "Нет токена или он недействителен",
				"content": map[string]any{"application/json": map[string]any{
					"schema": map[string]any{"$ref": "#/components/schemas/Error"},
				}},
			}
		}
		if paths[path] == nil {
			paths[path] = map[string]any{}
		}
		paths[path][strings.ToLower(method)] = op
	}
	for _, route := range inv.API {
		add(route, !v1PublicAPIRoute(strings.TrimSpace(strings.SplitN(route, " ", 2)[1])))
	}
	for _, route := range inv.V1 {
		add(route, true)
	}
	return map[string]any{
		"openapi": "3.0.3",
		"info": map[string]any{
			"title": "LineOps API", "version": "1.2.0",
			"description": "API сервера смены LineOps. Спецификация собрана из реестра маршрутов scripts/contract/route-inventory.json.",
		},
		"servers": []map[string]any{
			{"url": "..", "description": "Этот сервер (работает и под /lineops/)"},
			{"url": "http://localhost:8787", "description": "Локальная разработка"},
		},
		"tags": []map[string]any{
			{"name": "Служебное"}, {"name": "Вход"}, {"name": "Журнал смены"}, {"name": "Смена"}, {"name": "LineOps Copilot AI"}, {"name": "LineOps API v1"},
		},
		"paths": paths,
		"components": map[string]any{
			"schemas": map[string]any{
				"Error": map[string]any{
					"type":     "object",
					"required": []string{"error", "message", "requestId"},
					"properties": map[string]any{
						"error":     map[string]any{"type": "string"},
						"message":   map[string]any{"type": "string"},
						"requestId": map[string]any{"type": "string"},
					},
				},
			},
		},
	}
}

func v1OpenAPITag(path string) string {
	switch {
	case strings.HasPrefix(path, "/api/v1/"):
		return "LineOps API v1"
	case path == "/healthz", path == "/api/health", path == "/api/metrics",
		path == "/api/openapi.json", strings.HasPrefix(path, "/api/docs"):
		return "Служебное"
	case strings.HasPrefix(path, "/api/ai/"):
		return "LineOps Copilot AI"
	case path == "/api/login", path == "/api/register", path == "/api/account/check",
		path == "/api/refresh", path == "/api/logout", path == "/api/role",
		strings.HasPrefix(path, "/api/rooms"):
		return "Вход"
	default:
		return "Смена"
	}
}

func v1PublicAPIRoute(path string) bool {
	switch path {
	case "/healthz", "/api/health", "/api/metrics", "/api/openapi.json",
		"/api/docs", "/api/docs/swagger-ui.css", "/api/docs/swagger-ui-bundle.js",
		"/api/login", "/api/register", "/api/account/check", "/api/rooms",
		"/api/requests", "/api/requests/form", "/api/requests/status", "/api/weather/metar":
		return true
	}
	return false
}

const v1DocsCSSText = `.swagger-ui{font-family:system-ui,sans-serif}.swagger-ui .topbar{display:none}`
const v1DocsJSText = `window.SwaggerUIBundle={init:function(){}};`

func (d *deps) docsCSS(w http.ResponseWriter, r *http.Request) {
	if !d.Runtime.Docs {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	w.Header().Set("Content-Type", "text/css; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, v1DocsCSSText)
}

func (d *deps) docsJS(w http.ResponseWriter, r *http.Request) {
	if !d.Runtime.Docs {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, v1DocsJSText)
}
