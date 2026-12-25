package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

func (d *deps) createRoom(w http.ResponseWriter, r *http.Request) {
	// POST /api/rooms is the open-stand entry (server/app.mjs:996-1009). A
	// closed server requires an account login instead.
	if !d.Runtime.OpenStand {
		writeError(w, r, http.StatusForbidden, "login_required")
		return
	}
	if retry, ok := d.limiter.allow(clientIP(r, d.trusted)); !ok {
		w.Header().Set("Retry-After", strconv.FormatInt(retry, 10))
		writeError(w, r, http.StatusTooManyRequests, "too_many_attempts")
		return
	}
	body, err := legacyReadJSON(r, maxBody)
	if err != nil {
		// Node: readJson(ctx.req).catch(() => ({})) — a malformed optional body
		// still opens a shift.
		body = map[string]any{}
	}
	hint := strings.ToUpper(v1Str(body["resume"]))
	if len(hint) > 8 {
		hint = hint[:8]
	}
	entered, apiErr := d.openStandPick("", hint)
	if apiErr != nil {
		writeError(w, r, apiErr.Status, apiErr.Code)
		return
	}
	d.addEvent("dispatcher", "login", map[string]any{
		"role": hub.RoleDispatcher, "open": true, "ip": clientIP(r, d.trusted),
	}, entered.Room)
	claims := auth.Claims{Role: hub.RoleDispatcher, Login: "dispatcher", Room: entered.Room}
	if device, ok := body["device"].(map[string]any); ok {
		devFrom(&claims, v1Str(device["id"]), v1Str(device["label"]))
	}
	issued, err := d.issue(claims)
	if err != nil {
		d.log.Printf("issue token: %v", err)
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	if entered.Resumed != "" {
		issued["resumed"] = entered.Resumed
		issued["resumedFrom"] = entered.From
	}
	writeJSON(w, r, http.StatusOK, issued)
}

func (d *deps) closeRoom(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	if !d.Rooms.CloseWithReason(claims.Room, "closed_by_desk") {
		writeError(w, r, http.StatusNotFound, "room_closed")
		return
	}
	d.owned.forget(claims.Login, claims.Room)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

func (d *deps) newRoom(login string) (string, error) {
	return d.allocateRoom(login, true)
}

// freshRoom always allocates a new code. An explicit create must not reuse the
// login's current shift: Node's create() calls createRoomFor() unconditionally
// (server/app.mjs:702-711), so the old room and its PIN stay untouched.
func (d *deps) freshRoom(login string) (string, error) {
	return d.allocateRoom(login, false)
}

func (d *deps) allocateRoom(login string, reuse bool) (string, error) {
	d.owned.mu.Lock()
	defer d.owned.mu.Unlock()
	// A returning login reuses its still-open shift instead of accumulating
	// rooms (server/app.mjs:1298-1345 pickRoomFor).
	if reuse {
		if code := d.owned.byOwner[login]; code != "" {
			if _, ok := d.Rooms.Get(code); ok {
				return code, nil
			}
			delete(d.owned.byOwner, login)
		}
	}
	var last error
	for i := 0; i < 8; i++ {
		code := randomRoomCode()
		if _, exists := d.Rooms.Get(code); exists {
			continue
		}
		if _, err := d.Rooms.Create(code, d.Snapshot, d.Store); err != nil {
			last = err
			// A full manager already tried to evict an idle shift: retrying
			// with another code would evict another one.
			if errors.Is(err, hub.ErrNoFreeRooms) {
				return "", err
			}
			if strings.Contains(err.Error(), "already exists") {
				continue
			}
			return "", err
		}
		if d.Store != nil {
			now := d.Now().UnixMilli()
			if err := d.Store.UpsertRoom(store.Room{Code: code, CreatedAt: now, LastDeskAt: now, Owner: v1OwnerOf(login)}); err != nil {
				d.Rooms.Close(code)
				return "", err
			}
		}
		// Node writes room_opened from RoomManager.create() and shift_started
		// from the host constructor when there is no snapshot
		// (server/rooms.mjs:115, server/host.mjs:493).
		d.addEvent("system", "room_opened", map[string]any{}, code)
		d.addEvent("system", "shift_started", map[string]any{}, code)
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

const roomAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func randomRoomCode() string {
	b := randomBytes(4)
	out := make([]byte, 4)
	for i, v := range b {
		out[i] = roomAlphabet[int(v)%len(roomAlphabet)]
	}
	return string(out)
}

func (d *deps) shiftAccess(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	access, err := d.loadShiftAccess()
	if err != nil {
		d.log.Printf("shift access %s: %v", claims.Room, err)
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	var pin any
	members := []string{}
	if entry, ok := access[claims.Room]; ok {
		pin = entry.Pin
		members = append(members, entry.Members...)
		sort.Strings(members)
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"room": claims.Room, "pin": pin, "members": members,
	})
}

func (d *deps) roomsAirport(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	body, err := legacyReadJSON(r, maxBody)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, err.Error())
		return
	}
	key := v1Str(body["key"])
	if !airportKeyRe.MatchString(key) {
		writeError(w, r, http.StatusBadRequest, "bad_airport")
		return
	}
	hint := strings.ToUpper(v1Str(body["hint"]))
	if len(hint) > 8 {
		hint = hint[:8]
	}
	owner := v1OwnerOf(claims.Login)
	mine := func(code string) bool {
		return d.storedRoomOwner(code) == owner
	}
	keyOfLive := func(room *hub.Room) string {
		st := room.Host.State()
		mode := st.AirfieldMode
		if mode == "" {
			mode = "SVO"
		}
		return v1AirportKeyOf(mode, st.CustomElements, st.CustomConnections)
	}
	current, _ := d.Rooms.Get(claims.Room)
	var target *hub.Room
	how := "same"
	if current != nil && keyOfLive(current) == key {
		target = current
	}
	if target == nil && hint != "" {
		if live, ok := d.Rooms.Get(hint); ok && mine(live.Code) && keyOfLive(live) == key {
			target = live
			how = "live"
		}
	}
	sharesLive := owner != "" || !d.Runtime.OpenStand
	if target == nil && sharesLive {
		codes := d.Rooms.ListOpenCodes()
		sort.Strings(codes)
		for _, code := range codes {
			room, ok := d.Rooms.Get(code)
			if !ok || (current != nil && room.Code == current.Code) {
				continue
			}
			if mine(room.Code) && keyOfLive(room) == key {
				target = room
				how = "live"
				break
			}
		}
	}
	if target == nil && d.Store != nil {
		candidates := make([]string, 0)
		seen := map[string]bool{}
		add := func(code string) {
			code = strings.ToUpper(strings.TrimSpace(code))
			if code != "" && !seen[code] {
				seen[code] = true
				candidates = append(candidates, code)
			}
		}
		add(hint)
		if sharesLive {
			for _, closed := range d.normalizedClosedRooms(30, owner, true) {
				add(closed.Code)
			}
		}
		for _, code := range candidates {
			src, err := d.Store.GetRoom(code)
			if err != nil || src == nil || src.ClosedAt == nil || !mine(src.Code) || src.CloseReason == "closed_by_desk" {
				continue
			}
			snap, err := d.Store.LatestSnapshot(code)
			if err != nil || snap == nil || legacySnapKey(snap.Data) != key {
				continue
			}
			if reopened, ok := d.reopenClosedShift(code); ok {
				target = reopened
				how = "reopened"
				break
			}
		}
	}
	if target == nil {
		code, err := d.allocateRoom(owner, false)
		if err != nil || code == "" {
			writeError(w, r, http.StatusServiceUnavailable, "no_free_rooms")
			return
		}
		var ok bool
		target, ok = d.Rooms.Get(code)
		if !ok {
			writeError(w, r, http.StatusServiceUnavailable, "no_free_rooms")
			return
		}
		how = "created"
	}
	if current != nil && current.Code != target.Code && !roomHasWebDesk(current) {
		d.Rooms.CloseWithReason(current.Code, "parked")
	}
	if how == "created" && current != nil {
		if err := d.inheritShiftAccess(current.Code, target.Code); err != nil && d.log != nil {
			d.log.Printf("inherit access %s -> %s: %v", current.Code, target.Code, err)
		}
	}
	if !d.Runtime.OpenStand {
		if err := d.grantShiftMember(target.Code, claims.Login); err != nil && d.log != nil {
			d.log.Printf("grant shift member %s/%s: %v", target.Code, claims.Login, err)
		}
	}
	d.addEvent(claims.Login, "airport_switch", map[string]any{
		"from": claims.Room, "key": key, "how": how,
	}, target.Code)
	session := claims
	session.Room = target.Code
	issued, err := d.issue(session)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	issued["airport"] = map[string]any{"key": key, "how": how}
	writeJSON(w, r, http.StatusOK, issued)
}

func (d *deps) workersList(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r, d.trusted)
	if d.workersMisses.over(ip) || d.workersLimit.hit(ip) {
		writeError(w, r, http.StatusTooManyRequests, "too_many_requests")
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("room")))
	room, ok := d.Rooms.Get(code)
	if !ok {
		d.workersMisses.hit(ip)
		writeError(w, r, http.StatusNotFound, "room_closed")
		return
	}
	st := room.Host.State()
	items := make([]map[string]any, 0, len(st.Workers))
	for _, wk := range st.Workers {
		items = append(items, map[string]any{
			"id": wk.ID, "name": wk.Name, "categoryCode": wk.CategoryCode,
		})
	}
	writeJSON(w, r, http.StatusOK, items)
}

func (d *deps) scene(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.anyAccess(w, r)
	if !ok {
		return
	}
	room, ok := d.Rooms.Get(claims.Room)
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	writeJSON(w, r, http.StatusOK, room.Host.AirfieldScene())
}

func (d *deps) journal(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	limit, after, before, ok := legacyJournalQuery(w, r)
	if !ok {
		return
	}
	d.legacyJournalEvents(w, r, claims, limit, after, before)
}

func (d *deps) commandsList(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	limit, after, before, ok := legacyJournalQuery(w, r)
	if !ok {
		return
	}
	d.legacyJournalCommands(w, r, claims, limit, after, before)
}

func (d *deps) decisionsList(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	limit, after, before, ok := legacyJournalQuery(w, r)
	if !ok {
		return
	}
	d.legacyJournalDecisions(w, r, claims, limit, after, before)
}

func (d *deps) timeline(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	d.legacyTimelineFor(w, r, claims.Room, claims)
}

func (d *deps) shiftsList(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	limit64, ok := legacyIntParam(w, r, "limit", 30, 1, 100)
	if !ok {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("code")))
	if code == "" {
		filterOwner := claims.Login != "chief"
		owner := v1OwnerOf(claims.Login)
		rooms := d.normalizedClosedRooms(int(limit64), owner, filterOwner)
		items := make([]map[string]any, 0, len(rooms))
		for _, room := range rooms {
			items = append(items, legacyArchiveItem(room))
		}
		writeJSON(w, r, http.StatusOK, items)
		return
	}
	if d.Store == nil {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	room, err := d.Store.GetRoom(code)
	if err != nil || room == nil || room.ClosedAt == nil || !d.legacyCanSeeRoom(claims, *room) {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	snap, _ := d.Store.LatestSnapshot(room.Code)
	out := legacyArchiveItem(*room)
	out["resumable"] = snap != nil
	if snap != nil {
		out["tasks"] = legacyTaskRows(snap.Data)
	} else {
		out["tasks"] = []map[string]any{}
	}
	writeJSON(w, r, http.StatusOK, out)
}

func (d *deps) shiftsTimeline(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("code")))
	if d.Store == nil {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	room, err := d.Store.GetRoom(code)
	if err != nil || room == nil || room.ClosedAt == nil || !d.legacyCanSeeRoom(claims, *room) {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	d.legacyTimelineFor(w, r, room.Code, claims)
}

func (d *deps) shiftsExport(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	if strings.EqualFold(r.URL.Query().Get("format"), "csv") {
		d.legacyShiftCSV(w, r, claims)
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("code")))
	if d.Store == nil || code == "" {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	room, err := d.Store.GetRoom(code)
	if err != nil || room == nil || room.ClosedAt == nil || !d.legacyCanSeeRoom(claims, *room) {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	snap, _ := d.Store.LatestSnapshot(room.Code)
	tasks := []map[string]any{}
	if snap != nil {
		tasks = legacyTaskRows(snap.Data)
	}
	keepIP := claims.Login == "chief"
	evsRaw, _ := d.Store.ListEvents(room.Code, 1000)
	cmdsRaw, _ := d.Store.ListCommands(room.Code, 1000)
	decsRaw, _ := d.Store.ListDecisions(room.Code, 1000)
	reverseAny(evsRaw)
	reverseAny(cmdsRaw)
	reverseAny(decsRaw)
	events := make([]map[string]any, 0, len(evsRaw))
	for _, ev := range evsRaw {
		events = append(events, legacyEventView(ev, keepIP))
	}
	commands := make([]map[string]any, 0, len(cmdsRaw))
	for _, c := range cmdsRaw {
		commands = append(commands, legacyCommandView(c))
	}
	decisions := make([]map[string]any, 0, len(decsRaw))
	for _, dec := range decsRaw {
		decisions = append(decisions, legacyDecisionView(dec))
	}
	bundle := map[string]any{
		"format": "lineops-shift-archive", "version": 1, "exportedAt": d.Now().UnixMilli(),
		"shift": legacyArchiveItem(*room), "tasks": tasks,
		"events": events, "commands": commands, "decisions": decisions,
	}
	raw, err := json.Marshal(bundle)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="lineops-shift-%s.json"`, room.Code))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func (d *deps) shiftsCSV(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	d.legacyShiftCSV(w, r, claims)
}

func (d *deps) eventsCSV(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	d.legacyEventsCSV(w, r, claims)
}

func (d *deps) shiftsResume(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	body, err := legacyReadJSON(r, maxBody)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, err.Error())
		return
	}
	code := strings.ToUpper(v1Str(body["code"]))
	if d.Store == nil || code == "" {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	src, err := d.Store.GetRoom(code)
	if err != nil || src == nil || src.ClosedAt == nil || !d.legacyCanSeeRoom(claims, *src) {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	snap, err := d.Store.LatestSnapshot(code)
	if err != nil || snap == nil || len(snap.Data) == 0 {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	owner := v1OwnerOf(claims.Login)
	room, err := d.createRoomFromArchive(code, owner)
	if err != nil {
		writeError(w, r, http.StatusServiceUnavailable, "no_free_rooms")
		return
	}
	// Continuing a shift is the same shift: access and participants carry over.
	access, _ := d.loadShiftAccess()
	if _, has := access[code]; has {
		if err := d.inheritShiftAccess(code, room.Code); err != nil && d.log != nil {
			d.log.Printf("inherit access %s -> %s: %v", code, room.Code, err)
		}
	} else if !d.Runtime.OpenStand {
		if _, err := d.openShiftAccess(room.Code, claims.Login, ""); err != nil && d.log != nil {
			d.log.Printf("open access %s: %v", room.Code, err)
		}
	}
	if !d.Runtime.OpenStand {
		if err := d.grantShiftMember(room.Code, claims.Login); err != nil && d.log != nil {
			d.log.Printf("grant shift member %s/%s: %v", room.Code, claims.Login, err)
		}
	}
	d.addEvent(claims.Login, "shift_resumed", map[string]any{"from": code}, room.Code)
	claims.Room = room.Code
	issued, err := d.issue(claims)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	issued["resumed"] = "archive"
	issued["resumedFrom"] = code
	writeJSON(w, r, http.StatusOK, issued)
}

func (d *deps) requestsForm(w http.ResponseWriter, r *http.Request) {
	room, ok := d.reportRoom(w, r, r.URL.Query().Get("room"))
	if !ok {
		return
	}
	stands := make([]map[string]any, 0)
	for _, s := range v1Stands(room.Host.State()) {
		stands = append(stands, map[string]any{"id": s.ID, "label": s.Label})
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"stands": stands})
}

func (d *deps) requestsSubmit(w http.ResponseWriter, r *http.Request) {
	body, err := legacyReadJSON(r, maxBody)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, err.Error())
		return
	}
	room, ok := d.reportRoom(w, r, v1Str(body["room"]))
	if !ok {
		return
	}
	id, code := d.legacySubmitRequest(room, body)
	if code != "" {
		writeError(w, r, http.StatusBadRequest, code)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"id": id})
}

func (d *deps) requestsStatus(w http.ResponseWriter, r *http.Request) {
	code := r.URL.Query().Get("room")
	id := r.URL.Query().Get("id")
	if code != "" {
		room, ok := d.reportRoom(w, r, code)
		if !ok {
			return
		}
		status := legacyRequestStatus(room, id)
		if status == nil {
			writeError(w, r, http.StatusNotFound, "unknown_request")
			return
		}
		writeJSON(w, r, http.StatusOK, status)
		return
	}
	if _, ok := d.reportRoom(w, r, ""); !ok {
		return
	}
	codes := d.Rooms.ListOpenCodes()
	sort.Strings(codes)
	for _, c := range codes {
		room, ok := d.Rooms.Get(c)
		if !ok {
			continue
		}
		if status := legacyRequestStatus(room, id); status != nil {
			writeJSON(w, r, http.StatusOK, status)
			return
		}
	}
	writeError(w, r, http.StatusNotFound, "unknown_request")
}

func (d *deps) docsUI(w http.ResponseWriter, r *http.Request) {
	if !d.Runtime.Docs {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, `<!doctype html><html><head><meta charset="utf-8"><title>LineOps API</title><link rel="stylesheet" href="./docs/swagger-ui.css"></head><body><h1>LineOps API</h1><div id="swagger-ui"></div><p><a href="./openapi.json">OpenAPI JSON</a></p><script src="./docs/swagger-ui-bundle.js"></script><script>SwaggerUIBundle.init({url:"./openapi.json",dom_id:"#swagger-ui"});</script></body></html>`)
}

func (d *deps) openapiJSON(w http.ResponseWriter, r *http.Request) {
	if !d.Runtime.Docs {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	writeJSON(w, r, http.StatusOK, d.openapiSpec())
}

func (d *deps) apkServe(w http.ResponseWriter, r *http.Request) {
	name := "LineOps.apk"
	if strings.HasSuffix(r.URL.Path, ".idsig") {
		name = "LineOps.apk.idsig"
	}
	for _, candidate := range []string{
		filepath.Join("dist-apk", name),
		filepath.Join(d.StaticDir, name),
	} {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			http.ServeFile(w, r, candidate)
			return
		}
	}
	writeError(w, r, http.StatusNotFound, "not_found")
}
