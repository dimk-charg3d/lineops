package httpapi

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

// v1JSON is the writer used by the /api/v1 identity/reference group. It keeps
// the same wire format as writeJSON (UTF-8 JSON with a trailing newline).
func (d *deps) v1JSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// v1Error writes Node's integration error envelope, including the optional
// detail field (server/app.mjs:1485).
func (d *deps) v1Error(w http.ResponseWriter, r *http.Request, status int, code string, detail any) {
	body := map[string]any{
		"error":     code,
		"message":   v1ErrorText(code),
		"requestId": requestID(r),
	}
	if detail != nil {
		body["detail"] = detail
	}
	d.v1JSON(w, status, body)
}

func v1ErrorText(code string) string {
	if msg, ok := v1NodeErrorText[code]; ok {
		return msg
	}
	if msg, ok := hub.CommandErrors[code]; ok {
		return msg
	}
	if msg, ok := errorText[code]; ok {
		return msg
	}
	return code
}

// Only the codes used by this route group; the full Node map lives in
// server/app.mjs and server/host.mjs.
var v1NodeErrorText = map[string]string{
	"bad_query":               "Неверный параметр запроса",
	"insufficient_scope":      "У ключа нет права на это действие",
	"shift_lead_only":         "Действие доступно только начальнику смены",
	"dispatcher_only":         "Действие доступно только диспетчерской смены",
	"forbidden":               "Эта смена принадлежит другому пользователю",
	"key_expired":             "Срок действия ключа истёк",
	"bad_json":                "Тело запроса — не JSON",
	"bad_weather":             "Неизвестный вид погоды",
	"unknown_parking":         "Такого автопарка нет",
	"bad_regulation":          "Параметры регламента: имя параметра и число, да/нет или вариант из списка",
	"not_found":               "Такого адреса в API нет",
	"room_closed":             "Смена уже закрыта",
	"unauthorized":            "Нужен вход: токен отсутствует, просрочен или не той роли",
	"internal":                "Внутренняя ошибка сервера; сообщите requestId",
	"bad_idempotency_key":     "Idempotency-Key: 6–80 символов [A-Za-z0-9_.:-]",
	"unknown_stand":           "Такой стоянки нет в этой смене",
	"unknown_task":            "Такого вызова нет",
	"aog_by_engineer":         "AOG объявляет инженер после осмотра борта: через API это доступно только ключу с правом override",
	"fault_required":          "Укажите faultId из каталога или описание неисправности text",
	"fault_unresolved":        "По описанию неисправность не определена: выберите позицию из suggestions или передайте ata и category",
	"unknown_fault":           "Такой позиции нет в каталоге",
	"bad_assignment":          "Нужны worker (id или табельный номер) и причина не короче 3 символов",
	"bad_reported_at":         "reportedAt: время ISO 8601, не из будущего и не старше суток",
	"crew_not_removable":      "Снять можно только того, кто в бригаде и ещё не начал работы у борта",
	"bad_aog":                 "aog: true объявляет AOG, false возвращает прежний приоритет",
	"crs_not_issued":          "Сертификат ещё не оформлен: работы не закрыты",
	"crs_not_found":           "Сертификат с таким кодом не найден",
	"unknown_webhook":         "Такого вебхука нет",
	"unknown_key":             "Такого ключа нет",
	"bad_key_expiry":          "expiresInDays: целое от 1 до 3650",
	"bad_key_name":            "Имя ключа: не короче 2 символов",
	"bad_scope":               "Неизвестное право доступа",
	"too_many_keys":           "В смене уже максимум ключей",
	"too_many_webhooks":       "В смене уже максимум вебхуков",
	"bad_webhook_url":         "Адрес вебхука: http или https без логина и пароля",
	"bad_webhook_events":      "Неизвестный тип события",
	"webhook_private_address": "Адрес вебхука ведёт во внутреннюю сеть",
	"webhook_unresolved":      "Имя адреса вебхука не найдено",
	"bad_stock":               "items: непустой список до 500 позиций",
	"bad_movements":           "items: непустой список до 500 движений",
	"unknown_shuttle":         "Такого шаттла нет",
	"unknown_part":            "Такой детали нет в номенклатуре смены",
	"bad_part_number":         "Каталожный номер: 1–40 знаков, латиница, цифры, точка, дефис, косая черта",
	"part_number_taken":       "Этот каталожный номер уже закреплён за другой деталью",
}

// v1KeyRecord is the integration key record shared by Node and Go. Node writes
// name/room/airport/owner/expiresAt; the existing Go key route writes
// label/scopes/hash. Both shapes decode into this struct.
type v1KeyRecord struct {
	ID        string   `json:"id"`
	Name      string   `json:"name,omitempty"`
	Label     string   `json:"label,omitempty"`
	Room      string   `json:"room,omitempty"`
	Airport   string   `json:"airport,omitempty"`
	Owner     string   `json:"owner,omitempty"`
	Hash      string   `json:"hash,omitempty"`
	Scopes    []string `json:"scopes,omitempty"`
	CreatedAt int64    `json:"createdAt,omitempty"`
	CreatedBy string   `json:"createdBy,omitempty"`
	ExpiresAt int64    `json:"expiresAt,omitempty"`
	LastUsed  int64    `json:"lastUsedAt,omitempty"`
	Disabled  bool     `json:"disabled,omitempty"`
}

func (k v1KeyRecord) displayName() string {
	if strings.TrimSpace(k.Name) != "" {
		return k.Name
	}
	if strings.TrimSpace(k.Label) != "" {
		return k.Label
	}
	return k.ID
}

func (d *deps) v1LoadKeys() []v1KeyRecord {
	var keys []v1KeyRecord
	d.loadMetaJSON("integration_keys", &keys)
	return keys
}

func (d *deps) v1KeyByID(id string) (v1KeyRecord, bool) {
	for _, k := range d.v1LoadKeys() {
		if k.ID == id {
			return k, true
		}
	}
	return v1KeyRecord{}, false
}

// v1KeyForClaims recovers the key record behind an INTEGRATION claim. v1Auth
// marks key sessions as login "key:<id>" so the helper needs no extra state.
func (d *deps) v1KeyForClaims(claims auth.Claims) (v1KeyRecord, bool) {
	if !strings.HasPrefix(claims.Login, "key:") {
		return v1KeyRecord{}, false
	}
	return d.v1KeyByID(strings.TrimPrefix(claims.Login, "key:"))
}

// v1Room authenticates the request and resolves the room for the shift routes.
// Tokens and API keys both carry a room; x-room is the fallback for legacy Go
// keys created before the room was stored in the key record. A client that
// presents a room different from the one it is authenticated for is refused:
// that is a cross-shift read, not a valid alias.
func (d *deps) v1Room(w http.ResponseWriter, r *http.Request, allowAPIKey bool) (*hub.Room, auth.Claims, bool) {
	claims, ok := d.v1Auth(w, r, allowAPIKey)
	if !ok {
		return nil, claims, false
	}

	headerRoom := strings.ToUpper(strings.TrimSpace(r.Header.Get("x-room")))
	keyRoom := ""
	if claims.Role == "INTEGRATION" {
		key, found := d.v1KeyForClaims(claims)
		if !found {
			d.v1Error(w, r, http.StatusUnauthorized, "unauthorized", nil)
			return nil, claims, false
		}
		if key.Disabled || (key.ExpiresAt > 0 && d.Now().UnixMilli() >= key.ExpiresAt) {
			d.v1Error(w, r, http.StatusUnauthorized, "key_expired", nil)
			return nil, claims, false
		}
		keyRoom = strings.ToUpper(strings.TrimSpace(key.Room))
		claims.Room = keyRoom
		if claims.Room == "" {
			claims.Room = headerRoom
		}
	} else {
		switch claims.Role {
		case hub.RoleDispatcher, hub.RoleShiftLead:
		default:
			// Node authorize() rejects engineer tokens on every api:* scope
			// except track (server/integration/api.mjs:353-355).
			d.v1Error(w, r, http.StatusForbidden, "dispatcher_only", nil)
			return nil, claims, false
		}
		claims.Room = strings.ToUpper(strings.TrimSpace(claims.Room))
		if claims.Room == "" {
			claims.Room = headerRoom
		} else if headerRoom != "" && headerRoom != claims.Room {
			d.v1Error(w, r, http.StatusForbidden, "forbidden", nil)
			return nil, claims, false
		}
	}

	if claims.Room == "" {
		d.v1Error(w, r, http.StatusUnauthorized, "unauthorized", nil)
		return nil, claims, false
	}
	room, found := d.Rooms.Get(claims.Room)
	if !found && keyRoom != "" {
		// Node shiftForKey(): a key belongs to the airport, not to one shift.
		// Reopen the key's own room or migrate it to a room of the same owner.
		key, _ := d.v1KeyForClaims(claims)
		migrated, status, code := d.v1MigrateKeyRoom(key)
		if migrated == nil {
			d.v1Error(w, r, status, code, nil)
			return nil, claims, false
		}
		room = migrated
		found = true
		claims.Room = migrated.Code
	}
	if !found {
		d.v1Error(w, r, http.StatusGone, "room_closed", nil)
		return nil, claims, false
	}
	return room, claims, true
}

// v1SameOwner is Node's (owner ?? null) equality: absent and "" are the same.
func v1SameOwner(a, b string) bool {
	return strings.TrimSpace(a) == strings.TrimSpace(b)
}

// v1MigrateKeyRoom mirrors shiftForKey() in server/integration/api.mjs:384-399.
func (d *deps) v1MigrateKeyRoom(key v1KeyRecord) (*hub.Room, int, string) {
	oldCode := strings.ToUpper(strings.TrimSpace(key.Room))
	var stored *store.Room
	if d.Store != nil {
		stored, _ = d.Store.GetRoom(oldCode)
	}
	// Node reopens interrupted shifts but never a shift finished from the desk,
	// and only when a snapshot exists (server/rooms.mjs reopened()).
	if oldCode != "" && stored != nil && stored.ClosedAt != nil && stored.CloseReason != "closed_by_desk" {
		if latest, err := d.Store.LatestSnapshot(oldCode); err == nil && latest != nil && len(latest.Data) > 0 {
			if room, err := d.Rooms.Reopen(oldCode, d.Store, d.Snapshot); err == nil {
				d.v1MarkRoomReopened(room.Code)
				d.v1MoveKeyRoom(key, room.Code)
				return room, 0, ""
			}
		}
	}
	for _, code := range d.Rooms.ListOpenCodes() {
		room, ok := d.Rooms.Get(code)
		if !ok {
			continue
		}
		owner := ""
		if d.Store != nil {
			if storedRoom, err := d.Store.GetRoom(code); err == nil && storedRoom != nil {
				owner = storedRoom.Owner
			}
		}
		if v1SameOwner(owner, key.Owner) && (key.Airport == "" || v1Airport(room.Host.State()) == key.Airport) {
			d.v1MoveKeyRoom(key, room.Code)
			return room, 0, ""
		}
	}
	if key.Airport == "UUEE" {
		if code, err := d.freshRoom(key.Owner); err == nil {
			if room, ok := d.Rooms.Get(code); ok {
				d.v1MoveKeyRoom(key, room.Code)
				return room, 0, ""
			}
		}
		return nil, http.StatusServiceUnavailable, "no_free_rooms"
	}
	return nil, http.StatusGone, "room_closed"
}

func (d *deps) v1MarkRoomReopened(code string) {
	if d.Store == nil {
		return
	}
	stored, err := d.Store.GetRoom(code)
	if err != nil || stored == nil {
		return
	}
	data := map[string]any{"reason": stored.CloseReason}
	if stored.ClosedAt != nil {
		data["closedAt"] = *stored.ClosedAt
	}
	d.addEvent("system", "room_reopened", data, code)
	stored.ClosedAt = nil
	stored.CloseReason = ""
	if err := d.Store.UpsertRoom(*stored); err != nil {
		d.log.Printf("reopen room %s: %v", code, err)
	}
}

// v1MoveKeyRoom updates the stored key/webhook room after a shift migration.
func (d *deps) v1MoveKeyRoom(key v1KeyRecord, newCode string) {
	oldCode := strings.ToUpper(strings.TrimSpace(key.Room))
	if oldCode == newCode {
		return
	}
	d.keyMu.Lock()
	keys := d.v1LoadKeys()
	changed := false
	for i := range keys {
		if keys[i].Room == oldCode && (key.Airport == "" || keys[i].Airport == key.Airport) {
			keys[i].Room = newCode
			changed = true
		}
	}
	if changed {
		_ = d.saveMetaJSON("integration_keys", keys)
	}
	d.keyMu.Unlock()
	var hooks []v1WebhookRecord
	d.loadMetaJSON("integration_webhooks", &hooks)
	hookChanged := false
	for i := range hooks {
		if hooks[i].Room == oldCode {
			hooks[i].Room = newCode
			hookChanged = true
		}
	}
	if hookChanged {
		_ = d.saveMetaJSON("integration_webhooks", hooks)
	}
	d.log.Printf("integration_shift_moved key=%s room=%s", key.ID, newCode)
}

// v1RequireScope mirrors integration.authorize() for the already authenticated
// caller: API keys need the named scope, dispatchers only have their desk set,
// and a shift lead has every scope.
func (d *deps) v1RequireScope(w http.ResponseWriter, r *http.Request, claims auth.Claims, scope string) bool {
	if claims.Role == hub.RoleShiftLead {
		return true
	}
	if claims.Role == "INTEGRATION" {
		key, found := d.v1KeyForClaims(claims)
		if !found {
			d.v1Error(w, r, http.StatusUnauthorized, "unauthorized", nil)
			return false
		}
		if key.Disabled || (key.ExpiresAt > 0 && d.Now().UnixMilli() >= key.ExpiresAt) {
			d.v1Error(w, r, http.StatusUnauthorized, "key_expired", nil)
			return false
		}
		if scope == "manage" {
			d.v1Error(w, r, http.StatusForbidden, "shift_lead_only", nil)
			return false
		}
		for _, s := range key.Scopes {
			if s == scope {
				return true
			}
		}
		d.v1Error(w, r, http.StatusForbidden, "insufficient_scope", scope)
		return false
	}
	if claims.Role == hub.RoleDispatcher {
		if v1DispatcherScopes[scope] {
			return true
		}
		// Node lets a dispatcher manage integration access while openAccess is
		// on (server/integration/api.mjs:359).
		if scope == "manage" && d.v1LoadOpenAccess() {
			return true
		}
		d.v1Error(w, r, http.StatusForbidden, "shift_lead_only", nil)
		return false
	}
	d.v1Error(w, r, http.StatusForbidden, "dispatcher_only", nil)
	return false
}

// v1ScopesForClaims is the /me scopes value (server/integration/api.mjs:865).
func (d *deps) v1ScopesForClaims(claims auth.Claims) []string {
	if claims.Role == "INTEGRATION" {
		if key, ok := d.v1KeyForClaims(claims); ok {
			if key.Scopes != nil {
				return key.Scopes
			}
			return []string{}
		}
		return []string{}
	}
	if claims.Role == hub.RoleShiftLead {
		return append([]string(nil), v1AllScopes...)
	}
	return append([]string(nil), v1DispatcherScopeList...)
}

var v1AllScopes = []string{
	"read", "calls:write", "emergency:write", "crew:write", "requests:write",
	"workers:write", "parts:write", "catalog:write", "shift:write", "audit:read",
	"webhooks", "override", "track",
}

var v1DispatcherScopeList = []string{
	"read", "calls:write", "emergency:write", "requests:write", "workers:write",
	"parts:write", "audit:read",
}

var v1DispatcherScopes = func() map[string]bool {
	m := make(map[string]bool, len(v1DispatcherScopeList))
	for _, s := range v1DispatcherScopeList {
		m[s] = true
	}
	return m
}()

// v1ActorRole is the integration caller identity Node passes to host.execute():
// api:<key name> for keys, the login for desk tokens. Vehicle-park writes are
// elevated to SHIFT_LEAD exactly like Node's asLead(w).
func (d *deps) v1ActorRole(claims auth.Claims, forceLead bool) (string, string) {
	if claims.Role == "INTEGRATION" {
		actor := claims.Login
		role := hub.RoleDispatcher
		if key, ok := d.v1KeyForClaims(claims); ok {
			actor = "api:" + key.displayName()
			for _, scope := range key.Scopes {
				if scope == "override" {
					role = hub.RoleShiftLead
					break
				}
			}
		}
		if forceLead {
			role = hub.RoleShiftLead
		}
		return actor, role
	}
	role := claims.Role
	if forceLead {
		role = hub.RoleShiftLead
	}
	actor := claims.Login
	if actor == "" {
		actor = claims.WorkerID
	}
	return actor, role
}

func v1List(items any) map[string]any {
	switch v := items.(type) {
	case nil:
		return map[string]any{"items": []any{}, "total": 0, "nextCursor": nil}
	case []map[string]any:
		return map[string]any{"items": v, "total": len(v), "nextCursor": nil}
	case []any:
		return map[string]any{"items": v, "total": len(v), "nextCursor": nil}
	default:
		return map[string]any{"items": items, "total": 0, "nextCursor": nil}
	}
}

func v1ISO(ms int64) string {
	return time.UnixMilli(ms).UTC().Format("2006-01-02T15:04:05.000Z")
}

func v1ParseISO(raw string) (int64, bool) {
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t.UnixMilli(), true
	}
	return 0, false
}

func v1Round1(v float64) float64 { return math.Round(v*10) / 10 }

func v1Round3(v float64) float64 { return math.Round(v*1000) / 1000 }

func v1Avg(vals []float64) any {
	if len(vals) == 0 {
		return nil
	}
	var sum float64
	for _, v := range vals {
		sum += v
	}
	return v1Round1(sum / float64(len(vals)))
}

// v1WithoutSimTime mirrors withoutSimTime() in server/integration/api.mjs:
// model seconds never leave the integration API.
func v1WithoutSimTime(v any) any {
	switch x := v.(type) {
	case []any:
		out := make([]any, 0, len(x))
		for _, item := range x {
			out = append(out, v1WithoutSimTime(item))
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, item := range x {
			if strings.HasSuffix(k, "SimSec") {
				continue
			}
			out[k] = v1WithoutSimTime(item)
		}
		return out
	default:
		return v
	}
}

// v1Airport mirrors airportOf() in server/integration/api.mjs:375-378.
func v1Airport(st engine.State) string {
	if st.AirfieldMode == "SVO" {
		return "UUEE"
	}
	return v1AirportKeyOf(st.AirfieldMode, st.CustomElements, st.CustomConnections)
}

func v1AirportKeyOf(mode string, elements []engine.AirportElement, connections []engine.AirportConnection) string {
	switch mode {
	case "VDNKH":
		return "VDNKH"
	case "SVO":
		return "SVO"
	}
	els := make([]any, 0, len(elements))
	for _, e := range elements {
		els = append(els, []any{e.ID, e.Kind, int(math.Round(e.X * 100)), int(math.Round(e.Y * 100))})
	}
	conns := make([]any, 0, len(connections))
	for _, c := range connections {
		conns = append(conns, []any{c.ID, c.Kind, c.From, c.To})
	}
	shape := []any{els, conns}
	var buf strings.Builder
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(shape); err != nil {
		return "CUSTOM"
	}
	return "CUSTOM:" + v1FNV(strings.TrimSuffix(buf.String(), "\n"))
}

// v1FNV is FNV-1a over UTF-16 code units, matching src/engine/airports.ts.
func v1FNV(s string) string {
	var h uint32 = 0x811c9dc5
	for _, r := range s {
		if r <= 0xffff {
			h = (h ^ uint32(r)) * 0x01000193
			continue
		}
		for _, u := range []uint16{uint16(0xd800 + ((r - 0x10000) >> 10)), uint16(0xdc00 + ((r - 0x10000) & 0x3ff))} {
			h = (h ^ uint32(u)) * 0x01000193
		}
	}
	return strconv.FormatUint(uint64(h), 36)
}

// v1MapToGeo mirrors ShiftEngine.mapToGeo for the two built-in airfields.
func v1MapToGeo(st engine.State, x, y float64) map[string]any {
	switch st.AirfieldMode {
	case "VDNKH":
		lat, lon := engine.VDNKHMapToLatLon(x, y)
		return map[string]any{"lat": lat, "lon": lon}
	case "SVO":
		lat, lon := v1SVOToLatLon(x, y)
		return map[string]any{"lat": lat, "lon": lon}
	default:
		// Custom layouts project through their two GEO_ANCHOR pairs.
		if geo := v1CustomGeoOf(st); geo != nil {
			lat, lon := geo.toLatLon(x, y)
			return map[string]any{"lat": lat, "lon": lon}
		}
		return nil
	}
}

// SVO_GEO from src/constants/svo/uuee.ts:28.
func v1SVOToLatLon(x, y float64) (float64, float64) {
	const (
		lat0 = 55.969
		lon0 = 37.415
		k0   = 0.9709077822247146
		k1   = 0.2608451492240822
		c0   = 6191.64639750391
		c1   = -2678.1555098551266
		cx   = 6445.0
		cy   = -3065.0
	)
	dx := cx + (x-50)*40 - c0
	dy := cy + (y-50)*28 - c1
	n := k0*k0 + k1*k1
	gx := (k0*dx + k1*dy) / n
	gy := (k0*dy - k1*dx) / n
	return lat0 - gy/110540, lon0 + gx/(math.Cos(lat0*math.Pi/180)*111320)
}

// v1Reference is GET /api/v1/reference (server/integration/api.mjs:870-875).
func v1Reference(st engine.State) map[string]any {
	stores := make([]map[string]any, 0)
	if st.AirfieldMode == "SVO" {
		stores = append(stores,
			map[string]any{"id": "AK_4", "label": "АК-СЗ"},
			map[string]any{"id": "AK_1", "label": "АК-СВ"},
		)
	} else {
		for _, el := range st.CustomElements {
			if el.Kind == "STORE" {
				stores = append(stores, map[string]any{"id": el.ID, "label": el.Label})
			}
		}
		if len(stores) == 0 {
			// activePartsStores() starts as the SVO pair until the engine
			// switches its environment (src/services/partsLogistics.ts:59).
			stores = append(stores,
				map[string]any{"id": "AK_4", "label": "АК-СЗ"},
				map[string]any{"id": "AK_1", "label": "АК-СВ"},
			)
		}
	}
	bases := make([]map[string]any, 0)
	for _, el := range st.CustomElements {
		typ := ""
		switch el.Kind {
		case "DUTY_STATION":
			typ = "DUTY_STATION"
		case "PARKING":
			typ = "PARKING"
		case "HANGAR":
			typ = "HANGAR_BASE"
		default:
			continue
		}
		bases = append(bases, map[string]any{
			"id": el.ID, "code": el.Code, "name": el.Label, "type": typ,
		})
	}
	if len(bases) == 0 {
		if st.AirfieldMode == "VDNKH" {
			// VDNKH_FACILITIES from src/constants/vdnkh.ts:14893-14897.
			bases = append(bases,
				map[string]any{"id": "DUTY_MAIN", "code": "ПТО", "name": "Пункт дежурной смены ОТО", "type": "DUTY_STATION"},
				map[string]any{"id": "PARK_APRON", "code": "АВТОПАРК", "name": "Стоянка спецтехники", "type": "PARKING"},
				map[string]any{"id": "HANGAR_MAIN", "code": "АК", "name": "Ангар", "type": "HANGAR_BASE"},
			)
		} else {
			// REAL_SVO_FACILITIES from src/constants/index.ts:36-44.
			bases = append(bases,
				map[string]any{"id": "PTO_1", "code": "ПТО-1", "name": "ПТО-1 северный комплекс (B/C)", "type": "DUTY_STATION"},
				map[string]any{"id": "PARKING_1", "code": "Автопарк-1", "name": "Автопарк спецтехники северного комплекса", "type": "DUTY_STATION"},
				map[string]any{"id": "PTO_2", "code": "ПТО-2", "name": "ПТО-2 южный комплекс (D/E/F)", "type": "DUTY_STATION"},
				map[string]any{"id": "PARKING_2", "code": "Автопарк-2", "name": "Автопарк спецтехники южного комплекса", "type": "DUTY_STATION"},
				map[string]any{"id": "AK_4", "code": "АК-СЗ", "name": "Ангарный комплекс (северо-запад)", "type": "HANGAR_BASE"},
				map[string]any{"id": "AK_1", "code": "АК-СВ", "name": "Ангар (северо-восток)", "type": "HANGAR_BASE"},
				map[string]any{"id": "AK_5", "code": "Ангар № 5", "name": "Ангар № 5 (юго-запад, у терминала D)", "type": "HANGAR_BASE"},
			)
		}
	}
	out := map[string]any{
		"faultSystems":   v1FaultSystems(),
		"stores":         stores,
		"bases":          bases,
		"callStates":     v1CallStates,
		"priorities":     []string{"AOG", "URGENT", "ROUTINE"},
		"categories":     []string{"A", "B1", "B2"},
		"slaStates":      []string{"ON_TRACK", "AT_RISK", "MET", "BREACHED", "NOT_APPLICABLE"},
		"partDelivery":   []string{"COURIER", "VIA_STORE", "QUEUED", "ORDER", "NONE"},
		"requestSources": []string{"PILOT", "CABIN_CREW", "GROUND_STAFF", "OCC"},
		"eventTypes":     v1WebhookEvents,
		"scopes":         append([]string(nil), v1AllScopes...),
		"crewResponses":  []string{"PENDING", "ACCEPTED"},
		"mccFindings":    []string{"CONFIRMED", "AOG", "NOT_CONFIRMED"},
		"mccDecisions":   []string{"RECTIFY", "DEFER", "AOG", "NO_FAULT"},
		"melCategories":  []string{"A", "B", "C", "D"},
		"workerStates":   []string{"AVAILABLE", "EN_ROUTE", "ON_SITE", "RETURNING", "OFF_SHIFT"},
		"weatherModes":   []string{"CLEAR", "RAIN", "BLIZZARD", "ICE", "FOG"},
		"vehicleKinds":   append([]string(nil), v1VehicleKinds...),
		"vehicleTypes":   append([]string{"SERVICE", "ASSIGNED"}, v1VehicleKinds...),
		"vehicleStates":  []string{"FREE", "IN_USE"},
		"shuttleStates":  []string{"IDLE", "TO_STORE", "LOADING", "TO_STAND", "RETURNING"},
		"anomalyKinds":   append([]string(nil), v1AnomalyKinds...),
	}
	return out
}

var v1CallStates = []string{
	"NEW", "AWAITING_ACCEPT", "EN_ROUTE", "ON_SITE", "INSPECTING",
	"MCC_DECISION", "WAITING_PART", "IN_WORK", "COMPLETED", "CANCELLED",
}

var v1WebhookEvents = []string{
	"call.created", "call.assigned", "call.crew_accepted", "call.crew_declined",
	"call.crew_arrived", "call.work_started", "call.inspected", "call.mcc_pending",
	"call.mcc_decided", "call.completed", "call.cancelled", "call.priority_changed",
	"defect.deferred", "sla.risk", "sla.breached", "part.planned", "part.delivered",
	"request.created", "request.accepted", "request.rejected", "anomaly.raised",
	"anomaly.resolved", "emergency.declared", "emergency.all_sheltered",
	"emergency.cleared", "ping",
}

var v1VehicleKinds = []string{
	"FUEL_TRUCK", "OIL_TRUCK", "LIFT", "AVIONICS_TEST_SET", "BORESCOPE_CART",
	"GPU", "NITROGEN_CART", "HYDRAULIC_CART", "OXYGEN_CART", "WHEEL_CHANGE_TRUCK",
	"AIR_START_UNIT",
}

var v1AnomalyKinds = []string{
	"QUEUE_LONG", "NO_REPLY", "ROUTE_STALLED", "NO_QUALIFIED",
	"NO_FREE_QUALIFIED", "NO_VEHICLE", "GPS_LOST", "EMERGENCY_NO_ACK",
}

type v1FaultSystem struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	ATAChapters []string `json:"ataChapters"`
}

// FAULT_SYSTEMS from src/constants/faultCatalog.ts:90-97.
func v1FaultSystems() []v1FaultSystem {
	return []v1FaultSystem{
		{ID: "POWERPLANT", Name: "Двигатели и ВСУ", ATAChapters: []string{"49", "71", "72", "73", "74", "77", "78", "79", "80"}},
		{ID: "GEAR", Name: "Шасси, тормоза, гидросистема", ATAChapters: []string{"29", "32"}},
		{ID: "AIRFRAME", Name: "Планер и системы ВС", ATAChapters: []string{"21", "25", "26", "27", "28", "30", "35", "36", "38", "52", "56"}},
		{ID: "ELECTRICAL", Name: "Электроснабжение и освещение", ATAChapters: []string{"24", "33"}},
		{ID: "AVIONICS", Name: "Авионика, связь, навигация", ATAChapters: []string{"22", "23", "31", "34"}},
		{ID: "INSPECTION", Name: "Внеплановые осмотры и прочее", ATAChapters: []string{"05"}},
	}
}

// v1OwnerOf mirrors app.mjs ownerOf(): built-in desk accounts have no owner.
func v1OwnerOf(login string) string {
	switch login {
	case "", "dispatcher", "chief", "lineops":
		return ""
	}
	return login
}

func (d *deps) v1CanSeeClosed(claims auth.Claims, room store.Room) bool {
	if claims.Role == "INTEGRATION" {
		key, ok := d.v1KeyForClaims(claims)
		if !ok {
			return false
		}
		return room.Owner == key.Owner
	}
	if claims.Login == "chief" {
		return true
	}
	if room.Owner == v1OwnerOf(claims.Login) {
		return true
	}
	return d.isShiftMember(room.Code, claims.Login)
}

type storeRoom struct {
	Code        string
	CreatedAt   int64
	ClosedAt    *int64
	CloseReason string
	Owner       string
	Summary     json.RawMessage
}

// v1ClosedView mirrors closedView() in server/integration/api.mjs:598-601.
func v1ClosedView(r store.Room) map[string]any {
	out := map[string]any{
		"code":        r.Code,
		"createdAt":   v1ISO(r.CreatedAt),
		"closeReason": r.CloseReason,
	}
	if r.ClosedAt != nil {
		out["closedAt"] = v1ISO(*r.ClosedAt)
	} else {
		out["closedAt"] = nil
	}
	out["report"] = v1ReportOfRaw(r.Summary)
	return out
}

// v1ReportOfRaw decodes an archived summary JSON object and applies reportOf.
func v1ReportOfRaw(raw json.RawMessage) any {
	if len(raw) == 0 {
		return nil
	}
	var summary map[string]any
	if err := json.Unmarshal(raw, &summary); err != nil {
		return nil
	}
	return v1ReportOf(summary)
}

// v1ReportOf mirrors reportOf(): rename tasks to calls and drop archive-only
// fields (version, closedReason, tasks).
func v1ReportOf(summary map[string]any) any {
	if summary == nil {
		return nil
	}
	out := make(map[string]any, len(summary))
	for k, v := range summary {
		if k == "tasks" || k == "closedReason" || k == "version" {
			continue
		}
		out[k] = v
	}
	if tasks, ok := summary["tasks"]; ok {
		out["calls"] = tasks
	}
	return out
}

type v1ShiftMeta struct {
	CreatedAt int64    `json:"createdAt"`
	ClosedAt  int64    `json:"closedAt"`
	Reason    string   `json:"reason"`
	Desks     []string `json:"desks"`
	Engineers int      `json:"engineers"`
}

func v1HostArchiveInfo(h *hub.ShiftHost) ([]string, int) {
	desks := map[string]bool{}
	engineers := map[string]bool{}
	for _, c := range h.ClientsInfo() {
		role, _ := c["role"].(string)
		switch role {
		case hub.RoleDispatcher, hub.RoleShiftLead:
			if login, _ := c["login"].(string); login != "" {
				desks[login] = true
			}
		case hub.RoleEngineer:
			if wid, _ := c["workerId"].(string); wid != "" {
				engineers[wid] = true
			}
		}
	}
	out := make([]string, 0, len(desks))
	for login := range desks {
		out = append(out, login)
	}
	sort.Strings(out)
	return out, len(engineers)
}

// persistRoomClose is the hub.OnClose callback: Node saves the final snapshot
// and summarizeShift() result before stopping the room (server/rooms.mjs:132-142).
func (d *deps) persistRoomClose(room *hub.Room, reason string) {
	if d.Store == nil || room == nil {
		return
	}
	now := d.Now().UnixMilli()
	createdAt := now
	stored, err := d.Store.GetRoom(room.Code)
	if err == nil && stored != nil && stored.CreatedAt > 0 {
		createdAt = stored.CreatedAt
	}
	desks, engineers := v1HostArchiveInfo(room.Host)
	summary := v1SummarizeShift(room.Host.State(), v1ShiftMeta{
		CreatedAt: createdAt, ClosedAt: now, Reason: reason,
		Desks: desks, Engineers: engineers,
	})
	room.Host.SaveSnapshot()
	raw, err := json.Marshal(summary)
	if err != nil {
		return
	}
	if stored == nil {
		stored = &store.Room{Code: room.Code, CreatedAt: createdAt, LastDeskAt: now}
	}
	stored.ClosedAt = &now
	stored.CloseReason = reason
	stored.Summary = raw
	if err := d.Store.UpsertRoom(*stored); err != nil {
		d.log.Printf("archive room %s: %v", room.Code, err)
	}
}

// v1SummarizeShift is a Go port of server/shiftSummary.mjs.
func v1SummarizeShift(st engine.State, meta v1ShiftMeta) map[string]any {
	order := make([]string, 0, len(st.ArchivedTasks)+len(st.AllHistoricalTasks)+len(st.Tasks))
	byID := make(map[string]engine.OtoTask)
	for _, list := range [][]engine.OtoTask{st.ArchivedTasks, st.AllHistoricalTasks, st.Tasks} {
		for _, t := range list {
			if _, seen := byID[t.ID]; !seen {
				order = append(order, t.ID)
			}
			byID[t.ID] = t
		}
	}
	all := make([]engine.OtoTask, 0, len(order))
	for _, id := range order {
		all = append(all, byID[id])
	}

	cancelled := make([]engine.OtoTask, 0)
	live := make([]engine.OtoTask, 0)
	for _, t := range all {
		if t.CancelledAtSimSec != nil {
			cancelled = append(cancelled, t)
		} else {
			live = append(live, t)
		}
	}
	completed := make([]engine.OtoTask, 0)
	for _, t := range live {
		if t.Status == "COMPLETED" {
			completed = append(completed, t)
		}
	}

	arrivals := make([]float64, 0)
	within := 0
	for _, t := range live {
		if t.ArrivedAtSimSec == nil || t.CreatedAtSimSec == nil {
			continue
		}
		min := (*t.ArrivedAtSimSec - *t.CreatedAtSimSec) / 60
		limit := t.SlaLimitMinutes
		if limit == 0 {
			limit = 15
		}
		if min <= limit {
			within++
		}
		arrivals = append(arrivals, min)
	}

	stats := st.DispatchStats
	systemEtas := make([]float64, 0, len(stats))
	intuitiveEtas := make([]float64, 0, len(stats))
	saved := 0.0
	for _, s := range stats {
		systemEtas = append(systemEtas, s.SystemEtaMinutes)
		intuitiveEtas = append(intuitiveEtas, s.IntuitiveEtaMinutes)
		saved += s.SavedMinutes
	}

	defectCount := map[string]int{}
	defectOrder := make([]string, 0)
	for _, t := range live {
		k := t.DefectLabel
		if k == "" {
			k = t.CategoryLabel
		}
		if k == "" {
			continue
		}
		if _, ok := defectCount[k]; !ok {
			defectOrder = append(defectOrder, k)
		}
		defectCount[k]++
	}

	ems := make([]engine.Emergency, 0, len(st.EmergencyLog)+1)
	ems = append(ems, st.EmergencyLog...)
	if st.Emergency != nil {
		ems = append(ems, *st.Emergency)
	}
	emergencyList := make([]map[string]any, 0, len(ems))
	for _, e := range ems {
		sheltered := 0
		for _, r := range e.Roll {
			if r.State == "SHELTERED" {
				sheltered++
			}
		}
		end := st.SimClockSec
		if e.ClearedSimSec != nil {
			end = *e.ClearedSimSec
		} else if end == 0 {
			end = e.DeclaredSimSec
		}
		zone := e.Zone.Kind
		if e.Zone.Kind == "CIRCLE" {
			radius := 0.0
			if e.Zone.RadiusM != nil {
				radius = *e.Zone.RadiusM
			}
			zone = fmt.Sprintf("радиус %d м", int(math.Round(radius)))
		}
		item := map[string]any{
			"kind": e.Kind, "label": e.Label, "zone": zone,
			"durationMin": v1Round1((end - e.DeclaredSimSec) / 60),
			"people":      len(e.Roll), "sheltered": sheltered,
			"allShelteredMin": nil,
			"heldCalls":       derefInt(e.HeldTasks),
			"cleared":         e.ClearedSimSec != nil,
		}
		if e.Reason != "" {
			item["reason"] = e.Reason
		}
		if e.AllShelteredSimSec != nil {
			item["allShelteredMin"] = v1Round1((*e.AllShelteredSimSec - e.DeclaredSimSec) / 60)
		}
		emergencyList = append(emergencyList, item)
	}

	paused := make([]engine.OtoTask, 0)
	for _, t := range live {
		if t.EmergencyPauseSec != nil && *t.EmergencyPauseSec > 0 {
			paused = append(paused, t)
		}
	}
	pausedSec := 0.0
	for _, t := range paused {
		pausedSec += *t.EmergencyPauseSec
	}

	reviewed := make([]engine.OtoTask, 0)
	for _, t := range live {
		if t.Mcc != nil && t.Mcc.Decision != "" {
			reviewed = append(reviewed, t)
		}
	}
	mccCount := func(decision string) int {
		n := 0
		for _, t := range reviewed {
			if t.Mcc.Decision == decision {
				n++
			}
		}
		return n
	}

	deferredList := make([]map[string]any, 0)
	start := 0
	if len(st.DeferredDefects) > 20 {
		start = len(st.DeferredDefects) - 20
	}
	for _, d := range st.DeferredDefects[start:] {
		item := map[string]any{
			"id": d.ID, "stand": d.StandLabel, "fault": d.DefectLabel,
			"mel": d.Mel, "melRef": d.MelRef, "dueAt": v1ISO(d.DueAtMs), "by": d.DecidedBy,
		}
		if d.TailNumber != "" {
			item["tail"] = d.TailNumber
		}
		deferredList = append(deferredList, item)
	}

	topDefects := make([]map[string]any, 0, 3)
	sort.SliceStable(defectOrder, func(i, j int) bool { return defectCount[defectOrder[i]] > defectCount[defectOrder[j]] })
	for i, name := range defectOrder {
		if i >= 3 {
			break
		}
		topDefects = append(topDefects, map[string]any{"name": name, "count": defectCount[name]})
	}

	workers := st.Workers
	countCat := func(cat string) int {
		n := 0
		for _, w := range workers {
			if w.CategoryCode == cat {
				n++
			}
		}
		return n
	}

	stands := map[string]struct{}{}
	for _, t := range all {
		stands[t.StandID] = struct{}{}
	}

	durationMin := int64(0)
	if meta.ClosedAt > meta.CreatedAt {
		durationMin = int64(math.Round(float64(meta.ClosedAt-meta.CreatedAt) / 60000))
	}

	mode := st.AirfieldMode
	if mode == "" {
		mode = "SVO"
	}

	out := map[string]any{
		"version":     1,
		"durationMin": durationMin,
		"simMin":      int(math.Round(st.SimClockSec / 60)),
		"airfield":    map[string]any{"mode": mode, "stands": len(stands)},
		"tasks": map[string]any{
			"total": len(all), "completed": len(completed), "cancelled": len(cancelled),
			"open": len(live) - len(completed),
			"aog":  countPriority(live, "AOG"), "urgent": countPriority(live, "URGENT"),
			"routine": countPriority(live, "ROUTINE"),
		},
		"sla": map[string]any{
			"arrived": len(arrivals), "within": within,
			"pct":           v1Pct(within, len(arrivals)),
			"avgArrivalMin": v1Avg(arrivals),
			"maxArrivalMin": v1Max(arrivals),
		},
		"algorithm": map[string]any{
			"decisions":          len(stats),
			"avgSystemEtaMin":    v1Avg(systemEtas),
			"avgIntuitiveEtaMin": v1Avg(intuitiveEtas),
			"savedMin":           v1Round1(saved),
		},
		"emergencies": map[string]any{
			"count": len(ems), "pausedCalls": len(paused),
			"pausedMin": v1Round1(pausedSec / 60), "list": emergencyList,
		},
		"mcc": map[string]any{
			"reviewed": len(reviewed), "rectified": mccCount("RECTIFY"),
			"deferred": mccCount("DEFER"), "aog": mccCount("AOG"),
			"noFault": mccCount("NO_FAULT"),
			"byLead":  countMccByLead(reviewed), "byTimeout": countMccBy(reviewed, "timeout"),
			"deferredList": deferredList,
		},
		"topDefects": topDefects,
		"crew": map[string]any{
			"b1": countCat("B1"), "b2": countCat("B2"), "a": countCat("A"),
			"total": len(workers),
		},
		"people": map[string]any{"desks": v1StringList(meta.Desks), "engineers": meta.Engineers},
	}
	if meta.Reason != "" {
		out["closedReason"] = meta.Reason
	}
	return out
}

func derefInt(v *int) int {
	if v == nil {
		return 0
	}
	return *v
}

func v1Pct(n, total int) any {
	if total == 0 {
		return nil
	}
	return int(math.Round(float64(n) / float64(total) * 100))
}

func v1Max(vals []float64) any {
	if len(vals) == 0 {
		return nil
	}
	m := vals[0]
	for _, v := range vals[1:] {
		if v > m {
			m = v
		}
	}
	return v1Round1(m)
}

func countPriority(tasks []engine.OtoTask, p string) int {
	n := 0
	for _, t := range tasks {
		if t.Priority == p {
			n++
		}
	}
	return n
}

func countMccBy(tasks []engine.OtoTask, by string) int {
	n := 0
	for _, t := range tasks {
		if t.Mcc != nil && t.Mcc.DecidedBy == by {
			n++
		}
	}
	return n
}

func countMccByLead(tasks []engine.OtoTask) int {
	n := 0
	for _, t := range tasks {
		if t.Mcc == nil {
			continue
		}
		switch t.Mcc.DecidedBy {
		case "engineer", "timeout", "regulation":
		default:
			n++
		}
	}
	return n
}

func v1StringList(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

// v1Clock converts model seconds to real ISO timestamps exactly as clockOf()
// does in server/integration/api.mjs:82-90.
type v1Clock struct {
	baseMs int64
	simNow float64
	rate   float64
}

func v1NewClock(st engine.State, baseMs int64) v1Clock {
	rate := st.SimSpeed
	if rate <= 0 {
		rate = 1
	}
	return v1Clock{baseMs: baseMs, simNow: st.SimClockSec, rate: rate}
}

func (c v1Clock) iso(sim float64) string {
	ms := c.baseMs - int64(math.Round((c.simNow-sim)*1000/c.rate))
	return v1ISO(ms)
}

func (c v1Clock) isoPtr(sim *float64) any {
	if sim == nil {
		return nil
	}
	return c.iso(*sim)
}

// v1CallState mirrors callState() in server/integration/api.mjs:93-112.
func v1CallState(t engine.OtoTask, notifications []engine.CrewNotification) string {
	if t.CancelledAtSimSec != nil {
		return "CANCELLED"
	}
	if t.Status == "COMPLETED" {
		return "COMPLETED"
	}
	if t.Status == "WORKING" {
		m := t.Mcc
		if m != nil && (m.Phase == "INSPECTING" || m.Phase == "FINDING") {
			return "INSPECTING"
		}
		if m != nil && m.Phase == "PENDING" {
			return "MCC_DECISION"
		}
		if m != nil && t.PartPlan != nil && !t.PartPlan.Delivered && t.PartPlan.Mode != "VIA_STORE" && t.PartPlan.Mode != "NONE" {
			return "WAITING_PART"
		}
		return "IN_WORK"
	}
	if t.PartHold != nil && *t.PartHold {
		return "WAITING_PART"
	}
	if t.Status == "QUEUED" || len(t.Crew) == 0 {
		return "NEW"
	}
	if t.ArrivedCount >= len(t.Crew) {
		p := t.PartPlan
		if p != nil && !p.Delivered && p.Mode != "VIA_STORE" && p.Mode != "NONE" {
			return "WAITING_PART"
		}
		return "ON_SITE"
	}
	accepted := true
	for _, m := range t.Crew {
		found := false
		for i := len(notifications) - 1; i >= 0; i-- {
			n := notifications[i]
			if n.TaskID == t.ID && n.WorkerID == m.WorkerID && n.Status == "ACCEPTED" {
				found = true
				break
			}
		}
		if !found {
			accepted = false
			break
		}
	}
	if accepted {
		return "EN_ROUTE"
	}
	return "AWAITING_ACCEPT"
}

type v1Risk struct {
	TaskID   string
	SlaLeft  float64
	EtaLeft  *float64
	Late     float64
	Priority string
}

// v1SlaRisks ports src/services/slaRisk.ts. Only the fields needed for counts
// and SLA views are retained; alternatives are not exposed by /api/v1/shift.
func v1SlaRisks(st engine.State) []v1Risk {
	out := make([]v1Risk, 0)
	for _, t := range st.Tasks {
		if t.CreatedAtSimSec == nil || t.SlaLimitMinutes == 0 {
			continue
		}
		if (t.EmergencyHold != nil && *t.EmergencyHold) || (t.PartHold != nil && *t.PartHold) {
			continue
		}
		if t.Status != "QUEUED" && t.Status != "DISPATCHED" {
			continue
		}
		if t.Status == "DISPATCHED" && len(t.Crew) > 0 && t.ArrivedCount >= len(t.Crew) {
			continue
		}
		slaLeft := t.SlaLimitMinutes - (st.SimClockSec-*t.CreatedAtSimSec)/60
		queued := t.Status == "QUEUED" || len(t.Crew) == 0
		var etaLeft *float64
		if !queued {
			progress := 0.0
			if t.TransitProgressPct != nil {
				progress = *t.TransitProgressPct
			}
			v := t.MaxEtaMinutes * (1 - progress/100)
			etaLeft = &v
		}
		late := 0.0
		if etaLeft == nil {
			if -slaLeft > 0 {
				late = -slaLeft
			}
		} else if *etaLeft-slaLeft > 0 {
			late = *etaLeft - slaLeft
		}
		warn := st.Regulation.SlaWarnMin
		if late <= 0 && !(queued && (t.Priority == "AOG" || slaLeft <= warn)) {
			continue
		}
		out = append(out, v1Risk{TaskID: t.ID, SlaLeft: slaLeft, EtaLeft: etaLeft, Late: late, Priority: t.Priority})
	}
	rank := map[string]int{"AOG": 0, "URGENT": 1, "ROUTINE": 2}
	sort.SliceStable(out, func(i, j int) bool {
		if rank[out[i].Priority] != rank[out[j].Priority] {
			return rank[out[i].Priority] < rank[out[j].Priority]
		}
		return out[i].SlaLeft < out[j].SlaLeft
	})
	return out
}

type v1RouteWatch struct {
	RemainingMin float64
	SinceSec     float64
}

type v1Anomaly struct {
	ID       string
	Kind     string
	Tone     string
	TaskID   string
	WorkerID string
	Title    string
	Detail   string
	Action   any
}

type v1AnomalyCount struct {
	Total int
	Red   int
}

var v1VehicleKindLabels = map[string]string{
	"FUEL_TRUCK": "ТЗА (топливозаправщик)", "OIL_TRUCK": "Маслозаправщик",
	"LIFT": "Автовышка (гидроподъёмник)", "AVIONICS_TEST_SET": "Лаборатория авионики (КПА)",
	"BORESCOPE_CART": "Тележка бороскопа", "GPU": "АПА (аэродромный источник питания)",
	"NITROGEN_CART": "Азотозарядная станция", "HYDRAULIC_CART": "Гидроустановка наземная",
	"OXYGEN_CART": "Кислородозарядная станция", "WHEEL_CHANGE_TRUCK": "Машина замены колёс (домкраты)",
	"AIR_START_UNIT": "Установка воздушного запуска (УВЗ)",
}

// v1ShiftAnomalies ports buildShiftAnomalies() from src/services/shiftAnomalies.ts.
// Route-watch history is kept per room because the Go engine state has no
// transient watch map; this is the same data Task 12 will expose as a list.
func (d *deps) v1ShiftAnomalies(code string, st engine.State) []v1Anomaly {
	d.anomalyMu.Lock()
	defer d.anomalyMu.Unlock()
	if d.anomaly == nil {
		d.anomaly = map[string]map[string]v1RouteWatch{}
	}
	prevWatch := d.anomaly[code]
	if prevWatch == nil {
		prevWatch = map[string]v1RouteWatch{}
	}
	nextWatch := map[string]v1RouteWatch{}

	out := make([]v1Anomaly, 0)
	standOf := map[string]engine.Stand{}
	for _, el := range st.CustomElements {
		if el.Kind == "STAND" {
			standOf[el.ID] = engine.Stand{ID: el.ID, Label: el.Label, AircraftType: el.AircraftType, X: el.X, Y: el.Y}
		}
	}
	for _, p := range st.Phantoms {
		standOf[p.ID] = p
	}
	vehicleFree := map[string]float64{}
	for _, p := range st.VehiclePool {
		if p.KindsCapacity != nil {
			for k := range p.KindsCapacity {
				vehicleFree[k] += p.Kinds[k]
			}
		} else {
			for k, free := range p.Kinds {
				vehicleFree[k] += free
			}
		}
	}
	busyIDs := map[string]bool{}
	for _, t := range st.Tasks {
		if t.Status == "DISPATCHED" || t.Status == "WORKING" {
			for _, m := range t.Crew {
				busyIDs[m.WorkerID] = true
			}
		}
	}

	if st.Emergency != nil {
		since := st.SimClockSec - st.Emergency.DeclaredSimSec
		for _, r := range st.Emergency.Roll {
			if !r.Phone || r.State == "SHELTERED" || r.AckSimSec != nil || since <= 90 {
				continue
			}
			out = append(out, v1Anomaly{
				ID: st.Emergency.ID + ":" + r.WorkerID + ":noack", Kind: "EMERGENCY_NO_ACK",
				Tone: "danger", WorkerID: r.WorkerID,
				Title:  r.WorkerName + " не отвечает на тревогу ЧС",
				Detail: fmt.Sprintf("%s: %d с без ответа. Укрытие — %s.", st.Emergency.Label, int(math.Round(since)), r.ShelterLabel),
				Action: "Позвоните сотруднику; последняя точка — на карте.",
			})
		}
	}

	for _, task := range st.Tasks {
		if task.Status == "COMPLETED" {
			continue
		}
		if (task.EmergencyHold != nil && *task.EmergencyHold) || (task.PartHold != nil && *task.PartHold) {
			continue
		}
		stand, hasStand := standOf[task.StandID]
		if !hasStand && task.StandID != "" {
			stand = engine.Stand{ID: task.StandID, Label: task.StandLabel, AircraftType: task.AircraftType}
			hasStand = true
		}
		label := shortStandLabel(task.StandLabel)
		defect := task.DefectLabel
		if defect == "" {
			defect = task.CategoryLabel
		}

		if task.Status == "QUEUED" && task.ElapsedQueueSec != nil && *task.ElapsedQueueSec > st.Regulation.AnomalyQueueMin*60 {
			tone := "warn"
			if *task.ElapsedQueueSec > st.Regulation.SlaMinutes*60 {
				tone = "danger"
			}
			action := any("Причина ожидания в данных не указана.")
			if task.WaitingReason != "" {
				action = task.WaitingReason
			}
			out = append(out, v1Anomaly{
				ID: task.ID + ":queue", Kind: "QUEUE_LONG", Tone: tone, TaskID: task.ID,
				Title:  fmt.Sprintf("Вызов %s ждёт %s", task.ID, v1FmtMin(*task.ElapsedQueueSec/60)),
				Detail: fmt.Sprintf("Стоянка %s: %s. Порог очереди — %v мин.", label, defect, st.Regulation.AnomalyQueueMin),
				Action: action,
			})
		}

		if task.Status == "QUEUED" && hasStand && task.NoRoute == nil &&
			!strings.Contains(task.WaitingReason, "нет маршрута") && !strings.Contains(task.WaitingReason, "Проезд заблокирован") {
			slots := []engine.CrewRequirement{{CategoryCode: task.CategoryCode, Count: 1}}
			if task.RequiredCrew != nil && len(*task.RequiredCrew) > 0 {
				slots = *task.RequiredCrew
			}
			aircraftType := task.AircraftType
			if aircraftType == "" {
				aircraftType = stand.AircraftType
			}
			admitted := 0
			freeAdmitted := 0
			offDuty := 0
			for _, slot := range slots {
				for _, w := range st.Workers {
					if !v1EvaluateWorker(w, slot.CategoryCode, aircraftType) {
						continue
					}
					admitted++
					if w.OffShift != nil && *w.OffShift {
						offDuty++
						continue
					}
					if w.UnavailableUntilSimSec != nil && *w.UnavailableUntilSimSec > st.SimClockSec {
						offDuty++
						continue
					}
					if busyIDs[w.ID] || (w.Status != "FREE_STATIONARY" && w.Status != "FREE_PATROLLING") {
						continue
					}
					freeAdmitted++
				}
			}
			if admitted == 0 {
				out = append(out, v1Anomaly{
					ID: task.ID + ":qualified", Kind: "NO_QUALIFIED", Tone: "danger", TaskID: task.ID,
					Title:  fmt.Sprintf("Нет допущенных на %s", task.ID),
					Detail: fmt.Sprintf("Стоянка %s: ни один сотрудник не допущен на %s по категории %s.", label, aircraftType, task.CategoryCode),
					Action: "Проверьте допуски сотрудников или состав бригады в каталоге.",
				})
			} else if freeAdmitted == 0 {
				busyQualified := admitted - offDuty
				if busyQualified < 0 {
					busyQualified = 0
				}
				action := any("Можно снять исполнителя с другого вызова или усилить смену.")
				if task.WaitingReason != "" {
					action = task.WaitingReason
				}
				out = append(out, v1Anomaly{
					ID: task.ID + ":busy", Kind: "NO_FREE_QUALIFIED", Tone: "warn", TaskID: task.ID,
					Title:  fmt.Sprintf("Все допущенные на %s заняты", task.ID),
					Detail: fmt.Sprintf("Допущены %d, свободных нет. Заняты: %d, недоступны: %d.", admitted, busyQualified, offDuty),
					Action: action,
				})
			}
		}

		if task.Status == "QUEUED" && task.RequiredVehicle != "" && vehicleFree[task.RequiredVehicle] == 0 {
			kindLabel := v1VehicleKindLabels[task.RequiredVehicle]
			if kindLabel == "" {
				kindLabel = task.RequiredVehicle
			}
			out = append(out, v1Anomaly{
				ID: task.ID + ":vehicle", Kind: "NO_VEHICLE", Tone: "danger", TaskID: task.ID,
				Title:  "Нет спецтехники: " + kindLabel,
				Detail: fmt.Sprintf("Вызов %s на стоянке %s требует %s, свободных единиц в автопарках нет.", task.ID, label, kindLabel),
				Action: "Дождитесь возврата техники или измените требование в каталоге для новых вызовов.",
			})
		}

		if task.Status == "DISPATCHED" && len(task.Crew) > 0 {
			progress := v1TaskTransitProgress(task, st.Workers)
			remaining := math.Max(0, task.MaxEtaMinutes*(1-progress/100))
			prev, hasPrev := prevWatch[task.ID]
			if hasPrev && remaining >= prev.RemainingMin-0.05 {
				still := st.SimClockSec - prev.SinceSec
				if still >= st.Regulation.AnomalyRouteStallSec {
					names := make([]string, 0, len(task.Crew))
					for _, m := range task.Crew {
						names = append(names, m.WorkerName)
					}
					out = append(out, v1Anomaly{
						ID: task.ID + ":route", Kind: "ROUTE_STALLED", Tone: "warn", TaskID: task.ID,
						Title:  fmt.Sprintf("Остаток пути к %s не уменьшается %d с", task.ID, int(math.Round(still))),
						Detail: fmt.Sprintf("Стоянка %s: расчётный остаток %s не меняется. Экипаж: %s.", label, v1FmtMin(remaining), strings.Join(names, ", ")),
						Action: "Проверьте связь с инженером и маршрут на карте.",
					})
				}
				nextWatch[task.ID] = prev
			} else {
				nextWatch[task.ID] = v1RouteWatch{RemainingMin: remaining, SinceSec: st.SimClockSec}
			}
		}
	}

	for _, n := range st.Notifications {
		if n.Status != "SENT" {
			continue
		}
		waited := st.SimClockSec - n.SentAtSimSec
		if waited > st.Regulation.AnomalyReplySec {
			tone := "warn"
			if n.Priority == "AOG" {
				tone = "danger"
			}
			sent := ""
			if n.SentAtSimSec >= 0 {
				sent = fmt.Sprintf("на %d с смены", int(math.Round(n.SentAtSimSec)))
			}
			out = append(out, v1Anomaly{
				ID: n.ID + ":reply", Kind: "NO_REPLY", Tone: tone, TaskID: n.TaskID, WorkerID: n.WorkerID,
				Title:  fmt.Sprintf("%s не отвечает %d с", n.WorkerName, int(math.Round(waited))),
				Detail: fmt.Sprintf("Вызов %s, стоянка %s. Отправлено %s. Порог — %v с.", n.TaskID, shortStandLabel(n.StandLabel), sent, st.Regulation.AnomalyReplySec),
				Action: "Позвонить инженеру или снять его с вызова: без ответа система передаст вызов сама.",
			})
		}
	}

	for _, w := range st.Workers {
		if w.OffShift != nil && *w.OffShift || w.GPS == nil {
			continue
		}
		if !w.GPS.Live && (w.Status == "IN_TRANSIT" || w.Status == "WORKING_ON_SITE" || w.Status == "BOARDING_VEHICLE") {
			detail := "Последняя точка телефона устарела. Порог — " + fmt.Sprint(st.Regulation.AnomalyGpsLostSec) + " с."
			if w.CurrentTaskID != "" {
				detail = fmt.Sprintf("Сотрудник на вызове %s; последняя точка телефона устарела. Порог — %v с.", w.CurrentTaskID, st.Regulation.AnomalyGpsLostSec)
			}
			out = append(out, v1Anomaly{
				ID: w.ID + ":gps", Kind: "GPS_LOST", Tone: "warn", WorkerID: w.ID, TaskID: w.CurrentTaskID,
				Title:  "GPS потерян: " + w.Name,
				Detail: detail,
				Action: "Позиция на карте считается по маршруту; проверьте телефон инженера.",
			})
		}
	}

	d.anomaly[code] = nextWatch
	return out
}

func v1CountAnomalies(list []v1Anomaly) v1AnomalyCount {
	out := v1AnomalyCount{Total: len(list)}
	for _, a := range list {
		if a.Tone == "danger" {
			out.Red++
		}
	}
	return out
}

func v1FmtMin(min float64) string {
	v := v1Round1(math.Max(0, min))
	return strings.ReplaceAll(fmt.Sprintf("%v", v), ".", ",") + " мин"
}

func v1CategoryAllows(required, worker string) bool {
	return required == worker || (required == "A" && worker == "B1")
}

// v1EvaluateWorker is the subset of evaluateWorker() needed by anomalies:
// category, authorization and aircraft-type rating.
func v1EvaluateWorker(w engine.Worker, requiredCategory, aircraftType string) bool {
	if !v1CategoryAllows(requiredCategory, w.CategoryCode) {
		return false
	}
	if w.Ratings == nil || len(*w.Ratings) == 0 || aircraftType == "" {
		return true
	}
	want := v1NormalizeAircraftType(aircraftType)
	for _, rating := range *w.Ratings {
		for _, typ := range rating.AircraftTypes {
			if v1NormalizeAircraftType(typ) == want && rating.ValidUntil >= "2026-10-12" {
				return true
			}
		}
	}
	return false
}

func v1NormalizeAircraftType(aircraftType string) string {
	t := strings.TrimSpace(aircraftType)
	if i := strings.Index(t, "("); i >= 0 {
		t = strings.TrimSpace(t[:i])
	}
	lower := strings.ToLower(t)
	switch {
	case strings.Contains(lower, "superjet") || strings.Contains(lower, "ssj"):
		return "Superjet 100"
	case strings.HasPrefix(lower, "boeing 747") || strings.HasPrefix(lower, "boeing-747"):
		return "Boeing 747-400"
	case strings.HasPrefix(lower, "мс-21") || strings.HasPrefix(lower, "mc-21"):
		return "МС-21-300"
	case strings.HasPrefix(lower, "ми-8") || strings.HasPrefix(lower, "mi-8"):
		return "Ми-8АМТ"
	case strings.HasPrefix(lower, "ми-38") || strings.HasPrefix(lower, "mi-38"):
		return "Ми-38"
	case strings.HasPrefix(lower, "ансат") || strings.HasPrefix(lower, "ansat"):
		return "Ансат"
	case strings.HasPrefix(lower, "ка-32") || strings.HasPrefix(lower, "ka-32"):
		return "Ка-32"
	}
	return t
}

// v1TaskTransitProgress ports calculateTaskTransitProgressPct() from
// src/utils/progress.ts closely enough for ROUTE_STALLED detection.
func v1TaskTransitProgress(task engine.OtoTask, workers []engine.Worker) float64 {
	if task.Status == "WORKING" || task.Status == "COMPLETED" || task.Status == "AWAITING_CLOSE" {
		return 100
	}
	if task.Status == "QUEUED" || len(task.Crew) == 0 {
		return 0
	}
	prev := 0.0
	if task.TransitProgressPct != nil {
		prev = *task.TransitProgressPct
	}
	sum, count := 0.0, 0
	for _, member := range task.Crew {
		var worker *engine.Worker
		for i := range workers {
			if workers[i].ID == member.WorkerID {
				worker = &workers[i]
				break
			}
		}
		if worker == nil {
			continue
		}
		count++
		if worker.Status == "WORKING_ON_SITE" {
			sum += 1
			continue
		}
		full := member.Waypoints
		if len(full) < 2 {
			full = worker.PathWaypoints
		}
		if len(full) < 2 {
			if member.HasArrived != nil && *member.HasArrived {
				sum += 1
			} else if prev > 0 {
				sum += prev / 100
			} else {
				sum += 0.05
			}
			continue
		}
		const scaleX, scaleY = 40.0, 28.0
		total := 0.0
		cum := []float64{0}
		for i := 0; i < len(full)-1; i++ {
			total += math.Hypot((full[i+1].X-full[i].X)*scaleX, (full[i+1].Y-full[i].Y)*scaleY)
			cum = append(cum, total)
		}
		if total <= 0.001 {
			sum += 1
			continue
		}
		dest := full[len(full)-1]
		if math.Hypot((dest.X-worker.X)*scaleX, (dest.Y-worker.Y)*scaleY) <= 3 {
			sum += 1
			continue
		}
		if (worker.GPS == nil || !worker.GPS.Live) && len(worker.PathWaypoints) >= 2 {
			path := worker.PathWaypoints
			idx := 0
			if worker.CurrentSegmentIndex != nil {
				idx = *worker.CurrentSegmentIndex
			}
			if idx < 0 {
				idx = 0
			}
			if idx > len(path)-2 {
				idx = len(path) - 2
			}
			remTotal := 0.0
			remCum := []float64{0}
			for i := 0; i < len(path)-1; i++ {
				remTotal += math.Hypot((path[i+1].X-path[i].X)*scaleX, (path[i+1].Y-path[i].Y)*scaleY)
				remCum = append(remCum, remTotal)
			}
			ax, ay := path[idx].X*scaleX, path[idx].Y*scaleY
			bx, by := path[idx+1].X*scaleX, path[idx+1].Y*scaleY
			dx, dy := bx-ax, by-ay
			seg := dx*dx + dy*dy
			t := 0.0
			if seg >= 1e-6 {
				t = math.Max(0, math.Min(1, ((worker.X*scaleX-ax)*dx+(worker.Y*scaleY-ay)*dy)/seg))
			}
			remaining := math.Max(0, remTotal-(remCum[idx]+t*math.Hypot(dx, dy)))
			sum += math.Min(1, math.Max(0, 1-remaining/total))
			continue
		}
		bestDist, bestS := math.Inf(1), 0.0
		for i := 0; i < len(full)-1; i++ {
			ax, ay := full[i].X*scaleX, full[i].Y*scaleY
			bx, by := full[i+1].X*scaleX, full[i+1].Y*scaleY
			dx, dy := bx-ax, by-ay
			seg := dx*dx + dy*dy
			wx, wy := worker.X*scaleX, worker.Y*scaleY
			if seg < 1e-6 {
				if d := math.Hypot(wx-ax, wy-ay); d < bestDist {
					bestDist, bestS = d, cum[i]
				}
				continue
			}
			t := math.Max(0, math.Min(1, ((wx-ax)*dx+(wy-ay)*dy)/seg))
			projX, projY := ax+t*dx, ay+t*dy
			if d := math.Hypot(wx-projX, wy-projY); d < bestDist {
				bestDist, bestS = d, cum[i]+t*math.Hypot(dx, dy)
			}
		}
		if bestDist <= 40 {
			sum += math.Min(1, math.Max(0, bestS/total))
		} else if prev > 0 {
			sum += prev / 100
		} else {
			sum += 0.05
		}
	}
	if count == 0 {
		return 0
	}
	raw := math.Floor(sum / float64(count) * 100)
	return math.Min(99, math.Max(0, raw))
}

// v1SLALevel mirrors slaView() from server/integration/api.mjs:114-131.
func v1SLALevel(t engine.OtoTask, st engine.State, clock v1Clock, risk *v1Risk) map[string]any {
	limit := t.SlaLimitMinutes
	var deadline any
	if t.CreatedAtSimSec != nil && limit != 0 {
		deadline = clock.iso(*t.CreatedAtSimSec + limit*60)
	}
	out := map[string]any{"limitMin": limit, "deadlineAt": deadline}
	if t.CancelledAtSimSec != nil {
		out["state"] = "NOT_APPLICABLE"
		return out
	}
	if t.ArrivedAtSimSec != nil && t.CreatedAtSimSec != nil {
		took := (*t.ArrivedAtSimSec - *t.CreatedAtSimSec) / 60
		if took <= limit {
			out["state"] = "MET"
		} else {
			out["state"] = "BREACHED"
		}
		out["arrivedAfterMin"] = v1Round1(took)
		return out
	}
	if t.PartHold != nil && *t.PartHold {
		out["deadlineAt"] = nil
		out["state"] = "PAUSED"
		return out
	}
	if t.EmergencyHold != nil && *t.EmergencyHold {
		out["deadlineAt"] = nil
		out["state"] = "PAUSED"
		if t.EmergencyPauseSec != nil {
			out["pausedMin"] = v1Round1(*t.EmergencyPauseSec / 60)
		}
		return out
	}
	var leftMin any
	if t.CreatedAtSimSec != nil {
		leftMin = v1Round1(limit - (st.SimClockSec-*t.CreatedAtSimSec)/60)
	}
	state := "ON_TRACK"
	if v, ok := leftMin.(float64); ok && v < 0 {
		state = "BREACHED"
	} else if risk != nil {
		state = "AT_RISK"
	}
	out["state"] = state
	out["leftMin"] = leftMin
	if risk != nil {
		out["expectedLateMin"] = v1Round1(risk.Late)
	}
	if t.EmergencyPauseSec != nil {
		out["pausedMin"] = v1Round1(*t.EmergencyPauseSec / 60)
	}
	return out
}

// v1CallView is callView() from server/integration/api.mjs:162-203. CRS data is
// owned by the calls route group; fields without a Go counterpart are simply
// omitted, exactly as Node omits absent optionals.
func v1CallView(t engine.OtoTask, st engine.State, clock v1Clock, risk *v1Risk) map[string]any {
	p := t.PartPlan
	cs := v1CallState(t, st.Notifications)
	enRoute := cs == "AWAITING_ACCEPT" || cs == "EN_ROUTE"
	numberOf := func(id string) string {
		for _, w := range st.Workers {
			if w.ID == id {
				return w.EmployeeNumber
			}
		}
		return ""
	}
	responseOf := func(id string) string {
		for i := len(st.Notifications) - 1; i >= 0; i-- {
			n := st.Notifications[i]
			if n.TaskID == t.ID && n.WorkerID == id {
				switch n.Status {
				case "SENT":
					return "PENDING"
				case "ACCEPTED":
					return "ACCEPTED"
				}
				return ""
			}
		}
		if cs == "AWAITING_ACCEPT" {
			return "PENDING"
		}
		return ""
	}

	out := map[string]any{
		"id":       t.ID,
		"state":    cs,
		"priority": t.Priority,
		"stand":    shortStandLabel(t.StandLabel),
		"standId":  t.StandID,
	}
	if t.ExternalRef != "" {
		out["externalRef"] = t.ExternalRef
	}
	if t.RequestID != "" {
		out["requestId"] = t.RequestID
	}
	aircraft := map[string]any{"type": t.AircraftType}
	if t.TailNumber != "" {
		aircraft["tail"] = t.TailNumber
	}
	if t.Flight != "" {
		aircraft["flight"] = t.Flight
	}
	out["aircraft"] = aircraft
	fault := map[string]any{}
	if t.FaultID != "" {
		fault["id"] = t.FaultID
	}
	name := t.DefectLabel
	if name == "" {
		name = t.CategoryLabel
	}
	fault["name"] = name
	if t.ATA != "" {
		fault["ata"] = t.ATA
	}
	fault["category"] = t.CategoryCode
	out["fault"] = fault
	out["sla"] = v1SLALevel(t, st, clock, risk)

	crew := make([]map[string]any, 0, len(t.Crew))
	for _, m := range t.Crew {
		item := map[string]any{
			"workerId": m.WorkerID, "name": m.WorkerName, "category": m.CategoryCode,
			"etaMin": m.EtaMinutes, "distanceM": m.DistanceMeters, "transport": m.VehicleLabel,
		}
		if no := numberOf(m.WorkerID); no != "" {
			item["employeeNumber"] = no
		}
		if r := responseOf(m.WorkerID); r != "" {
			item["response"] = r
		}
		if enRoute && t.StartedAtSimSec != nil {
			item["etaAt"] = clock.iso(*t.StartedAtSimSec + m.EtaMinutes*60)
		}
		crew = append(crew, item)
	}
	out["crew"] = crew

	required := make([]map[string]any, 0)
	if t.RequiredCrew != nil {
		for _, r := range *t.RequiredCrew {
			required = append(required, map[string]any{"category": r.CategoryCode, "count": r.Count})
		}
	}
	out["requiredCrew"] = required

	if t.Part != nil {
		part := map[string]any{"name": t.Part.Name}
		if p != nil {
			part["delivery"] = p.Mode
			if p.StoreLabel != "" {
				part["store"] = p.StoreLabel
			}
			if p.CourierID != "" {
				part["shuttle"] = p.CourierID
			}
			if p.CarrierWorkerID != "" {
				part["carriedBy"] = p.CarrierWorkerID
			}
			part["etaMin"] = p.PartEtaMin
			part["delivered"] = p.Delivered
			part["explanation"] = p.Explanation
		} else {
			part["delivery"] = nil
		}
		out["part"] = part
	}
	if t.WaitingReason != "" {
		out["waitingReason"] = t.WaitingReason
	}
	if t.Mel != "" {
		out["mel"] = t.Mel
	}
	if t.Mcc != nil {
		out["mcc"] = v1MccView(t, st, clock)
	}
	if t.Closure != "" {
		out["closure"] = t.Closure
	}

	times := map[string]any{"reportedAt": nil}
	reported := t.CreatedAtSimSec
	if t.ReportedAtSimSec != nil {
		reported = t.ReportedAtSimSec
	}
	if reported != nil {
		times["reportedAt"] = clock.iso(*reported)
	}
	if t.ArrivedAtSimSec != nil {
		times["arrivedAt"] = clock.iso(*t.ArrivedAtSimSec)
	}
	if t.WorkStartedAtSimSec != nil {
		times["workStartedAt"] = clock.iso(*t.WorkStartedAtSimSec)
	}
	if t.CompletedAtSimSec != nil {
		times["completedAt"] = clock.iso(*t.CompletedAtSimSec)
	}
	if t.CancelledAtSimSec != nil {
		times["cancelledAt"] = clock.iso(*t.CancelledAtSimSec)
	}
	out["times"] = times
	if t.CancelReason != "" {
		out["cancelReason"] = t.CancelReason
	}
	return out
}

func shortStandLabel(label string) string {
	label = strings.TrimSpace(label)
	if len(label) >= len("Стоянка") && strings.EqualFold(label[:len("Стоянка")], "Стоянка") {
		return strings.TrimSpace(label[len("Стоянка"):])
	}
	return label
}

func v1FindingBy(by string) string {
	switch by {
	case "auto":
		return "MODEL"
	case "timeout":
		return "TIMEOUT"
	case "desk":
		return "DESK"
	default:
		return "ENGINEER"
	}
}

func v1DecidedBy(by string) string {
	switch by {
	case "engineer":
		return "ENGINEER"
	case "timeout":
		return "TIMEOUT"
	case "regulation":
		return "REGULATION"
	default:
		return "MCC"
	}
}

// v1MccView mirrors mccView() in server/integration/api.mjs:133-148.
func v1MccView(t engine.OtoTask, st engine.State, clock v1Clock) map[string]any {
	m := t.Mcc
	if m == nil {
		return nil
	}
	out := map[string]any{"phase": m.Phase}
	if m.Finding != "" {
		out["finding"] = m.Finding
		out["findingBy"] = v1FindingBy(m.FindingBy)
		if m.FindingBy != "" && m.FindingBy != "auto" && m.FindingBy != "timeout" && m.FindingBy != "desk" {
			out["findingWorkerId"] = m.FindingBy
		}
		if m.FindingNote != "" {
			out["note"] = m.FindingNote
		}
		if m.FindingAtSimSec != nil {
			out["inspectedAt"] = clock.iso(*m.FindingAtSimSec)
		}
	}
	if m.Proposal != nil {
		out["proposal"] = map[string]any{"decision": m.Proposal.Decision, "reason": m.Proposal.Reason}
	}
	if m.Phase == "PENDING" && st.Regulation.MccDecisionSec > 0 {
		left := math.Max(0, math.Round(st.Regulation.MccDecisionSec-m.WaitSec))
		out["decisionLeftSec"] = int(left)
	}
	if m.Decision != "" {
		decidedBy := v1DecidedBy(m.DecidedBy)
		out["decision"] = m.Decision
		out["decidedBy"] = decidedBy
		if decidedBy == "MCC" {
			out["decidedByLogin"] = m.DecidedBy
		}
		if m.DecidedAtSimSec != nil {
			out["decidedAt"] = clock.iso(*m.DecidedAtSimSec)
		}
	}
	if m.Comment != "" {
		out["comment"] = m.Comment
	}
	if m.Decision == "DEFER" {
		procedures := map[string]any{"m": false, "o": false}
		if m.Procedures != nil {
			procedures = map[string]any{"m": m.Procedures.M, "o": m.Procedures.O}
		}
		var mel any
		if t.Mel != "" {
			mel = t.Mel
		}
		var dueAt any
		if m.DueAtMs != nil {
			dueAt = v1ISO(*m.DueAtMs)
		}
		placard := false
		if m.Placard != nil {
			placard = *m.Placard
		}
		out["deferral"] = map[string]any{
			"melRef": m.MelRef, "mel": mel, "dueAt": dueAt,
			"procedures": procedures, "placard": placard,
		}
	}
	return out
}

// v1TimelineRow is the merged journal row from server/timeline.mjs before the
// integration JSON view renames ts/summary to at/text.
type v1TimelineRow struct {
	TS      int64
	Order   int
	ID      int64
	Kind    string
	Actor   string
	Role    string
	Type    string
	Summary string
	SimSec  *float64
	Device  string
	DevName string
	Data    map[string]any
}

// v1JournalMerge mirrors mergeTimeline(): per-kind limits, ts/since filtering,
// an actor filter over every kind, newest first, decision→command→event on a
// timestamp tie, then id desc.
func (d *deps) v1JournalMerge(code string, limit int, since int64, kinds map[string]bool, actor string) []v1TimelineRow {
	rows := make([]v1TimelineRow, 0)
	if d.Store == nil {
		return rows
	}
	keep := func(kind string, ts int64, rowActor string) bool {
		if !kinds[kind] || ts <= since {
			return false
		}
		return actor == "" || rowActor == actor
	}
	if kinds["command"] {
		list, _ := d.Store.ListCommands(code, limit)
		for _, c := range list {
			if !keep("command", c.TS, c.Actor) {
				continue
			}
			payload := map[string]any{}
			_ = json.Unmarshal(c.Payload, &payload)
			sim := c.SimSec
			row := v1TimelineRow{
				TS: c.TS, Order: 1, ID: c.ID, Kind: "command", Actor: c.Actor,
				Role: c.Role, Type: c.Type, SimSec: &sim,
				Summary: v1CommandText(c.Type, payload), Data: payload,
			}
			if dev, ok := payload["device"].(string); ok {
				row.Device = dev
			}
			if name, ok := payload["deviceName"].(string); ok {
				row.DevName = name
			}
			rows = append(rows, row)
		}
	}
	if kinds["decision"] {
		list, _ := d.Store.ListDecisions(code, limit)
		for _, dec := range list {
			if !keep("decision", dec.TS, "system") {
				continue
			}
			sim := dec.SimSec
			data := map[string]any{
				"taskId": dec.TaskID, "stand": dec.Stand, "priority": dec.Priority,
				"etaMin": dec.EtaMin, "intuitiveEtaMin": dec.IntuitiveEtaMin,
				"auditOk": dec.AuditOK, "algoDurationMs": nil, "crew": nil,
			}
			var detail map[string]any
			if len(dec.Data) > 0 {
				_ = json.Unmarshal(dec.Data, &detail)
			}
			algo := v1AlgoDurationMs(detail)
			if algo != nil {
				data["algoDurationMs"] = *algo
			}
			if detail != nil {
				if crew, ok := detail["crew"]; ok {
					data["crew"] = crew
				}
			}
			rows = append(rows, v1TimelineRow{
				TS: dec.TS, Order: 0, ID: dec.ID, Kind: "decision", Actor: "system",
				Type: "DECISION", SimSec: &sim,
				Summary: v1DecisionText(dec, algo), Data: data,
			})
		}
	}
	if kinds["event"] {
		list, _ := d.Store.ListEvents(code, limit)
		for _, ev := range list {
			if !keep("event", ev.TS, ev.Actor) {
				continue
			}
			var payload map[string]any
			if len(ev.Data) > 0 {
				_ = json.Unmarshal(ev.Data, &payload)
			}
			// Node's integration journal has no viewer, so canSeeIp is false
			// and redactEvents drops the operator IP (app.mjs:749-751,767).
			if payload != nil {
				delete(payload, "ip")
			}
			var data map[string]any
			if payload != nil {
				data = payload
			}
			rows = append(rows, v1TimelineRow{
				TS: ev.TS, Order: 2, ID: ev.ID, Kind: "event", Actor: ev.Actor,
				Type: ev.Type, Summary: v1EventText(ev.Type, payload), Data: data,
			})
		}
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].TS != rows[j].TS {
			return rows[i].TS > rows[j].TS
		}
		if rows[i].Order != rows[j].Order {
			return rows[i].Order < rows[j].Order
		}
		return rows[i].ID > rows[j].ID
	})
	if len(rows) > limit {
		rows = rows[:limit]
	}
	return rows
}

// v1JournalRows is the JSON shape from journalOf(): at/text plus the raw row
// fields, model seconds removed recursively.
func (d *deps) v1JournalRows(r *http.Request, code string, limit int, since int64, kinds map[string]bool, actor string) []map[string]any {
	rows := d.v1JournalMerge(code, limit, since, kinds, actor)
	out := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		item := map[string]any{
			"at": v1ISO(row.TS), "text": row.Summary, "kind": row.Kind,
			"id": row.ID, "actor": row.Actor, "type": row.Type,
		}
		if row.Role != "" {
			item["role"] = row.Role
		}
		if row.Device != "" {
			item["device"] = row.Device
		}
		if row.DevName != "" {
			item["deviceName"] = row.DevName
		}
		if row.Data != nil {
			item["data"] = v1WithoutSimTime(row.Data)
		}
		out = append(out, item)
	}
	return out
}

// v1TimelineRawJSON is the raw mergeTimeline row used by NDJSON
// (timeline.mjs toTimelineRow, returned as-is by journalOf).
func v1TimelineRawJSON(row v1TimelineRow) map[string]any {
	out := map[string]any{
		"kind": row.Kind, "id": row.ID, "ts": row.TS, "time": v1ISO(row.TS),
	}
	switch row.Kind {
	case "command":
		out["simSec"] = row.SimSec
		out["actor"] = row.Actor
		if row.Role != "" {
			out["role"] = row.Role
		}
		out["type"] = row.Type
		if row.Device != "" {
			out["device"] = row.Device
		}
		if row.DevName != "" {
			out["deviceName"] = row.DevName
		}
	case "decision":
		out["simSec"] = row.SimSec
		out["actor"] = "system"
		out["type"] = "DECISION"
	case "event":
		out["actor"] = row.Actor
		out["type"] = row.Type
	}
	out["summary"] = row.Summary
	if row.Data != nil {
		out["data"] = row.Data
	}
	return out
}

func v1AlgoDurationMs(detail map[string]any) *float64 {
	if detail == nil {
		return nil
	}
	if stat, ok := detail["stat"].(map[string]any); ok {
		if v, ok := stat["algoDurationMs"].(float64); ok {
			return &v
		}
	}
	if v, ok := detail["algoDurationMs"].(float64); ok {
		return &v
	}
	return nil
}

func v1DecisionText(dec store.Decision, algo *float64) string {
	text := fmt.Sprintf("Назначение %s (%s, %s): %s мин, «на глаз» %s мин",
		dec.TaskID, emptyDash(dec.Stand), emptyDash(dec.Priority), fmtNum(dec.EtaMin), fmtNum(dec.IntuitiveEtaMin))
	if algo != nil {
		text += fmt.Sprintf(" · алгос: %s мс", fmtNum(*algo))
	}
	if !dec.AuditOK {
		text += " · аудит: нарушение"
	} else {
		text += " · аудит пройден"
	}
	return text
}

func emptyDash(v string) string {
	if v == "" {
		return "?"
	}
	return v
}

func fmtNum(v float64) string {
	return strings.TrimSuffix(strings.TrimSuffix(fmt.Sprintf("%.1f", v), "0"), ".")
}

var v1WeatherRU = map[string]string{
	"CLEAR": "ясно", "RAIN": "дождь", "BLIZZARD": "метель", "ICE": "гололёд", "FOG": "туман",
}

var v1MccFindingRU = map[string]string{
	"CONFIRMED": "дефект подтверждён", "AOG": "вылет невозможен (AOG)", "NOT_CONFIRMED": "дефект не подтвердился",
}

var v1MccDecisionRU = map[string]string{
	"RECTIFY": "устранить", "DEFER": "отложить по MEL", "AOG": "AOG — борт на земле", "NO_FAULT": "дефект не подтвердился",
}

var v1EmergencyKindRU = map[string]string{
	"AIR": "воздушная опасность", "FIRE": "пожар или разлив", "BOMB": "подозрительный предмет", "STORM": "гроза, шквал",
}

var v1EmergencyZoneRU = map[string]string{
	"ALL": "весь аэродром", "NORTH": "северный комплекс", "SOUTH": "южный комплекс",
}

var v1SeatRU = map[string]string{"SHIFT_LEAD": "начальник смены", "DISPATCHER": "диспетчер"}

func v1AnyMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

func v1AnyList(v any) []any {
	list, _ := v.([]any)
	return list
}

func v1Str(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case bool:
		if x {
			return "true"
		}
		return "false"
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	default:
		return fmt.Sprint(x)
	}
}

func v1Or(v any, fallback string) string {
	if v == nil {
		return fallback
	}
	return v1Str(v)
}

func v1FirstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

func v1AnyStringList(v any) []string {
	raw := v1AnyList(v)
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		out = append(out, v1Str(item))
	}
	return out
}

// v1CommandText ports COMMAND_TEXT from server/timeline.mjs:12-68.
func v1CommandText(typ string, payload map[string]any) string {
	switch typ {
	case "CREATE_CALL":
		task := v1AnyMap(payload["task"])
		stand := v1Or(task["standLabel"], v1Or(task["standId"], "?"))
		text := "Вызов: " + stand + " · " + v1Str(task["priority"]) + " · " + v1Or(task["defectLabel"], v1Str(task["categoryCode"]))
		return strings.TrimSuffix(text, " · ")
	case "SUBMIT_REQUEST":
		req := v1AnyMap(payload["request"])
		return fmt.Sprintf("Заявка (%s): %s · %s",
			v1Or(req["source"], "?"), v1Or(req["standLabel"], "?"), v1Str(req["text"]))
	case "REJECT_REQUEST":
		return fmt.Sprintf("Заявка %s отклонена: %s", v1Str(payload["requestId"]), v1Str(payload["reason"]))
	case "CANCEL_CALL":
		text := "Отмена вызова " + v1Str(payload["taskId"])
		if reason := v1Str(payload["reason"]); reason != "" {
			text += ": " + reason
		}
		return text
	case "SET_PRIORITY":
		suffix := ""
		switch v1Str(payload["by"]) {
		case "ENGINEER":
			suffix = " (инженер)"
		case "MCC":
			suffix = " (MCC)"
		}
		return fmt.Sprintf("Приоритет вызова %s: %s%s", v1Str(payload["taskId"]), v1Str(payload["priority"]), suffix)
	case "MCC_FINDING":
		finding := v1Or(payload["finding"], "?")
		if label, ok := v1MccFindingRU[finding]; ok {
			finding = label
		}
		text := fmt.Sprintf("Осмотр %s: %s", v1Str(payload["taskId"]), finding)
		if note := v1Str(payload["note"]); note != "" {
			text += " — " + note
		}
		return text
	case "MCC_DECISION":
		decision := v1Or(payload["decision"], "?")
		label := decision
		if ru, ok := v1MccDecisionRU[decision]; ok {
			label = ru
		}
		text := fmt.Sprintf("Решение MCC по %s: %s", v1Str(payload["taskId"]), label)
		if decision == "DEFER" {
			if ref := v1Str(payload["melRef"]); ref != "" {
				text += ", " + ref
			}
			if due := v1Str(payload["dueDays"]); due != "" {
				text += ", срок " + due + " сут"
			}
			if placard, _ := payload["placard"].(bool); placard {
				text += ", плакард"
			}
		}
		if comment := v1Str(payload["comment"]); comment != "" {
			text += " (" + comment + ")"
		}
		return text
	case "PROMOTE_AOG":
		return "Вызов " + v1Str(payload["taskId"]) + " повышен до AOG"
	case "RESPOND":
		accept, _ := payload["accept"].(bool)
		if accept {
			return "Принял вызов " + v1Str(payload["notificationId"])
		}
		return "Отказался от вызова " + v1Str(payload["notificationId"])
	case "WITHDRAW":
		text := "Снялся с вызова " + v1Str(payload["notificationId"])
		if reason := v1Str(payload["reason"]); reason != "" {
			text += ": " + reason
		}
		return text
	case "MANUAL_ASSIGN":
		return fmt.Sprintf("Ручное назначение %s на %s", v1Str(payload["workerId"]), v1Str(payload["taskId"]))
	case "APPROVE_CREW":
		ids := v1AnyStringList(payload["workerIds"])
		if len(ids) > 0 {
			text := fmt.Sprintf("Бригада на %s одобрена", v1Str(payload["taskId"]))
			if edited, _ := payload["edited"].(bool); edited {
				text += " с правками"
			}
			return text + ": " + strings.Join(ids, ", ")
		}
		return "Вызов " + v1Str(payload["taskId"]) + " отдан системе"
	case "UNASSIGN":
		text := fmt.Sprintf("Снят %s с %s", v1Str(payload["workerId"]), v1Str(payload["taskId"]))
		if reason := v1Str(payload["reason"]); reason != "" {
			text += ": " + reason
		}
		return text
	case "ADD_CLOSURE":
		kind := ""
		switch v1Str(payload["for"]) {
		case "VEHICLE":
			kind = " для транспорта"
		case "WALK":
			kind = " для пеших"
		}
		text := fmt.Sprintf("Закрыто%s: %s (%s)", kind, v1Str(payload["label"]), v1Str(payload["reason"]))
		if duration := v1Str(payload["durationMin"]); duration != "" {
			text += ", на " + duration + " мин"
		}
		return text
	case "CLEAR_CLOSURE":
		return "Открыто закрытие " + v1Str(payload["id"])
	case "DECLARE_EMERGENCY":
		kind := v1Or(payload["kind"], "?")
		if ru, ok := v1EmergencyKindRU[kind]; ok {
			kind = ru
		}
		zoneRaw := v1AnyMap(payload["zone"])
		zoneKind := v1Str(zoneRaw["kind"])
		zone := zoneKind
		if ru, ok := v1EmergencyZoneRU[zoneKind]; ok {
			zone = ru
		} else {
			radius := 0.0
			if v, ok := zoneRaw["radiusM"].(float64); ok {
				radius = v
			}
			zone = fmt.Sprintf("радиус %d м", int(math.Round(radius)))
		}
		text := fmt.Sprintf("ЧС объявлена: %s, %s", kind, zone)
		if reason := v1Str(payload["reason"]); reason != "" {
			text += " (" + reason + ")"
		}
		return text
	case "CLEAR_EMERGENCY":
		return "Отбой ЧС"
	case "EMERGENCY_ACK":
		if sheltered, _ := payload["sheltered"].(bool); sheltered {
			return "Отметился: в укрытии"
		}
		return "Получил сигнал ЧС, идёт в укрытие"
	case "CASCADE_DECISION":
		verb := "Отклонено"
		if approve, _ := payload["approve"].(bool); approve {
			verb = "Подтверждено"
		}
		return fmt.Sprintf("%s снятие %s ради вызова %s", verb, v1Str(payload["workerId"]), v1Str(payload["taskId"]))
	case "UPDATE_WORKER":
		return "Изменён сотрудник " + v1Str(payload["workerId"])
	case "MOVE_WORKER":
		return "Сотрудник " + v1Str(payload["workerId"]) + " перемещён"
	case "ADD_WORKER":
		worker := v1AnyMap(payload["worker"])
		name := strings.Join([]string{
			v1Str(worker["lastName"]), v1Str(worker["firstName"]), v1Str(worker["middleName"]),
		}, " ")
		name = strings.Join(strings.Fields(name), " ")
		cat := v1Or(worker["categoryCode"], "?")
		if pos := v1Str(worker["position"]); pos != "" {
			cat += ", " + pos
		}
		return fmt.Sprintf("Принят на смену: %s (%s)", name, cat)
	case "REMOVE_WORKER":
		return "Снят со смены " + v1Str(payload["workerId"])
	case "SET_REGULATION":
		reg := v1AnyMap(payload["regulation"])
		if len(reg) > 0 {
			parts := make([]string, 0, len(reg))
			for k, v := range reg {
				parts = append(parts, fmt.Sprintf("%s = %s", k, v1Str(v)))
			}
			sort.Strings(parts)
			return "Регламент: " + strings.Join(parts, ", ")
		}
		return "Регламент"
	case "SET_FAULT_CATALOG":
		patch := v1AnyMap(payload["patch"])
		parts := make([]string, 0, len(patch))
		for k, v := range patch {
			var shown string
			if list, ok := v.([]any); ok {
				items := make([]string, 0, len(list))
				for _, raw := range list {
					row := v1AnyMap(raw)
					items = append(items, v1Str(row["categoryCode"])+"×"+v1Str(row["count"]))
				}
				shown = strings.Join(items, "+")
			} else if v == nil {
				shown = "нет"
			} else if m, ok := v.(map[string]any); ok {
				if name := v1Str(m["name"]); name != "" {
					shown = name
				} else if raw, err := json.Marshal(m); err == nil {
					shown = string(raw)
				} else {
					shown = "{}"
				}
			} else {
				shown = v1Str(v)
			}
			parts = append(parts, k+" = "+shown)
		}
		sort.Strings(parts)
		return fmt.Sprintf("Каталог, позиция %s: %s", v1Str(payload["faultId"]), strings.Join(parts, ", "))
	case "ADD_FAULT":
		fault := v1AnyMap(payload["fault"])
		return fmt.Sprintf("Добавлен тип неисправности: %s (ATA %s)", v1Or(fault["name"], v1Or(fault["id"], "?")), v1Or(fault["ata"], "?"))
	case "REMOVE_FAULT":
		return "Убрана позиция каталога " + v1Str(payload["faultId"])
	case "RESET_FAULT_CATALOG":
		if id := v1Str(payload["faultId"]); id != "" {
			return "Сброшена позиция каталога " + id
		}
		return "Каталог сброшен к исходному"
	case "SET_TASK_REQUIRED_CREW":
		items := make([]string, 0)
		for _, raw := range v1AnyList(payload["requiredCrew"]) {
			row := v1AnyMap(raw)
			items = append(items, v1Str(row["categoryCode"])+"×"+v1Str(row["count"]))
		}
		text := fmt.Sprintf("Состав вызова %s: %s", v1Str(payload["taskId"]), strings.Join(items, " + "))
		if rebuild, _ := payload["rebuild"].(bool); rebuild {
			text += ", бригада пересобрана"
		}
		return text
	case "PLACE_PHANTOM":
		x, _ := payload["x"].(float64)
		y, _ := payload["y"].(float64)
		return fmt.Sprintf("Борт вне стоянки: точка %s, %s (%s)",
			v1Str(math.Round(x*10)/10), v1Str(math.Round(y*10)/10), v1Or(payload["aircraftType"], "?"))
	case "REMOVE_PHANTOM":
		return "Убрана точка борта вне стоянки " + v1Str(payload["id"])
	case "CONFIGURE_SHIFT":
		return fmt.Sprintf("Состав смены: B1 %s, B2 %s, A %s, машин %s",
			v1Str(payload["b1"]), v1Str(payload["b2"]), v1Str(payload["catA"]), v1Str(payload["vehicles"]))
	case "SET_VEHICLE_PARK":
		items := make([]string, 0)
		for _, raw := range v1AnyList(payload["parkings"]) {
			p := v1AnyMap(raw)
			text := v1Str(p["id"]) + ": машин " + v1Or(p["capacity"], "—")
			if kinds, ok := p["kinds"].(map[string]any); ok && kinds != nil {
				pairs := make([]string, 0, len(kinds))
				keys := make([]string, 0, len(kinds))
				for k := range kinds {
					keys = append(keys, k)
				}
				sort.Strings(keys)
				for _, k := range keys {
					pairs = append(pairs, k+" "+v1Str(kinds[k]))
				}
				text += ", спецтехника " + strings.Join(pairs, ", ")
			}
			items = append(items, text)
		}
		return "Парк смены: " + strings.Join(items, "; ")
	case "RUN_SCENARIO":
		return "Сценарий " + v1Str(payload["scenarioId"])
	case "SET_WEATHER":
		mode := v1Str(payload["mode"])
		if label, ok := v1WeatherRU[mode]; ok {
			mode = label
		}
		text := "Погода: " + mode
		if src := v1Str(payload["source"]); src != "" {
			text += " (" + src + ")"
		}
		return text
	case "FINISH_WORK":
		return "Бригада доложила об окончании работ по " + v1Str(payload["taskId"])
	case "APPROVE_COMPLETION":
		return fmt.Sprintf("Закрытие вызова %s одобрено (%s), оформлен CRS", v1Str(payload["taskId"]), v1Or(payload["by"], "диспетчер"))
	case "REJECT_COMPLETION":
		return fmt.Sprintf("Закрытие вызова %s отклонено: %s", v1Str(payload["taskId"]), v1Str(payload["reason"]))
	case "SET_SPEED":
		return "Скорость ×" + v1Str(payload["speed"])
	case "SET_PAUSED":
		if paused, _ := payload["paused"].(bool); paused {
			return "Пауза"
		}
		return "Продолжить"
	case "SET_AIRFIELD":
		return "Схема аэродрома: " + v1Str(payload["mode"])
	default:
		return typ
	}
}

// v1EventText ports EVENT_TEXT from server/timeline.mjs:70-81.
func v1EventText(typ string, payload map[string]any) string {
	switch typ {
	case "login":
		text := "Вход (" + v1Str(payload["role"]) + ")"
		if device := v1Str(payload["device"]); device != "" {
			text += " с устройства #" + device
			if name := v1Str(payload["deviceName"]); name != "" {
				text += " · " + name
			}
		}
		return text
	case "login_failed":
		text := "Неудачный вход"
		if reason := v1Str(payload["reason"]); reason != "" {
			text += ": " + reason
		}
		return text
	case "role_switched":
		return fmt.Sprintf("Рабочее место: %s → %s", v1Seat(v1Str(payload["from"])), v1Seat(v1Str(payload["to"])))
	case "connect":
		return "Подключился (" + v1Str(payload["role"]) + ")"
	case "disconnect":
		return "Отключился (" + v1Str(payload["role"]) + ")"
	case "command_rejected":
		return fmt.Sprintf("Команда %s отклонена: %s", v1Or(payload["type"], "?"), v1Str(payload["code"]))
	case "command_failed":
		return fmt.Sprintf("Команда %s не выполнена ядром", v1Or(payload["type"], "?"))
	case "aog_no_reply":
		return "AOG: нет ответа инженера"
	case "track_error":
		return fmt.Sprintf("Ошибка приёма данных: %s (%s)", v1Or(payload["obj"], ""), v1Or(payload["reason"], "некорректная точка"))
	case "track_fix":
		applied, _ := payload["applied"].(bool)
		if applied {
			return "Геопозиция " + v1Str(payload["obj"]) + ": принята"
		}
		return "Геопозиция " + v1Str(payload["obj"]) + ": отклонена"
	case "route_recalculated":
		worker := v1FirstNonEmpty(v1Str(payload["workerName"]), v1Str(payload["workerId"]), "сотрудник")
		stand := v1FirstNonEmpty(v1Str(payload["standLabel"]), v1Str(payload["standId"]), "стоянка")
		text := fmt.Sprintf("Пересчёт маршрута: %s → %s", worker, stand)
		if reason := v1Str(payload["reason"]); reason != "" {
			text += " (" + reason + ")"
		}
		return text
	case "candidates_computed":
		durationSec := ""
		if v, ok := payload["durationSec"]; ok {
			durationSec = v1Str(v)
		} else if ms, ok := payload["durationMs"].(float64); ok {
			durationSec = v1Str(math.Round(ms/1000*10000) / 10000)
		} else {
			durationSec = "0"
		}
		return fmt.Sprintf("Формирование списка кандидатов по вызову %s (%s): %s канд., затраченное время %s с (%s мс)",
			v1Str(payload["taskId"]), v1Str(payload["stand"]), v1Or(payload["candidatesCount"], "?"),
			durationSec, v1Or(payload["durationMs"], "?"))
	case "sla_risk_warning":
		text := fmt.Sprintf("Предупреждение риска SLA: вызов %s на %s (осталось %s мин)",
			v1Str(payload["taskId"]), v1FirstNonEmpty(v1Str(payload["standLabel"]), v1Str(payload["standId"])), v1FmtNum(payload["slaLeftMin"]))
		if alt := v1Str(payload["alternativeWorkerName"]); alt != "" {
			text += ", успевает резерв: " + alt
		}
		return text
	case "sla_breached":
		return fmt.Sprintf("Нарушение норматива SLA: вызов %s на %s превысил 15 мин",
			v1Str(payload["taskId"]), v1FirstNonEmpty(v1Str(payload["standLabel"]), v1Str(payload["standId"])))
	case "gps_lost":
		return fmt.Sprintf("Потеря сигнала GPS: %s (%s)",
			v1FirstNonEmpty(v1Str(payload["workerName"]), v1Str(payload["workerId"]), "сотрудник"),
			v1FirstNonEmpty(v1Str(payload["reason"]), "нет отсчетов"))
	case "gps_recovered":
		return fmt.Sprintf("Восстановление сигнала GPS: %s (точность %s м)",
			v1FirstNonEmpty(v1Str(payload["workerName"]), v1Str(payload["workerId"]), "сотрудник"),
			v1Or(payload["accuracyM"], "10"))
	case "fsm_transition_blocked":
		return fmt.Sprintf("Блокировка перехода FSM: вызов %s (%s → %s): %s",
			v1Str(payload["taskId"]), v1Str(payload["from"]), v1Str(payload["to"]),
			v1FirstNonEmpty(v1Str(payload["reason"]), "запрещено"))
	case "priority_changed":
		text := fmt.Sprintf("Приоритет вызова %s: %s → %s", v1Str(payload["taskId"]), v1Str(payload["from"]), v1Str(payload["to"]))
		switch v1Str(payload["by"]) {
		case "ENGINEER":
			text += " (инженер"
			if name := v1Str(payload["workerName"]); name != "" {
				text += " " + name
			}
			text += ")"
		case "MCC":
			text += " (решение MCC)"
		default:
			text += " (диспетчер)"
		}
		return text
	case "shift_resumed":
		return "Смена продолжена с закрытой " + v1Str(payload["from"])
	case "room_opened":
		return "Смена открыта"
	case "room_closed":
		return "Смена закрыта: " + v1Or(payload["reason"], "")
	case "shift_started":
		return "Смена запущена"
	case "shift_restored":
		simSec := 0.0
		if v, ok := payload["simSec"].(float64); ok {
			simSec = v
		}
		return fmt.Sprintf("Смена восстановлена со снимка (%d с)", int(math.Round(simSec)))
	case "shift_restore_failed":
		return "Снимок смены не прочитан"
	default:
		return typ
	}
}

func v1Seat(role string) string {
	if label, ok := v1SeatRU[role]; ok {
		return label
	}
	return "диспетчер"
}

func v1FmtNum(v any) string {
	if n, ok := v.(float64); ok {
		return v1Str(math.Round(n*10) / 10)
	}
	if v == nil {
		return "?"
	}
	return v1Str(v)
}

var v1AuditKindRU = map[string]string{
	"command": "Команда", "decision": "Решение назначения", "event": "Служебное событие",
}

var v1AuditRoleRU = map[string]string{
	"DISPATCHER": "Диспетчер", "SHIFT_LEAD": "Начальник смены",
	"ENGINEER": "Инженер", "REPORTER": "Заявитель",
}

var v1AuditEventRU = map[string]string{
	"route_recalculated": "Пересчёт маршрута", "route_via_stops": "Маршрут через промежуточные точки (2 точки)",
	"data_discrepancy": "Рассогласование данных (п. 6.2.1)", "process_anomaly": "Аномалия процесса (п. 6.2.1)",
	"sla_risk_warning": "Предупреждение риска SLA", "sla_breached": "Нарушение норматива SLA",
	"gps_lost": "Потеря сигнала GPS", "gps_recovered": "Восстановление сигнала GPS",
	"fsm_transition_blocked": "Блокировка перехода FSM", "track_fix": "Приём геопозиции",
	"track_error": "Ошибка приёма данных", "candidates_computed": "Формирование списка кандидатов",
	"candidate_list": "Формирование списка кандидатов", "DECISION": "Назначение исполнителя",
	"CREATE_CALL": "Создание вызова", "RESPOND": "Принятие наряда", "WITHDRAW": "Снятие исполнителя",
	"SUBMIT_REQUEST": "Регистрация замечания", "REJECT_REQUEST": "Отклонение замечания",
	"CANCEL_CALL": "Отмена вызова", "SET_PRIORITY": "Смена приоритета", "MANUAL_ASSIGN": "Ручное назначение",
	"APPROVE_CREW": "Утверждение бригады", "UNASSIGN": "Снятие исполнителя",
	"CASCADE_DECISION": "Каскадное решение", "MCC_DECISION": "Решение MCC", "MCC_FINDING": "Результат осмотра",
	"FINISH_WORK": "Завершение работ", "APPROVE_COMPLETION": "Оформление CRS",
	"REJECT_COMPLETION": "Отклонение закрытия", "DECLARE_EMERGENCY": "Объявление ЧС",
	"CLEAR_EMERGENCY": "Отбой ЧС", "EMERGENCY_ACK": "Подтверждение ЧС",
	"ADD_CLOSURE": "Закрытие участка аэродрома", "CLEAR_CLOSURE": "Открытие участка аэродрома",
	"login": "Вход в систему", "login_failed": "Ошибка авторизации", "connect": "Подключение устройства",
	"disconnect": "Отключение устройства", "command_rejected": "Команда отклонена",
	"command_failed": "Сбой выполнения команды", "shift_started": "Запуск смены",
	"shift_resumed": "Возобновление смены", "room_opened": "Открытие смены", "room_closed": "Закрытие смены",
	"room_reopened": "Поднятие смены",
}

// v1JournalCSV is the Node timelineCsv() export (timeline.mjs:200-220): BOM,
// semicolon separator, nine localized columns, chronological order and Excel
// formula escaping.
func v1JournalCSV(rows []v1TimelineRow) string {
	sorted := append([]v1TimelineRow(nil), rows...)
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].TS != sorted[j].TS {
			return sorted[i].TS < sorted[j].TS
		}
		return sorted[i].ID < sorted[j].ID
	})
	var b strings.Builder
	b.WriteString("\uFEFF")
	b.WriteString("Время (UTC с мс);Категория;Инициатор;Роль;Событие;Время смены (сек);Время формирования кандидатов (мс);Описание;Параметры\r\n")
	for _, row := range sorted {
		role := ""
		if row.Role != "" {
			role = v1AuditRoleRU[row.Role]
			if role == "" {
				role = row.Role
			}
		}
		event := v1AuditEventRU[row.Type]
		if event == "" {
			event = row.Type
		}
		sim := any("")
		if row.SimSec != nil {
			sim = int64(math.Round(*row.SimSec))
		}
		candMs := any("")
		if row.Data != nil {
			if v, ok := row.Data["durationMs"].(float64); ok {
				candMs = v1Round2(v)
			} else if stat, ok := row.Data["stat"].(map[string]any); ok {
				if v, ok := stat["algoDurationMs"].(float64); ok {
					candMs = v1Round2(v)
				}
			}
		}
		var params any = ""
		if row.Data != nil {
			params = row.Data
		}
		cells := []any{
			v1ISO(row.TS), v1AuditKindRU[row.Kind], row.Actor, role, event,
			sim, candMs, row.Summary, params,
		}
		for i, cell := range cells {
			if i > 0 {
				b.WriteString(";")
			}
			b.WriteString(v1CSVCell(cell))
		}
		b.WriteString("\r\n")
	}
	return b.String()
}

func v1Round2(v float64) float64 { return math.Round(v*100) / 100 }

func v1CSVCell(v any) string {
	var s string
	switch x := v.(type) {
	case nil:
		s = ""
	case string:
		s = x
	default:
		raw, err := json.Marshal(x)
		if err != nil {
			s = fmt.Sprint(x)
		} else {
			s = string(raw)
		}
	}
	if len(s) > 2000 {
		s = s[:2000] + "…"
	}
	if strings.HasPrefix(s, "=") || strings.HasPrefix(s, "+") || strings.HasPrefix(s, "-") || strings.HasPrefix(s, "@") {
		s = "'" + s
	}
	if strings.ContainsAny(s, "\",;\n\r") {
		s = `"` + strings.ReplaceAll(s, `"`, `""`) + `"`
	}
	return s
}

// v1RegulationParams mirrors ShiftEngine.regulationParams() and REGULATION_PARAMS
// from src/services/regulation.ts.
func v1RegulationParams() []map[string]any {
	num := func(key, label string, min, max, step float64, unit string) map[string]any {
		return map[string]any{"key": key, "kind": "number", "label": label, "min": min, "max": max, "step": step, "unit": unit}
	}
	boolean := func(key, label string) map[string]any {
		return map[string]any{"key": key, "kind": "bool", "label": label}
	}
	choice := func(key, label string, options ...[2]string) map[string]any {
		opts := make([]map[string]any, 0, len(options))
		for _, o := range options {
			opts = append(opts, map[string]any{"id": o[0], "label": o[1]})
		}
		return map[string]any{"key": key, "kind": "choice", "label": label, "options": opts}
	}
	return []map[string]any{
		num("slaMinutes", "Норматив прибытия бригады", 5, 60, 1, "мин"),
		choice("priorityMode", "Что важнее при нехватке людей", [2]string{"AOG_FIRST", "Сначала AOG"}, [2]string{"SLA_FIRST", "Сначала норматив"}),
		num("slaWarnMin", "Предупреждать заранее", 1, 15, 1, "мин"),
		boolean("cascade", "Критичный вызов снимает с плановой работы"),
		boolean("cascadeConfirm", "Снимать только с подтверждения начальника смены"),
		boolean("cascadeDispatched", "Разворачивать бригаду в пути при AOG"),
		boolean("minDistanceWithinSla", "Оптимизация пробега техники внутри SLA"),
		boolean("requireCloseApproval", "Подтверждение закрытия работ (CRS)"),
		boolean("disableMovement", "Отключение перемещения"),
		num("preemptAogScore", "Порог критичности AOG для снятия", 1, 20, 0.5, ""),
		num("preemptUrgentScore", "Порог для срочного вызова", 1, 20, 0.5, ""),
		num("preemptLowMax", "Какую работу можно прервать", 0.5, 5, 0.5, ""),
		num("preemptAlmostDone", "Не прерывать почти законченное", 0.1, 1, 0.05, ""),

		num("replySec", "Ожидание ответа на обычный вызов", 20, 300, 5, "с"),
		num("aogReplySec", "Ожидание ответа на AOG", 10, 120, 5, "с"),
		num("anomalyQueueMin", "Аномалия: вызов в очереди", 3, 60, 1, "мин"),
		num("anomalyReplySec", "Аномалия: инженер не отвечает", 20, 300, 10, "с"),
		num("anomalyRouteStallSec", "Аномалия: остаток пути не тает", 20, 600, 10, "с"),
		num("anomalyGpsLostSec", "Аномалия: GPS потерян", 15, 300, 5, "с"),
		num("declineCooldownMin", "Пауза после отказа", 0, 30, 1, "мин"),
		num("autoAckMinSec", "Симуляция: ответ инженера не раньше", 1, 120, 1, "с"),
		num("autoAckMaxSec", "Симуляция: ответ инженера не позже", 1, 240, 1, "с"),

		choice("dispatchMode", "Режим работы", [2]string{"AUTO", "Автомат"}, [2]string{"SEMI", "Полуавтомат"}),
		choice("algorithm", "Алгоритм назначения",
			[2]string{"GLOBAL", "LineOps"}, [2]string{"GREEDY", "Жадный по графу"},
			[2]string{"DIRECT", "Ближайший по прямой"}, [2]string{"ZONE", "Зоны ответственности"},
			[2]string{"FIFO", "По очереди (FIFO)"}),
		boolean("queueAwareSla", "Учитывать, сколько вызов уже ждёт"),
		num("overdueWeight", "Штраф за опоздание", 0, 2, 0.05, ""),
		boolean("preferExactCategory", "Сначала точная квалификация"),
		boolean("fatigueTieBreak", "Ротация при равном времени"),
		boolean("lookahead", "Резерв за заканчивающим рядом"),
		boolean("reassign", "Переброска в пути"),
		num("reassignGainMin", "Выигрыш для переброски", 0.5, 10, 0.5, "мин"),
		num("reassignGainTightMin", "Выигрыш, когда норматив под угрозой", 0.5, 10, 0.5, "мин"),
		boolean("reposition", "Перестановка в простое"),
		num("repositionGainMin", "Когда переставлять", 1, 20, 1, "мин"),

		num("walkKmH", "Скорость пешком", 3, 7, 0.1, "км/ч"),
		num("vehicleKmH", "Скорость машины по перрону", 10, 40, 1, "км/ч"),
		num("vehicleBoardingMin", "Пересадка на машину", 0, 5, 0.1, "мин"),
		num("partPickupMin", "Получение детали на складе", 0, 10, 0.1, "мин"),
		num("partOrderMin", "Поставка детали, которой нет на складах", 5, 720, 5, "мин"),
		num("taxiClearanceMin", "Борт на рулёжке: ждать разрешения", 0, 15, 0.5, "мин"),
		num("runwayClearanceMin", "Борт на полосе: ждать разрешения", 0, 20, 0.5, "мин"),
		num("airsideKmH", "Скорость по лётному полю", 5, 30, 1, "км/ч"),
		num("escortWaitMin", "Подача машины сопровождения", 0, 30, 1, "мин"),
		num("towKmH", "Скорость буксировки", 2, 15, 1, "км/ч"),
		num("repairSpeedup", "Скорость ремонта в симуляции", 1, 20, 1, "×"),
		boolean("forceVehicle", "Принудительный спецтранспорт"),

		boolean("mcc", "Осмотр и решение MCC"),
		num("mccDecisionSec", "Ждать решения MCC", 20, 600, 10, "с"),
		num("mccInspectPct", "Осмотр — доля работ", 5, 50, 5, "%"),
		num("mccDeferPartMin", "Предлагать отсрочку, если деталь позже", 5, 240, 5, "мин"),

		num("rateB1Rub", "Ставка инженера B1", 300, 5000, 50, "₽/ч"),
		num("rateB2Rub", "Ставка инженера B2", 300, 5000, 50, "₽/ч"),
		num("rateARub", "Ставка техника A", 300, 5000, 50, "₽/ч"),
		num("nightSurchargePct", "Ночная надбавка", 20, 100, 5, "%"),
		num("downtimeRubPerMin", "Минута простоя борта", 500, 50000, 25, "₽/мин"),
	}
}

var v1RegDefaults = map[string]float64{
	"slaMinutes": 15, "slaWarnMin": 5, "preemptAogScore": 5, "preemptUrgentScore": 3,
	"preemptLowMax": 1.5, "preemptAlmostDone": 0.6, "replySec": 180, "aogReplySec": 60,
	"anomalyQueueMin": 10, "anomalyReplySec": 60, "anomalyRouteStallSec": 60,
	"anomalyGpsLostSec": 45, "declineCooldownMin": 5, "autoAckMinSec": 4, "autoAckMaxSec": 12,
	"overdueWeight": 0.5, "reassignGainMin": 3, "reassignGainTightMin": 1.5, "repositionGainMin": 6,
	"walkKmH": 5, "vehicleKmH": 20, "vehicleBoardingMin": 10.0 / 60, "partPickupMin": 30.0 / 60,
	"partOrderMin": 60, "taxiClearanceMin": 2, "runwayClearanceMin": 5, "airsideKmH": 15,
	"escortWaitMin": 6, "towKmH": 5, "repairSpeedup": 4, "mccDecisionSec": 90,
	"mccInspectPct": 20, "mccDeferPartMin": 30, "rateB1Rub": 1100, "rateB2Rub": 1100,
	"rateARub": 800, "nightSurchargePct": 20, "downtimeRubPerMin": 45 * 95,
}

type v1RegParamLookup struct {
	kind    string
	min     float64
	max     float64
	step    float64
	options map[string]bool
}

func v1RegParamIndex() map[string]v1RegParamLookup {
	out := map[string]v1RegParamLookup{}
	for _, p := range v1RegulationParams() {
		key, _ := p["key"].(string)
		kind, _ := p["kind"].(string)
		entry := v1RegParamLookup{kind: kind}
		if kind == "number" {
			entry.min, _ = p["min"].(float64)
			entry.max, _ = p["max"].(float64)
			entry.step, _ = p["step"].(float64)
		}
		if kind == "choice" {
			entry.options = map[string]bool{}
			if opts, ok := p["options"].([]map[string]any); ok {
				for _, o := range opts {
					id, _ := o["id"].(string)
					entry.options[id] = true
				}
			}
		}
		out[key] = entry
	}
	return out
}

func v1SnapRegValue(key string, v float64, p v1RegParamLookup) float64 {
	if def, ok := v1RegDefaults[key]; ok && math.Abs(v-def) < 1e-6 {
		return def
	}
	clamped := math.Min(p.max, math.Max(p.min, v))
	if p.step <= 0 {
		return v1Round3(clamped)
	}
	return v1Round3(math.Round(clamped/p.step) * p.step)
}

// v1RegulationValues renders the current regulation as a generic map so the
// PATCH handler can merge partial updates without losing fields.
func v1RegulationValues(st engine.State) map[string]any {
	raw, _ := json.Marshal(st.Regulation)
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	return out
}

// v1ApplyRegulationUpdate mirrors normalizeRegulation({ ...prev, ...next }):
// unknown values are ignored, numbers are clamped and snapped to their step,
// booleans and choices must have the right type/value. It returns only the
// patch so the command journal lists the fields the caller changed, like Node.
func v1ApplyRegulationUpdate(current map[string]any, body map[string]any) (map[string]any, []string) {
	params := v1RegParamIndex()
	unknown := make([]string, 0)
	for k := range body {
		if _, ok := params[k]; !ok {
			unknown = append(unknown, k)
		}
	}
	sort.Strings(unknown)
	if len(unknown) > 0 {
		return nil, unknown
	}
	working := make(map[string]any, len(current))
	for k, v := range current {
		working[k] = v
	}
	patch := make(map[string]any)
	for k, p := range params {
		raw, ok := body[k]
		if !ok {
			continue
		}
		switch p.kind {
		case "number":
			if v, ok := raw.(float64); ok && !math.IsInf(v, 0) && !math.IsNaN(v) {
				v = v1SnapRegValue(k, v, p)
				patch[k] = v
				working[k] = v
			}
		case "bool":
			if v, ok := raw.(bool); ok {
				patch[k] = v
				working[k] = v
			}
		case "choice":
			if v, ok := raw.(string); ok && p.options[v] {
				patch[k] = v
				working[k] = v
			}
		}
	}
	// «Не позже» не раньше, чем «не раньше» (normalizeRegulation).
	minAck, _ := working["autoAckMinSec"].(float64)
	maxAck, _ := working["autoAckMaxSec"].(float64)
	if maxAck < minAck {
		patch["autoAckMaxSec"] = minAck
	}
	return patch, nil
}

// v1VehicleParkGetView mirrors the GET mapping in server/integration/api.mjs:961-964.
func v1VehicleParkGetView(st engine.State, p engine.VehicleParking) map[string]any {
	item := map[string]any{
		"id": p.ID, "label": p.Label, "available": p.Available, "capacity": p.Capacity,
		"kinds": kindMap(p.Kinds), "kindsCapacity": kindMap(p.KindsCapacity),
	}
	if geo := v1MapToGeo(st, p.X, p.Y); geo != nil {
		for k, v := range geo {
			item[k] = v
		}
	}
	return item
}

// v1VehicleParkPatchView mirrors the PATCH response mapping (no coordinates).
func v1VehicleParkPatchView(p engine.VehicleParking) map[string]any {
	return map[string]any{
		"id": p.ID, "label": p.Label, "available": p.Available, "capacity": p.Capacity,
		"kinds": kindMap(p.Kinds), "kindsCapacity": kindMap(p.KindsCapacity),
	}
}

func kindMap(m map[string]float64) map[string]float64 {
	if m == nil {
		return map[string]float64{}
	}
	return m
}
