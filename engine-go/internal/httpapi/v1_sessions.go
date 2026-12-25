package httpapi

import (
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

// v1SessionRecord is one entry of the registry behind GET /api/v1/sessions.
// The field set mirrors registerOrUpdateSession() in server/app.mjs:316-365.
type v1SessionRecord struct {
	SID           string
	Role          string
	Login         string
	WorkerID      string
	Room          string
	Dev           string
	DevName       string
	DeviceKind    string
	IP            string
	UserAgent     string
	Status        string
	CreatedAt     int64
	LastSeenAt    int64
	ActiveSockets int
	APICalls      int
}

// v1DeviceRecord mirrors trackedDevices in server/app.mjs:354-364.
type v1DeviceRecord struct {
	Dev           string
	DevName       string
	Kind          string
	FirstSeenAt   int64
	LastSeenAt    int64
	SessionsCount int
	LastLogin     string
	LastIP        string
	UserAgent     string
}

// v1SessionRegistry is Node's process-wide trackedSessions/trackedDevices map:
// it survives shift closure and therefore answers with sessions from every
// room, not just the caller's live WebSocket clients.
type v1SessionRegistry struct {
	mu       sync.Mutex
	sessions map[string]*v1SessionRecord
	devices  map[string]*v1DeviceRecord
	now      func() time.Time
}

func newV1SessionRegistry(now func() time.Time) *v1SessionRegistry {
	if now == nil {
		now = time.Now
	}
	return &v1SessionRegistry{
		sessions: map[string]*v1SessionRecord{},
		devices:  map[string]*v1DeviceRecord{},
		now:      now,
	}
}

// register mirrors registerOrUpdateSession(w, ctx).
func (r *v1SessionRegistry) register(claims auth.Claims, ip, ua string, apiCall bool) *v1SessionRecord {
	if r == nil || claims.SID == "" {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	nowMs := r.now().UnixMilli()
	for sid, s := range r.sessions {
		if nowMs-s.LastSeenAt > 7*86_400_000 {
			delete(r.sessions, sid)
		}
	}
	s := r.sessions[claims.SID]
	fresh := s == nil
	if fresh {
		s = &v1SessionRecord{SID: claims.SID, CreatedAt: nowMs}
		r.sessions[claims.SID] = s
	}
	if claims.Role != "" {
		s.Role = claims.Role
	}
	if claims.Login != "" {
		s.Login = claims.Login
	}
	if claims.WorkerID != "" {
		s.WorkerID = claims.WorkerID
	}
	if claims.Room != "" {
		s.Room = claims.Room
	}
	if ip != "" {
		s.IP = ip
	}
	if ua != "" {
		s.UserAgent = ua
	}
	if claims.Dev != "" {
		s.Dev = claims.Dev
	}
	if claims.DevName != "" {
		s.DevName = claims.DevName
	}
	s.DeviceKind = v1DeviceKind(s.Role, s.UserAgent, s.DevName)
	s.LastSeenAt = nowMs
	if apiCall {
		s.APICalls++
	}
	if s.Status == "" {
		s.Status = "ONLINE"
	}
	if s.Status != "REVOKED" && s.ActiveSockets == 0 {
		// A fresh registration is ONLINE; getSessionsData downgrades it to IDLE
		// after 90 s without a socket or request.
		s.Status = "ONLINE"
	}
	if s.Dev != "" {
		d := r.devices[s.Dev]
		if d == nil {
			d = &v1DeviceRecord{
				Dev: s.Dev, DevName: "Рабочее место", Kind: s.DeviceKind,
				FirstSeenAt: nowMs,
			}
			r.devices[s.Dev] = d
		}
		d.LastSeenAt = nowMs
		d.LastLogin = s.Login
		d.LastIP = s.IP
		d.UserAgent = s.UserAgent
		if s.DevName != "" {
			d.DevName = s.DevName
		}
		if fresh {
			d.SessionsCount++
		}
	}
	return s
}

func (r *v1SessionRegistry) socketOpen(sid string) {
	if r == nil || sid == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if s := r.sessions[sid]; s != nil {
		s.ActiveSockets++
		s.LastSeenAt = r.now().UnixMilli()
		if s.Status != "REVOKED" {
			s.Status = "ONLINE"
		}
	}
}

func (r *v1SessionRegistry) socketClose(sid string) {
	if r == nil || sid == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if s := r.sessions[sid]; s != nil {
		s.ActiveSockets--
		if s.ActiveSockets < 0 {
			s.ActiveSockets = 0
		}
		s.LastSeenAt = r.now().UnixMilli()
	}
}

func (r *v1SessionRegistry) revoke(sid string) {
	if r == nil || sid == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if s := r.sessions[sid]; s != nil {
		s.Status = "REVOKED"
		s.ActiveSockets = 0
		s.LastSeenAt = r.now().UnixMilli()
	}
}

// data builds the getSessionsData(null) response: every tracked session and
// device, statuses recomputed from sockets and recency.
func (r *v1SessionRegistry) data(names map[string]string) map[string]any {
	return r.dataWithCurrent("", names)
}

func (r *v1SessionRegistry) dataWithCurrent(currentSID string, names map[string]string) map[string]any {
	sessions := []map[string]any{}
	devices := []map[string]any{}
	desks, engineers, apiClients, online := 0, 0, 0, 0
	if r != nil {
		r.mu.Lock()
		nowMs := r.now().UnixMilli()
		type row struct {
			rec *v1SessionRecord
			out map[string]any
		}
		rows := make([]row, 0, len(r.sessions))
		onlineByDev := map[string]bool{}
		for sid, s := range r.sessions {
			if nowMs-s.LastSeenAt > 7*86_400_000 {
				delete(r.sessions, sid)
				continue
			}
			isOnline := s.Status != "REVOKED" && (s.ActiveSockets > 0 || nowMs-s.LastSeenAt < 90_000)
			status := "IDLE"
			if s.Status == "REVOKED" {
				status = "REVOKED"
			} else if isOnline {
				status = "ONLINE"
			}
			var workerName any
			if s.WorkerID != "" {
				if name, found := names[s.WorkerID]; found {
					workerName = name
				}
			}
			out := map[string]any{
				"sid": s.SID, "role": s.Role, "login": s.Login,
				"workerId": emptyToNil(s.WorkerID), "workerName": workerName,
				"room": emptyToNil(s.Room), "dev": emptyToNil(s.Dev),
				"devName": emptyToNil(s.DevName), "deviceKind": s.DeviceKind,
				"ip": s.IP, "userAgent": s.UserAgent, "status": status,
				"createdAt": s.CreatedAt, "lastSeenAt": s.LastSeenAt,
				"activeSockets": s.ActiveSockets, "apiCalls": s.APICalls,
				"isOnline": isOnline, "isCurrent": currentSID != "" && s.SID == currentSID,
			}
			rows = append(rows, row{rec: s, out: out})
			if isOnline {
				online++
				switch s.Role {
				case hub.RoleDispatcher, hub.RoleShiftLead:
					desks++
				case hub.RoleEngineer:
					engineers++
				case "API_SERVICE":
					apiClients++
				}
			}
			if s.Dev != "" && isOnline {
				onlineByDev[s.Dev] = true
			}
		}
		sort.Slice(rows, func(i, j int) bool {
			if rows[i].rec.LastSeenAt == rows[j].rec.LastSeenAt {
				return rows[i].rec.SID < rows[j].rec.SID
			}
			return rows[i].rec.LastSeenAt > rows[j].rec.LastSeenAt
		})
		for _, row := range rows {
			sessions = append(sessions, row.out)
		}
		deviceRows := make([]*v1DeviceRecord, 0, len(r.devices))
		for _, d := range r.devices {
			deviceRows = append(deviceRows, d)
		}
		sort.Slice(deviceRows, func(i, j int) bool {
			if deviceRows[i].LastSeenAt == deviceRows[j].LastSeenAt {
				return deviceRows[i].Dev < deviceRows[j].Dev
			}
			return deviceRows[i].LastSeenAt > deviceRows[j].LastSeenAt
		})
		for _, d := range deviceRows {
			devices = append(devices, map[string]any{
				"dev": d.Dev, "devName": d.DevName, "kind": d.Kind,
				"firstSeenAt": d.FirstSeenAt, "lastSeenAt": d.LastSeenAt,
				"sessionsCount": d.SessionsCount, "lastLogin": d.LastLogin,
				"lastIp": d.LastIP, "userAgent": d.UserAgent,
				"isOnline": onlineByDev[d.Dev],
			})
		}
		r.mu.Unlock()
	}
	return map[string]any{
		"summary": map[string]any{
			"totalSessions": len(sessions), "onlineSessions": online,
			"activeDesks": desks, "activeEngineers": engineers,
			"activeApiClients": apiClients, "devicesCount": len(devices),
		},
		"sessions": sessions,
		"devices":  devices,
	}
}

// v1DeviceKind mirrors the UA/devName classification in app.mjs:325-332.
func v1DeviceKind(role, ua, devName string) string {
	lower := strings.ToLower(ua)
	if strings.Contains(lower, "ipad") || strings.Contains(lower, "tablet") {
		return "TABLET"
	}
	if strings.Contains(lower, "mobi") || strings.Contains(lower, "android") ||
		strings.Contains(lower, "iphone") || strings.Contains(strings.ToLower(devName), "телефон") {
		return "MOBILE"
	}
	if role == "API_SERVICE" {
		return "API"
	}
	return "DESKTOP"
}

func (d *deps) v1RegisterSession(claims auth.Claims, ip, ua string, apiCall bool) {
	if d.sessions == nil {
		return
	}
	d.sessions.register(claims, ip, ua, apiCall)
}

func (d *deps) v1SessionSocketOpen(claims auth.Claims) {
	if d.sessions == nil {
		return
	}
	// A socket can appear before the login hook registered the session (for
	// example a reconnected client); register it first.
	d.sessions.register(claims, "", "", false)
	d.sessions.socketOpen(claims.SID)
}

func (d *deps) v1SessionSocketClose(sid string) {
	if d.sessions == nil {
		return
	}
	d.sessions.socketClose(sid)
}

func (r *v1SessionRegistry) session(sid string) (v1SessionRecord, bool) {
	if r == nil || sid == "" {
		return v1SessionRecord{}, false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	s, ok := r.sessions[sid]
	if !ok || s == nil {
		return v1SessionRecord{}, false
	}
	return *s, true
}

func (r *v1SessionRegistry) sessionsForDev(dev string) []v1SessionRecord {
	if r == nil || dev == "" {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]v1SessionRecord, 0)
	for _, s := range r.sessions {
		if s.Dev == dev {
			out = append(out, *s)
		}
	}
	return out
}

func (r *v1SessionRegistry) sidsForDev(dev string) []string {
	if r == nil || dev == "" {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for sid, s := range r.sessions {
		if s.Dev == dev {
			out = append(out, sid)
		}
	}
	return out
}

// v1CloseSessionSockets closes every socket for sid across all open shifts,
// like Node's process-wide socketsBySid map (server/app.mjs:404-417).
func (d *deps) v1CloseSessionSockets(sid string) {
	if sid == "" {
		return
	}
	for _, code := range d.Rooms.ListOpenCodes() {
		if room, ok := d.Rooms.Get(code); ok {
			room.Host.ForceDisconnectSID(sid)
		}
	}
}

func (d *deps) v1RevokeSession(sid string) {
	if sid == "" {
		return
	}
	d.revokeIDs("", sid)
	d.v1CloseSessionSockets(sid)
	if d.sessions != nil {
		d.sessions.revoke(sid)
	}
}

// v1SessionWorkerNames collects worker names across every open room so an
// aggregated session list can still resolve workerName.
func (d *deps) v1SessionWorkerNames() map[string]string {
	names := map[string]string{}
	for _, code := range d.Rooms.ListOpenCodes() {
		room, ok := d.Rooms.Get(code)
		if !ok {
			continue
		}
		for _, worker := range room.Host.State().Workers {
			names[worker.ID] = worker.Name
		}
	}
	return names
}

func (d *deps) v1Sessions(w http.ResponseWriter, r *http.Request) {
	_, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	d.v1JSON(w, http.StatusOK, d.sessions.data(d.v1SessionWorkerNames()))
}

func (d *deps) v1SessionsRevoke(w http.ResponseWriter, r *http.Request) {
	_, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "shift:write") {
		return
	}
	sid := r.PathValue("id")
	d.v1RevokeSession(sid)
	d.addEvent(claims.Login, "session_revoked", map[string]any{"sid": sid, "via": "api"}, claims.Room)
	d.v1JSON(w, http.StatusOK, map[string]any{"ok": true, "sid": sid})
}
