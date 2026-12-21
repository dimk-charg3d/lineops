package httpapi

// Port of server/integration/feed.mjs: the API event feed is built by comparing
// adjacent engine states, not by reading the audit journal. The room host calls
// Observe() on every tick, so events appear no matter where the change came
// from (desk, engineer, scenario or logistics). The journal stays available
// through /api/v1/shift/journal.

import (
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

const (
	v1FeedKeep              = 2000
	v1FeedRiskEveryMs int64 = 1000
)

type v1FeedEvent struct {
	ID   int64          `json:"id"`
	Type string         `json:"type"`
	At   string         `json:"at"`
	Data map[string]any `json:"data"`
}

type v1FeedCallSeen struct {
	ExternalRef string
	StandLabel  string
	Status      string
	Priority    string
	Crew        string
	Arrived     bool
	PartMode    string
	Delivered   bool
	Finding     string
	MccPhase    string
	Decision    string
}

type v1FeedAnomalySeen struct {
	At       int64
	Kind     string
	CallID   string
	WorkerID string
}

type v1FeedEmergencySeen struct {
	Declared  bool
	Sheltered bool
	Cleared   bool
}

type v1EventFeed struct {
	// observeMu serializes observers (the room ticker and manual Tick calls).
	observeMu sync.Mutex
	// mu guards the event buffer and the data read concurrently by HTTP.
	mu sync.Mutex

	now      func() time.Time
	seq      int64
	startSeq int64
	events   []v1FeedEvent
	wake     chan struct{}

	seeded        bool
	calls         map[string]v1FeedCallSeen
	requests      map[string]string
	responses     map[string]string
	anomalies     map[string]v1FeedAnomalySeen
	riskAt        int64
	riskState     map[string]string
	emergencySeen map[string]v1FeedEmergencySeen
	deferredSeen  map[string]bool
}

func newV1EventFeed(now func() time.Time) *v1EventFeed {
	base := now().UnixMilli() * 1000
	return &v1EventFeed{
		now:           now,
		seq:           base,
		startSeq:      base,
		riskAt:        -1,
		calls:         map[string]v1FeedCallSeen{},
		requests:      map[string]string{},
		responses:     map[string]string{},
		anomalies:     map[string]v1FeedAnomalySeen{},
		riskState:     map[string]string{},
		emergencySeen: map[string]v1FeedEmergencySeen{},
		deferredSeen:  map[string]bool{},
	}
}

// ── deps wiring ────────────────────────────────────────────────────────────

func (d *deps) eventFeed(code string) *v1EventFeed {
	d.feedMu.Lock()
	defer d.feedMu.Unlock()
	if d.eventFeeds == nil {
		d.eventFeeds = map[string]*v1EventFeed{}
	}
	feed := d.eventFeeds[code]
	if feed == nil {
		feed = newV1EventFeed(d.Now)
		d.eventFeeds[code] = feed
	}
	return feed
}

func (d *deps) dropEventFeed(code string) {
	d.feedMu.Lock()
	delete(d.eventFeeds, code)
	d.feedMu.Unlock()
}

// observeV1RoomTick feeds one post-advance state to the room's feed. The SLA
// and anomaly helpers are the same ones the shift views use.
func (d *deps) observeV1RoomTick(code string, st engine.State) {
	feed := d.eventFeed(code)
	feed.Observe(st, v1SlaRisks,
		func(st engine.State) []v1Anomaly { return d.v1ShiftAnomalies(code, st) },
		func(st engine.State, t engine.OtoTask) map[string]any {
			return v1BuildCrs(t, st, v1NewClock(st, d.Now().UnixMilli()))
		})
}

// ── reading ────────────────────────────────────────────────────────────────

// Since returns events after `after`, oldest first, at most `limit`.
func (f *v1EventFeed) Since(after int64, limit int) []v1FeedEvent {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.sinceLocked(after, limit)
}

func (f *v1EventFeed) sinceLocked(after int64, limit int) []v1FeedEvent {
	start := -1
	for i := range f.events {
		if f.events[i].ID > after {
			start = i
			break
		}
	}
	if start < 0 {
		return nil
	}
	end := start + limit
	if end > len(f.events) {
		end = len(f.events)
	}
	out := make([]v1FeedEvent, end-start)
	copy(out, f.events[start:end])
	return out
}

// SinceWake is Since plus the channel that closes on the next emitted event.
// Both come from the same critical section, so an event cannot slip between the
// empty read and the wait.
func (f *v1EventFeed) SinceWake(after int64, limit int) ([]v1FeedEvent, <-chan struct{}) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.wake == nil {
		f.wake = make(chan struct{})
	}
	return f.sinceLocked(after, limit), f.wake
}

// Lost mirrors feed.mjs lost(): the cursor is older than the retained window,
// or the buffer is empty and the cursor predates the feed. A cursor equal to the
// current sequence number is not a loss.
func (f *v1EventFeed) Lost(after int64) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if after <= 0 || after == f.seq {
		return false
	}
	if len(f.events) == 0 {
		return after < f.startSeq
	}
	return after < f.events[0].ID-1
}

// AnomalySince is feed.anomalySince(): when the feed first saw the anomaly.
func (f *v1EventFeed) AnomalySince(id string) (int64, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	seen, ok := f.anomalies[id]
	return seen.At, ok
}

// ── observation ────────────────────────────────────────────────────────────

type v1FeedPending struct {
	typ  string
	data map[string]any
}

// Observe compares st with the previous state and appends events. The first
// call only remembers: the past is not news.
func (f *v1EventFeed) Observe(
	st engine.State,
	risksOf func(engine.State) []v1Risk,
	anomaliesOf func(engine.State) []v1Anomaly,
	crsOf func(engine.State, engine.OtoTask) map[string]any,
) {
	f.observeMu.Lock()
	defer f.observeMu.Unlock()

	nowMs := f.now().UnixMilli()
	f.mu.Lock()
	first := !f.seeded
	prevCalls := f.calls
	prevResponses := f.responses
	prevRequests := f.requests
	prevRisks := f.riskState
	prevAnomalies := f.anomalies
	riskDue := nowMs-f.riskAt >= v1FeedRiskEveryMs
	f.mu.Unlock()

	pending := make([]v1FeedPending, 0, 8)
	emit := func(typ string, data map[string]any) {
		pending = append(pending, v1FeedPending{typ: typ, data: data})
	}

	f.observeEmergency(st, first, emit)
	f.observeDeferred(st, first, emit)

	nextCalls := make(map[string]v1FeedCallSeen, len(st.Tasks))
	for _, t := range st.Tasks {
		seen := v1FeedSeenOf(t)
		nextCalls[t.ID] = seen
		if first {
			continue
		}
		p, known := prevCalls[t.ID]
		ref := v1FeedCallRef(t)
		if !known {
			data := v1FeedClone(ref)
			fault := t.DefectLabel
			if fault == "" {
				fault = t.CategoryLabel
			}
			data["fault"] = fault
			emit("call.created", data)
		}
		if seen.Crew != "" && seen.Crew != p.Crew {
			data := v1FeedClone(ref)
			crew := make([]map[string]any, 0, len(t.Crew))
			for _, m := range t.Crew {
				crew = append(crew, map[string]any{
					"workerId": m.WorkerID, "name": m.WorkerName, "etaMin": m.EtaMinutes,
				})
			}
			data["crew"] = crew
			data["etaMin"] = t.MaxEtaMinutes
			emit("call.assigned", data)
		}
		if seen.Arrived && !p.Arrived {
			emit("call.crew_arrived", v1FeedClone(ref))
		}
		if t.Status == "WORKING" && p.Status != "WORKING" {
			emit("call.work_started", v1FeedClone(ref))
		}
		if t.Mcc != nil && t.Mcc.Finding != "" && t.Mcc.Finding != p.Finding {
			data := v1FeedClone(ref)
			data["finding"] = t.Mcc.Finding
			data["by"] = v1FeedFindingBy(t.Mcc.FindingBy)
			if t.Mcc.FindingNote != "" {
				data["note"] = t.Mcc.FindingNote
			}
			emit("call.inspected", data)
		}
		if t.Mcc != nil && t.Mcc.Phase == "PENDING" && p.MccPhase != "PENDING" {
			data := v1FeedClone(ref)
			if t.Mcc.Proposal != nil {
				data["proposal"] = t.Mcc.Proposal.Decision
				data["reason"] = t.Mcc.Proposal.Reason
			}
			if t.Mel != "" {
				data["mel"] = t.Mel
			} else {
				data["mel"] = nil
			}
			emit("call.mcc_pending", data)
		}
		if t.Mcc != nil && t.Mcc.Decision != "" && t.Mcc.Decision != p.Decision {
			data := v1FeedClone(ref)
			data["decision"] = t.Mcc.Decision
			data["by"] = v1FeedDecidedBy(t.Mcc.DecidedBy)
			if t.Mcc.Comment != "" {
				data["comment"] = t.Mcc.Comment
			}
			if t.Mcc.Proposal != nil {
				data["proposal"] = t.Mcc.Proposal.Decision
			}
			emit("call.mcc_decided", data)
		}
		if t.Status == "COMPLETED" && p.Status != "COMPLETED" {
			data := v1FeedClone(ref)
			if t.Closure != "" {
				data["closure"] = t.Closure
			}
			if crsOf != nil {
				if crs := crsOf(st, t); crs != nil {
					data["crs"] = map[string]any{
						"code": crs["code"], "hash": crs["hash"],
						"releasedAt": crs["releasedAt"], "certifier": crs["certifier"],
					}
				}
			}
			emit("call.completed", data)
		}
		if known && p.Priority != t.Priority {
			data := v1FeedClone(ref)
			data["from"] = p.Priority
			data["to"] = t.Priority
			emit("call.priority_changed", data)
		}
		if t.PartPlan != nil && t.PartPlan.Mode != p.PartMode {
			data := v1FeedClone(ref)
			data["part"] = t.PartPlan.PartName
			data["delivery"] = t.PartPlan.Mode
			if t.PartPlan.StoreLabel != "" {
				data["store"] = t.PartPlan.StoreLabel
			}
			data["etaMin"] = t.PartPlan.PartEtaMin
			data["explanation"] = t.PartPlan.Explanation
			emit("part.planned", data)
		}
		if t.PartPlan != nil && t.PartPlan.Delivered && !p.Delivered && t.PartPlan.Mode != "NONE" {
			data := v1FeedClone(ref)
			data["part"] = t.PartPlan.PartName
			emit("part.delivered", data)
		}
	}
	if !first {
		for id, p := range prevCalls {
			if _, still := nextCalls[id]; still || p.Status == "COMPLETED" {
				continue
			}
			data := map[string]any{"callId": id, "stand": shortStandLabel(p.StandLabel)}
			if p.ExternalRef != "" {
				data["externalRef"] = p.ExternalRef
			}
			emit("call.cancelled", data)
		}
	}

	nextResponses := make(map[string]string, len(st.Notifications))
	for _, n := range st.Notifications {
		nextResponses[n.ID] = n.Status
		// Node's syncCrewNotifications() cancels notices for a removed call,
		// so its feed never reports an acceptance for a task that is gone.
		if _, still := nextCalls[n.TaskID]; !still {
			continue
		}
		if first || prevResponses[n.ID] == n.Status {
			continue
		}
		typ := ""
		switch n.Status {
		case "ACCEPTED":
			typ = "call.crew_accepted"
		case "DECLINED":
			typ = "call.crew_declined"
		}
		if typ == "" {
			continue
		}
		emit(typ, map[string]any{
			"callId": n.TaskID, "stand": shortStandLabel(n.StandLabel),
			"workerId": n.WorkerID, "name": n.WorkerName,
		})
	}

	nextRequests := make(map[string]string, len(st.Requests))
	for _, req := range st.Requests {
		was, seen := prevRequests[req.ID]
		nextRequests[req.ID] = req.Status
		if first || (seen && was == req.Status) {
			continue
		}
		ref := map[string]any{
			"requestId": req.ID, "stand": shortStandLabel(req.StandLabel), "standId": req.StandID,
		}
		if !seen {
			data := v1FeedClone(ref)
			data["source"] = req.Source
			data["text"] = req.Text
			emit("request.created", data)
		}
		switch req.Status {
		case "ACCEPTED":
			data := v1FeedClone(ref)
			data["callId"] = req.TaskID
			emit("request.accepted", data)
		case "REJECTED":
			data := v1FeedClone(ref)
			data["reason"] = req.RejectReason
			emit("request.rejected", data)
		}
	}

	var nextRisk map[string]string
	if riskDue {
		nextRisk = make(map[string]string)
		if risksOf != nil {
			for _, risk := range risksOf(st) {
				level := ""
				if risk.SlaLeft < 0 {
					level = "sla.breached"
				} else if risk.Late > 0 {
					level = "sla.risk"
				}
				if level == "" {
					continue
				}
				nextRisk[risk.TaskID] = level
				if first || prevRisks[risk.TaskID] == level {
					continue
				}
				stand, standID := "", ""
				if t := v1FindTask(st, risk.TaskID); t != nil {
					stand, standID = shortStandLabel(t.StandLabel), t.StandID
				}
				var etaLeft any
				if risk.EtaLeft != nil {
					etaLeft = v1Round1(*risk.EtaLeft)
				}
				emit(level, map[string]any{
					"callId": risk.TaskID, "stand": stand, "standId": standID,
					"priority": risk.Priority, "leftMin": v1Round1(risk.SlaLeft),
					"etaLeftMin": etaLeft, "lateMin": v1Round1(risk.Late),
				})
			}
		}
	}

	var nextAnomalies map[string]v1FeedAnomalySeen
	if riskDue && anomaliesOf != nil {
		nextAnomalies = make(map[string]v1FeedAnomalySeen)
		for _, a := range anomaliesOf(st) {
			was, seen := prevAnomalies[a.ID]
			if !seen {
				was.At = nowMs
			}
			nextAnomalies[a.ID] = v1FeedAnomalySeen{
				At: was.At, Kind: a.Kind, CallID: a.TaskID, WorkerID: a.WorkerID,
			}
			if !first && !seen {
				severity := "amber"
				if a.Tone == "danger" {
					severity = "red"
				}
				data := map[string]any{
					"id": a.ID, "kind": a.Kind, "severity": severity,
					"title": a.Title, "message": a.Detail, "action": a.Action,
				}
				if a.TaskID != "" {
					data["callId"] = a.TaskID
				}
				if a.WorkerID != "" {
					data["workerId"] = a.WorkerID
				}
				emit("anomaly.raised", data)
			}
		}
		for id, a := range prevAnomalies {
			if _, open := nextAnomalies[id]; open {
				continue
			}
			data := map[string]any{"id": id, "kind": a.Kind}
			if a.CallID != "" {
				data["callId"] = a.CallID
			}
			if a.WorkerID != "" {
				data["workerId"] = a.WorkerID
			}
			emit("anomaly.resolved", data)
		}
	}

	f.mu.Lock()
	f.calls = nextCalls
	f.responses = nextResponses
	f.requests = nextRequests
	if riskDue {
		f.riskState = nextRisk
		f.riskAt = nowMs
		if nextAnomalies != nil {
			f.anomalies = nextAnomalies
		}
	}
	f.seeded = true
	for _, item := range pending {
		f.emitLocked(nowMs, item.typ, item.data)
	}
	f.mu.Unlock()
}

func (f *v1EventFeed) observeEmergency(st engine.State, first bool, emit func(string, map[string]any)) {
	all := make([]engine.Emergency, 0, len(st.EmergencyLog)+1)
	all = append(all, st.EmergencyLog...)
	if st.Emergency != nil {
		all = append(all, *st.Emergency)
	}
	for _, e := range all {
		seen, known := f.emergencySeen[e.ID]
		if first {
			f.emergencySeen[e.ID] = v1FeedEmergencySeen{
				Declared: true, Sheltered: e.AllShelteredSimSec != nil, Cleared: e.ClearedSimSec != nil,
			}
			continue
		}
		if !known {
			seen = v1FeedEmergencySeen{}
		}
		if !seen.Declared {
			seen.Declared = true
			data := v1FeedEmergencyRef(e)
			data["people"] = len(e.Roll)
			data["heldCalls"] = derefInt(e.HeldTasks)
			emit("emergency.declared", data)
		}
		if !seen.Sheltered && e.AllShelteredSimSec != nil {
			seen.Sheltered = true
			data := v1FeedEmergencyRef(e)
			data["people"] = len(e.Roll)
			data["minutes"] = v1Round1((*e.AllShelteredSimSec - e.DeclaredSimSec) / 60)
			emit("emergency.all_sheltered", data)
		}
		if !seen.Cleared && e.ClearedSimSec != nil {
			seen.Cleared = true
			sheltered := 0
			for _, r := range e.Roll {
				if r.State == "SHELTERED" {
					sheltered++
				}
			}
			data := v1FeedEmergencyRef(e)
			data["minutes"] = v1Round1((*e.ClearedSimSec - e.DeclaredSimSec) / 60)
			data["sheltered"] = sheltered
			data["people"] = len(e.Roll)
			emit("emergency.cleared", data)
		}
		f.emergencySeen[e.ID] = seen
	}
}

func (f *v1EventFeed) observeDeferred(st engine.State, first bool, emit func(string, map[string]any)) {
	for _, d := range st.DeferredDefects {
		if f.deferredSeen[d.ID] {
			continue
		}
		f.deferredSeen[d.ID] = true
		if first {
			continue
		}
		data := map[string]any{
			"id": d.ID, "callId": d.TaskID, "stand": shortStandLabel(d.StandLabel),
			"aircraftType": d.AircraftType, "fault": d.DefectLabel, "mel": d.Mel,
			"melRef": d.MelRef, "dueAt": v1ISO(d.DueAtMs), "procedures": d.Procedures,
			"placard": d.Placard, "by": d.DecidedBy,
		}
		if d.TailNumber != "" {
			data["tail"] = d.TailNumber
		}
		if d.ATA != "" {
			data["ata"] = d.ATA
		}
		if d.Comment != "" {
			data["comment"] = d.Comment
		}
		emit("defect.deferred", data)
	}
}

func (f *v1EventFeed) emitLocked(nowMs int64, typ string, data map[string]any) {
	f.seq++
	event := v1FeedEvent{ID: f.seq, Type: typ, At: v1ISO(nowMs), Data: data}
	f.events = append(f.events, event)
	if len(f.events) > v1FeedKeep {
		f.events = append([]v1FeedEvent(nil), f.events[len(f.events)-v1FeedKeep:]...)
	}
	if f.wake != nil {
		close(f.wake)
		f.wake = nil
	}
}

// ── event construction helpers ─────────────────────────────────────────────

func v1FeedSeenOf(t engine.OtoTask) v1FeedCallSeen {
	seen := v1FeedCallSeen{
		ExternalRef: t.ExternalRef, StandLabel: t.StandLabel, Status: t.Status,
		Priority: t.Priority, Arrived: len(t.Crew) > 0 && t.ArrivedCount >= len(t.Crew),
	}
	if len(t.Crew) > 0 {
		ids := make([]string, 0, len(t.Crew))
		for _, m := range t.Crew {
			ids = append(ids, m.WorkerID)
		}
		seen.Crew = strings.Join(ids, ",")
	}
	if t.PartPlan != nil {
		seen.PartMode = t.PartPlan.Mode
		seen.Delivered = t.PartPlan.Delivered
	}
	if t.Mcc != nil {
		seen.Finding = t.Mcc.Finding
		seen.MccPhase = t.Mcc.Phase
		seen.Decision = t.Mcc.Decision
	}
	return seen
}

func v1FeedCallRef(t engine.OtoTask) map[string]any {
	ref := map[string]any{
		"callId": t.ID, "stand": shortStandLabel(t.StandLabel),
		"standId": t.StandID, "priority": t.Priority,
	}
	if t.ExternalRef != "" {
		ref["externalRef"] = t.ExternalRef
	}
	if t.TailNumber != "" {
		ref["tail"] = t.TailNumber
	}
	if t.Flight != "" {
		ref["flight"] = t.Flight
	}
	return ref
}

func v1FeedClone(src map[string]any) map[string]any {
	out := make(map[string]any, len(src)+2)
	for k, v := range src {
		out[k] = v
	}
	return out
}

func v1FeedFindingBy(by string) any {
	switch by {
	case "auto":
		return "model"
	case "timeout":
		return "timeout"
	case "desk":
		return "desk"
	case "":
		return nil
	}
	return "engineer"
}

func v1FeedDecidedBy(by string) any {
	switch by {
	case "engineer", "timeout", "regulation":
		return by
	case "":
		return nil
	}
	return "mcc:" + by
}

func v1FeedEmergencyRef(e engine.Emergency) map[string]any {
	zone := map[string]any{"kind": e.Zone.Kind}
	if e.Zone.Kind == "CIRCLE" {
		if e.Zone.X != nil {
			zone["x"] = *e.Zone.X
		}
		if e.Zone.Y != nil {
			zone["y"] = *e.Zone.Y
		}
		if e.Zone.RadiusM != nil {
			zone["radiusM"] = *e.Zone.RadiusM
		}
	}
	ref := map[string]any{"id": e.ID, "kind": e.Kind, "label": e.Label, "zone": zone}
	if e.Reason != "" {
		ref["reason"] = e.Reason
	}
	return ref
}

// ── long poll ──────────────────────────────────────────────────────────────

// waitV1FeedEvents mirrors waitForEvents() in api.mjs:832-845: return as soon
// as an event appears after the cursor, or at the wait deadline. No feed lock
// is held while blocked.
func (d *deps) waitV1FeedEvents(r *http.Request, feed *v1EventFeed, after int64, limit, waitSec int) []v1FeedEvent {
	deadline := time.Now().Add(time.Duration(waitSec) * time.Second)
	for {
		items, wake := feed.SinceWake(after, limit)
		if len(items) > 0 {
			return items
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return nil
		}
		timer := time.NewTimer(remaining)
		select {
		case <-wake:
		case <-timer.C:
		case <-r.Context().Done():
			timer.Stop()
			return nil
		}
		timer.Stop()
	}
}

// v1FeedCursor parses cursor/after as a 64-bit number: feed ids are
// now()*1000-based and do not fit in int32.
func (d *deps) v1FeedCursor(w http.ResponseWriter, r *http.Request) (int64, bool) {
	name := "cursor"
	if r.URL.Query().Get("cursor") == "" && r.URL.Query().Get("after") != "" {
		name = "after"
	}
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return 0, true
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n < 0 {
		d.v1Error(w, r, http.StatusBadRequest, "bad_query", name+": целое не меньше 0")
		return 0, false
	}
	return n, true
}
