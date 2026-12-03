package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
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

const roomAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func randomRoomCode() string {
	b := randomBytes(4)
	out := make([]byte, 4)
	for i, v := range b {
		out[i] = roomAlphabet[int(v)%len(roomAlphabet)]
	}
	return string(out)
}
