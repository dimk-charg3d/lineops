package engine

import "encoding/json"

// AcceptRequest marks a NEW defect request as ACCEPTED and links it to the call
// that was just created from it. Node does this inside submitTask()
// (src/engine/ShiftEngine.ts:3150) as a side effect of CREATE_CALL carrying a
// requestId. The Go command handler has no requestId side effect, so the
// integration route calls this method after CREATE_CALL succeeds; keeping the
// mutation in the engine (rather than the HTTP handler) preserves the ownership
// boundary.
//
// It returns false when the request is missing or no longer NEW, mirroring
// decideRequest()'s guard.
func (e *Engine) AcceptRequest(requestID, taskID string) bool {
	if requestID == "" || taskID == "" {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	for i := range e.snapshot.State.Requests {
		r := &e.snapshot.State.Requests[i]
		if r.ID != requestID || r.Status != "NEW" {
			continue
		}
		r.Status = "ACCEPTED"
		r.TaskID = taskID
		nowSim := e.snapshot.State.SimClockSec
		r.DecidedAtSimSec = &nowSim
		e.touch()
		return true
	}
	return false
}

// SetFaultOverride stores a catalog patch verbatim. Node's removeCatalogFault
// hides a base position with patchFaultCatalog(..., {hidden:true}), merging the
// shift's previous override; the Go REMOVE_FAULT command deletes overrides
// instead, so the route restores the merged hidden patch through this method.
func (e *Engine) SetFaultOverride(faultID string, patch json.RawMessage) {
	if faultID == "" || len(patch) == 0 {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	s := &e.snapshot.State
	if s.FaultCatalog.Overrides == nil {
		s.FaultCatalog.Overrides = make(map[string]json.RawMessage)
	}
	s.FaultCatalog.Overrides[faultID] = append(json.RawMessage(nil), patch...)
	e.touch()
}
