package engine

import "encoding/json"

// V1UpdateWorkerProfile applies the UPDATE_WORKER fields that the desk-level
// updateWorker command does not know: the integration API's employeeNumber,
// ratings and externalAck. The v1 workers route still sends every other field
// through the normal UPDATE_WORKER command so it lands in the audit log.
//
// This lives in its own file to keep command.go untouched while other work
// streams edit the shared dispatch switch.
func (e *Engine) V1UpdateWorkerProfile(workerID string, updates map[string]any) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	w := e.findWorker(workerID)
	if w == nil {
		return CommandError("unknown_worker")
	}
	for key, value := range updates {
		switch key {
		case "employeeNumber":
			if s, ok := value.(string); ok {
				w.EmployeeNumber = s
			}
		case "externalAck":
			if b, ok := value.(bool); ok {
				v := b
				w.ExternalAck = &v
			}
		case "ratings":
			raw, err := json.Marshal(value)
			if err != nil {
				return CommandError("bad_worker_update")
			}
			var ratings []AircraftRating
			if err := json.Unmarshal(raw, &ratings); err != nil {
				return CommandError("bad_worker_update")
			}
			w.Ratings = &ratings
		case "name":
			if s, ok := value.(string); ok {
				w.Name = s
			}
		case "fullName":
			if s, ok := value.(string); ok {
				w.FullName = s
			}
		case "position":
			if s, ok := value.(string); ok {
				w.Position = s
			}
		case "phone":
			if s, ok := value.(string); ok {
				w.Phone = s
			}
		case "categoryCode":
			if s, ok := value.(string); ok {
				w.CategoryCode = s
			}
		case "baseId":
			if s, ok := value.(string); ok {
				w.BaseID = s
			}
		case "vehicle":
			if s, ok := value.(string); ok {
				w.Vehicle = s
			}
		case "offShift":
			if b, ok := value.(bool); ok {
				v := b
				w.OffShift = &v
			}
		default:
			return CommandError("bad_worker_update")
		}
	}
	e.touch()
	return nil
}
