package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

var legacyErrTooLarge = fmt.Errorf("too_large")

// legacyReadJSON mirrors readJson() in server/app.mjs:194-214: empty body is
// {}, oversized body is too_large, invalid JSON is bad_json. Non-object JSON
// values are treated as an object with no properties (body?.x === undefined).
func legacyReadJSON(r *http.Request, max int) (map[string]any, error) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, int64(max)+1))
	if err != nil {
		return nil, fmt.Errorf("bad_json")
	}
	if len(raw) > max {
		return nil, legacyErrTooLarge
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return map[string]any{}, nil
	}
	var parsed any
	if err := json.Unmarshal([]byte(trimmed), &parsed); err != nil {
		return nil, fmt.Errorf("bad_json")
	}
	if parsed == nil {
		return map[string]any{}, nil
	}
	if obj, ok := parsed.(map[string]any); ok {
		return obj, nil
	}
	return map[string]any{}, nil
}

// legacyIntParam is intParam() in server/app.mjs:242-248.
func legacyIntParam(w http.ResponseWriter, r *http.Request, name string, fallback, minV, maxV int64) (int64, bool) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return fallback, true
	}
	n, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) || n != math.Trunc(n) || n < float64(minV) {
		writeErrorDetail(w, r, http.StatusBadRequest, "bad_query", name+": целое не меньше "+strconv.FormatInt(minV, 10))
		return 0, false
	}
	if n > float64(maxV) {
		return maxV, true
	}
	return int64(n), true
}

const jsMaxSafeInteger = int64(9007199254740991)

// legacyCleanText mirrors cleanText() from server/host.mjs:280.
func legacyCleanText(raw any, max int) string {
	s, ok := raw.(string)
	if !ok {
		return ""
	}
	cleaned := strings.Map(func(r rune) rune {
		if r <= 0x1f || r == 0x7f {
			return ' '
		}
		return r
	}, s)
	cleaned = strings.TrimSpace(cleaned)
	if utf8.RuneCountInString(cleaned) > max {
		runes := []rune(cleaned)
		cleaned = string(runes[:max])
	}
	return cleaned
}

func roomHasWebDesk(room *hub.Room) bool {
	for _, c := range room.Host.ClientsInfo() {
		role, _ := c["role"].(string)
		login, _ := c["login"].(string)
		if (role == hub.RoleDispatcher || role == hub.RoleShiftLead) && !strings.HasPrefix(login, "tg:") {
			return true
		}
	}
	return false
}

// reportRoom mirrors reportRoom() in server/app.mjs:565-577: shared rate limit
// for open request endpoints, and no-code lookup picks the live shift with the
// most recent desk activity.
func (d *deps) reportRoom(w http.ResponseWriter, r *http.Request, code string) (*hub.Room, bool) {
	ip := clientIP(r, d.trusted)
	if d.workersMisses.over(ip) || d.workersLimit.hit(ip) {
		writeError(w, r, http.StatusTooManyRequests, "too_many_requests")
		return nil, false
	}
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		var best *hub.Room
		bestActive := false
		bestAt := int64(math.MinInt64)
		codes := d.Rooms.ListOpenCodes()
		sort.Strings(codes)
		for _, c := range codes {
			room, ok := d.Rooms.Get(c)
			if !ok {
				continue
			}
			active := roomHasWebDesk(room)
			at := room.LastDeskAt()
			if best == nil || (active && !bestActive) || (active == bestActive && at > bestAt) {
				best, bestActive, bestAt = room, active, at
			}
		}
		if best == nil {
			writeError(w, r, http.StatusNotFound, "room_closed")
			return nil, false
		}
		return best, true
	}
	room, ok := d.Rooms.Get(code)
	if !ok {
		d.workersMisses.hit(ip)
		writeError(w, r, http.StatusNotFound, "room_closed")
		return nil, false
	}
	return room, true
}

// normalizedRoomOwner maps the stored owner (which the Go side may have saved
// as the built-in login) through Node's ownerOf().
func normalizedRoomOwner(owner string) string {
	return v1OwnerOf(strings.TrimSpace(owner))
}

func (d *deps) storedRoomOwner(code string) string {
	if d.Store != nil {
		if stored, err := d.Store.GetRoom(code); err == nil && stored != nil {
			return normalizedRoomOwner(stored.Owner)
		}
	}
	return ""
}

// legacyCanSeeRoom mirrors canSeeRoom() in server/app.mjs:593.
func (d *deps) legacyCanSeeRoom(claims auth.Claims, room store.Room) bool {
	if claims.Login == "chief" {
		return true
	}
	if normalizedRoomOwner(room.Owner) == v1OwnerOf(claims.Login) {
		return true
	}
	return d.isShiftMember(room.Code, claims.Login)
}

func legacyArchiveItem(room store.Room) map[string]any {
	var closed any
	if room.ClosedAt != nil {
		closed = *room.ClosedAt
	}
	var summary any
	if len(room.Summary) > 0 {
		summary = json.RawMessage(room.Summary)
	}
	return map[string]any{
		"code":        room.Code,
		"createdAt":   room.CreatedAt,
		"closedAt":    closed,
		"closeReason": room.CloseReason,
		"summary":     summary,
	}
}

func legacyTaskRowsFromState(st engine.State) []map[string]any {
	type row struct {
		t    engine.OtoTask
		data map[string]any
	}
	order := make([]string, 0)
	byID := map[string]engine.OtoTask{}
	for _, list := range [][]engine.OtoTask{st.ArchivedTasks, st.AllHistoricalTasks, st.Tasks} {
		for _, t := range list {
			if _, seen := byID[t.ID]; !seen {
				order = append(order, t.ID)
			}
			byID[t.ID] = t
		}
	}
	if len(order) > 500 {
		order = order[:500]
	}
	numOrNil := func(p *float64) any {
		if p == nil {
			return nil
		}
		return *p
	}
	rows := make([]row, 0, len(order))
	for _, id := range order {
		t := byID[id]
		crew := make([]string, 0, len(t.Crew))
		for _, m := range t.Crew {
			crew = append(crew, m.WorkerName)
		}
		status := t.Status
		if t.CancelledAtSimSec != nil {
			status = "CANCELLED"
		}
		stand := strings.TrimSpace(t.StandLabel)
		lower := strings.ToLower(stand)
		if strings.HasPrefix(lower, "стоянка") {
			stand = strings.TrimSpace(stand[len("стоянка"):])
		}
		defect := t.DefectLabel
		if defect == "" {
			defect = t.CategoryLabel
		}
		sla := t.SlaLimitMinutes
		if sla == 0 {
			sla = 15
		}
		var reason any
		if t.CancelReason != "" {
			reason = t.CancelReason
		}
		rows = append(rows, row{t: t, data: map[string]any{
			"id": t.ID, "stand": stand, "defect": defect, "priority": t.Priority,
			"status": status, "createdAtSimSec": numOrNil(t.CreatedAtSimSec),
			"arrivedAtSimSec": numOrNil(t.ArrivedAtSimSec), "completedAtSimSec": numOrNil(t.CompletedAtSimSec),
			"cancelledAtSimSec": numOrNil(t.CancelledAtSimSec), "cancelReason": reason,
			"crew": crew, "slaLimitMinutes": sla,
		}})
	}
	createdAt := func(t engine.OtoTask) float64 {
		if t.CreatedAtSimSec == nil {
			return 0
		}
		return *t.CreatedAtSimSec
	}
	sort.SliceStable(rows, func(i, j int) bool { return createdAt(rows[i].t) < createdAt(rows[j].t) })
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		out = append(out, r.data)
	}
	return out
}

func legacyTaskRows(snapData json.RawMessage) []map[string]any {
	if len(snapData) == 0 {
		return []map[string]any{}
	}
	st, ok := v1SnapshotState(snapData)
	if !ok {
		return []map[string]any{}
	}
	return legacyTaskRowsFromState(st)
}

// legacySnapKey computes airportKeyOf(snapshot.state...): the top-level
// customElements/customConnections win over state's copies, like Node's ??.
func legacySnapKey(snapData json.RawMessage) string {
	var head struct {
		State             engine.State    `json:"state"`
		CustomElements    json.RawMessage `json:"customElements"`
		CustomConnections json.RawMessage `json:"customConnections"`
	}
	if err := json.Unmarshal(snapData, &head); err != nil {
		return ""
	}
	st := head.State
	els := st.CustomElements
	if len(head.CustomElements) > 0 && string(head.CustomElements) != "null" {
		var parsed []engine.AirportElement
		if json.Unmarshal(head.CustomElements, &parsed) == nil {
			els = parsed
		}
	}
	conns := st.CustomConnections
	if len(head.CustomConnections) > 0 && string(head.CustomConnections) != "null" {
		var parsed []engine.AirportConnection
		if json.Unmarshal(head.CustomConnections, &parsed) == nil {
			conns = parsed
		}
	}
	mode := st.AirfieldMode
	if mode == "" {
		mode = "SVO"
	}
	return v1AirportKeyOf(mode, els, conns)
}

func legacyEventView(ev store.Event, keepIP bool) map[string]any {
	data := map[string]any{}
	if len(ev.Data) > 0 {
		_ = json.Unmarshal(ev.Data, &data)
	}
	if data == nil {
		data = map[string]any{}
	}
	if !keepIP {
		delete(data, "ip")
	}
	var room any
	if ev.Room != "" {
		room = ev.Room
	}
	return map[string]any{
		"id": ev.ID, "ts": ev.TS, "actor": ev.Actor, "type": ev.Type,
		"data": data, "room": room,
	}
}

func legacyCommandView(c store.Command) map[string]any {
	payload := map[string]any{}
	if len(c.Payload) > 0 {
		_ = json.Unmarshal(c.Payload, &payload)
	}
	if payload == nil {
		payload = map[string]any{}
	}
	var room any
	if c.Room != "" {
		room = c.Room
	}
	return map[string]any{
		"id": c.ID, "ts": c.TS, "simSec": c.SimSec, "actor": c.Actor,
		"role": c.Role, "type": c.Type, "payload": payload, "room": room,
	}
}

func legacyDecisionView(dec store.Decision) map[string]any {
	data := map[string]any{}
	if len(dec.Data) > 0 {
		_ = json.Unmarshal(dec.Data, &data)
	}
	if data == nil {
		data = map[string]any{}
	}
	out := map[string]any{
		"id": dec.ID, "ts": dec.TS, "simSec": dec.SimSec, "taskId": dec.TaskID,
		"stand": dec.Stand, "priority": dec.Priority, "etaMin": dec.EtaMin,
		"intuitiveEtaMin": dec.IntuitiveEtaMin, "auditOk": dec.AuditOK, "data": data,
	}
	return out
}

// legacyPageSlice mirrors store.mjs pageSql()/pager(): when afterId > 0 the
// next rows above it are selected ascending and reversed; otherwise the newest
// rows below beforeId are returned descending.
func legacyPageSlice[T any](rows []T, idOf func(T) int64, limit int, after, before int64) []T {
	filtered := make([]T, 0, len(rows))
	for _, row := range rows {
		id := idOf(row)
		if id <= after {
			continue
		}
		if before > 0 && id >= before {
			continue
		}
		filtered = append(filtered, row)
	}
	if after > 0 {
		sort.SliceStable(filtered, func(i, j int) bool { return idOf(filtered[i]) < idOf(filtered[j]) })
		if len(filtered) > limit {
			filtered = filtered[:limit]
		}
		for i, j := 0, len(filtered)-1; i < j; i, j = i+1, j-1 {
			filtered[i], filtered[j] = filtered[j], filtered[i]
		}
		return filtered
	}
	sort.SliceStable(filtered, func(i, j int) bool { return idOf(filtered[i]) > idOf(filtered[j]) })
	if len(filtered) > limit {
		filtered = filtered[:limit]
	}
	return filtered
}

func reverseAny[T any](items []T) {
	for i, j := 0, len(items)-1; i < j; i, j = i+1, j-1 {
		items[i], items[j] = items[j], items[i]
	}
}

// legacyJournalQuery parses limit/after/before via intParam.
func legacyJournalQuery(w http.ResponseWriter, r *http.Request) (limit int, after, before int64, ok bool) {
	lim, ok1 := legacyIntParam(w, r, "limit", 100, 1, 1000)
	if !ok1 {
		return 0, 0, 0, false
	}
	a, ok2 := legacyIntParam(w, r, "after", 0, 0, jsMaxSafeInteger)
	if !ok2 {
		return 0, 0, 0, false
	}
	b, ok3 := legacyIntParam(w, r, "before", 0, 0, jsMaxSafeInteger)
	if !ok3 {
		return 0, 0, 0, false
	}
	return int(lim), a, b, true
}

func (d *deps) legacyJournalEvents(w http.ResponseWriter, r *http.Request, claims auth.Claims, limit int, after, before int64) {
	keepIP := claims.Login == "chief"
	out := make([]map[string]any, 0)
	if d.Store != nil {
		rows, _ := d.Store.ListEvents(claims.Room, 1000)
		rows = legacyPageSlice(rows, func(e store.Event) int64 { return e.ID }, limit, after, before)
		for _, ev := range rows {
			out = append(out, legacyEventView(ev, keepIP))
		}
	}
	writeJSON(w, r, http.StatusOK, out)
}

func (d *deps) legacyJournalCommands(w http.ResponseWriter, r *http.Request, claims auth.Claims, limit int, after, before int64) {
	out := make([]map[string]any, 0)
	if d.Store != nil {
		rows, _ := d.Store.ListCommands(claims.Room, 1000)
		rows = legacyPageSlice(rows, func(c store.Command) int64 { return c.ID }, limit, after, before)
		for _, c := range rows {
			out = append(out, legacyCommandView(c))
		}
	}
	writeJSON(w, r, http.StatusOK, out)
}

func (d *deps) legacyJournalDecisions(w http.ResponseWriter, r *http.Request, claims auth.Claims, limit int, after, before int64) {
	out := make([]map[string]any, 0)
	if d.Store != nil {
		if task := r.URL.Query().Get("task"); task != "" {
			rows, _ := d.Store.ListDecisions(claims.Room, 1000)
			filtered := make([]store.Decision, 0)
			for _, dec := range rows {
				if dec.TaskID == task {
					filtered = append(filtered, dec)
				}
			}
			sort.SliceStable(filtered, func(i, j int) bool { return filtered[i].ID < filtered[j].ID })
			for _, dec := range filtered {
				out = append(out, legacyDecisionView(dec))
			}
			writeJSON(w, r, http.StatusOK, out)
			return
		}
		rows, _ := d.Store.ListDecisions(claims.Room, 1000)
		rows = legacyPageSlice(rows, func(dec store.Decision) int64 { return dec.ID }, limit, after, before)
		for _, dec := range rows {
			out = append(out, legacyDecisionView(dec))
		}
	}
	writeJSON(w, r, http.StatusOK, out)
}

// legacyTimelineFor mirrors timelineFor() in server/app.mjs:755-774.
func (d *deps) legacyTimelineFor(w http.ResponseWriter, r *http.Request, roomCode string, claims auth.Claims) {
	limit64, ok := legacyIntParam(w, r, "limit", 200, 1, 1000)
	if !ok {
		return
	}
	since, ok := legacyIntParam(w, r, "since", 0, 0, jsMaxSafeInteger)
	if !ok {
		return
	}
	rawKinds := r.URL.Query().Get("kinds")
	if rawKinds == "" {
		rawKinds = "command,decision,event"
	}
	kinds := map[string]bool{}
	for _, part := range strings.Split(rawKinds, ",") {
		part = strings.TrimSpace(part)
		if part != "command" && part != "decision" && part != "event" {
			writeErrorDetail(w, r, http.StatusBadRequest, "bad_query", "kinds: command, decision, event")
			return
		}
		kinds[part] = true
	}
	format := r.URL.Query().Get("format")
	if format == "" {
		format = "json"
	}
	if format != "json" && format != "csv" && format != "ndjson" {
		writeErrorDetail(w, r, http.StatusBadRequest, "bad_query", "format: json, csv, ndjson")
		return
	}
	actor := r.URL.Query().Get("actor")
	keepIP := claims.Login == "chief"
	rows := d.v1JournalMergeOpts(roomCode, int(limit64), since, kinds, actor, keepIP)
	filename := v1JournalFilename(roomCode, d.Now())
	switch format {
	case "csv":
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`.csv"`)
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, v1JournalCSV(rows))
	case "ndjson":
		w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		for _, row := range rows {
			b, _ := json.Marshal(v1TimelineRawJSON(row))
			_, _ = w.Write(append(b, '\n'))
		}
	default:
		items := make([]map[string]any, 0, len(rows))
		for _, row := range rows {
			items = append(items, v1TimelineRawJSON(row))
		}
		writeJSON(w, r, http.StatusOK, map[string]any{
			"room": roomCode, "count": len(items), "items": items,
		})
	}
}

func fmtHeaderFilename(code, prefix, ext string) string {
	return fmt.Sprintf(`attachment; filename="%s-%s.%s"`, prefix, code, ext)
}

// legacySubmitRequest mirrors ShiftHost.submitRequest() in server/host.mjs:705-720.
func (d *deps) legacySubmitRequest(room *hub.Room, body map[string]any) (string, string) {
	text := legacyCleanText(body["text"], 500)
	if utf8.RuneCountInString(text) < 3 {
		return "", "bad_text"
	}
	source := v1Str(body["source"])
	if !v1RequestSource[source] {
		return "", "bad_source"
	}
	standRaw := v1Str(body["standId"])
	lower := strings.ToLower(standRaw)
	var stand *engine.Stand
	for _, s := range v1Stands(room.Host.State()) {
		if s.ID == standRaw || s.Label == standRaw ||
			strings.ToLower(s.ID) == lower || strings.ToLower(s.Label) == lower {
			copy := s
			stand = &copy
			break
		}
	}
	if stand == nil {
		return "", "unknown_stand"
	}
	tail := legacyCleanText(body["tailNumber"], 12)
	if tail != "" && !v1RequestTail.MatchString(tail) {
		return "", "bad_tail"
	}
	reporter := legacyCleanText(body["reporter"], 60)
	flight := legacyCleanText(body["flight"], 12)
	id := fmt.Sprintf("REQ-%s-%d", strconv.FormatInt(d.Now().UnixMilli(), 36), v1RequestSeq.Add(1))
	request := map[string]any{
		"id": id, "source": source, "standId": stand.ID, "standLabel": stand.Label, "text": text,
	}
	if reporter != "" {
		request["reporter"] = reporter
	}
	if tail != "" {
		request["tailNumber"] = tail
	}
	if flight != "" {
		request["flight"] = flight
	}
	raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdSubmitRequest), "request": request})
	actor := reporter
	if actor == "" {
		actor = source
	}
	rejected, err := room.Host.ExecuteExternal(actor, "REPORTER", raw)
	if rejected != "" {
		return "", rejected
	}
	if err != nil {
		return "", "engine_error"
	}
	return id, ""
}

// legacyRequestStatus mirrors ShiftHost.requestStatus() in server/host.mjs:723-731.
func legacyRequestStatus(room *hub.Room, id string) map[string]any {
	if id == "" {
		return nil
	}
	st := room.Host.State()
	var req *engine.DefectRequest
	for i := range st.Requests {
		if st.Requests[i].ID == id {
			req = &st.Requests[i]
			break
		}
	}
	if req == nil {
		return nil
	}
	out := map[string]any{"id": req.ID, "status": req.Status}
	if req.RejectReason != "" {
		out["rejectReason"] = req.RejectReason
	}
	if req.TaskID != "" {
		var task *engine.OtoTask
		for i := range st.Tasks {
			if st.Tasks[i].ID == req.TaskID {
				copy := st.Tasks[i]
				task = &copy
				break
			}
		}
		if task == nil {
			for i := range st.AllHistoricalTasks {
				if st.AllHistoricalTasks[i].ID == req.TaskID {
					copy := st.AllHistoricalTasks[i]
					task = &copy
					break
				}
			}
		}
		if task != nil {
			out["call"] = map[string]any{
				"status": task.Status, "engineerAssigned": len(task.Crew) > 0,
			}
		}
	}
	return out
}
