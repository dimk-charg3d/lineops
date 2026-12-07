package httpapi

import (
	"encoding/csv"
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
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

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
	room, ok := d.Rooms.Get(claims.Room)
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	issued, err := d.issue(claims)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	issued["room"] = room.Code
	writeJSON(w, r, http.StatusOK, issued)
}

func (d *deps) workersList(w http.ResponseWriter, r *http.Request) {
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("room")))
	if code == "" {
		if claims, err := auth.ParseAccessToken(tokenFromRequest(r), d.Secret); err == nil {
			code = claims.Room
		}
	}
	room, ok := d.Rooms.Get(code)
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	st := room.Host.State()
	items := make([]map[string]any, 0, len(st.Workers))
	for _, wk := range st.Workers {
		items = append(items, map[string]any{
			"id": wk.ID, "name": wk.Name, "categoryCode": wk.CategoryCode, "status": wk.Status,
		})
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"room": room.Code, "workers": items})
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
	if d.Store == nil {
		writeJSON(w, r, http.StatusOK, []any{})
		return
	}
	evs, err := d.Store.ListEvents(claims.Room, queryInt(r, "limit", 100, 1, 1000))
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	writeJSON(w, r, http.StatusOK, evs)
}

func (d *deps) commandsList(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	if d.Store == nil {
		writeJSON(w, r, http.StatusOK, []any{})
		return
	}
	cmds, err := d.Store.ListCommands(claims.Room, queryInt(r, "limit", 100, 1, 1000))
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	writeJSON(w, r, http.StatusOK, cmds)
}

func (d *deps) decisionsList(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	if d.Store == nil {
		writeJSON(w, r, http.StatusOK, []any{})
		return
	}
	decs, err := d.Store.ListDecisions(claims.Room, queryInt(r, "limit", 100, 1, 1000))
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	writeJSON(w, r, http.StatusOK, decs)
}

func (d *deps) timeline(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	d.writeTimeline(w, r, claims.Room)
}

func (d *deps) writeTimeline(w http.ResponseWriter, r *http.Request, roomCode string) {
	if d.Store == nil {
		writeJSON(w, r, http.StatusOK, map[string]any{"room": roomCode, "items": []any{}})
		return
	}
	limit := queryInt(r, "limit", 200, 1, 1000)
	evs, _ := d.Store.ListEvents(roomCode, limit)
	cmds, _ := d.Store.ListCommands(roomCode, limit)
	decs, _ := d.Store.ListDecisions(roomCode, limit)
	items := make([]map[string]any, 0, len(evs)+len(cmds)+len(decs))
	for _, e := range evs {
		items = append(items, map[string]any{"kind": "event", "ts": e.TS, "actor": e.Actor, "type": e.Type, "data": e.Data})
	}
	for _, c := range cmds {
		items = append(items, map[string]any{"kind": "command", "ts": c.TS, "simSec": c.SimSec, "actor": c.Actor, "type": c.Type, "payload": c.Payload})
	}
	for _, dec := range decs {
		items = append(items, map[string]any{"kind": "decision", "ts": dec.TS, "simSec": dec.SimSec, "taskId": dec.TaskID, "stand": dec.Stand, "priority": dec.Priority, "etaMin": dec.EtaMin})
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"room": roomCode, "items": items})
}

func (d *deps) shiftsList(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	if d.Store == nil {
		writeJSON(w, r, http.StatusOK, []any{})
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("code")))
	if code == "" {
		owner := claims.Login
		if claims.Login == "chief" {
			owner = ""
		}
		rooms, err := d.Store.ListRooms(true, owner, queryInt(r, "limit", 30, 1, 100))
		if err != nil {
			writeError(w, r, http.StatusInternalServerError, "internal")
			return
		}
		writeJSON(w, r, http.StatusOK, rooms)
		return
	}
	room, err := d.Store.GetRoom(code)
	if err != nil || room == nil || room.ClosedAt == nil {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	snap, _ := d.Store.LatestSnapshot(code)
	writeJSON(w, r, http.StatusOK, map[string]any{
		"code": room.Code, "createdAt": room.CreatedAt, "closedAt": room.ClosedAt,
		"closeReason": room.CloseReason, "resumable": snap != nil, "tasks": []any{},
	})
}

func (d *deps) shiftsTimeline(w http.ResponseWriter, r *http.Request) {
	if _, ok := d.access(w, r); !ok {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("code")))
	if code == "" {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	d.writeTimeline(w, r, code)
}

func (d *deps) shiftsExport(w http.ResponseWriter, r *http.Request) {
	if strings.EqualFold(r.URL.Query().Get("format"), "csv") {
		d.shiftsCSV(w, r)
		return
	}
	if _, ok := d.access(w, r); !ok {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("code")))
	if d.Store == nil || code == "" {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	room, err := d.Store.GetRoom(code)
	if err != nil || room == nil {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	evs, _ := d.Store.ListEvents(code, 1000)
	cmds, _ := d.Store.ListCommands(code, 1000)
	decs, _ := d.Store.ListDecisions(code, 1000)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="lineops-shift-%s.json"`, code))
	writeJSON(w, r, http.StatusOK, map[string]any{
		"format": "lineops-shift-archive", "version": 1, "exportedAt": d.Now().UnixMilli(),
		"shift": room, "events": evs, "commands": cmds, "decisions": decs,
	})
}

func (d *deps) shiftsCSV(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("code")))
	if code == "" {
		code = claims.Room
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="lineops-shift-%s.csv"`, code))
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"ts", "actor", "type", "room"})
	if d.Store != nil {
		if evs, err := d.Store.ListEvents(code, 1000); err == nil {
			for _, e := range evs {
				_ = cw.Write([]string{strconv.FormatInt(e.TS, 10), e.Actor, e.Type, e.Room})
			}
		}
	}
	cw.Flush()
}

func (d *deps) eventsCSV(w http.ResponseWriter, r *http.Request) {
	d.shiftsCSV(w, r)
}

func (d *deps) shiftsResume(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	var body struct {
		Code string `json:"code"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, maxBody)).Decode(&body) != nil || body.Code == "" {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	code := strings.ToUpper(strings.TrimSpace(body.Code))
	if d.Store == nil {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	snap, err := d.Store.LatestSnapshot(code)
	if err != nil || snap == nil {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	newCode := randomRoomCode()
	if _, err := d.Rooms.Create(newCode, snap.Data, d.Store); err != nil {
		writeError(w, r, http.StatusServiceUnavailable, "no_free_rooms")
		return
	}
	d.addEvent(claims.Login, "shift_resumed", map[string]any{"from": code}, newCode)
	claims.Room = newCode
	issued, err := d.issue(claims)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	issued["resumed"] = "archive"
	issued["resumedFrom"] = code
	writeJSON(w, r, http.StatusOK, issued)
}

func (d *deps) weatherMetar(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	room, ok := d.Rooms.Get(claims.Room)
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	var in struct {
		Raw  string `json:"raw"`
		Mode string `json:"mode"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, maxBody)).Decode(&in)
	mode := in.Mode
	if mode == "" {
		mode = "CLEAR"
		up := strings.ToUpper(in.Raw)
		switch {
		case strings.Contains(up, "SN") || strings.Contains(up, "BLSN"):
			mode = "BLIZZARD"
		case strings.Contains(up, "FZ") || strings.Contains(up, "GR"):
			mode = "ICE"
		case strings.Contains(up, "FG") || strings.Contains(up, "BR"):
			mode = "FOG"
		case strings.Contains(up, "RA") || strings.Contains(up, "DZ"):
			mode = "RAIN"
		}
	}
	cmdRaw, _ := json.Marshal(map[string]any{"type": engine.CmdSetWeather, "mode": mode, "source": in.Raw})
	if err := room.Host.DispatchJSON(cmdRaw); err != nil {
		writeError(w, r, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"raw": in.Raw, "mode": mode, "cached": false})
}

func (d *deps) requestsForm(w http.ResponseWriter, r *http.Request) {
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("room")))
	room, ok := d.Rooms.Get(code)
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	st := room.Host.State()
	stands := make([]map[string]any, 0)
	for _, el := range st.CustomElements {
		if el.Kind == "STAND" {
			stands = append(stands, map[string]any{"id": el.ID, "label": el.Label, "aircraftType": el.AircraftType})
		}
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"room": room.Code, "stands": stands})
}

func (d *deps) requestsSubmit(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Room       string `json:"room"`
		Source     string `json:"source"`
		Reporter   string `json:"reporter"`
		StandID    string `json:"standId"`
		StandLabel string `json:"standLabel"`
		TailNumber string `json:"tailNumber"`
		Flight     string `json:"flight"`
		Text       string `json:"text"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&in) != nil || strings.TrimSpace(in.Text) == "" {
		writeError(w, r, http.StatusBadRequest, "bad_json")
		return
	}
	code := strings.ToUpper(strings.TrimSpace(in.Room))
	if code == "" {
		if claims, err := auth.ParseAccessToken(tokenFromRequest(r), d.Secret); err == nil {
			code = claims.Room
		}
	}
	room, ok := d.Rooms.Get(code)
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	reqID := "REQ-" + strconv.FormatInt(d.Now().UnixMilli(), 36)
	cmdRaw, _ := json.Marshal(map[string]any{
		"type": engine.CmdSubmitRequest,
		"request": map[string]any{
			"id": reqID, "source": in.Source, "reporter": in.Reporter,
			"standId": in.StandID, "standLabel": in.StandLabel,
			"tailNumber": in.TailNumber, "flight": in.Flight, "text": in.Text,
		},
	})
	if err := room.Host.DispatchJSON(cmdRaw); err != nil {
		writeError(w, r, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "id": reqID, "status": "NEW"})
}

func (d *deps) requestsStatus(w http.ResponseWriter, r *http.Request) {
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("room")))
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	room, ok := d.Rooms.Get(code)
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	for _, req := range room.Host.State().Requests {
		if req.ID == id {
			writeJSON(w, r, http.StatusOK, req)
			return
		}
	}
	writeError(w, r, http.StatusNotFound, "unknown_request")
}

func (d *deps) docsUI(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, `<!doctype html><html><head><meta charset="utf-8"><title>LineOps API</title></head><body><h1>LineOps API</h1><p><a href="/api/openapi.json">OpenAPI JSON</a></p></body></html>`)
}

func (d *deps) openapiJSON(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, r, http.StatusOK, map[string]any{
		"openapi": "3.0.3",
		"info":    map[string]any{"title": "LineOps API", "version": "1.0.0"},
		"paths": map[string]any{
			"/api/health":        map[string]any{},
			"/api/login":         map[string]any{},
			"/api/register":      map[string]any{},
			"/api/refresh":       map[string]any{},
			"/api/logout":        map[string]any{},
			"/api/rooms":         map[string]any{},
			"/api/v1/track":      map[string]any{},
			"/api/v1/keys":       map[string]any{},
			"/api/v1/webhooks":   map[string]any{},
			"/api/v1/events":     map[string]any{},
			"/api/v1/access":     map[string]any{},
			"/api/ai/parse-call": map[string]any{},
		},
	})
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
