package engine

import (
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"strings"
)

var (
	employeeNumberRe = regexp.MustCompile(`^[A-Za-z0-9_./-]{1,30}$`)
	nameTextRe60     = regexp.MustCompile(`^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё .'-]{0,59}$`)
	nameTextRe120    = regexp.MustCompile(`^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё .'-]{0,119}$`)
)

func hasControlOrAngle(s string) bool {
	for _, r := range s {
		if r < 0x20 || r == '<' || r == '>' {
			return true
		}
	}
	return false
}

func validPersonName(s string, max int) bool {
	t := strings.TrimSpace(s)
	if max == 60 {
		return nameTextRe60.MatchString(t)
	}
	return nameTextRe120.MatchString(t)
}

func (e *Engine) addWorkerCommand(workerRaw json.RawMessage) error {
	s := &e.snapshot.State
	if len(workerRaw) == 0 {
		return CommandError("bad_worker")
	}
	var in newWorkerInput
	if err := json.Unmarshal(workerRaw, &in); err != nil {
		return CommandError("bad_worker")
	}
	tsStyle := strings.TrimSpace(in.LastName) != "" || strings.TrimSpace(in.FirstName) != "" || strings.TrimSpace(in.MiddleName) != ""
	if tsStyle {
		if len(in.AircraftGroups) > 3 {
			return CommandError("bad_worker")
		}
		for _, g := range in.AircraftGroups {
			if g != "NARROW" && g != "WIDE" && g != "REGIONAL" {
				return CommandError("bad_worker")
			}
		}
		if len(in.Ratings) > 0 && !validAircraftRatings(in.Ratings) {
			return CommandError("bad_worker")
		}
		if msg := validateNewWorker(in, e.activeFacilities()); msg != "" {
			e.toast("Сотрудник не принят: "+msg, 6000)
			return nil
		}
		hire, err := e.buildHire(in, e.activeFacilities())
		if err != nil {
			e.toast("Сотрудник не принят: "+err.Error(), 6000)
			return nil
		}
		s.Workers = append(s.Workers, hire)
		e.rosterAdd(hire)
		code := hire.BaseID
		for _, f := range e.activeFacilities() {
			if f.ID == hire.BaseID {
				if f.Code != "" {
					code = f.Code
				} else if f.Label != "" {
					code = f.Label
				}
				break
			}
		}
		name := hire.FullName
		if name == "" {
			name = hire.Name
		}
		e.toast("На смену принят "+name+" ("+hire.CategoryCode+", "+hire.Position+") — "+code+".", 4000)
		e.touch()
		e.drainQueue()
		return nil
	}
	// Legacy direct-worker payload (used by older tests/routes).
	w := Worker{
		ID:             in.ID,
		Name:           strings.TrimSpace(in.Name),
		FullName:       in.Name,
		Position:       in.Position,
		Phone:          in.Phone,
		Category:       in.Category,
		CategoryCode:   in.CategoryCode,
		Status:         in.Status,
		BaseID:         in.BaseID,
		Vehicle:        in.Vehicle,
		EmployeeNumber: in.EmployeeNumber,
	}
	if w.Category == "" {
		w.Category = categoryByCode[w.CategoryCode]
	}
	if w.Name == "" || (w.CategoryCode != "B1" && w.CategoryCode != "B2" && w.CategoryCode != "A") {
		return CommandError("bad_worker")
	}
	if w.ID == "" {
		id, err := e.nextHireID(w.CategoryCode)
		if err != nil {
			return err
		}
		w.ID = id
	}
	if w.Status == "" {
		w.Status = "FREE_STATIONARY"
	}
	if w.Vehicle == "" {
		w.Vehicle = "WALK"
	}
	if in.X != nil && in.Y != nil {
		w.X, w.Y = *in.X, *in.Y
	} else if fac, ok := e.findFacility(w.BaseID); ok {
		w.X, w.Y = fac.X, fac.Y
	}
	if len(in.Ratings) > 0 {
		r := in.Ratings
		w.Ratings = &r
	}
	if in.ExternalAck != nil {
		v := *in.ExternalAck
		w.ExternalAck = &v
	}
	s.Workers = append(s.Workers, w)
	e.touch()
	e.drainQueue()
	return nil
}

func (e *Engine) removeWorkerCommand(workerID string) {
	s := &e.snapshot.State
	idx := -1
	for i := range s.Workers {
		if s.Workers[i].ID == workerID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return
	}
	w := &s.Workers[idx]
	if !canRemoveWorker(w) {
		e.toast(w.Name+" сейчас на вызове: сначала снимите его с вызова, затем со смены.", 6000)
		return
	}
	removed := *w
	s.Workers = append(s.Workers[:idx], s.Workers[idx+1:]...)
	foundAdded := false
	for _, a := range e.roster.Added {
		if a.ID == workerID {
			foundAdded = true
			break
		}
	}
	if foundAdded {
		kept := e.roster.Added[:0]
		for _, a := range e.roster.Added {
			if a.ID != workerID {
				kept = append(kept, a)
			}
		}
		e.roster.Added = kept
		e.syncRosterRaw()
	} else {
		e.roster.Removed = append(e.roster.Removed, workerID)
		e.syncRosterRaw()
	}
	if len(s.ManualAckWorkerIds) > 0 {
		kept := make([]string, 0, len(s.ManualAckWorkerIds))
		for _, id := range s.ManualAckWorkerIds {
			if id != workerID {
				kept = append(kept, id)
			}
		}
		s.ManualAckWorkerIds = kept
	}
	name := removed.FullName
	if name == "" {
		name = removed.Name
	}
	e.toast(name+" снят со смены.", 4000)
	e.touch()
}

func (e *Engine) updateWorker(workerID string, updates map[string]any) error {
	s := &e.snapshot.State
	idx := -1
	for i := range s.Workers {
		if s.Workers[i].ID == workerID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return CommandError("unknown_worker")
	}
	orig := s.Workers[idx]
	next := orig
	profile := map[string]any{}
	hasOffShift := false
	offShiftVal := false
	hasRatings := false
	// Validate and prepare all fields atomically.
	for k, v := range updates {
		switch k {
		case "employeeNumber":
			sv, ok := v.(string)
			if !ok || !employeeNumberRe.MatchString(sv) {
				return CommandError("bad_worker_update")
			}
			next.EmployeeNumber = sv
		case "name":
			sv, ok := v.(string)
			if !ok || !validPersonName(sv, 60) {
				return CommandError("bad_worker_update")
			}
			next.Name = sv
			profile["name"] = sv
		case "fullName":
			sv, ok := v.(string)
			if !ok || !validPersonName(sv, 120) {
				return CommandError("bad_worker_update")
			}
			next.FullName = sv
			profile["fullName"] = sv
		case "position":
			sv, ok := v.(string)
			if !ok || len([]rune(sv)) > 60 || hasControlOrAngle(sv) {
				return CommandError("bad_worker_update")
			}
			next.Position = sv
			profile["position"] = sv
		case "phone":
			sv, ok := v.(string)
			if !ok {
				return CommandError("bad_worker_update")
			}
			if sv != "" && !workerPhoneRe.MatchString(strings.TrimSpace(sv)) {
				return CommandError("bad_worker_update")
			}
			next.Phone = sv
			profile["phone"] = sv
		case "categoryCode":
			sv, ok := v.(string)
			if !ok || (sv != "B1" && sv != "B2" && sv != "A") {
				return CommandError("bad_worker_update")
			}
			next.CategoryCode = sv
			profile["categoryCode"] = sv
		case "category":
			sv, ok := v.(string)
			if !ok || len([]rune(sv)) > 40 {
				return CommandError("bad_worker_update")
			}
			next.Category = sv
			profile["category"] = sv
		case "baseId":
			sv, ok := v.(string)
			if !ok || len([]rune(sv)) > 40 {
				return CommandError("bad_worker_update")
			}
			next.BaseID = sv
			profile["baseId"] = sv
		case "vehicle":
			sv, ok := v.(string)
			if !ok || (sv != "PEDESTRIAN" && sv != "APRON_VEHICLE" && sv != "SHUTTLE" && sv != "WALK") {
				return CommandError("bad_worker_update")
			}
			next.Vehicle = sv
			profile["vehicle"] = sv
		case "status":
			sv, ok := v.(string)
			if !ok || (sv != "FREE_STATIONARY" && sv != "FREE_PATROLLING" && sv != "BOARDING_VEHICLE" && sv != "IN_TRANSIT" && sv != "WORKING_ON_SITE" && sv != "RETURNING_TO_BASE") {
				return CommandError("bad_worker_update")
			}
			next.Status = sv
		case "x":
			f, ok := v.(float64)
			if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
				return CommandError("bad_worker_update")
			}
			next.X = f
		case "y":
			f, ok := v.(float64)
			if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
				return CommandError("bad_worker_update")
			}
			next.Y = f
		case "isPatrolPreference":
			b, ok := v.(bool)
			if !ok {
				return CommandError("bad_worker_update")
			}
			bv := b
			next.IsPatrolPreference = &bv
		case "offShift":
			b, ok := v.(bool)
			if !ok {
				return CommandError("bad_worker_update")
			}
			hasOffShift = true
			offShiftVal = b
			bv := b
			next.OffShift = &bv
		case "externalAck":
			b, ok := v.(bool)
			if !ok {
				return CommandError("bad_worker_update")
			}
			bv := b
			next.ExternalAck = &bv
		case "walkKmH":
			f, ok := v.(float64)
			if !ok || math.IsNaN(f) || math.IsInf(f, 0) || !(f == 0 || (f >= 2 && f <= 8)) {
				return CommandError("bad_worker_update")
			}
			fv := f
			next.WalkKmH = &fv
			profile["walkKmH"] = &fv
		case "ratings":
			raw, err := json.Marshal(v)
			if err != nil {
				return CommandError("bad_worker_update")
			}
			var ratings []AircraftRating
			if json.Unmarshal(raw, &ratings) != nil || !validAircraftRatings(ratings) {
				return CommandError("bad_worker_update")
			}
			hasRatings = true
			rv := ratings
			next.Ratings = &rv
			profile["ratings"] = &rv
		case "dutyStandId":
			if v == nil {
				next.DutyStandID = nil
			} else {
				sv, ok := v.(string)
				if !ok || len([]rune(sv)) > 40 {
					return CommandError("bad_worker_update")
				}
				dv := sv
				next.DutyStandID = &dv
			}
		case "pathWaypoints":
			if v == nil {
				return CommandError("bad_worker_update")
			}
			raw, err := json.Marshal(v)
			if err != nil {
				return CommandError("bad_worker_update")
			}
			var list []map[string]any
			if json.Unmarshal(raw, &list) != nil || len(list) > 500 {
				return CommandError("bad_worker_update")
			}
			var pts []Point
			if json.Unmarshal(raw, &pts) != nil {
				return CommandError("bad_worker_update")
			}
			next.PathWaypoints = pts
		case "currentSegmentIndex":
			f, ok := v.(float64)
			if !ok || math.Trunc(f) != f {
				return CommandError("bad_worker_update")
			}
			iv := int(f)
			next.CurrentSegmentIndex = &iv
		case "movementPaused":
			b, ok := v.(bool)
			if !ok {
				return CommandError("bad_worker_update")
			}
			bv := b
			next.MovementPaused = &bv
		default:
			return CommandError("bad_worker_update")
		}
	}
	if hasOffShift && offShiftVal && orig.CurrentTaskID != "" {
		e.toast("Сотрудник на вызове: снять со смены можно, когда он освободится.", 4000)
		return nil
	}
	if hasOffShift && offShiftVal != boolPtrVal(orig.OffShift) {
		if offShiftVal {
			if orig.Status == "FREE_PATROLLING" {
				next.Status = "FREE_STATIONARY"
				next.HomingToBase = nil
				next.PathWaypoints = nil
				next.PathSpeedPctPerSimSec = nil
				next.CurrentSegmentIndex = nil
			}
		} else if boolPtrVal(orig.IsPatrolPreference) && orig.Status == "FREE_STATIONARY" {
			next.Status = "FREE_PATROLLING"
		}
	}
	s.Workers[idx] = next
	e.rosterUpdateProfile(workerID, profile)
	e.toast("Параметры специалиста "+workerID+" сохранены.", 4000)
	e.touch()
	if (hasOffShift && !offShiftVal) || hasRatings {
		e.drainQueue()
	}
	return nil
}

func boolPtrVal(p *bool) bool { return p != nil && *p }

// keep strconv imported if needed by future validation helpers
var _ = strconv.Itoa
