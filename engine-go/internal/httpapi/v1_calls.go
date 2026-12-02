package httpapi

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

// registerV1Calls mounts the calls/crew/MCC/CRS/deferred group from
// server/integration/api.mjs:993-1220. Every path is explicit.
func (d *deps) registerV1Calls(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/calls", d.v1CallsList)
	mux.HandleFunc("POST /api/v1/calls", d.v1CallsCreate)
	mux.HandleFunc("POST /api/v1/calls/preview", d.v1CallsPreview)
	mux.HandleFunc("GET /api/v1/calls/{id}", d.v1CallGet)
	mux.HandleFunc("GET /api/v1/calls/{id}/decision", d.v1CallDecision)
	mux.HandleFunc("GET /api/v1/calls/{id}/crs", d.v1CallCrs)
	mux.HandleFunc("POST /api/v1/calls/{id}/cancel", d.v1CallCancel)
	mux.HandleFunc("POST /api/v1/calls/{id}/priority", d.v1CallPriority)
	mux.HandleFunc("POST /api/v1/calls/{id}/assign", d.v1CallAssign)
	mux.HandleFunc("POST /api/v1/calls/{id}/complete", d.v1CallComplete)
	mux.HandleFunc("POST /api/v1/calls/{id}/finding", d.v1CallFinding)
	mux.HandleFunc("POST /api/v1/calls/{id}/mcc", d.v1CallMcc)
	mux.HandleFunc("PUT /api/v1/calls/{id}/required-crew", d.v1CallRequiredCrew)
	mux.HandleFunc("POST /api/v1/calls/{id}/crew/{worker}/accept", d.v1CrewAccept)
	mux.HandleFunc("POST /api/v1/calls/{id}/crew/{worker}/decline", d.v1CrewDecline)
	mux.HandleFunc("POST /api/v1/calls/{id}/crew/{worker}/withdraw", d.v1CrewWithdraw)
	mux.HandleFunc("POST /api/v1/calls/{id}/crew/{worker}/finding", d.v1CrewFinding)
	mux.HandleFunc("POST /api/v1/calls/{id}/crew/{worker}/aog", d.v1CrewAog)
	mux.HandleFunc("POST /api/v1/calls/{id}/crew/{worker}/remove", d.v1CrewRemove)
	mux.HandleFunc("GET /api/v1/deferred", d.v1Deferred)
	mux.HandleFunc("GET /api/v1/crs/{code}", d.v1CrsByCode)
}

var (
	v1MccFindings  = []string{"CONFIRMED", "AOG", "NOT_CONFIRMED"}
	v1MccDecisions = []string{"RECTIFY", "DEFER", "AOG", "NO_FAULT"}
	v1IdemPattern  = regexp.MustCompile(`^[\w.:-]{6,80}$`)
)

const v1IdemTTLMs int64 = 24 * 3600 * 1000

type v1IdemEntry struct {
	At     int64
	Status int
	Body   []byte
	// Ready is non-nil while the first request with this key is still running.
	// Concurrent retries wait on it instead of executing the handler twice.
	Ready chan struct{}
}

func v1IdemReplay(w http.ResponseWriter, status int, body []byte) {
	w.Header().Set("idempotency-replayed", "true")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// v1Idempotent mirrors the idempotent() wrapper in
// server/integration/api.mjs:427-444. Node stores the in-flight promise, so a
// concurrent retry waits for the first request rather than applying twice.
// A failure is not remembered: a corrected request with the same key runs
// normally.
func (d *deps) v1Idempotent(w http.ResponseWriter, r *http.Request, claims auth.Claims, fn func() (int, any, bool)) {
	raw := r.Header.Get("Idempotency-Key")
	if raw == "" {
		if status, body, ok := fn(); ok {
			d.v1JSON(w, status, body)
		}
		return
	}
	if !v1IdemPattern.MatchString(raw) {
		d.v1Error(w, r, http.StatusBadRequest, "bad_idempotency_key", nil)
		return
	}
	key := claims.Login + "|" + r.Pattern + "|" + v1RouteParams(r) + "|" + raw

	d.idemMu.Lock()
	if d.idem == nil {
		d.idem = map[string]v1IdemEntry{}
	}
	for {
		entry, seen := d.idem[key]
		nowMs := d.Now().UnixMilli()
		if !seen {
			break
		}
		if entry.Ready != nil {
			ready := entry.Ready
			d.idemMu.Unlock()
			<-ready
			d.idemMu.Lock()
			continue
		}
		if nowMs-entry.At < v1IdemTTLMs {
			status, body := entry.Status, entry.Body
			d.idemMu.Unlock()
			v1IdemReplay(w, status, body)
			return
		}
		delete(d.idem, key)
		break
	}
	ready := make(chan struct{})
	d.idem[key] = v1IdemEntry{At: d.Now().UnixMilli(), Ready: ready}
	d.idemMu.Unlock()

	finished := false
	defer func() {
		if !finished {
			// A panicking handler must not leave a permanent Ready entry: close
			// waiters and let the next request run the handler again.
			d.idemMu.Lock()
			if entry, ok := d.idem[key]; ok && entry.Ready == ready {
				delete(d.idem, key)
				close(ready)
			}
			d.idemMu.Unlock()
		}
		if rec := recover(); rec != nil {
			panic(rec)
		}
	}()

	status, body, ok := fn()
	if !ok {
		// Wake waiters and let them retry: the failed request did not leave a
		// cached answer (Node deletes the entry on rejection, so a corrected
		// retry with the same key runs normally).
		d.idemMu.Lock()
		finished = true
		delete(d.idem, key)
		close(ready)
		d.idemMu.Unlock()
		return
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		d.idemMu.Lock()
		finished = true
		delete(d.idem, key)
		close(ready)
		d.idemMu.Unlock()
		d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
		return
	}
	nowMs := d.Now().UnixMilli()
	d.idemMu.Lock()
	if len(d.idem) >= 2000 {
		oldestKey, oldestAt := "", nowMs
		for k, e := range d.idem {
			if k == key || e.Ready != nil {
				continue
			}
			if oldestKey == "" || e.At < oldestAt {
				oldestKey, oldestAt = k, e.At
			}
		}
		if oldestKey != "" {
			delete(d.idem, oldestKey)
		}
	}
	d.idem[key] = v1IdemEntry{At: nowMs, Status: status, Body: encoded}
	finished = true
	close(ready)
	d.idemMu.Unlock()
	d.v1JSON(w, status, json.RawMessage(encoded))
}

func v1RouteParams(r *http.Request) string {
	parts := make([]string, 0, 3)
	for _, name := range []string{"id", "worker", "code"} {
		if v := r.PathValue(name); v != "" {
			parts = append(parts, v)
		}
	}
	return strings.Join(parts, "/")
}

// v1QueryInt is intParam() from server/app.mjs:245-248: absent/empty means the
// fallback, a non-integer or too-small value is 400 bad_query, and only the
// upper bound is clamped.
func (d *deps) v1QueryInt(w http.ResponseWriter, r *http.Request, name string, fallback, minV, maxV int) (int, bool) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return fallback, true
	}
	n, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) || n != math.Trunc(n) || n < float64(minV) {
		d.v1Error(w, r, http.StatusBadRequest, "bad_query", name+": целое не меньше "+strconv.Itoa(minV))
		return 0, false
	}
	if n > float64(maxV) {
		return maxV, true
	}
	return int(n), true
}

// GET /api/v1/calls — the call register, open by default.
func (d *deps) v1CallsList(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	q := r.URL.Query()
	rawState := q.Get("state")
	if rawState == "" {
		rawState = "open"
	}
	wanted := strings.Split(rawState, ",")
	for _, x := range wanted {
		if x != "open" && x != "all" && !v1Contains(v1CallStates, x) {
			d.v1Error(w, r, http.StatusBadRequest, "bad_query", "state")
			return
		}
	}
	clock := v1NewClock(st, d.Now().UnixMilli())
	risks := map[string]*v1Risk{}
	slarisks := v1SlaRisks(st)
	for i := range slarisks {
		risks[slarisks[i].TaskID] = &slarisks[i]
	}
	tail := q.Get("tail")
	stand := q.Get("stand")
	ref := q.Get("externalRef")
	priority := q.Get("priority")
	worker := ""
	if q.Get("worker") != "" {
		worker = v1WorkerIDOf(st, q.Get("worker"))
		if worker == "" {
			worker = "-"
		}
	}
	rows := make([]engine.OtoTask, 0)
	for _, t := range v1AllCalls(st) {
		cs := v1CallState(t, st.Notifications)
		show := false
		for _, x := range wanted {
			if x == "all" || x == cs || (x == "open" && cs != "COMPLETED" && cs != "CANCELLED") {
				show = true
				break
			}
		}
		if !show {
			continue
		}
		if tail != "" && t.TailNumber != tail {
			continue
		}
		if stand != "" && shortStandLabel(t.StandLabel) != stand && t.StandID != stand {
			continue
		}
		if ref != "" && t.ExternalRef != ref {
			continue
		}
		if priority != "" && t.Priority != priority {
			continue
		}
		if worker != "" {
			found := false
			for _, m := range t.Crew {
				if m.WorkerID == worker {
					found = true
					break
				}
			}
			if !found {
				continue
			}
		}
		rows = append(rows, t)
	}
	limit, ok := d.v1QueryInt(w, r, "limit", 200, 1, 1000)
	if !ok {
		return
	}
	offset, ok := d.v1QueryInt(w, r, "cursor", 0, 0, math.MaxInt32)
	if !ok {
		return
	}
	if offset > len(rows) {
		offset = len(rows)
	}
	end := offset + limit
	if end > len(rows) {
		end = len(rows)
	}
	items := make([]map[string]any, 0, end-offset)
	for _, t := range rows[offset:end] {
		items = append(items, v1CallViewWithCrs(t, st, clock, risks[t.ID]))
	}
	var next any
	if end < len(rows) {
		next = strconv.Itoa(end)
	}
	d.v1JSON(w, http.StatusOK, map[string]any{"items": items, "total": len(rows), "nextCursor": next})
}

// POST /api/v1/calls — build an external call and dispatch it through the same
// command as the desk form. The reporter's own number is a natural duplicate
// guard independent of server memory.
func (d *deps) v1CallsCreate(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		ref := v1CleanText(v1Str(body["externalRef"]), 80)
		if ref != "" {
			for _, t := range v1AllCalls(room.Host.State()) {
				if t.ExternalRef == ref && t.CancelledAtSimSec == nil {
					w.Header().Set("idempotency-replayed", "true")
					cur := room.Host.State()
					return http.StatusOK, v1CallViewWithCrs(t, cur, v1NewClock(cur, d.Now().UnixMilli()), v1RiskFor(cur, t.ID)), true
				}
			}
		}
		task, status, code, detail := d.v1DraftCall(room, body, d.v1NewCallID())
		if status != 0 {
			d.v1Error(w, r, status, code, detail)
			return 0, nil, false
		}
		if ref != "" {
			task.ExternalRef = ref
		}
		raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdCreateCall), "task": task})
		actor, role := d.v1ActorRole(claims, false)
		rejected, err := room.Host.ExecuteExternal(actor, role, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		st := room.Host.State()
		created := v1FindTask(st, task.ID)
		if created == nil {
			d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
			return 0, nil, false
		}
		return http.StatusCreated, v1CallViewWithCrs(*created, st, v1NewClock(st, d.Now().UnixMilli()), nil), true
	})
}

// POST /api/v1/calls/preview — the same dispatch core as a real send, without
// changing the shift.
func (d *deps) v1CallsPreview(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	task, status, code, detail := d.v1DraftCall(room, body, "PREVIEW")
	if status != 0 {
		d.v1Error(w, r, status, code, detail)
		return
	}
	st := room.Host.State()
	plan := v1PreviewDispatch(st, task)
	crewOut := make([]map[string]any, 0, len(plan.Crew))
	maxEta := 0.0
	for _, m := range plan.Crew {
		crewOut = append(crewOut, map[string]any{
			"workerId": m.WorkerID, "name": m.WorkerName, "category": m.CategoryCode,
			"etaMin": m.EtaMinutes, "transport": m.VehicleLabel,
		})
		if m.EtaMinutes > maxEta {
			maxEta = m.EtaMinutes
		}
	}
	var eta any
	if len(plan.Crew) > 0 {
		eta = v1Round1(maxEta)
	}
	slaLeft := v1Round1(task.SlaLimitMinutes - math.Max(0, st.SimClockSec-derefFloat(task.CreatedAtSimSec, st.SimClockSec))/60)
	var willMeet any
	if eta != nil {
		willMeet = eta.(float64) <= slaLeft
	}
	out := map[string]any{
		"crew":   crewOut,
		"etaMin": eta,
		"sla":    map[string]any{"limitMin": task.SlaLimitMinutes, "leftMin": slaLeft, "willMeet": willMeet},
		"fault":  v1FaultView(task),
	}
	if plan.WaitingReason != "" {
		out["waitingReason"] = plan.WaitingReason
	}
	if plan.PartPlan != nil {
		out["part"] = plan.PartPlan
	}
	d.v1JSON(w, http.StatusOK, out)
}

// GET /api/v1/calls/{id} — one call regardless of age.
func (d *deps) v1CallGet(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	t := v1FindTask(st, r.PathValue("id"))
	if t == nil {
		d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
		return
	}
	d.v1JSON(w, http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, t.ID)))
}

// GET /api/v1/calls/{id}/decision — why the crew looks like this.
func (d *deps) v1CallDecision(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	t := v1FindTask(st, r.PathValue("id"))
	if t == nil {
		d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
		return
	}
	assigned := make([]map[string]any, 0, len(t.Crew))
	for _, m := range t.Crew {
		assigned = append(assigned, map[string]any{
			"workerId": m.WorkerID, "name": m.WorkerName,
			"etaMin": m.EtaMinutes, "transport": m.VehicleLabel,
		})
	}
	out := map[string]any{
		"callId":   t.ID,
		"priority": t.Priority,
		"assigned": assigned,
		"removed":  append([]engine.RemovedWorker{}, t.RemovedWorkers...),
	}
	if t.OverrideReason != "" {
		out["manualOverride"] = t.OverrideReason
	}
	if t.WaitingReason != "" {
		out["waitingReason"] = t.WaitingReason
	}
	for _, stat := range st.DispatchStats {
		if stat.TaskID != t.ID {
			continue
		}
		var candidates, fastest, passed any
		if stat.CandidateCount != nil {
			candidates = *stat.CandidateCount
		}
		if stat.FastestAvailableEta != nil {
			fastest = *stat.FastestAvailableEta
		}
		if stat.AuditOK != nil {
			passed = *stat.AuditOK
		}
		out["audit"] = map[string]any{
			"candidates": candidates, "fastestAvailableEtaMin": fastest, "passed": passed,
			"systemEtaMin": stat.SystemEtaMinutes, "intuitiveEtaMin": stat.IntuitiveEtaMinutes,
			"savedMin": stat.SavedMinutes, "withinSla": stat.Within15,
		}
		break
	}
	if t.PartPlan != nil {
		out["partDecision"] = t.PartPlan.Explanation
	}
	available := make([]map[string]any, 0)
	if t.Status == "QUEUED" || t.Status == "DISPATCHED" {
		draft := *t
		draft.Crew = []engine.TaskCrewMember{}
		draft.Status = "QUEUED"
		plan := v1PreviewDispatch(st, draft)
		for _, c := range plan.Candidates {
			available = append(available, map[string]any{
				"workerId": c.WorkerID, "name": c.WorkerName, "category": c.CategoryCode,
				"etaMin": c.EtaMinutes, "transport": c.VehicleLabel,
			})
		}
	}
	out["availableNow"] = available
	d.v1JSON(w, http.StatusOK, out)
}

// GET /api/v1/calls/{id}/crs — the certificate issued on completion.
func (d *deps) v1CallCrs(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	t := v1FindTask(st, r.PathValue("id"))
	if t == nil {
		d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
		return
	}
	crs := v1BuildCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()))
	if crs == nil {
		d.v1Error(w, r, http.StatusNotFound, "crs_not_issued", nil)
		return
	}
	out := map[string]any{"callId": t.ID}
	for k, v := range crs {
		out[k] = v
	}
	d.v1JSON(w, http.StatusOK, out)
}

// POST /api/v1/calls/{id}/cancel — a repeated cancel is not an error.
func (d *deps) v1CallCancel(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		id := r.PathValue("id")
		st := room.Host.State()
		if t := v1FindTask(st, id); t != nil && (t.CancelledAtSimSec != nil || t.Status == "COMPLETED") {
			return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
		}
		reason := v1CleanText(v1Str(body["reason"]), 120)
		if reason == "" {
			reason = "отмена внешней системой"
		}
		raw, _ := json.Marshal(map[string]any{
			"type": string(engine.CmdCancelCall), "taskId": id, "reason": reason,
		})
		actor, role := d.v1ActorRole(claims, false)
		rejected, err := room.Host.ExecuteExternal(actor, role, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		st = room.Host.State()
		t := v1FindTask(st, id)
		if t == nil {
			d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
			return 0, nil, false
		}
		return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
	})
}

// POST /api/v1/calls/{id}/priority — AOG through the API needs the override
// scope; a dispatcher token is refused, exactly like Node.
func (d *deps) v1CallPriority(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		priority := v1Str(body["priority"])
		if priority == "AOG" && d.v1EffectiveRole(claims) != hub.RoleShiftLead {
			d.v1Error(w, r, http.StatusForbidden, "aog_by_engineer", nil)
			return 0, nil, false
		}
		id := r.PathValue("id")
		st := room.Host.State()
		if t := v1CancelledTask(st, id); t != nil {
			return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
		}
		if t := v1FindTask(st, id); t != nil && t.Status == "COMPLETED" {
			return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
		}
		raw, _ := json.Marshal(map[string]any{
			"type": string(engine.CmdSetPriority), "taskId": id, "priority": priority,
		})
		actor, role := d.v1ActorRole(claims, false)
		rejected, err := room.Host.ExecuteExternal(actor, role, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		st = room.Host.State()
		t := v1FindTask(st, id)
		if t == nil {
			d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
			return 0, nil, false
		}
		return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
	})
}

// POST /api/v1/calls/{id}/assign — the shift lead pins a worker with a reason.
func (d *deps) v1CallAssign(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "override") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		st := room.Host.State()
		workerID := v1WorkerIDOf(st, v1Str(body["worker"]))
		reason := v1CleanText(v1Str(body["reason"]), 200)
		if workerID == "" || len(reason) < 3 {
			d.v1Error(w, r, http.StatusBadRequest, "bad_assignment", nil)
			return 0, nil, false
		}
		id := r.PathValue("id")
		raw, _ := json.Marshal(map[string]any{
			"type": string(engine.CmdManualAssign), "taskId": id, "workerId": workerID, "reason": reason,
		})
		if t := v1CancelledTask(st, id); t != nil {
			return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
		}
		actor, role := d.v1ActorRole(claims, true)
		rejected, err := room.Host.ExecuteExternal(actor, role, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		st = room.Host.State()
		t := v1FindTask(st, id)
		if t == nil {
			d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
			return 0, nil, false
		}
		return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
	})
}

// POST /api/v1/calls/{id}/complete — crew reports work finished; the response
// is 202 even when the core has nothing to change.
func (d *deps) v1CallComplete(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		id := r.PathValue("id")
		st := room.Host.State()
		if t := v1CancelledTask(st, id); t != nil {
			return http.StatusAccepted, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
		}
		t := v1FindTask(st, id)
		if t == nil {
			d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
			return 0, nil, false
		}
		// Node accepts FINISH_WORK only for a call already in work
		// (server/host.mjs:1527-1532); anything else is 409 not_in_work.
		if t.Status != "WORKING" && t.Status != "AWAITING_CLOSE" {
			d.v1Error(w, r, http.StatusConflict, "not_in_work", nil)
			return 0, nil, false
		}
		cmd := map[string]any{"type": string(engine.CmdFinishWork), "taskId": id}
		if ref := v1CleanText(v1Str(body["reference"]), 80); ref != "" {
			cmd["reference"] = ref
		}
		raw, _ := json.Marshal(cmd)
		actor, role := d.v1ActorRole(claims, false)
		rejected, err := room.Host.ExecuteExternal(actor, role, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		st = room.Host.State()
		t = v1FindTask(st, id)
		if t == nil {
			d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
			return 0, nil, false
		}
		return http.StatusAccepted, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
	})
}

// POST /api/v1/calls/{id}/finding — inspection result reported via radio.
func (d *deps) v1CallFinding(w http.ResponseWriter, r *http.Request) {
	d.v1CallFindingFor(w, r, "")
}

func (d *deps) v1CallFindingFor(w http.ResponseWriter, r *http.Request, workerID string) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		finding := v1Str(body["finding"])
		if !v1Contains(v1MccFindings, finding) {
			d.v1Error(w, r, http.StatusBadRequest, "bad_command", "finding: "+strings.Join(v1MccFindings, ", "))
			return 0, nil, false
		}
		id := r.PathValue("id")
		if t := v1CancelledTask(room.Host.State(), id); t != nil {
			st := room.Host.State()
			return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
		}
		cmd := map[string]any{"type": string(engine.CmdMCCFinding), "taskId": id, "finding": finding}
		if note := v1CleanText(v1Str(body["note"]), 200); note != "" {
			cmd["note"] = note
		}
		raw, _ := json.Marshal(cmd)
		actor, role := d.v1ActorRole(claims, false)
		if workerID != "" {
			role = hub.RoleEngineer
		}
		var rejected string
		var err error
		if workerID != "" {
			rejected, err = room.Host.ExecuteExternalAs(actor, role, workerID, raw)
		} else {
			rejected, err = room.Host.ExecuteExternal(actor, role, raw)
		}
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		st := room.Host.State()
		t := v1FindTask(st, id)
		if t == nil {
			d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
			return 0, nil, false
		}
		return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
	})
}

// POST /api/v1/calls/{id}/mcc — MCC decision on the defect.
func (d *deps) v1CallMcc(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "override") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		decision := v1Str(body["decision"])
		if !v1Contains(v1MccDecisions, decision) {
			d.v1Error(w, r, http.StatusBadRequest, "bad_mcc", "decision: "+strings.Join(v1MccDecisions, ", "))
			return 0, nil, false
		}
		id := r.PathValue("id")
		if t := v1CancelledTask(room.Host.State(), id); t != nil {
			st := room.Host.State()
			return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
		}
		cmd := map[string]any{"type": string(engine.CmdMCCDecision), "taskId": id, "decision": decision}
		if melRef := v1CleanText(v1Str(body["melRef"]), 40); melRef != "" {
			cmd["melRef"] = melRef
		}
		if comment := v1CleanText(v1Str(body["comment"]), 200); comment != "" {
			cmd["comment"] = comment
		}
		if raw, has := body["dueDays"]; has && raw != nil {
			if n, isNum := raw.(float64); isNum {
				cmd["dueDays"] = int(n)
			}
		}
		if proc, isMap := body["procedures"].(map[string]any); isMap {
			cmd["procedures"] = map[string]any{"m": proc["m"] == true, "o": proc["o"] == true}
		}
		if placard, isBool := body["placard"].(bool); isBool {
			cmd["placard"] = placard
		}
		encoded, _ := json.Marshal(cmd)
		actor, role := d.v1ActorRole(claims, true)
		rejected, err := room.Host.ExecuteExternal(actor, role, encoded)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		st := room.Host.State()
		t := v1FindTask(st, id)
		if t == nil {
			d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
			return 0, nil, false
		}
		return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
	})
}

// PUT /api/v1/calls/{id}/required-crew — change the crew composition.
func (d *deps) v1CallRequiredCrew(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "override") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if t := v1CancelledTask(room.Host.State(), id); t != nil {
		st := room.Host.State()
		d.v1JSON(w, http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)))
		return
	}
	cmd := map[string]any{
		"type": string(engine.CmdSetTaskRequiredCrew), "taskId": id,
		"requiredCrew": v1CrewIn(body["requiredCrew"]),
	}
	if rebuild, isBool := body["rebuild"].(bool); isBool {
		cmd["rebuild"] = rebuild
	}
	if reason := v1CleanText(v1Str(body["reason"]), 120); reason != "" {
		cmd["reason"] = reason
	}
	raw, _ := json.Marshal(cmd)
	actor, role := d.v1ActorRole(claims, true)
	rejected, err := room.Host.ExecuteExternal(actor, role, raw)
	if rejected != "" {
		d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
		return
	}
	if err != nil {
		d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
		return
	}
	st := room.Host.State()
	t := v1FindTask(st, id)
	if t == nil {
		d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
		return
	}
	d.v1JSON(w, http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)))
}

// GET /api/v1/deferred — DEFER decisions, newest first.
func (d *deps) v1Deferred(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	nowMs := d.Now().UnixMilli()
	items := make([]map[string]any, 0, len(st.DeferredDefects))
	for i := len(st.DeferredDefects) - 1; i >= 0; i-- {
		items = append(items, v1DeferredView(st.DeferredDefects[i], nowMs))
	}
	d.v1JSON(w, http.StatusOK, v1List(items))
}

// GET /api/v1/crs/{code} — find a certificate by code or short hash.
func (d *deps) v1CrsByCode(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	clock := v1NewClock(st, d.Now().UnixMilli())
	code := r.PathValue("code")
	for _, t := range v1AllCalls(st) {
		crs := v1BuildCrs(t, st, clock)
		if crs == nil {
			continue
		}
		if crs["code"] == code || crs["hash"] == code {
			out := map[string]any{
				"valid": true, "callId": t.ID,
				"tail": t.TailNumber, "stand": shortStandLabel(t.StandLabel),
			}
			for k, v := range crs {
				out[k] = v
			}
			d.v1JSON(w, http.StatusOK, out)
			return
		}
	}
	d.v1Error(w, r, http.StatusNotFound, "crs_not_found", nil)
}

// ── crew responses ─────────────────────────────────────────────────────────

func (d *deps) v1CrewAccept(w http.ResponseWriter, r *http.Request) {
	d.v1CrewRespond(w, r, true)
}

func (d *deps) v1CrewDecline(w http.ResponseWriter, r *http.Request) {
	d.v1CrewRespond(w, r, false)
}

func (d *deps) v1CrewRespond(w http.ResponseWriter, r *http.Request, accept bool) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "crew:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		ctx, ok := d.v1CrewContext(w, r, room)
		if !ok {
			return 0, nil, false
		}
		if ctx.Notice == nil {
			d.v1Error(w, r, http.StatusConflict, "not_yours", nil)
			return 0, nil, false
		}
		raw, _ := json.Marshal(map[string]any{
			"type": string(engine.CmdRespond), "notificationId": ctx.Notice.ID, "accept": accept,
		})
		actor, _ := d.v1ActorRole(claims, false)
		rejected, err := room.Host.ExecuteExternalAs(actor, hub.RoleEngineer, ctx.WorkerID, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		return d.v1CallAfter(room, r, ctx.Call.ID, w)
	})
}

func (d *deps) v1CrewWithdraw(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "crew:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		ctx, ok := d.v1CrewContext(w, r, room)
		if !ok {
			return 0, nil, false
		}
		if ctx.Notice == nil {
			d.v1Error(w, r, http.StatusConflict, "not_yours", nil)
			return 0, nil, false
		}
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		cmd := map[string]any{"type": string(engine.CmdWithdraw), "notificationId": ctx.Notice.ID}
		if reason := v1CleanText(v1Str(body["reason"]), 120); reason != "" {
			cmd["reason"] = reason
		}
		raw, _ := json.Marshal(cmd)
		actor, _ := d.v1ActorRole(claims, false)
		rejected, err := room.Host.ExecuteExternalAs(actor, hub.RoleEngineer, ctx.WorkerID, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		return d.v1CallAfter(room, r, ctx.Call.ID, w)
	})
}

func (d *deps) v1CrewFinding(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "crew:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		ctx, ok := d.v1CrewContext(w, r, room)
		if !ok {
			return 0, nil, false
		}
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		finding := v1Str(body["finding"])
		if !v1Contains(v1MccFindings, finding) {
			d.v1Error(w, r, http.StatusBadRequest, "bad_command", "finding: "+strings.Join(v1MccFindings, ", "))
			return 0, nil, false
		}
		cmd := map[string]any{"type": string(engine.CmdMCCFinding), "taskId": ctx.Call.ID, "finding": finding}
		if note := v1CleanText(v1Str(body["note"]), 200); note != "" {
			cmd["note"] = note
		}
		raw, _ := json.Marshal(cmd)
		actor, _ := d.v1ActorRole(claims, false)
		rejected, err := room.Host.ExecuteExternalAs(actor, hub.RoleEngineer, ctx.WorkerID, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		return d.v1CallAfter(room, r, ctx.Call.ID, w)
	})
}

func (d *deps) v1CrewAog(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "crew:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		ctx, ok := d.v1CrewContext(w, r, room)
		if !ok {
			return 0, nil, false
		}
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		aog, isBool := body["aog"].(bool)
		if !isBool {
			d.v1Error(w, r, http.StatusBadRequest, "bad_aog", nil)
			return 0, nil, false
		}
		priority := "URGENT"
		if aog {
			priority = "AOG"
		} else if ctx.Call.BasePriority != "" {
			priority = ctx.Call.BasePriority
		}
		raw, _ := json.Marshal(map[string]any{
			"type": string(engine.CmdSetPriority), "taskId": ctx.Call.ID, "priority": priority,
		})
		actor, _ := d.v1ActorRole(claims, false)
		rejected, err := room.Host.ExecuteExternalAs(actor, hub.RoleEngineer, ctx.WorkerID, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		return d.v1CallAfter(room, r, ctx.Call.ID, w)
	})
}

func (d *deps) v1CrewRemove(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "override") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		ctx, ok := d.v1CrewContext(w, r, room)
		if !ok {
			return 0, nil, false
		}
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		reason := v1CleanText(v1Str(body["reason"]), 200)
		if len(reason) < 3 {
			d.v1Error(w, r, http.StatusBadRequest, "bad_assignment", nil)
			return 0, nil, false
		}
		// The core silently ignores removal from work already started, so the
		// route checks the state first.
		inCrew := false
		for _, m := range ctx.Call.Crew {
			if m.WorkerID == ctx.WorkerID {
				inCrew = true
				break
			}
		}
		if ctx.Call.Status != "DISPATCHED" || !inCrew {
			d.v1Error(w, r, http.StatusConflict, "crew_not_removable", nil)
			return 0, nil, false
		}
		raw, _ := json.Marshal(map[string]any{
			"type": string(engine.CmdUnassign), "taskId": ctx.Call.ID, "workerId": ctx.WorkerID, "reason": reason,
		})
		actor, role := d.v1ActorRole(claims, true)
		rejected, err := room.Host.ExecuteExternal(actor, role, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		return d.v1CallAfter(room, r, ctx.Call.ID, w)
	})
}

type v1CrewCtx struct {
	Call     engine.OtoTask
	WorkerID string
	Notice   *engine.CrewNotification
}

func (d *deps) v1CrewContext(w http.ResponseWriter, r *http.Request, room *hub.Room) (v1CrewCtx, bool) {
	st := room.Host.State()
	t := v1FindOpenTask(st, r.PathValue("id"))
	if t == nil {
		d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
		return v1CrewCtx{}, false
	}
	workerID := v1WorkerIDOf(st, r.PathValue("worker"))
	if workerID == "" {
		d.v1Error(w, r, http.StatusNotFound, "unknown_worker", nil)
		return v1CrewCtx{}, false
	}
	var notice *engine.CrewNotification
	for i := len(st.Notifications) - 1; i >= 0; i-- {
		n := &st.Notifications[i]
		if n.TaskID == t.ID && n.WorkerID == workerID {
			cp := *n
			notice = &cp
			break
		}
	}
	return v1CrewCtx{Call: *t, WorkerID: workerID, Notice: notice}, true
}

func (d *deps) v1CallAfter(room *hub.Room, r *http.Request, id string, w http.ResponseWriter) (int, any, bool) {
	st := room.Host.State()
	t := v1FindTask(st, id)
	if t == nil {
		d.v1Error(w, r, http.StatusNotFound, "unknown_task", nil)
		return 0, nil, false
	}
	return http.StatusOK, v1CallViewWithCrs(*t, st, v1NewClock(st, d.Now().UnixMilli()), v1RiskFor(st, id)), true
}

// ── call construction and preview ──────────────────────────────────────────

type v1DraftFault struct {
	ID              string                   `json:"id"`
	Name            string                   `json:"name"`
	ATA             string                   `json:"ata"`
	Category        string                   `json:"category"`
	Mel             string                   `json:"mel"`
	Specialization  string                   `json:"specialization"`
	RequiredVehicle string                   `json:"requiredVehicle"`
	RequiredCrew    []engine.CrewRequirement `json:"requiredCrew"`
	WorkSec         float64                  `json:"workSec"`
	Part            *engine.TaskPart         `json:"part"`
	Tool            *engine.TaskPart         `json:"tool"`
}

func (d *deps) v1DraftCall(room *hub.Room, body map[string]any, id string) (engine.OtoTask, int, string, any) {
	var zero engine.OtoTask
	if aog, isBool := body["aog"].(bool); isBool && aog {
		return zero, http.StatusBadRequest, "aog_by_engineer", nil
	}
	st := room.Host.State()
	stand, ok := v1StandOf(st, v1Str(body["stand"]))
	if !ok {
		var detail any
		if raw := v1CleanText(v1Str(body["stand"]), 40); raw != "" {
			detail = raw
		}
		return zero, http.StatusBadRequest, "unknown_stand", detail
	}
	var createdSim *float64
	if raw := v1Str(body["reportedAt"]); raw != "" {
		ms, parsed := v1ParseISO(raw)
		nowMs := d.Now().UnixMilli()
		if !parsed || ms > nowMs+60_000 || nowMs-ms > 24*3600*1000 {
			return zero, http.StatusBadRequest, "bad_reported_at", nil
		}
		rate := st.SimSpeed
		if rate <= 0 {
			rate = 1
		}
		sim := st.SimClockSec - float64(nowMs-ms)/1000*rate
		sim = math.Min(st.SimClockSec, sim)
		createdSim = &sim
	}

	faults := v1FaultCatalog(st)
	tail := v1CleanText(v1Str(body["tail"]), 12)
	aircraftType := v1CleanText(v1Str(body["aircraftType"]), 60)
	if aircraftType == "" {
		aircraftType = stand.AircraftType
	}
	needPart, needPartSet := body["needPart"].(bool)
	partName := v1CleanText(v1Str(body["partName"]), 200)

	task := engine.OtoTask{
		ID: id, StandID: stand.ID,
		StandLabel:      "Стоянка " + stand.Label,
		AircraftType:    aircraftType,
		Status:          "QUEUED",
		Priority:        "URGENT",
		CreatedAt:       d.Now().Format("15:04"),
		WithinSla:       true,
		SlaLimitMinutes: st.Regulation.SlaMinutes,
		ArrivedCount:    0,
		Crew:            []engine.TaskCrewMember{},
	}
	if task.SlaLimitMinutes <= 0 {
		task.SlaLimitMinutes = 15
	}
	if tail != "" {
		task.TailNumber = tail
	}
	if flight := v1CleanText(v1Str(body["flight"]), 12); flight != "" {
		task.Flight = flight
	}
	task.CreatedAtSimSec = createdSim
	if createdSim != nil {
		elapsed := math.Max(0, st.SimClockSec-*createdSim)
		task.ElapsedQueueSec = &elapsed
	}

	if faultID := v1Str(body["faultId"]); faultID != "" {
		var found *v1DraftFault
		for i := range faults {
			if faults[i].ID == faultID {
				found = &faults[i]
				break
			}
		}
		if found == nil {
			return zero, http.StatusUnprocessableEntity, "unknown_fault", nil
		}
		task.FaultID = found.ID
		task.CategoryCode = found.Category
		task.CategoryLabel = "ATA " + found.ATA
		task.DefectLabel = found.Name
		task.ATA = found.ATA
		task.Mel = found.Mel
		task.Specialization = found.Specialization
		task.RequiredVehicle = found.RequiredVehicle
		task.TargetWorkSec = found.WorkSec
		if task.TargetWorkSec <= 0 {
			task.TargetWorkSec = 40
		}
		crew := found.RequiredCrew
		if len(crew) == 0 {
			crew = []engine.CrewRequirement{{CategoryCode: found.Category, Count: 1}}
		}
		task.RequiredCrew = &crew
		task.Tool = found.Tool
		wantPart := needPart && needPartSet
		if !needPartSet {
			wantPart = found.Part != nil
		}
		if wantPart {
			name := partName
			if name == "" && found.Part != nil {
				name = found.Part.Name
			}
			task.Part = &engine.TaskPart{Name: name}
		}
		return task, 0, "", nil
	}

	text := v1CleanText(v1Str(body["faultText"]), 300)
	if text == "" {
		return zero, http.StatusUnprocessableEntity, "fault_required", nil
	}
	lower := strings.ToLower(text)
	for i := range faults {
		if strings.ToLower(strings.TrimSpace(faults[i].Name)) == lower {
			return d.v1DraftCall(room, map[string]any{
				"aog": body["aog"], "stand": body["stand"], "faultId": faults[i].ID,
				"tail": tail, "aircraftType": aircraftType, "needPart": body["needPart"], "partName": partName,
				"reportedAt": body["reportedAt"], "flight": body["flight"],
			}, id)
		}
	}
	ata := v1Str(body["ata"])
	category := v1Str(body["category"])
	if len(ata) == 2 && v1IsDigits(ata) && (category == "A" || category == "B1" || category == "B2") {
		crew := []engine.CrewRequirement{{CategoryCode: category, Count: 1}}
		task.CategoryCode = category
		task.CategoryLabel = "ATA " + ata
		task.DefectLabel = text
		task.ATA = ata
		task.RequiredCrew = &crew
		task.TargetWorkSec = 40
		if needPart && needPartSet {
			name := partName
			if name == "" {
				name = "сменный блок (LRU)"
			}
			task.Part = &engine.TaskPart{Name: name}
		}
		return task, 0, "", nil
	}
	suggestions := make([]map[string]any, 0, 5)
	for i := range faults {
		if strings.Contains(strings.ToLower(faults[i].Name), lower) && len(suggestions) < 5 {
			suggestions = append(suggestions, map[string]any{
				"id": faults[i].ID, "name": faults[i].Name, "ata": faults[i].ATA, "category": faults[i].Category,
			})
		}
	}
	return zero, http.StatusUnprocessableEntity, "fault_unresolved", map[string]any{"suggestions": suggestions}
}

// v1FaultCatalog merges the built-in catalog with the shift's overrides and
// custom entries, like faultsOf(catalog) in src/constants/faultCatalog.ts.
func v1FaultCatalog(st engine.State) []v1DraftFault {
	builtin := engine.BuiltinFaults()
	out := make([]v1DraftFault, 0, len(builtin)+len(st.FaultCatalog.Custom))
	for _, f := range builtin {
		out = append(out, v1DraftFault{
			ID: f.ID, Name: f.Name, ATA: f.ATA, Category: f.Category, Mel: f.Mel,
			Specialization: f.Specialization, RequiredVehicle: f.RequiredVehicle,
			RequiredCrew: f.RequiredCrew, WorkSec: f.WorkSec, Part: f.Part, Tool: f.Tool,
		})
	}
	for _, raw := range st.FaultCatalog.Custom {
		var f v1DraftFault
		if json.Unmarshal(raw, &f) == nil {
			out = append(out, f)
		}
	}
	for id, raw := range st.FaultCatalog.Overrides {
		var patch v1DraftFault
		if json.Unmarshal(raw, &patch) != nil {
			continue
		}
		found := false
		for i := range out {
			if out[i].ID == id {
				v1ApplyFaultPatch(&out[i], patch)
				found = true
				break
			}
		}
		if !found {
			patch.ID = id
			out = append(out, patch)
		}
	}
	return out
}

func v1ApplyFaultPatch(dst *v1DraftFault, patch v1DraftFault) {
	if patch.Name != "" {
		dst.Name = patch.Name
	}
	if patch.ATA != "" {
		dst.ATA = patch.ATA
	}
	if patch.Category != "" {
		dst.Category = patch.Category
	}
	if patch.Mel != "" {
		dst.Mel = patch.Mel
	}
	if patch.Specialization != "" {
		dst.Specialization = patch.Specialization
	}
	if patch.RequiredVehicle != "" {
		dst.RequiredVehicle = patch.RequiredVehicle
	}
	if len(patch.RequiredCrew) > 0 {
		dst.RequiredCrew = patch.RequiredCrew
	}
	if patch.WorkSec > 0 {
		dst.WorkSec = patch.WorkSec
	}
	if patch.Part != nil {
		dst.Part = patch.Part
	}
	if patch.Tool != nil {
		dst.Tool = patch.Tool
	}
}

func v1FaultView(t engine.OtoTask) map[string]any {
	out := map[string]any{"name": t.DefectLabel, "category": t.CategoryCode}
	if t.FaultID != "" {
		out["id"] = t.FaultID
	}
	if t.ATA != "" {
		out["ata"] = t.ATA
	}
	return out
}

type v1Candidate struct {
	WorkerID     string
	WorkerName   string
	CategoryCode string
	EtaMinutes   float64
	VehicleLabel string
}

type v1PreviewResult struct {
	Crew          []engine.TaskCrewMember
	Candidates    []v1Candidate
	WaitingReason string
	NoRoute       bool
	PartPlan      map[string]any
}

// v1PreviewDispatch mirrors previewDispatch() in src/engine/ShiftEngine.ts:496-545:
// a closed stand stops the plan, every required slot must be filled or the whole
// crew is empty, and a part adds a delivery plan. The Go engine has no graph
// dispatcher yet, so ETA is straight-line and eligibility uses the shared
// category/rating check.
func v1PreviewDispatch(st engine.State, task engine.OtoTask) v1PreviewResult {
	out := v1PreviewResult{Crew: []engine.TaskCrewMember{}, Candidates: []v1Candidate{}}
	stand, hasStand := v1StandOf(st, task.StandID)
	if reason := v1ClosedStandReason(st, task.StandID); reason != "" {
		out.WaitingReason = reason
		out.NoRoute = strings.Contains(reason, "нет маршрута") || strings.Contains(reason, "заблокирован")
		return out
	}
	requirements := []engine.CrewRequirement{}
	if task.RequiredCrew != nil && len(*task.RequiredCrew) > 0 {
		requirements = *task.RequiredCrew
	} else {
		requirements = []engine.CrewRequirement{{CategoryCode: task.CategoryCode, Count: 1}}
	}
	slots := 0
	for _, req := range requirements {
		if req.Count > 0 {
			slots += req.Count
		}
	}
	if slots == 0 {
		slots = 1
	}
	aircraft := task.AircraftType
	if aircraft == "" && hasStand {
		aircraft = stand.AircraftType
	}

	all := make([]v1Candidate, 0)
	for _, wk := range st.Workers {
		if wk.OffShift != nil && *wk.OffShift {
			continue
		}
		if wk.Status != "FREE_STATIONARY" && wk.Status != "FREE_PATROLLING" && wk.Status != "RETURNING_TO_BASE" {
			continue
		}
		if wk.EmergencyShelter != "" {
			continue
		}
		eta := 0.2
		label := "Пешком"
		if hasStand {
			dx := (wk.X - stand.X) * v1MapScaleX(st)
			dy := (wk.Y - stand.Y) * v1MapScaleY(st)
			distM := math.Hypot(dx, dy)
			kmh := st.WeatherSpeeds.PedestrianKmH
			if wk.Vehicle == "APRON_VEHICLE" {
				kmh = st.WeatherSpeeds.VehicleKmH
				label = "Спецавтомобиль"
			}
			if kmh <= 0 {
				kmh = 5
			}
			eta = math.Round(distM/(kmh*1000.0/60.0)*10) / 10
			if eta < 0.2 {
				eta = 0.2
			}
		}
		all = append(all, v1Candidate{
			WorkerID: wk.ID, WorkerName: wk.Name, CategoryCode: wk.CategoryCode,
			EtaMinutes: eta, VehicleLabel: label,
		})
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].EtaMinutes < all[j].EtaMinutes })

	// Node candidatesFor(): only single-slot calls expose a candidate list, and
	// it is filtered by the call's own category/ratings.
	if slots == 1 {
		for _, c := range all {
			for _, wk := range st.Workers {
				if wk.ID == c.WorkerID {
					if v1EvaluateWorker(wk, task.CategoryCode, aircraft) {
						out.Candidates = append(out.Candidates, c)
					}
					break
				}
			}
		}
	}

	used := map[string]bool{}
	crew := make([]engine.TaskCrewMember, 0, slots)
	filled := 0
	for _, req := range requirements {
		for n := 0; n < req.Count; n++ {
			picked := -1
			for i := range all {
				c := all[i]
				if used[c.WorkerID] {
					continue
				}
				ok := false
				for _, wk := range st.Workers {
					if wk.ID == c.WorkerID {
						ok = v1EvaluateWorker(wk, req.CategoryCode, aircraft)
						break
					}
				}
				if !ok {
					continue
				}
				picked = i
				break
			}
			if picked < 0 {
				continue
			}
			c := all[picked]
			used[c.WorkerID] = true
			filled++
			crew = append(crew, engine.TaskCrewMember{
				WorkerID: c.WorkerID, WorkerName: c.WorkerName, CategoryCode: c.CategoryCode,
				EtaMinutes: c.EtaMinutes, VehicleLabel: c.VehicleLabel,
				Vehicle: vehicleTypeOfLabel(c.VehicleLabel),
			})
		}
	}
	if filled < slots {
		out.WaitingReason = "Нет свободных сотрудников нужной категории"
		return out
	}
	out.Crew = crew
	plan := v1PartLogistics(st, task, crew)
	out.PartPlan = plan.Part
	if plan.CarrierID != "" {
		for i := range out.Crew {
			if out.Crew[i].WorkerID == plan.CarrierID {
				out.Crew[i].EtaMinutes = plan.CarrierEta
				break
			}
		}
	}
	return out
}

func v1ClosedStandReason(st engine.State, standID string) string {
	for _, c := range st.Closures {
		if c.Kind != "STAND" {
			continue
		}
		if c.UntilSimSec != nil && *c.UntilSimSec <= st.SimClockSec {
			continue
		}
		for _, target := range c.Targets {
			if target == standID {
				if strings.TrimSpace(c.Reason) != "" {
					return c.Reason
				}
				return "Стоянка закрыта"
			}
		}
	}
	return ""
}

type v1PartPlanResult struct {
	Part       map[string]any
	CarrierID  string
	CarrierEta float64
}

// v1PartLogistics ports the decision used by previewDispatch()
// (src/services/partsLogistics.ts). It never mutates the shift.
func v1PartLogistics(st engine.State, task engine.OtoTask, crew []engine.TaskCrewMember) v1PartPlanResult {
	items := make([]string, 0, 2)
	key := ""
	if task.Part != nil {
		items = append(items, task.Part.Name)
		key = task.Part.Name
	}
	if task.Tool != nil {
		items = append(items, task.Tool.Name)
		if key == "" {
			key = task.Tool.Name
		}
	}
	if key == "" {
		return v1PartPlanResult{}
	}
	stores := v1PartsStores(st)
	stocked := make([]v1PartsStore, 0, len(stores))
	for _, store := range stores {
		ok := true
		for _, item := range items {
			if v1StockQty(st, store.ID, item, stores) <= 0 {
				ok = false
				break
			}
		}
		if ok {
			stocked = append(stocked, store)
		}
	}
	if len(stocked) == 0 {
		orderMin := st.Regulation.PartOrderMin
		if orderMin <= 0 {
			orderMin = 60
		}
		return v1PartPlanResult{Part: map[string]any{
			"name": key, "delivery": "ORDER",
			"etaMin": v1Round1(orderMin),
			"explanation": "«" + key + "» нет на складах ЗИП: нужна поставка, ориентир " +
				strconv.FormatFloat(orderMin, 'f', -1, 64) + " мин. Бригада идёт к борту и проводит диагностику; работы начнутся с приходом детали.",
		}}
	}

	stand, hasStand := v1StandOf(st, task.StandID)
	crewMax := 0.0
	for _, m := range crew {
		if m.EtaMinutes > crewMax {
			crewMax = m.EtaMinutes
		}
	}
	pickup := st.Regulation.PartPickupMin
	if pickup <= 0 {
		pickup = 0.5
	}
	slaMin := task.SlaLimitMinutes
	if slaMin <= 0 {
		slaMin = st.Regulation.SlaMinutes
	}

	type viaChoice struct {
		cost      float64
		readiness float64
		carrier   engine.TaskCrewMember
		store     v1PartsStore
		eta       float64
		breaksSla bool
	}
	var via *viaChoice
	if hasStand {
		for _, m := range crew {
			wk, found := v1WorkerByID(st, m.WorkerID)
			if !found {
				continue
			}
			for _, store := range stocked {
				carrierEta, ok := v1ViaEta(st, wk, store, stand)
				if !ok {
					continue
				}
				othersMax := 0.0
				for _, other := range crew {
					if other.WorkerID != m.WorkerID && other.EtaMinutes > othersMax {
						othersMax = other.EtaMinutes
					}
				}
				readiness := math.Max(carrierEta, othersMax)
				breaksSla := carrierEta > slaMin && m.EtaMinutes <= slaMin
				cost := v1ViaCost(readiness, breaksSla)
				if via == nil || cost < via.cost {
					via = &viaChoice{cost: cost, readiness: readiness, carrier: m, store: store, eta: carrierEta, breaksSla: breaksSla}
				}
			}
		}
	}

	type courierChoice struct {
		readiness float64
		partEta   float64
		store     v1PartsStore
	}
	var courier *courierChoice
	if hasStand {
		for _, c := range st.Couriers {
			if c.Status != "IDLE" && c.Status != "RETURNING" {
				continue
			}
			for _, store := range stocked {
				partEta, ok := v1CourierEta(st, store, stand, c)
				if !ok {
					continue
				}
				readiness := math.Max(crewMax, partEta)
				if courier == nil || readiness < courier.readiness {
					courier = &courierChoice{readiness: readiness, partEta: partEta, store: store}
				}
			}
		}
	}

	crewText := strconv.FormatFloat(v1Round1(crewMax), 'f', -1, 64)
	if courier != nil && (via == nil || !(via.cost <= courier.readiness+0.01)) {
		eta := v1Round1(courier.partEta)
		return v1PartPlanResult{Part: map[string]any{
			"name": key, "delivery": "COURIER",
			"store": courier.store.Label, "etaMin": eta,
			"explanation": "«" + key + "» везёт шаттл ЗИП со склада " + courier.store.Label +
				": деталь у борта через " + strconv.FormatFloat(eta, 'f', -1, 64) + " мин, бригада — через " + crewText + " мин.",
		}}
	}
	if via != nil {
		if via.breaksSla && len(st.Couriers) > 0 {
			nearestMin := math.Inf(1)
			nearestStore := via.store
			if hasStand {
				standPoint := engine.Point{X: stand.X, Y: stand.Y}
				for _, store := range stocked {
					m, ok := v1DriveLegRoute(st, &standPoint, "", store.ID)
					if !ok {
						continue
					}
					if m < nearestMin {
						nearestMin, nearestStore = m, store
					}
				}
			}
			if math.IsInf(nearestMin, 1) {
				nearestMin = 10
			}
			eta := v1Round1(nearestMin + pickup + v1EarliestCourierFreeMin(st))
			return v1PartPlanResult{Part: map[string]any{
				"name": key, "delivery": "QUEUED",
				"store": nearestStore.Label, "etaMin": eta,
				"explanation": "Шаттлы заняты. Бригада идёт напрямую (" + crewText + " мин), а «" + key +
					"» привезёт первый освободившийся шаттл, ориентир " + strconv.FormatFloat(eta, 'f', -1, 64) + " мин.",
			}}
		}
		eta := v1Round1(via.eta)
		return v1PartPlanResult{
			Part: map[string]any{
				"name": key, "delivery": "VIA_STORE",
				"store": via.store.Label, "etaMin": eta,
				"explanation": "«" + key + "» забирает " + via.carrier.WorkerName + " со склада ЗИП " + via.store.Label +
					" по пути: у борта через " + strconv.FormatFloat(eta, 'f', -1, 64) + " мин. Готовность " +
					strconv.FormatFloat(v1Round1(via.readiness), 'f', -1, 64) + " мин.",
			},
			CarrierID: via.carrier.WorkerID, CarrierEta: eta,
		}
	}
	return v1PartPlanResult{Part: map[string]any{
		"name": key, "delivery": "NONE", "etaMin": 0,
		"explanation": "«" + key + "»: маршрута к складу ЗИП нет — работы начнутся без ожидания детали, нужна ручная доставка.",
	}}
}

type v1PartsStore struct {
	ID    string
	Label string
}

// v1ViaCost is the SLA_BREACH_PENALTY rule from partsLogistics.ts:360: a
// detour that would make the crew late loses to a slightly slower safe one.
func v1ViaCost(readiness float64, breaksSla bool) float64 {
	if breaksSla {
		return readiness + 10000
	}
	return readiness
}

func v1PartsStores(st engine.State) []v1PartsStore {
	stores := make([]v1PartsStore, 0)
	if st.AirfieldMode != "SVO" {
		for _, el := range st.CustomElements {
			if el.Kind == "STORE" {
				stores = append(stores, v1PartsStore{ID: el.ID, Label: el.Label})
			}
		}
	}
	if len(stores) == 0 {
		// SVO_PARTS_STORES from src/services/partsLogistics.ts:48-51.
		stores = append(stores,
			v1PartsStore{ID: "AK_4", Label: "АК-СЗ"},
			v1PartsStore{ID: "AK_1", Label: "АК-СВ"},
		)
	}
	return stores
}

// v1DefaultPartQty is defaultPartQty() from src/services/partsLogistics.ts:
// a stable hash picks the main store; every position exists there.
func v1DefaultPartQty(partName, storeID string, stores []v1PartsStore) int {
	var h uint32
	for _, ch := range partName {
		h = h*31 + uint32(ch)
	}
	if len(stores) == 0 {
		return 0
	}
	main := stores[h%uint32(len(stores))].ID
	if storeID == main {
		return 2 + int((h>>4)%3)
	}
	return int((h >> 8) % 3)
}

func v1StockQty(st engine.State, storeID, partName string, stores []v1PartsStore) int {
	base := v1DefaultPartQty(partName, storeID, stores)
	if st.PartsStock != nil {
		if byStore, ok := st.PartsStock.Overrides[storeID]; ok {
			if qty, has := byStore[partName]; has {
				base = int(qty)
			}
		}
	}
	held := 0
	if st.PartsStock != nil {
		if byStore, ok := st.PartsStock.Issued[storeID]; ok {
			held += int(byStore[partName])
		}
		for _, raw := range st.PartsStock.Reserved {
			var r struct {
				StoreID  string `json:"storeId"`
				PartName string `json:"partName"`
			}
			if json.Unmarshal(raw, &r) == nil && r.StoreID == storeID && r.PartName == partName {
				held++
			}
		}
	}
	if base-held < 0 {
		return 0
	}
	return base - held
}

func v1WorkerByID(st engine.State, id string) (engine.Worker, bool) {
	for _, w := range st.Workers {
		if w.ID == id {
			return w, true
		}
	}
	return engine.Worker{}, false
}

func v1PointOfID(st engine.State, id string) (engine.Point, bool) {
	for _, el := range st.CustomElements {
		if el.ID == id {
			return engine.Point{X: el.X, Y: el.Y}, true
		}
	}
	for _, p := range st.Phantoms {
		if p.ID == id || p.Label == id {
			return engine.Point{X: p.X, Y: p.Y}, true
		}
	}
	if s, ok := v1StandOf(st, id); ok {
		return engine.Point{X: s.X, Y: s.Y}, true
	}
	if p, ok := core.SVO.Coord(id); ok {
		return engine.Point{X: p.X, Y: p.Y}, true
	}
	return engine.Point{}, false
}

func v1StorePoint(st engine.State, storeID string) (engine.Point, bool) {
	if p, ok := core.SVO.Coord(storeID); ok && st.AirfieldMode == "SVO" {
		return engine.Point{X: p.X, Y: p.Y}, true
	}
	for _, el := range st.CustomElements {
		if el.Kind == "STORE" && el.ID == storeID {
			return engine.Point{X: el.X, Y: el.Y}, true
		}
	}
	if p, ok := core.SVO.Coord(storeID); ok {
		return engine.Point{X: p.X, Y: p.Y}, true
	}
	return engine.Point{}, false
}

// v1RouteDistance uses the SVO graph in Node's dijkstra.ts when the shift is
// SVO, and straight-line custom geometry otherwise.
func v1RouteDistance(st engine.State, fromPoint *engine.Point, fromID, toID string, drive bool) (float64, bool, bool) {
	if st.AirfieldMode == "SVO" {
		mode := core.Walk
		if drive {
			mode = core.Drive
		}
		var r core.Route
		if fromPoint != nil {
			r = core.SVO.RouteFromPointMode(core.Point{X: fromPoint.X, Y: fromPoint.Y}, toID, mode)
		} else {
			r = core.SVO.RouteBetweenMode(fromID, toID, mode)
		}
		if math.IsInf(r.DistanceMeters, 1) {
			return 0, false, false
		}
		return r.DistanceMeters, r.HasTunnel, true
	}
	var from engine.Point
	if fromPoint != nil {
		from = *fromPoint
	} else {
		p, ok := v1PointOfID(st, fromID)
		if !ok {
			return 0, false, false
		}
		from = p
	}
	to, ok := v1PointOfID(st, toID)
	if !ok {
		return 0, false, false
	}
	dist := math.Hypot((to.X-from.X)*v1MapScaleX(st), (to.Y-from.Y)*v1MapScaleY(st))
	return dist, false, true
}

// v1WalkKmH скорость пешехода из погоды и коэффициента сотрудника
func v1WalkKmH(st engine.State, w engine.Worker) float64 {
	kmh := st.WeatherSpeeds.PedestrianKmH
	if base := st.Regulation.WalkKmH; w.WalkKmH != nil && *w.WalkKmH > 0 {
		if base <= 0 {
			base = 5
		}
		kmh *= *w.WalkKmH / base
	}
	if kmh <= 0 {
		kmh = 4.5
	}
	return kmh
}

func v1WalkLegMinutes(st engine.State, w engine.Worker, dist float64, tunnel bool) float64 {
	kmh := v1WalkKmH(st, w)
	inTunnel := 0.0
	train := 0.0
	if tunnel {
		// TUNNEL_EDGE_M from the graph (1987 m), not the 2010 m train line length.
		inTunnel = math.Min(core.SVO.TunnelEdgeM(), dist)
		train = core.MtkTrainMinutes()
	}
	return (dist-inTunnel)/(kmh*1000.0/60.0) + train
}

func v1DriveLegMinutes(st engine.State, dist float64, tunnel bool) float64 {
	kmh := st.WeatherSpeeds.VehicleKmH
	if kmh <= 0 {
		kmh = 20
	}
	return dist/(kmh*1000.0/60.0) + 0.5
}

func v1LegMinutes(st engine.State, w engine.Worker, dist float64, tunnel, drive bool) float64 {
	if drive {
		return v1DriveLegMinutes(st, dist, tunnel)
	}
	return v1WalkLegMinutes(st, w, dist, tunnel)
}

// v1DriveLegRoute is driveLeg() from dijkstra.ts: a direct drive when the
// vehicle can reach the target, otherwise the MTK train relay across the
// tunnel. Returns the leg minutes including the relay handoff.
func v1DriveLegRoute(st engine.State, fromPoint *engine.Point, fromID, toID string) (float64, bool) {
	_, minutes, ok := v1DriveLegDetailed(st, fromPoint, fromID, toID)
	return minutes, ok
}

// v1MtkHandoffMin is MTK_HANDOFF_MIN from dijkstra.ts: part from car to train.
const v1MtkHandoffMin = 2.0

// v1DriveVia is calculateDriveVia() for vehicles: from -> via -> to, with the
// train relay on either leg when the vehicle cannot cross the tunnel.
func v1DriveVia(st engine.State, fromPoint *engine.Point, fromID, viaID, toID string) (float64, float64, bool) {
	firstDist, firstMin, firstOK := v1DriveLegDetailed(st, fromPoint, fromID, viaID)
	if !firstOK {
		return 0, 0, false
	}
	secondDist, secondMin, secondOK := v1DriveLegDetailed(st, nil, viaID, toID)
	if !secondOK {
		return 0, 0, false
	}
	return math.Round(firstDist + secondDist), firstMin + secondMin, true
}

func v1DriveLegDetailed(st engine.State, fromPoint *engine.Point, fromID, toID string) (float64, float64, bool) {
	dist, tunnel, ok := v1RouteDistance(st, fromPoint, fromID, toID, true)
	if ok {
		return dist, v1DriveLegMinutes(st, dist, tunnel), true
	}
	if st.AirfieldMode != "SVO" {
		return 0, 0, false
	}
	ends, hasTunnel := core.SVO.TunnelEnds()
	if !hasTunnel {
		return 0, 0, false
	}
	bestDist, bestMin := 0.0, math.Inf(1)
	for _, pair := range [][2]string{{ends[0], ends[1]}, {ends[1], ends[0]}} {
		leadDist, _, leadOK := v1RouteDistance(st, fromPoint, fromID, pair[0], true)
		if !leadOK {
			continue
		}
		tailDist, _, tailOK := v1RouteDistance(st, nil, pair[1], toID, true)
		if !tailOK {
			continue
		}
		minutes := v1DriveLegMinutes(st, leadDist, false) + core.MtkTrainMinutes() +
			v1MtkHandoffMin + v1DriveLegMinutes(st, tailDist, false)
		if minutes < bestMin {
			bestMin = minutes
			bestDist = leadDist + core.SVO.TunnelEdgeM() + tailDist
		}
	}
	if math.IsInf(bestMin, 1) {
		return 0, 0, false
	}
	return bestDist, bestMin, true
}

// v1IsPhantom проверяет, что стоянка — борт вне перрона (PHANTOMS в TS)
func v1IsPhantom(st engine.State, standID string) bool {
	for _, p := range st.Phantoms {
		if p.ID == standID {
			return true
		}
	}
	return false
}

// v1DriverViaStoreAcross is svoDriverViaStoreAcross() from dijkstra.ts: a
// driver cannot cross the MTK tunnel, so the car stays at its portal, the part
// is carried by train to the store, then the crew either walks on or rides
// back by train to the car and drives to the stand.
func v1DriverViaStoreAcross(st engine.State, w engine.Worker, store v1PartsStore, stand engine.Stand, pickup float64) (float64, bool) {
	ends, hasTunnel := core.SVO.TunnelEnds()
	if !hasTunnel {
		return 0, false
	}
	here := engine.Point{X: w.X, Y: w.Y}
	phantom := v1IsPhantom(st, stand.ID)
	bestEta := math.Inf(1)
	found := false
	for _, pair := range [][2]string{{ends[0], ends[1]}, {ends[1], ends[0]}} {
		a, b := pair[0], pair[1]
		toPortal, _, ok := v1RouteDistance(st, &here, "", a, true)
		if !ok {
			continue
		}
		toStore, storeTunnel, ok := v1RouteDistance(st, nil, b, store.ID, false)
		if !ok || storeTunnel {
			continue
		}
		lead := v1DriveLegMinutes(st, toPortal, false) + core.MtkTrainMinutes() +
			v1WalkLegMinutes(st, w, toStore, false)

		walkOn, walkTunnel, ok := v1RouteDistance(st, nil, store.ID, stand.ID, false)
		walkEta := math.Inf(1)
		if !phantom && ok {
			walkEta = v1WalkLegMinutes(st, w, walkOn, walkTunnel)
		}
		back, backTunnel, ok := v1RouteDistance(st, nil, store.ID, b, false)
		drive, _, driveOK := v1RouteDistance(st, nil, a, stand.ID, true)
		backEta := math.Inf(1)
		if ok && !backTunnel && driveOK {
			backEta = v1WalkLegMinutes(st, w, back, false) + core.MtkTrainMinutes() +
				v1DriveLegMinutes(st, drive, false)
		}
		tail := math.Min(walkEta, backEta)
		if math.IsInf(tail, 1) {
			continue
		}
		eta := lead + pickup + tail
		if found && eta >= bestEta {
			continue
		}
		found, bestEta = true, eta
	}
	if !found {
		return 0, false
	}
	eta := math.Max(0.2, math.Round(bestEta*10)/10)
	return eta, true
}

func v1PickupMinutes(st engine.State) float64 {
	pickup := st.Regulation.PartPickupMin
	if pickup <= 0 {
		pickup = 0.5
	}
	return pickup
}

func v1ViaEta(st engine.State, w engine.Worker, store v1PartsStore, stand engine.Stand) (float64, bool) {
	drive := w.Vehicle == "APRON_VEHICLE" && w.CarAtMtk == ""
	from := engine.Point{X: w.X, Y: w.Y}
	if st.AirfieldMode != "SVO" {
		d1, t1, ok := v1RouteDistance(st, &from, "", store.ID, drive)
		if !ok {
			return 0, false
		}
		d2, t2, ok := v1RouteDistance(st, nil, store.ID, stand.ID, drive)
		if !ok {
			return 0, false
		}
		eta := v1LegMinutes(st, w, d1, t1, drive) + v1PickupMinutes(st) + v1LegMinutes(st, w, d2, t2, drive)
		return math.Round(eta*10) / 10, true
	}
	mode := core.Walk
	if drive {
		mode = core.Drive
	}
	leg1 := core.SVO.RouteFromPointMode(core.Point{X: from.X, Y: from.Y}, store.ID, mode)
	leg2 := core.SVO.RouteBetweenMode(store.ID, stand.ID, mode)
	if math.IsInf(leg1.DistanceMeters, 1) || math.IsInf(leg2.DistanceMeters, 1) {
		if !drive {
			return 0, false
		}
		// The store or the stand is across the MTK tunnel: the car stays at
		// the portal, the part goes by train and then on foot/back by car.
		return v1DriverViaStoreAcross(st, w, store, stand, v1PickupMinutes(st))
	}
	eta := v1LegMinutes(st, w, leg1.DistanceMeters, leg1.HasTunnel, drive) +
		v1PickupMinutes(st) +
		v1LegMinutes(st, w, leg2.DistanceMeters, leg2.HasTunnel, drive)
	return math.Max(0.2, math.Round(eta*10)/10), true
}

func v1CourierEta(st engine.State, store v1PartsStore, stand engine.Stand, c engine.Courier) (float64, bool) {
	from := engine.Point{X: c.X, Y: c.Y}
	_, minutes, ok := v1DriveVia(st, &from, "", store.ID, stand.ID)
	if !ok {
		return 0, false
	}
	eta := minutes + v1PickupMinutes(st)
	return math.Round(eta*10) / 10, true
}

// v1EarliestCourierFreeMin is earliestCourierFreeMin() from partsLogistics.ts.
func v1EarliestCourierFreeMin(st engine.State) float64 {
	best := math.Inf(1)
	for _, c := range st.Couriers {
		if c.Status == "IDLE" || c.Status == "RETURNING" {
			return 0
		}
		idx := 0
		if c.CurrentSegmentIndex != nil {
			idx = *c.CurrentSegmentIndex
		}
		length := 0.0
		at := engine.Point{X: c.X, Y: c.Y}
		for i := idx + 1; i < len(c.PathWaypoints); i++ {
			length += math.Hypot(c.PathWaypoints[i].X-at.X, c.PathWaypoints[i].Y-at.Y)
			at = c.PathWaypoints[i]
		}
		speed := 0.05
		if c.SpeedPctPerSimSec != nil && *c.SpeedPctPerSimSec > 0 {
			speed = *c.SpeedPctPerSimSec
		}
		load := 0.0
		if c.LoadSecRemaining != nil {
			load = *c.LoadSecRemaining
		}
		m := (length/speed + load) / 60
		if m < best {
			best = m
		}
	}
	if math.IsInf(best, 1) {
		return 0
	}
	return best
}

func vehicleTypeOfLabel(label string) string {
	if label == "Спецавтомобиль" {
		return "APRON_VEHICLE"
	}
	return "WALK"
}

func v1MapScaleX(st engine.State) float64 {
	if st.AirfieldMode == "VDNKH" {
		return 22.0
	}
	return 40.0
}

func v1MapScaleY(st engine.State) float64 {
	if st.AirfieldMode == "VDNKH" {
		return 15.4
	}
	return 28.0
}

// ── CRS ────────────────────────────────────────────────────────────────────

type v1CrsCertifier struct {
	WorkerID string
	Name     string
	Category string
	Number   string
}

func v1CertifierOf(t engine.OtoTask, crew []engine.TaskCrewMember) *v1CrsCertifier {
	if len(crew) == 0 {
		return nil
	}
	var match *engine.TaskCrewMember
	for i := range crew {
		if crew[i].CategoryCode == t.CategoryCode {
			match = &crew[i]
			break
		}
	}
	if match == nil {
		rank := func(cat string) int {
			switch cat {
			case "B1", "B2":
				return 0
			case "A":
				return 1
			default:
				return 9
			}
		}
		match = &crew[0]
		for i := range crew {
			if rank(crew[i].CategoryCode) < rank(match.CategoryCode) {
				match = &crew[i]
			}
		}
	}
	return &v1CrsCertifier{
		WorkerID: match.WorkerID, Name: match.WorkerName, Category: match.CategoryCode,
	}
}

func v1BuildCrs(t engine.OtoTask, st engine.State, clock v1Clock) map[string]any {
	if t.Status != "COMPLETED" || t.CancelledAtSimSec != nil {
		return nil
	}
	cert := v1CertifierOf(t, t.Crew)
	if cert == nil {
		return nil
	}
	standClean := strings.TrimSpace(shortStandLabel(t.StandLabel))
	if standClean == "" {
		standClean = t.StandID
	}
	completedSim := st.SimClockSec
	if t.CompletedAtSimSec != nil {
		completedSim = *t.CompletedAtSimSec
	}
	leadName, leadTab := "Иванов А.П.", "0001"
	dispName, dispTab := "Соколов Д.А.", "0142"
	if st.ShiftOperators != nil {
		if st.ShiftOperators.ShiftLead != nil {
			if st.ShiftOperators.ShiftLead.ShortName != "" {
				leadName = st.ShiftOperators.ShiftLead.ShortName
			} else if st.ShiftOperators.ShiftLead.FullName != "" {
				leadName = st.ShiftOperators.ShiftLead.FullName
			}
			if st.ShiftOperators.ShiftLead.TabNo != "" {
				leadTab = st.ShiftOperators.ShiftLead.TabNo
			}
		}
		if st.ShiftOperators.Dispatcher != nil {
			if st.ShiftOperators.Dispatcher.ShortName != "" {
				dispName = st.ShiftOperators.Dispatcher.ShortName
			} else if st.ShiftOperators.Dispatcher.FullName != "" {
				dispName = st.ShiftOperators.Dispatcher.FullName
			}
			if st.ShiftOperators.Dispatcher.TabNo != "" {
				dispTab = st.ShiftOperators.Dispatcher.TabNo
			}
		}
	}
	crewTabs := make([]string, 0, len(t.Crew))
	for _, m := range t.Crew {
		crewTabs = append(crewTabs, m.WorkerID)
	}
	tailOrStand := t.TailNumber
	if tailOrStand == "" {
		tailOrStand = t.StandID
	}
	seed := t.ID + ":" + tailOrStand + ":" + standClean + ":" + strings.Join(crewTabs, ",") + ":" +
		leadTab + ":" + dispTab + ":" + v1JSNumber(completedSim)
	sum := sha256.Sum256([]byte(seed))
	fullHash := strings.ToUpper(hex.EncodeToString(sum[:]))
	hash := fullHash[:8]
	code := "CRS-SVO-" + standClean + "-" + t.ID + "-" + hash[:6]

	text := "Работы по оперативному ТО выполнены в полном объёме, ВС допущено к эксплуатации (CRS)"
	switch t.Closure {
	case "DEFERRED":
		text = strings.TrimSpace("ВС допущено к эксплуатации с отложенным дефектом по MEL " + t.Mel)
	case "NO_FAULT":
		text = "Осмотр выполнен, дефект не подтвердился, ВС допущено к эксплуатации"
	}
	for _, wk := range st.Workers {
		if wk.ID == cert.WorkerID {
			cert.Number = wk.EmployeeNumber
			break
		}
	}
	certifier := map[string]any{
		"workerId": cert.WorkerID, "name": cert.Name, "category": cert.Category,
	}
	if cert.Number != "" {
		certifier["employeeNumber"] = cert.Number
	}
	closure := t.Closure
	if closure == "" {
		closure = "RECTIFIED"
	}
	return map[string]any{
		"code": code, "hash": hash,
		"releasedAt": clock.iso(completedSim),
		"closure":    closure, "text": text,
		"certifier":  certifier,
		"shiftLead":  map[string]any{"name": leadName, "tabNo": leadTab},
		"dispatcher": map[string]any{"name": dispName, "tabNo": dispTab},
	}
}

// v1JSNumber renders a float the way JavaScript String(number) does for the
// values in the CRS seed.
func v1JSNumber(v float64) string {
	return strconv.FormatFloat(v, 'f', -1, 64)
}

func v1DeferredView(d engine.DeferredDefect, nowMs int64) map[string]any {
	out := map[string]any{
		"id": d.ID, "callId": d.TaskID, "stand": shortStandLabel(d.StandLabel),
		"aircraft": map[string]any{"type": d.AircraftType},
		"fault":    map[string]any{"name": d.DefectLabel},
		"mel":      d.Mel, "melRef": d.MelRef,
		"procedures": map[string]any{"m": d.Procedures.M, "o": d.Procedures.O},
		"placard":    d.Placard,
		"openedAt":   v1ISO(d.OpenedAtMs), "dueAt": v1ISO(d.DueAtMs),
		"overdue": d.DueAtMs < nowMs, "decidedBy": d.DecidedBy,
	}
	aircraft := out["aircraft"].(map[string]any)
	if d.TailNumber != "" {
		aircraft["tail"] = d.TailNumber
	}
	fault := out["fault"].(map[string]any)
	if d.FaultID != "" {
		fault["id"] = d.FaultID
	}
	if d.ATA != "" {
		fault["ata"] = d.ATA
	}
	if d.PartName != "" {
		out["part"] = d.PartName
	}
	if d.Comment != "" {
		out["comment"] = d.Comment
	}
	return out
}

// ── shared helpers ─────────────────────────────────────────────────────────

func v1CallViewWithCrs(t engine.OtoTask, st engine.State, clock v1Clock, risk *v1Risk) map[string]any {
	view := v1CallView(t, st, clock, risk)
	if crs := v1BuildCrs(t, st, clock); crs != nil {
		view["crs"] = crs
	}
	return view
}

func v1RiskFor(st engine.State, taskID string) *v1Risk {
	risks := v1SlaRisks(st)
	for i := range risks {
		if risks[i].TaskID == taskID {
			return &risks[i]
		}
	}
	return nil
}

func v1AllCalls(st engine.State) []engine.OtoTask {
	order := make([]string, 0, len(st.AllHistoricalTasks)+len(st.Tasks))
	byID := map[string]engine.OtoTask{}
	for _, list := range [][]engine.OtoTask{st.AllHistoricalTasks, st.Tasks} {
		for _, t := range list {
			if _, seen := byID[t.ID]; !seen {
				order = append(order, t.ID)
			}
			byID[t.ID] = t
		}
	}
	out := make([]engine.OtoTask, 0, len(order))
	for _, id := range order {
		out = append(out, byID[id])
	}
	return out
}

func v1FindTask(st engine.State, id string) *engine.OtoTask {
	if id == "" {
		return nil
	}
	for i := range st.Tasks {
		if st.Tasks[i].ID == id {
			return &st.Tasks[i]
		}
	}
	// History can contain several snapshots of the same call (created, then
	// cancelled/completed). Node's allCalls map keeps the last value; return
	// the newest snapshot.
	for i := len(st.AllHistoricalTasks) - 1; i >= 0; i-- {
		if st.AllHistoricalTasks[i].ID == id {
			return &st.AllHistoricalTasks[i]
		}
	}
	for i := len(st.ArchivedTasks) - 1; i >= 0; i-- {
		if st.ArchivedTasks[i].ID == id {
			return &st.ArchivedTasks[i]
		}
	}
	return nil
}

// v1FindOpenTask mirrors openCallOf(): the call must still be in the live task
// list. Cancelled calls live in history only.
func v1FindOpenTask(st engine.State, id string) *engine.OtoTask {
	for i := range st.Tasks {
		if st.Tasks[i].ID == id && st.Tasks[i].CancelledAtSimSec == nil {
			return &st.Tasks[i]
		}
	}
	return nil
}

// v1CancelledTask returns a historical call only when it was cancelled. Node
// removes cancelled calls from the live list, and its command handlers treat
// the missing task as a no-op; the route then returns the historical view.
func v1CancelledTask(st engine.State, id string) *engine.OtoTask {
	t := v1FindTask(st, id)
	if t != nil && t.CancelledAtSimSec != nil {
		return t
	}
	return nil
}

func v1WorkerIDOf(st engine.State, v string) string {
	if v == "" {
		return ""
	}
	for _, w := range st.Workers {
		if w.ID == v {
			return w.ID
		}
	}
	for _, w := range st.Workers {
		if w.EmployeeNumber != "" && w.EmployeeNumber == v {
			return w.ID
		}
	}
	return ""
}

func v1StandOf(st engine.State, raw string) (engine.Stand, bool) {
	text := v1CleanText(raw, 40)
	if text == "" {
		return engine.Stand{}, false
	}
	stands := make([]engine.Stand, 0)
	for _, el := range st.CustomElements {
		if el.Kind == "STAND" {
			stands = append(stands, engine.Stand{
				ID: el.ID, Label: el.Label, Complex: el.Complex,
				X: el.X, Y: el.Y, AircraftType: el.AircraftType,
			})
		}
	}
	stands = append(stands, st.Phantoms...)
	stands = append(stands, engine.BuiltinStands(st.AirfieldMode)...)
	for _, s := range stands {
		if s.ID == text || s.Label == text || shortStandLabel(s.Label) == text || s.ID == "STAND_"+text {
			return s, true
		}
	}
	lower := strings.ToLower(strings.TrimSpace(text))
	for _, s := range stands {
		if strings.ToLower(s.ID) == lower || strings.ToLower(s.Label) == lower {
			return s, true
		}
	}
	norm := v1StandNorm(lower)
	num, _ := strconv.Atoi(norm)
	for _, s := range stands {
		if v1StandNorm(strings.ToLower(s.ID)) == norm || v1StandNorm(strings.ToLower(s.Label)) == norm {
			return s, true
		}
		if num > 0 {
			n1, _ := strconv.Atoi(v1StandNorm(strings.ToLower(s.ID)))
			n2, _ := strconv.Atoi(v1StandNorm(strings.ToLower(s.Label)))
			if n1 == num || n2 == num {
				return s, true
			}
		}
	}
	return engine.Stand{}, false
}

func v1StandNorm(s string) string {
	s = strings.TrimSpace(s)
	for _, prefix := range []string{"стоянка", "stand", "мс", "ms", "mc", "s"} {
		if strings.HasPrefix(s, prefix) {
			s = strings.TrimSpace(strings.TrimLeft(s[len(prefix):], "-_ "))
			break
		}
	}
	return s
}

func v1CrewIn(v any) []engine.CrewRequirement {
	list, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]engine.CrewRequirement, 0, len(list))
	for _, item := range list {
		row, ok := item.(map[string]any)
		if !ok {
			continue
		}
		cat := v1Str(row["category"])
		count := 0
		if n, isNum := row["count"].(float64); isNum {
			count = int(n)
		}
		out = append(out, engine.CrewRequirement{CategoryCode: cat, Count: count})
	}
	return out
}

func (d *deps) v1ReadBody(w http.ResponseWriter, r *http.Request) (map[string]any, bool) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, 256*1024))
	if err != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return nil, false
	}
	text := strings.TrimSpace(string(raw))
	if text == "" {
		return map[string]any{}, true
	}
	var body any
	if err := json.Unmarshal([]byte(text), &body); err != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return nil, false
	}
	if body == nil {
		return map[string]any{}, true
	}
	if m, ok := body.(map[string]any); ok {
		return m, true
	}
	return map[string]any{}, true
}

func (d *deps) v1NewCallID() string {
	buf := make([]byte, 2)
	_, _ = rand.Read(buf)
	return "EXT-" + strings.ToUpper(strconv.FormatInt(d.Now().UnixMilli(), 36)) + "-" + hex.EncodeToString(buf)
}

func (d *deps) v1EffectiveRole(claims auth.Claims) string {
	if claims.Role == "INTEGRATION" {
		if key, ok := d.v1KeyForClaims(claims); ok {
			for _, scope := range key.Scopes {
				if scope == "override" {
					return hub.RoleShiftLead
				}
			}
		}
		return hub.RoleDispatcher
	}
	return claims.Role
}

func v1Contains(list []string, want string) bool {
	for _, v := range list {
		if v == want {
			return true
		}
	}
	return false
}

func v1IsDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, ch := range s {
		if ch < '0' || ch > '9' {
			return false
		}
	}
	return true
}

func derefFloat(v *float64, fallback float64) float64 {
	if v == nil {
		return fallback
	}
	return *v
}
