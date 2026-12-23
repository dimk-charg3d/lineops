package engine

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"regexp"
	"strconv"
	"strings"
)

var workerRatingDateRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

// CommandError is a wire error code from server/host.mjs COMMAND_ERROR_TEXT.
type CommandError string

func (e CommandError) Error() string { return string(e) }

// Command is one EngineCommand wire envelope from src/engine/types.ts.
type Command struct {
	Type    CommandType     `json:"type"`
	Payload json.RawMessage `json:"-"`
}

// DecodeCommand parses an EngineCommand JSON object.
func DecodeCommand(raw []byte) (Command, error) {
	var head struct {
		Type CommandType `json:"type"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return Command{}, CommandError("bad_command")
	}
	if head.Type == "" {
		return Command{}, CommandError("unknown_command")
	}
	return Command{Type: head.Type, Payload: append([]byte(nil), raw...)}, nil
}

// Dispatch executes a single EngineCommand on the engine state.
func (e *Engine) Dispatch(cmd Command) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.dispatchLocked(cmd)
}

func decodePayload[T any](raw json.RawMessage) (T, error) {
	var out T
	if len(raw) == 0 {
		return out, nil
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, CommandError("bad_command")
	}
	return out, nil
}

func (e *Engine) dispatchLocked(cmd Command) error {
	s := &e.snapshot.State
	switch cmd.Type {
	case CmdSetShiftOperator:
		p, err := decodePayload[struct {
			Profile ShiftOperatorInfo `json:"profile"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if s.ShiftOperators == nil {
			s.ShiftOperators = &ShiftOperatorsState{}
		}
		prof := p.Profile
		if prof.Role == "SHIFT_LEAD" {
			s.ShiftOperators.ShiftLead = &prof
		} else {
			s.ShiftOperators.Dispatcher = &prof
		}
		e.touch()
		return nil

	case CmdCreateCall:
		p, err := decodePayload[struct {
			Task OtoTask `json:"task"`
			Auto bool    `json:"auto"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.createCall(p.Task, p.Auto)

	case CmdCancelCall:
		p, err := decodePayload[struct {
			TaskID string `json:"taskId"`
			Reason string `json:"reason"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.cancelCall(p.TaskID, p.Reason)

	case CmdPromoteAOG:
		p, err := decodePayload[struct {
			TaskID string `json:"taskId"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		t := e.findTask(p.TaskID)
		if t == nil || t.Status == "COMPLETED" {
			return CommandError("unknown_task")
		}
		e.promotePriority(t, "AOG", "DISPATCHER", "")
		e.touch()
		return nil

	case CmdSetPriority:
		p, err := decodePayload[struct {
			TaskID   string `json:"taskId"`
			Priority string `json:"priority"`
			By       string `json:"by"`
			WorkerID string `json:"workerId"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		t := e.findTask(p.TaskID)
		if t == nil || t.Status == "COMPLETED" {
			return CommandError("unknown_task")
		}
		if p.Priority != "AOG" && p.Priority != "URGENT" && p.Priority != "ROUTINE" {
			return CommandError("bad_priority")
		}
		by := p.By
		if by == "" {
			by = "DISPATCHER"
		}
		workerName := ""
		if by == "ENGINEER" {
			if w := e.findWorker(p.WorkerID); w != nil {
				workerName = w.Name
			}
		}
		e.promotePriority(t, p.Priority, by, workerName)
		e.touch()
		return nil

	case CmdRespond:
		p, err := decodePayload[struct {
			NotificationID string `json:"notificationId"`
			Accept         bool   `json:"accept"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.respondNotification(p.NotificationID, p.Accept)

	case CmdWithdraw:
		p, err := decodePayload[struct {
			NotificationID string `json:"notificationId"`
			Reason         string `json:"reason"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.withdrawNotification(p.NotificationID, p.Reason)

	case CmdUnassign:
		p, err := decodePayload[struct {
			TaskID   string `json:"taskId"`
			WorkerID string `json:"workerId"`
			Reason   string `json:"reason"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.declineAssignment(p.TaskID, p.WorkerID, p.Reason, true, false)

	case CmdManualAssign:
		p, err := decodePayload[struct {
			TaskID   string `json:"taskId"`
			WorkerID string `json:"workerId"`
			Reason   string `json:"reason"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.manualAssign(p.TaskID, p.WorkerID, p.Reason)

	case CmdApproveCrew:
		p, err := decodePayload[struct {
			TaskID        string   `json:"taskId"`
			WorkerIds     []string `json:"workerIds"`
			Edited        bool     `json:"edited"`
			WalkWorkerIds []string `json:"walkWorkerIds"`
			By            string   `json:"by"`
			Device        string   `json:"device"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.approveCrew(p.TaskID, p.WorkerIds, p.Edited, p.By, p.Device, p.WalkWorkerIds)

	case CmdCascadeDecision:
		p, err := decodePayload[struct {
			TaskID   string `json:"taskId"`
			WorkerID string `json:"workerId"`
			Approve  bool   `json:"approve"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.cascadeDecision(p.TaskID, p.WorkerID, p.Approve)

	case CmdUpdateWorker:
		p, err := decodePayload[struct {
			WorkerID string         `json:"workerId"`
			Updates  map[string]any `json:"updates"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.updateWorker(p.WorkerID, p.Updates)

	case CmdMoveWorker:
		p, err := decodePayload[struct {
			WorkerID string  `json:"workerId"`
			X        float64 `json:"x"`
			Y        float64 `json:"y"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		w := e.findWorker(p.WorkerID)
		if w == nil {
			return CommandError("unknown_worker")
		}
		w.X, w.Y = p.X, p.Y
		if w.CurrentTaskID == "" {
			tTrue := true
			w.HomingToBase = &tTrue
			w.Status = "RETURNING_TO_BASE"
			w.PathWaypoints = e.returnToBaseWaypoints(*w)
			zero := 0
			w.CurrentSegmentIndex = &zero
		}
		e.touch()
		return nil

	case CmdToggleWorkerMovementPause:
		p, err := decodePayload[struct {
			WorkerID string `json:"workerId"`
			Paused   *bool  `json:"paused"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		w := e.findWorker(p.WorkerID)
		if w == nil {
			return CommandError("unknown_worker")
		}
		next := true
		if p.Paused != nil {
			next = *p.Paused
		} else if w.MovementPaused != nil {
			next = !*w.MovementPaused
		}
		w.MovementPaused = &next
		e.touch()
		return nil

	case CmdAdjustTaskTimer:
		p, err := decodePayload[struct {
			TaskID          string   `json:"taskId"`
			DeltaSec        *float64 `json:"deltaSec"`
			SetRemainingSec *float64 `json:"setRemainingSec"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		t := e.findTask(p.TaskID)
		if t == nil || t.Status == "COMPLETED" {
			return CommandError("unknown_task")
		}
		target := t.TargetWorkSec
		if target <= 0 {
			target = 40
		}
		if p.SetRemainingSec != nil {
			rem := math.Max(0, *p.SetRemainingSec)
			t.ElapsedWorkSec = math.Max(0, target-rem)
		} else if p.DeltaSec != nil {
			t.ElapsedWorkSec = math.Max(0, t.ElapsedWorkSec+*p.DeltaSec)
		}
		e.touch()
		return nil

	case CmdGPSFix:
		p, err := decodePayload[struct {
			WorkerID   string  `json:"workerId"`
			X          float64 `json:"x"`
			Y          float64 `json:"y"`
			AccuracyM  float64 `json:"accuracyM"`
			Relative   bool    `json:"relative"`
			AtMs       *int64  `json:"atMs"`
			AllowStale bool    `json:"allowStale"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.applyGPSFix(p.WorkerID, p.X, p.Y, p.AccuracyM, p.Relative, p.AtMs, p.AllowStale)

	case CmdGPSClear:
		p, err := decodePayload[struct {
			WorkerID string `json:"workerId"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		e.clearGPSFix(p.WorkerID)
		return nil

	case CmdVehicleGPSFix:
		p, err := decodePayload[struct {
			VehicleID string  `json:"vehicleId"`
			X         float64 `json:"x"`
			Y         float64 `json:"y"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		e.vehicleGPSFix(p.VehicleID, p.X, p.Y)
		return nil

	case CmdAircraftGPSFix:
		p, err := decodePayload[struct {
			AircraftID string  `json:"aircraftId"`
			X          float64 `json:"x"`
			Y          float64 `json:"y"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		e.aircraftGPSFix(p.AircraftID, p.X, p.Y)
		return nil

	case CmdSetLiveWorker:
		p, err := decodePayload[struct {
			WorkerID string `json:"workerId"`
			Live     *bool  `json:"live"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		w := e.findWorker(p.WorkerID)
		if w == nil {
			return CommandError("unknown_worker")
		}
		live := true
		if p.Live != nil {
			live = *p.Live
		}
		w.IsLiveSession = &live
		if live {
			f := false
			w.OffShift = &f
		}
		e.touch()
		return nil

	case CmdConfigureShift:
		p, err := decodePayload[ShiftCounts](cmd.Payload)
		if err != nil {
			return err
		}
		if p.B1 < 0 || p.B2 < 0 || p.CatA < 0 || p.Vehicles < 0 || p.B1 > 200 || p.B2 > 200 || p.CatA > 200 || p.Vehicles > 200 {
			return CommandError("bad_shift")
		}
		s.ShiftCounts = p
		e.touch()
		return nil

	case CmdSetVehiclePark:
		p, err := decodePayload[struct {
			Parkings []struct {
				ID       string             `json:"id"`
				Capacity *float64           `json:"capacity"`
				Kinds    map[string]float64 `json:"kinds"`
			} `json:"parkings"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		for _, in := range p.Parkings {
			for i := range s.VehiclePool {
				vp := &s.VehiclePool[i]
				if vp.ID != in.ID {
					continue
				}
				if in.Capacity != nil {
					vp.Capacity = *in.Capacity
					if vp.Available > vp.Capacity {
						vp.Available = vp.Capacity
					}
				}
				if in.Kinds != nil {
					if vp.Kinds == nil {
						vp.Kinds = make(map[string]float64)
					}
					if vp.KindsCapacity == nil {
						vp.KindsCapacity = make(map[string]float64)
					}
					for k, v := range in.Kinds {
						vp.Kinds[k] = v
						vp.KindsCapacity[k] = v
					}
				}
			}
		}
		e.snapshot.VehiclePool = cloneSlice(s.VehiclePool)
		e.touch()
		return nil

	case CmdAddWorker:
		p, err := decodePayload[struct {
			Worker struct {
				Worker
				LastName   string `json:"lastName"`
				FirstName  string `json:"firstName"`
				MiddleName string `json:"middleName"`
			} `json:"worker"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		w := p.Worker.Worker
		// The integration route (and Node's engine) takes the person's name in
		// three parts; derive the display forms when only those are present.
		if strings.TrimSpace(w.Name) == "" && (strings.TrimSpace(p.Worker.LastName) != "" || strings.TrimSpace(p.Worker.FirstName) != "") {
			last := strings.Join(strings.Fields(p.Worker.LastName), " ")
			first := strings.Join(strings.Fields(p.Worker.FirstName), " ")
			middle := strings.Join(strings.Fields(p.Worker.MiddleName), " ")
			w.FullName = strings.Join(strings.Fields(strings.Join([]string{last, first, middle}, " ")), " ")
			w.Name = workerShortName(last, first, middle)
		}
		if w.Category == "" {
			switch w.CategoryCode {
			case "B1":
				w.Category = "ENGINES_AIRFRAME"
			case "B2":
				w.Category = "AVIONICS"
			case "A":
				w.Category = "GENERAL_MECHANIC"
			}
		}
		if strings.TrimSpace(w.Name) == "" || (w.CategoryCode != "B1" && w.CategoryCode != "B2" && w.CategoryCode != "A") {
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
		if w.X == 0 && w.Y == 0 {
			if fac, ok := e.findFacility(w.BaseID); ok {
				w.X, w.Y = fac.X, fac.Y
			}
		}
		s.Workers = append(s.Workers, w)
		e.touch()
		return nil

	case CmdRemoveWorker:
		p, err := decodePayload[struct {
			WorkerID string `json:"workerId"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		idx := -1
		for i := range s.Workers {
			if s.Workers[i].ID == p.WorkerID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return CommandError("unknown_worker")
		}
		if !canRemoveWorker(&s.Workers[idx]) {
			return nil
		}
		s.Workers = append(s.Workers[:idx], s.Workers[idx+1:]...)
		e.touch()
		return nil

	case CmdPlacePhantom:
		p, err := decodePayload[struct {
			ID           string  `json:"id"`
			X            float64 `json:"x"`
			Y            float64 `json:"y"`
			AircraftType string  `json:"aircraftType"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if p.ID == "" || p.X < 0 || p.X > 100 || p.Y < 0 || p.Y > 100 ||
			strings.TrimSpace(p.AircraftType) == "" || len(p.AircraftType) > 60 ||
			strings.ContainsAny(p.AircraftType, "<>") {
			return CommandError("bad_phantom")
		}
		if len(s.Phantoms) >= 20 {
			replaced := false
			for i := range s.Phantoms {
				if s.Phantoms[i].ID == p.ID {
					replaced = true
					break
				}
			}
			if !replaced {
				return CommandError("bad_phantom")
			}
		}
		place := CustomOffStandPlace()
		if s.AirfieldMode == "SVO" {
			place = ClassifySVOPlace(p.X, p.Y)
		}
		complex := "SOUTH"
		if p.Y < 47.37 {
			complex = "NORTH"
		}
		st := Stand{
			ID:           p.ID,
			Label:        place.Label,
			Complex:      complex,
			X:            p.X,
			Y:            p.Y,
			AircraftType: p.AircraftType,
			OffStand: &OffStandInfo{
				Zone:      place.Zone,
				Ref:       place.Ref,
				Label:     place.Label,
				Heading:   place.Heading,
				Clearance: place.Clearance,
			},
		}
		replaced := false
		for i := range s.Phantoms {
			if s.Phantoms[i].ID == p.ID {
				s.Phantoms[i] = st
				replaced = true
				break
			}
		}
		if !replaced {
			s.Phantoms = append(s.Phantoms, st)
		}
		e.standByID[st.ID] = st
		e.touch()
		return nil

	case CmdRemovePhantom:
		p, err := decodePayload[struct {
			ID string `json:"id"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		for _, t := range s.Tasks {
			if t.StandID == p.ID && t.Status != "COMPLETED" {
				return CommandError("forbidden")
			}
		}
		kept := s.Phantoms[:0]
		for _, ph := range s.Phantoms {
			if ph.ID != p.ID {
				kept = append(kept, ph)
			}
		}
		s.Phantoms = kept
		delete(e.standByID, p.ID)
		e.touch()
		return nil

	case CmdSetRegulation:
		p, err := decodePayload[struct {
			Regulation json.RawMessage `json:"regulation"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if len(p.Regulation) > 0 {
			if err := json.Unmarshal(p.Regulation, &s.Regulation); err != nil {
				return CommandError("bad_regulation")
			}
		}
		s.WeatherSpeeds = weatherSpeedsFor(s.WeatherMode, s.DayPart, s.Regulation)
		e.snapshot.WeatherSpeeds = s.WeatherSpeeds
		if s.Regulation.DispatchMode == "AUTO" {
			var awaitingCloseIDs []string
			for i := range s.Tasks {
				if s.Tasks[i].Status == "QUEUED" && s.Tasks[i].AwaitingApproval != nil && *s.Tasks[i].AwaitingApproval {
					s.Tasks[i].AwaitingApproval = nil
					s.Tasks[i].WaitingReason = ""
				}
				if s.Tasks[i].Status == "AWAITING_CLOSE" {
					awaitingCloseIDs = append(awaitingCloseIDs, s.Tasks[i].ID)
				}
			}
			for _, id := range awaitingCloseIDs {
				e.completeTask(id, "", "")
			}
			e.drainQueue()
		}
		e.touch()
		return nil

	case CmdSetFaultCatalog:
		p, err := decodePayload[struct {
			FaultID string          `json:"faultId"`
			Patch   json.RawMessage `json:"patch"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if p.FaultID == "" {
			return CommandError("bad_fault")
		}
		if s.FaultCatalog.Overrides == nil {
			s.FaultCatalog.Overrides = make(map[string]json.RawMessage)
		}
		s.FaultCatalog.Overrides[p.FaultID] = mergeFaultCatalogPatch(s.FaultCatalog.Overrides[p.FaultID], p.Patch)
		e.touch()
		return nil

	case CmdAddFault:
		p, err := decodePayload[struct {
			Fault json.RawMessage `json:"fault"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if len(p.Fault) == 0 {
			return CommandError("bad_fault")
		}
		s.FaultCatalog.Custom = append(s.FaultCatalog.Custom, p.Fault)
		e.touch()
		return nil

	case CmdRemoveFault:
		p, err := decodePayload[struct {
			FaultID string `json:"faultId"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if p.FaultID == "" {
			return CommandError("bad_fault")
		}
		// Node removeCatalogFault(): a custom entry is dropped, a base
		// position is hidden by merging {hidden:true} into its override, and
		// an unknown id is a no-op (src/engine/ShiftEngine.ts:3040-3046).
		kept := s.FaultCatalog.Custom[:0]
		removedCustom := false
		for _, item := range s.FaultCatalog.Custom {
			var head struct {
				ID string `json:"id"`
			}
			if json.Unmarshal(item, &head) == nil && head.ID == p.FaultID {
				removedCustom = true
				continue
			}
			kept = append(kept, item)
		}
		if removedCustom {
			s.FaultCatalog.Custom = kept
			delete(s.FaultCatalog.Overrides, p.FaultID)
			e.touch()
			return nil
		}
		for _, base := range BuiltinFaults() {
			if base.ID != p.FaultID {
				continue
			}
			if s.FaultCatalog.Overrides == nil {
				s.FaultCatalog.Overrides = make(map[string]json.RawMessage)
			}
			hidden := json.RawMessage(`{"hidden":true}`)
			s.FaultCatalog.Overrides[p.FaultID] = mergeFaultCatalogPatch(s.FaultCatalog.Overrides[p.FaultID], hidden)
			e.touch()
			return nil
		}
		return nil

	case CmdResetFaultCatalog:
		p, err := decodePayload[struct {
			FaultID string `json:"faultId"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if p.FaultID != "" {
			delete(s.FaultCatalog.Overrides, p.FaultID)
		} else {
			s.FaultCatalog = FaultCatalogState{Overrides: map[string]json.RawMessage{}, Custom: []json.RawMessage{}}
		}
		e.touch()
		return nil

	case CmdAddFaultType:
		p, err := decodePayload[struct {
			Name     string `json:"name"`
			ATA      string `json:"ata"`
			Category string `json:"category"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if strings.TrimSpace(p.Name) == "" {
			return CommandError("bad_fault")
		}
		s.CustomFaults = append(s.CustomFaults, CustomFaultType{
			ID:           e.nextID("flt"),
			Name:         strings.TrimSpace(p.Name),
			ATA:          p.ATA,
			CategoryCode: p.Category,
		})
		e.touch()
		return nil

	case CmdSubmitRequest:
		p, err := decodePayload[struct {
			Request DefectRequest `json:"request"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		req := p.Request
		if req.ID == "" {
			req.ID = e.nextID("req")
		}
		for _, existing := range s.Requests {
			if existing.ID == req.ID {
				return nil
			}
		}
		req.Status = "NEW"
		req.ReportedAtSimSec = s.SimClockSec
		// Node prepends: the newest request is first in getState().requests
		// (src/engine/ShiftEngine.ts:3129).
		s.Requests = append([]DefectRequest{req}, s.Requests...)
		e.touch()
		return nil

	case CmdRejectRequest:
		p, err := decodePayload[struct {
			RequestID string `json:"requestId"`
			Reason    string `json:"reason"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if p.RequestID == "" || strings.TrimSpace(p.Reason) == "" {
			return CommandError("bad_command")
		}
		for i := range s.Requests {
			if s.Requests[i].ID == p.RequestID && s.Requests[i].Status == "NEW" {
				s.Requests[i].Status = "REJECTED"
				s.Requests[i].RejectReason = p.Reason
				nowSim := s.SimClockSec
				s.Requests[i].DecidedAtSimSec = &nowSim
				e.touch()
				return nil
			}
		}
		return CommandError("unknown_request")

	case CmdArrivedOnSite:
		p, err := decodePayload[struct {
			TaskID   string `json:"taskId"`
			WorkerID string `json:"workerId"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		t := e.findTask(p.TaskID)
		if t == nil || t.Status == "COMPLETED" {
			return CommandError("unknown_task")
		}
		for i := range s.Workers {
			w := &s.Workers[i]
			if w.CurrentTaskID != t.ID {
				continue
			}
			if p.WorkerID != "" && w.ID != p.WorkerID {
				continue
			}
			w.Status = "WORKING_ON_SITE"
			w.PathWaypoints = nil
			w.CurrentSegmentIndex = nil
			if st, ok := e.findStand(t.StandID); ok {
				w.X, w.Y = st.X, st.Y
			}
		}
		e.touch()
		return nil

	case CmdFinishWork:
		p, err := decodePayload[struct {
			TaskID string `json:"taskId"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		t := e.findTask(p.TaskID)
		if t == nil || t.Status == "COMPLETED" {
			return CommandError("unknown_task")
		}
		if t.Status != "WORKING" && t.Status != "AWAITING_CLOSE" {
			return CommandError("not_in_work")
		}
		if e.needsCloseApproval() {
			t.Status = "AWAITING_CLOSE"
			nowSim := s.SimClockSec
			t.AwaitingCloseAtSimSec = &nowSim
			e.toast("Работы на стоянке "+t.StandLabel+" завершены. Ожидается подтверждение закрытия диспетчером.", 4500)
		} else {
			e.completeTask(t.ID, "", "")
		}
		e.touch()
		return nil

	case CmdApproveCompletion:
		p, err := decodePayload[struct {
			TaskID string `json:"taskId"`
			By     string `json:"by"`
			Note   string `json:"note"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		t := e.findTask(p.TaskID)
		if t == nil {
			return CommandError("unknown_task")
		}
		if t.Status != "AWAITING_CLOSE" {
			return CommandError("not_awaiting_close")
		}
		by := p.By
		if by == "" {
			by = "диспетчер"
		}
		e.completeTask(t.ID, by, p.Note)
		e.touch()
		return nil

	case CmdRejectCompletion:
		p, err := decodePayload[struct {
			TaskID       string   `json:"taskId"`
			Reason       string   `json:"reason"`
			ExtraWorkSec *float64 `json:"extraWorkSec"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		t := e.findTask(p.TaskID)
		if t == nil {
			return CommandError("unknown_task")
		}
		if t.Status != "AWAITING_CLOSE" {
			return CommandError("not_awaiting_close")
		}
		extra := 60.0
		if p.ExtraWorkSec != nil && *p.ExtraWorkSec > 0 {
			extra = *p.ExtraWorkSec
		}
		t.Status = "WORKING"
		t.AwaitingCloseAtSimSec = nil
		t.TargetWorkSec = t.ElapsedWorkSec + extra
		t.EngineerNote = p.Reason
		e.touch()
		return nil

	case CmdSetPartsStock:
		p, err := decodePayload[struct {
			Items []partsStockCommandItem `json:"items"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.applyPartsStock(p.Items)

	case CmdSetTaskRequiredCrew:
		p, err := decodePayload[struct {
			TaskID       string            `json:"taskId"`
			RequiredCrew []CrewRequirement `json:"requiredCrew"`
			Rebuild      bool              `json:"rebuild"`
			Reason       string            `json:"reason"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		t := e.findTask(p.TaskID)
		if t == nil || t.Status == "COMPLETED" {
			return CommandError("unknown_task")
		}
		if len(p.RequiredCrew) == 0 || len(p.RequiredCrew) > 10 {
			return CommandError("bad_task_crew")
		}
		rc := append([]CrewRequirement(nil), p.RequiredCrew...)
		total := 0
		for _, r := range rc {
			// Те же границы, что у сервера Node (#validCrew): строка 1..20 человек, не больше 10 строк
			if r.Count < 1 || r.Count > 20 {
				return CommandError("bad_task_crew")
			}
			total += r.Count
		}
		why := ""
		if strings.TrimSpace(p.Reason) != "" {
			why = ": " + strings.TrimSpace(p.Reason)
		}
		// Node setTaskRequiredCrew() (src/engine/ShiftEngine.ts:3069): a rebuild
		// releases a crew in transit; otherwise the current crew keeps working.
		if p.Rebuild && t.Status == "DISPATCHED" {
			crewIDs := make(map[string]bool, len(t.Crew))
			for _, m := range t.Crew {
				crewIDs[m.WorkerID] = true
			}
			now := s.SimClockSec
			for i := range s.Workers {
				w := &s.Workers[i]
				if crewIDs[w.ID] {
					e.releaseWorkerFromTask(w, now, false, true)
				}
			}
			for i := range s.Notifications {
				n := &s.Notifications[i]
				if n.TaskID != t.ID || !crewIDs[n.WorkerID] || (n.Status != "SENT" && n.Status != "ACCEPTED") {
					continue
				}
				responded := now
				n.RespondedAtSimSec = &responded
				n.Status = "CANCELLED"
				if strings.TrimSpace(p.Reason) != "" {
					n.CloseReason = "пересборка бригады: " + strings.TrimSpace(p.Reason)
				} else {
					n.CloseReason = "пересборка бригады"
				}
			}
			for _, m := range t.Crew {
				rebuildReason := "пересборка бригады"
				if strings.TrimSpace(p.Reason) != "" {
					rebuildReason += ": " + strings.TrimSpace(p.Reason)
				}
				t.RemovedWorkers = append(t.RemovedWorkers, RemovedWorker{
					WorkerID: m.WorkerID, WorkerName: m.WorkerName, Reason: rebuildReason, AtSimSec: now,
				})
			}
			t.Status = "QUEUED"
			t.Crew = []TaskCrewMember{}
			t.ArrivedCount = 0
			t.MaxEtaMinutes = 0
			zero := 0.0
			t.ElapsedTransitSec = &zero
			t.RequiredCrew = &rc
			t.WaitingReason = "Бригада пересобирается по новому составу (" + strconv.Itoa(total) + " чел.)" + why + "."
			e.partsReleaseCourierOf(t.ID)
			e.touch()
			return nil
		}
		t.RequiredCrew = &rc
		switch t.Status {
		case "QUEUED":
			t.WaitingReason = "Состав бригады изменён начальником смены: " + strconv.Itoa(total) + " чел." + why + ". Идёт подбор."
		case "WORKING":
			t.WaitingReason = "Требования к бригаде изменены (" + strconv.Itoa(total) + " чел.)" + why + "; работы у борта продолжают текущие исполнители."
		default:
			t.WaitingReason = "Требования изменены (" + strconv.Itoa(total) + " чел.)" + why + "; бригада в пути продолжает по прежнему расчёту."
		}
		e.touch()
		return nil

	case CmdRunScenario:
		p, err := decodePayload[struct {
			ScenarioID string `json:"scenarioId"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		e.runScenario(p.ScenarioID)
		return nil

	case CmdSetWeather:
		p, err := decodePayload[struct {
			Mode   string `json:"mode"`
			Source string `json:"source"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		switch p.Mode {
		case "CLEAR", "RAIN", "BLIZZARD", "ICE", "FOG":
		default:
			return CommandError("bad_weather")
		}
		s.WeatherMode = p.Mode
		s.WeatherSpeeds = weatherSpeedsFor(s.WeatherMode, s.DayPart, s.Regulation)
		e.snapshot.WeatherSpeeds = s.WeatherSpeeds
		if s.Regulation.DispatchMode == "AUTO" {
			var awaitingCloseIDs []string
			for i := range s.Tasks {
				if s.Tasks[i].Status == "QUEUED" && s.Tasks[i].AwaitingApproval != nil && *s.Tasks[i].AwaitingApproval {
					s.Tasks[i].AwaitingApproval = nil
					s.Tasks[i].WaitingReason = ""
				}
				if s.Tasks[i].Status == "AWAITING_CLOSE" {
					awaitingCloseIDs = append(awaitingCloseIDs, s.Tasks[i].ID)
				}
			}
			for _, id := range awaitingCloseIDs {
				e.completeTask(id, "", "")
			}
			e.drainQueue()
		}
		e.touch()
		return nil

	case CmdAddClosure:
		p, err := decodePayload[struct {
			Kind         string          `json:"kind"`
			Targets      []string        `json:"targets"`
			Label        string          `json:"label"`
			Reason       string          `json:"reason"`
			DurationMin  *float64        `json:"durationMin"`
			For          string          `json:"for"`
			Source       string          `json:"source"`
			SourceDetail json.RawMessage `json:"sourceDetail"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if len(s.Closures) >= 100 {
			return CommandError("too_many_closures")
		}
		if p.Kind == "STAND" {
			for _, target := range p.Targets {
				if _, ok := e.findStand(target); !ok {
					return CommandError("unknown_stand")
				}
			}
		}
		who := p.For
		if p.Kind == "STAND" || who == "" {
			who = "ALL"
		}
		held := map[string]bool{}
		for _, existing := range s.Closures {
			if existing.Kind != p.Kind {
				continue
			}
			existingFor := existing.For
			if existingFor == "" {
				existingFor = "ALL"
			}
			if existingFor != "ALL" && existingFor != who {
				continue
			}
			for _, target := range existing.Targets {
				held[target] = true
			}
		}
		targets := make([]string, 0, len(p.Targets))
		for _, target := range p.Targets {
			if !held[target] {
				targets = append(targets, target)
			}
		}
		if len(targets) == 0 {
			return nil
		}
		e.closureSeq++
		var until *float64
		if p.DurationMin != nil && *p.DurationMin > 0 {
			u := s.SimClockSec + *p.DurationMin*60.0
			until = &u
		}
		closure := Closure{
			ID:          fmt.Sprintf("CL-%d", e.closureSeq),
			Kind:        p.Kind,
			Targets:     targets,
			Label:       p.Label,
			Reason:      p.Reason,
			FromSimSec:  s.SimClockSec,
			UntilSimSec: until,
			Source:      p.Source,
		}
		if who != "ALL" {
			closure.For = who
		}
		if len(p.SourceDetail) > 0 && string(p.SourceDetail) != "null" {
			closure.SourceDetail = append(json.RawMessage(nil), p.SourceDetail...)
		}
		s.Closures = append(s.Closures, closure)
		e.reconcileClosureQueue()
		e.touch()
		return nil

	case CmdClearClosure:
		p, err := decodePayload[struct {
			ID string `json:"id"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		kept := s.Closures[:0]
		removed := false
		for _, c := range s.Closures {
			if c.ID == p.ID {
				removed = true
				continue
			}
			kept = append(kept, c)
		}
		s.Closures = kept
		if removed {
			e.reconcileClosureQueue()
		}
		e.touch()
		return nil

	case CmdCloseOnRoute:
		p, err := decodePayload[struct {
			TaskID string `json:"taskId"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		t := e.findTask(p.TaskID)
		if t == nil {
			return CommandError("unknown_task")
		}
		e.closureSeq++
		s.Closures = append(s.Closures, Closure{
			ID:         fmt.Sprintf("CL-%d", e.closureSeq),
			Kind:       "ROAD",
			Targets:    []string{t.StandID},
			Label:      "Перекрытие на маршруте к " + t.StandLabel,
			Reason:     "Оперативное ограничение движения",
			FromSimSec: s.SimClockSec,
		})
		e.reconcileClosureQueue()
		e.touch()
		return nil

	case CmdDeclareEmergency:
		p, err := decodePayload[struct {
			Kind   string        `json:"kind"`
			Zone   EmergencyZone `json:"zone"`
			Reason string        `json:"reason"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.declareEmergency(p.Kind, p.Zone, p.Reason)

	case CmdClearEmergency:
		return e.clearEmergency()

	case CmdEmergencyAck:
		p, err := decodePayload[struct {
			WorkerID  string `json:"workerId"`
			Sheltered bool   `json:"sheltered"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if s.Emergency == nil {
			return CommandError("no_emergency")
		}
		found := false
		nowSim := s.SimClockSec
		for i := range s.Emergency.Roll {
			r := &s.Emergency.Roll[i]
			if r.WorkerID == p.WorkerID {
				found = true
				r.AckSimSec = &nowSim
				if p.Sheltered {
					r.State = "SHELTERED"
					r.ShelteredSimSec = &nowSim
				}
				break
			}
		}
		if !found {
			return CommandError("not_in_roll")
		}
		e.updateEmergencyRoll()
		e.touch()
		return nil

	case CmdMCCFinding:
		p, err := decodePayload[struct {
			TaskID   string `json:"taskId"`
			Finding  string `json:"finding"`
			WorkerID string `json:"workerId"`
			Note     string `json:"note"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		return e.mccFinding(p.TaskID, p.Finding, p.WorkerID, p.Note)

	case CmdMCCDecision:
		p, err := decodePayload[mccDecisionInput](cmd.Payload)
		if err != nil {
			return err
		}
		return e.mccDecision(p)

	case CmdSetSpeed:
		p, err := decodePayload[struct {
			Speed float64 `json:"speed"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		if math.IsNaN(p.Speed) || p.Speed < 0 || p.Speed > 100 {
			return CommandError("bad_speed")
		}
		s.SimSpeed = p.Speed
		e.touch()
		return nil

	case CmdSetPaused:
		p, err := decodePayload[struct {
			Paused bool `json:"paused"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		s.IsPaused = p.Paused
		e.touch()
		return nil

	case CmdSetManualAck:
		p, err := decodePayload[struct {
			WorkerIds []string `json:"workerIds"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		s.ManualAckWorkerIds = append([]string(nil), p.WorkerIds...)
		e.touch()
		return nil

	case CmdSetAirfield:
		p, err := decodePayload[struct {
			Mode              string              `json:"mode"`
			CustomElements    []AirportElement    `json:"customElements"`
			CustomConnections []AirportConnection `json:"customConnections"`
		}](cmd.Payload)
		if err != nil {
			return err
		}
		e.setAirfield(p.Mode, p.CustomElements, p.CustomConnections)
		return nil

	default:
		return CommandError("unknown_command")
	}
}

func (e *Engine) needsCloseApproval() bool {
	r := e.snapshot.State.Regulation
	return r.DispatchMode != "AUTO" && r.RequireCloseApproval
}

func (e *Engine) findWorker(id string) *Worker {
	for i := range e.snapshot.State.Workers {
		if e.snapshot.State.Workers[i].ID == id {
			return &e.snapshot.State.Workers[i]
		}
	}
	return nil
}

// nextHireID is nextWorkerId() from src/engine/roster.ts:83-89: hired staff
// take w-<category>-51..99, which generated shifts never use.
func (e *Engine) nextHireID(category string) (string, error) {
	prefix := "w-" + strings.ToLower(category) + "-"
	used := map[string]bool{}
	for _, w := range e.snapshot.State.Workers {
		used[w.ID] = true
	}
	for n := 51; n <= 99; n++ {
		id := prefix + strconv.Itoa(n)
		if !used[id] {
			return id, nil
		}
	}
	return "", CommandError("bad_worker")
}

// canRemoveWorker is canRemove() from src/engine/roster.ts:140-142.
func canRemoveWorker(w *Worker) bool {
	if w.CurrentTaskID != "" {
		return false
	}
	if w.AwaitingAck != nil && *w.AwaitingAck {
		return false
	}
	return w.Status == "FREE_STATIONARY" || w.Status == "FREE_PATROLLING"
}

// validAircraftRatings mirrors the WORKER_EDITABLE.ratings validator from
// server/host.mjs:395-396.
func validAircraftRatings(ratings []AircraftRating) bool {
	if len(ratings) < 1 || len(ratings) > 6 {
		return false
	}
	for _, rating := range ratings {
		if rating.AircraftTypes == nil || len(rating.AircraftTypes) > 20 {
			return false
		}
		for _, aircraftType := range rating.AircraftTypes {
			if len(aircraftType) > 40 {
				return false
			}
		}
		if !workerRatingDateRe.MatchString(rating.ValidUntil) {
			return false
		}
	}
	return true
}

func (e *Engine) createCall(task OtoTask, auto bool) error {
	s := &e.snapshot.State
	if task.ID == "" || task.StandID == "" {
		return CommandError("bad_task")
	}
	if e.findTask(task.ID) != nil {
		return CommandError("duplicate_task")
	}
	if _, closed := e.closedStandReasons()[task.StandID]; closed {
		return CommandError("stand_closed")
	}
	if task.StandLabel == "" {
		if st, ok := e.findStand(task.StandID); ok {
			task.StandLabel = st.Label
		} else {
			task.StandLabel = task.StandID
		}
	}
	if task.Crew == nil {
		task.Crew = []TaskCrewMember{}
	}
	if task.Status == "" {
		task.Status = "QUEUED"
	}
	if task.TargetWorkSec <= 0 {
		task.TargetWorkSec = 40
	}
	if task.SlaLimitMinutes <= 0 {
		task.SlaLimitMinutes = s.Regulation.SlaMinutes
		if task.SlaLimitMinutes <= 0 {
			task.SlaLimitMinutes = 15
		}
	}
	nowSim := s.SimClockSec
	if task.CreatedAtSimSec == nil {
		task.CreatedAtSimSec = &nowSim
	}
	if task.ElapsedQueueSec == nil {
		elapsed := math.Max(0, nowSim-*task.CreatedAtSimSec)
		task.ElapsedQueueSec = &elapsed
	}
	if task.DayPart == "" {
		task.DayPart = s.DayPart
	}
	if !auto && s.Regulation.DispatchMode == "SEMI" {
		tTrue := true
		task.AwaitingApproval = &tTrue
		task.WaitingReason = "Ждёт решения диспетчера: одобрить бригаду"
	}
	// Node submitTask() marks the source request ACCEPTED as part of the same
	// CREATE_CALL (src/engine/ShiftEngine.ts:3149-3153), so one state snapshot
	// has both the new call and the decided request.
	requestIndex := -1
	if task.RequestID != "" {
		for i := range s.Requests {
			if s.Requests[i].ID == task.RequestID && s.Requests[i].Status == "NEW" {
				requestIndex = i
				break
			}
		}
		if requestIndex < 0 {
			return CommandError("unknown_request")
		}
	}
	// Node submitTask() unpauses after both rejections above: a new call on a
	// paused shift has to start the clock or its notification never gets an
	// answer (src/engine/ShiftEngine.ts:3150-3153).
	s.IsPaused = false
	s.Tasks = append(s.Tasks, task)
	s.AllHistoricalTasks = append(s.AllHistoricalTasks, task)
	if requestIndex >= 0 {
		r := &s.Requests[requestIndex]
		r.Status = "ACCEPTED"
		r.TaskID = task.ID
		nowSim := s.SimClockSec
		r.DecidedAtSimSec = &nowSim
	}
	e.planPartsForTask(task.ID)
	e.drainQueue()
	e.touch()
	return nil
}

func (e *Engine) cancelCall(taskID, reason string) error {
	s := &e.snapshot.State
	t := e.findTask(taskID)
	if t == nil {
		// Node's cancelTask is a no-op for a missing call; the route's
		// callAfter() decides whether the caller sees a historical view or 404.
		return nil
	}
	nowSim := s.SimClockSec
	t.CancelledAtSimSec = &nowSim
	t.CancelReason = reason

	// Node keeps the cancelled call's original status in history and removes
	// it from the live task list (src/engine/ShiftEngine.ts:3195-3225).
	snapshot := *t
	s.ArchivedTasks = append(s.ArchivedTasks, snapshot)
	s.AllHistoricalTasks = append(s.AllHistoricalTasks, snapshot)
	kept := s.Tasks[:0]
	for _, task := range s.Tasks {
		if task.ID != taskID {
			kept = append(kept, task)
		}
	}
	s.Tasks = kept

	for i := range s.Workers {
		w := &s.Workers[i]
		if w.CurrentTaskID != taskID {
			continue
		}
		switch w.Status {
		case "IN_TRANSIT", "WORKING_ON_SITE":
			if w.IsPatrolPreference != nil && *w.IsPatrolPreference {
				w.Status = "FREE_PATROLLING"
			} else {
				w.Status = "FREE_STATIONARY"
			}
			w.PathWaypoints = nil
			w.CurrentSegmentIndex = nil
			w.BoardingSecRemaining = nil
			w.AwaitingAck = nil
		}
		w.CurrentTaskID = ""
	}
	e.partsReleaseCourierOf(taskID)
	for i := range s.Notifications {
		n := &s.Notifications[i]
		if n.TaskID == taskID && (n.Status == "SENT" || n.Status == "ACCEPTED") {
			n.Status = "CANCELLED"
			n.RespondedAtSimSec = &nowSim
			n.CloseReason = reason
		}
	}
	e.partsReleaseReservation(taskID, false)
	e.touch()
	return nil
}

func (e *Engine) approveCrew(taskID string, workerIDs []string, edited bool, by, device string, walkWorkerIDs []string) error {
	s := &e.snapshot.State
	t := e.findTask(taskID)
	if t == nil || t.Status == "COMPLETED" {
		return CommandError("unknown_task")
	}
	if t.AwaitingApproval == nil || !*t.AwaitingApproval {
		return CommandError("not_awaiting")
	}
	walkSet := make(map[string]bool, len(walkWorkerIDs))
	for _, id := range walkWorkerIDs {
		walkSet[id] = true
	}
	f := false
	t.AwaitingApproval = &f
	t.WaitingReason = ""
	if by == "" {
		by = "dispatcher"
	}
	t.Approval = &TaskApproval{
		By: by, Device: device, AtSimSec: s.SimClockSec, Edited: edited, CrewSize: len(workerIDs),
	}

	assigned := 0
	for _, wid := range workerIDs {
		w := e.findWorker(wid)
		if w == nil || !e.workerAssignable(t, w) {
			continue
		}
		if err := e.assignWorkerToTask(t, wid, walkSet[wid]); err == nil {
			assigned++
		}
	}
	if assigned > 0 {
		t.Status = "DISPATCHED"
		nowSim := s.SimClockSec
		t.StartedAtSimSec = &nowSim
	}
	e.planPartsForTask(taskID)
	e.touch()
	return nil
}

func (e *Engine) manualAssign(taskID, workerID, reason string) error {
	t := e.findTask(taskID)
	if t == nil {
		return CommandError("unknown_task")
	}
	w := e.findWorker(workerID)
	if w == nil {
		return CommandError("unknown_worker")
	}
	// Node's manuallyAssignTask() returns early for an emergency, a call that is
	// not QUEUED/DISPATCHED, a worker already in the crew, a busy worker, an
	// off-shift worker or an unavailable route. A repeat assign is therefore a
	// no-op, not a second crew slot (src/engine/ShiftEngine.ts:3498-3518).
	if !e.workerAssignable(t, w) {
		return nil
	}
	if err := e.assignWorkerToTask(t, workerID, false); err != nil {
		return err
	}
	t.Status = "DISPATCHED"
	t.PinnedWorkerID = workerID
	t.OverrideReason = reason
	// Node's manuallyAssignTask() drops the waiting reason as soon as the call
	// moves to DISPATCHED (src/engine/ShiftEngine.ts:3548).
	t.WaitingReason = ""
	f := false
	t.AwaitingApproval = &f
	nowSim := e.snapshot.State.SimClockSec
	t.StartedAtSimSec = &nowSim
	e.planPartsForTask(taskID)
	e.touch()
	return nil
}

func (e *Engine) workerAssignable(t *OtoTask, w *Worker) bool {
	if w.EmergencyShelter != "" || (t.EmergencyHold != nil && *t.EmergencyHold) {
		return false
	}
	running := t.Status == "DISPATCHED"
	if !running && t.Status != "QUEUED" {
		return false
	}
	for _, m := range t.Crew {
		if m.WorkerID == w.ID {
			return false
		}
	}
	if w.Status != "FREE_STATIONARY" && w.Status != "FREE_PATROLLING" {
		return false
	}
	if w.OffShift != nil && *w.OffShift {
		return false
	}
	return true
}

func (e *Engine) assignWorkerToTask(t *OtoTask, workerID string, forceWalk bool) error {
	s := &e.snapshot.State
	w := e.findWorker(workerID)
	if w == nil {
		return CommandError("unknown_worker")
	}
	st, ok := e.findStand(t.StandID)
	dest := Point{X: w.X, Y: w.Y}
	if ok {
		dest = Point{X: st.X, Y: st.Y}
	}
	wp, distM := e.routeToPoint(Point{X: w.X, Y: w.Y}, dest, w.Vehicle == "APRON_VEHICLE" && !forceWalk)
	speedKmH := s.WeatherSpeeds.PedestrianKmH * walkFactorOf(*w, s.Regulation)
	vehType := "WALK"
	vehLabel := "Пешком"
	if w.Vehicle == "APRON_VEHICLE" && !forceWalk {
		speedKmH = s.WeatherSpeeds.VehicleKmH
		vehType = "APRON_VEHICLE"
		vehLabel = "Спецавтомобиль"
	}
	if speedKmH <= 0 {
		speedKmH = 5.0
	}
	etaMin := math.Round((distM/(speedKmH*1000.0/60.0))*10) / 10
	if etaMin < 0.2 {
		etaMin = 0.2
	}

	w.CurrentTaskID = t.ID
	w.Status = "IN_TRANSIT"
	w.PathWaypoints = startFromHere(w.X, w.Y, wp)
	zero := 0
	w.CurrentSegmentIndex = &zero
	tTrue := true
	w.AwaitingAck = &tTrue
	cnt := 1
	if w.DispatchedCount != nil {
		cnt = *w.DispatchedCount + 1
	}
	w.DispatchedCount = &cnt

	t.Crew = append(t.Crew, TaskCrewMember{
		WorkerID:          w.ID,
		WorkerName:        w.Name,
		CategoryCode:      w.CategoryCode,
		StartLocationText: w.BaseID,
		DistanceMeters:    math.Round(distM),
		Vehicle:           vehType,
		VehicleLabel:      vehLabel,
		EtaMinutes:        etaMin,
		Waypoints:         w.PathWaypoints,
	})
	if etaMin > t.MaxEtaMinutes {
		t.MaxEtaMinutes = etaMin
	}
	e.addCrewNotification(t, TaskCrewMember{
		WorkerID:          w.ID,
		WorkerName:        w.Name,
		CategoryCode:      w.CategoryCode,
		StartLocationText: w.BaseID,
		DistanceMeters:    math.Round(distM),
		Vehicle:           vehType,
		VehicleLabel:      vehLabel,
		EtaMinutes:        etaMin,
		Waypoints:         w.PathWaypoints,
	}, s.SimClockSec)
	return nil
}

// addCrewNotification mirrors makeNotification() in src/services/crewNotifications.ts.
// Node builds notifications by diffing crew membership across ticks, so a worker
// who joins a live call without an assign command (e.g. a withdraw replacement)
// still gets one. The Go command paths call this helper at the point the crew
// changes so the API sees the same notification and the feed the same acceptance.
func (e *Engine) addCrewNotification(t *OtoTask, m TaskCrewMember, now float64) {
	s := &e.snapshot.State
	s.Notifications = append(s.Notifications, CrewNotification{
		ID:                e.nextID("ntf"),
		TaskID:            t.ID,
		WorkerID:          m.WorkerID,
		WorkerName:        m.WorkerName,
		CategoryCode:      m.CategoryCode,
		StandLabel:        t.StandLabel,
		AircraftType:      t.AircraftType,
		DefectLabel:       t.DefectLabel,
		Priority:          t.Priority,
		EtaMinutes:        m.EtaMinutes,
		DistanceMeters:    m.DistanceMeters,
		VehicleLabel:      m.VehicleLabel,
		StartLocationText: m.StartLocationText,
		Waypoints:         m.Waypoints,
		Status:            "SENT",
		SentAtSimSec:      now,
		AutoAckAtSimSec:   now + autoAckDelaySec(t.ID, m.WorkerID, s.Regulation),
	})
}

// autoAckDelaySec ports autoAckDelaySec() from src/services/crewNotifications.ts:
// a deterministic 4..12 s delay keyed by task+worker, so Node and Go accept the
// same notification at the same simulation second.
func autoAckDelaySec(taskID, workerID string, reg Regulation) float64 {
	var h uint32
	key := taskID + ":" + workerID
	for i := 0; i < len(key); i++ {
		h = h*31 + uint32(key[i])
	}
	lo, hi := reg.AutoAckMinSec, reg.AutoAckMaxSec
	if lo <= 0 {
		lo = 4
	}
	if hi < lo {
		hi = 12
	}
	if os.Getenv("LINEOPS_TEST_TICK") == "1" {
		return float64(hi)
	}
	if hi < lo {
		hi = lo
	}
	return lo + float64(h%uint32(hi-lo+1))
}

// declineAssignment ports ShiftEngine.declineAssignment() (src/engine/ShiftEngine.ts:1934):
// the whole crew is released, the call goes back to QUEUED and the notifications
// are closed. byDispatcher is true for UNASSIGN (crew removal), false for a
// refusal by the worker itself.
func (e *Engine) declineAssignment(taskID, workerID, reason string, byDispatcher, noCooldown bool) error {
	s := &e.snapshot.State
	t := e.findTask(taskID)
	if t == nil {
		return nil
	}
	if t.Status != "DISPATCHED" && t.Status != "WORKING" && t.Status != "AWAITING_CLOSE" {
		return nil
	}
	crewIDs := make(map[string]bool, len(t.Crew))
	member := false
	for _, m := range t.Crew {
		crewIDs[m.WorkerID] = true
		if m.WorkerID == workerID {
			member = true
		}
	}
	if !member {
		return nil
	}
	now := s.SimClockSec
	decliner := e.findWorker(workerID)
	declinerName := workerID
	if decliner != nil && decliner.Name != "" {
		declinerName = decliner.Name
	}
	for i := range s.Workers {
		w := &s.Workers[i]
		if !crewIDs[w.ID] {
			continue
		}
		e.releaseWorkerFromTask(w, now, w.ID == workerID, noCooldown)
	}

	t.Status = "QUEUED"
	t.Crew = []TaskCrewMember{}
	t.ArrivedCount = 0
	zero := 0.0
	t.ElapsedTransitSec = &zero
	t.ReservedWorkerID = ""
	t.PartPlan = nil
	if byDispatcher {
		t.WaitingReason = declinerName + " снят с вызова: " + reason + ". Бригада пересобирается."
		t.RemovedWorkers = append(t.RemovedWorkers, RemovedWorker{
			WorkerID: workerID, WorkerName: declinerName, Reason: reason, AtSimSec: now,
		})
	} else {
		t.WaitingReason = declinerName + ": " + reason + ". Подбирается замена."
	}

	for i := range s.Notifications {
		n := &s.Notifications[i]
		if n.TaskID != taskID || !crewIDs[n.WorkerID] {
			continue
		}
		if n.Status != "SENT" && n.Status != "ACCEPTED" {
			continue
		}
		responded := now
		n.RespondedAtSimSec = &responded
		if n.WorkerID == workerID {
			if byDispatcher {
				n.Status = "CANCELLED"
			} else {
				n.Status = "DECLINED"
			}
			n.CloseReason = reason
		} else {
			n.Status = "CANCELLED"
			n.CloseReason = "пересборка бригады: " + reason
		}
	}

	e.partsReleaseCourierOf(taskID)
	e.touch()
	return nil
}

// releaseWorkerFromTask frees a crew member after a refusal or a dispatcher
// removal; the decliner gets the regulation cooldown, the rest just go free.
func (e *Engine) releaseWorkerFromTask(w *Worker, now float64, decliner, noCooldown bool) {
	e.releaseBorrowedVehicle(w)
	if w.IsPatrolPreference != nil && *w.IsPatrolPreference {
		w.Status = "FREE_PATROLLING"
	} else {
		w.Status = "FREE_STATIONARY"
	}
	w.CurrentTaskID = ""
	w.PathWaypoints = nil
	w.PathSpeedPctPerSimSec = nil
	w.CurrentSegmentIndex = nil
	f := false
	w.AwaitingAck = &f
	if !decliner {
		return
	}
	if !noCooldown {
		until := now + e.snapshot.State.Regulation.DeclineCooldownMin*60
		w.UnavailableUntilSimSec = &until
	}
	count := 0
	if w.DispatchedCount != nil && *w.DispatchedCount > 0 {
		count = *w.DispatchedCount - 1
	}
	w.DispatchedCount = &count
}

func (e *Engine) releaseBorrowedVehicle(w *Worker) {
	if w.BorrowedVehicleFrom == "" {
		return
	}
	e.returnVehicle(w.BorrowedVehicleFrom, w.BorrowedVehicleKind)
	if w.OwnVehicleParked != nil && *w.OwnVehicleParked {
		w.Vehicle = "APRON_VEHICLE"
	} else {
		w.Vehicle = "WALK"
	}
	w.BorrowedVehicleFrom = ""
	w.BorrowedVehicleKind = ""
	w.BorrowedVehicleNo = nil
	w.OwnVehicleParked = nil
}

func (e *Engine) respondNotification(notificationID string, accept bool) error {
	s := &e.snapshot.State
	for i := range s.Notifications {
		n := &s.Notifications[i]
		if n.ID != notificationID {
			continue
		}
		if n.Status != "SENT" {
			return CommandError("not_pending")
		}
		nowSim := s.SimClockSec
		n.RespondedAtSimSec = &nowSim
		if accept {
			n.Status = "ACCEPTED"
			if w := e.findWorker(n.WorkerID); w != nil {
				f := false
				w.AwaitingAck = &f
			}
		} else {
			_ = e.declineAssignment(n.TaskID, n.WorkerID, "отказ от вызова", false, false)
		}
		e.touch()
		return nil
	}
	return CommandError("unknown_task")
}

// withdrawNotification ports ShiftEngine.withdrawFromCall() (src/engine/ShiftEngine.ts:2069):
// the crew slot is refilled with the best free qualified worker; if nobody is
// available the whole crew is released and the call is queued again.
func (e *Engine) withdrawNotification(notificationID, reason string) error {
	s := &e.snapshot.State
	var notice *CrewNotification
	for i := range s.Notifications {
		if s.Notifications[i].ID == notificationID {
			notice = &s.Notifications[i]
			break
		}
	}
	if notice == nil {
		return CommandError("unknown_task")
	}
	if notice.Status != "ACCEPTED" {
		return CommandError("not_accepted")
	}
	t := e.findTask(notice.TaskID)
	if t == nil || t.Status != "DISPATCHED" {
		return nil
	}
	decliner := e.findWorker(notice.WorkerID)
	stand, hasStand := e.findStand(t.StandID)
	if decliner == nil || !hasStand {
		return nil
	}
	memberIndex := -1
	for i := range t.Crew {
		if t.Crew[i].WorkerID == notice.WorkerID {
			memberIndex = i
			break
		}
	}
	if memberIndex < 0 {
		return nil
	}
	member := t.Crew[memberIndex]

	requirements := []CrewRequirement{{CategoryCode: t.CategoryCode, Count: 1}}
	if t.RequiredCrew != nil && len(*t.RequiredCrew) > 0 {
		requirements = *t.RequiredCrew
	}
	slot := member.CategoryCode
	slotRequired := false
	for _, r := range requirements {
		if r.CategoryCode == slot {
			slotRequired = true
			break
		}
	}
	if !slotRequired {
		slot = "A"
	}
	aircraft := t.AircraftType
	if aircraft == "" {
		aircraft = stand.AircraftType
	}
	now := s.SimClockSec
	busy := make(map[string]bool)
	for i := range s.Tasks {
		other := &s.Tasks[i]
		if other.Status != "DISPATCHED" && other.Status != "WORKING" {
			continue
		}
		for _, m := range other.Crew {
			busy[m.WorkerID] = true
		}
	}
	sla := t.SlaLimitMinutes
	if sla <= 0 {
		sla = 15
	}

	var best *Worker
	var bestMember TaskCrewMember
	bestKey := math.Inf(1)
	for i := range s.Workers {
		w := &s.Workers[i]
		if w.ID == decliner.ID || busy[w.ID] {
			continue
		}
		if w.OffShift != nil && *w.OffShift {
			continue
		}
		if w.UnavailableUntilSimSec != nil && *w.UnavailableUntilSimSec > now {
			continue
		}
		if w.EmergencyShelter != "" {
			continue
		}
		if w.Status != "FREE_STATIONARY" && w.Status != "FREE_PATROLLING" && w.Status != "RETURNING_TO_BASE" {
			continue
		}
		if !workerCanServe(*w, slot, aircraft) {
			continue
		}
		candidate, ok := e.estimateCrewMember(*w, t, stand, false)
		if !ok || len(candidate.Waypoints) == 0 {
			continue
		}
		key := withdrawCandidateKey(slot, w.CategoryCode, candidate.EtaMinutes, sla, candidate.DistanceMeters, s.Regulation)
		if key < bestKey {
			best = w
			bestMember = candidate
			bestKey = key
		}
	}

	closeReason := "отказ после подтверждения: " + reason
	if best == nil {
		return e.declineAssignment(t.ID, decliner.ID, closeReason, false, false)
	}

	e.releaseWorkerFromTask(decliner, now, true, false)
	best.Status = "IN_TRANSIT"
	best.CurrentTaskID = t.ID
	best.PathWaypoints = bestMember.Waypoints
	zero := 0
	best.CurrentSegmentIndex = &zero
	awaiting := true
	best.AwaitingAck = &awaiting
	count := 1
	if best.DispatchedCount != nil {
		count = *best.DispatchedCount + 1
	}
	best.DispatchedCount = &count

	t.Crew[memberIndex] = bestMember
	maxEta := 0.0
	for _, m := range t.Crew {
		if m.EtaMinutes > maxEta {
			maxEta = m.EtaMinutes
		}
	}
	t.MaxEtaMinutes = maxEta
	t.RemovedWorkers = append(t.RemovedWorkers, RemovedWorker{
		WorkerID: decliner.ID, WorkerName: decliner.Name, Reason: closeReason, AtSimSec: now,
	})
	// Close the original notice before appending the replacement one: appending
	// can reallocate s.Notifications and invalidate the notice pointer.
	notice.Status = "DECLINED"
	notice.CloseReason = closeReason
	responded := now
	notice.RespondedAtSimSec = &responded
	// Node's crew-notification diff creates a notification for the worker who
	// joined the crew on the next tick; create it here so the replacement can
	// accept and the feed reports crew_accepted like Node.
	e.addCrewNotification(t, bestMember, now)
	e.planPartsForTask(t.ID)
	e.touch()
	return nil
}

// estimateCrewMember mirrors the ETA calculation in assignWorkerToTask for a
// candidate replacement. The Go engine still uses straight-line routing.
func (e *Engine) estimateCrewMember(w Worker, t *OtoTask, stand Stand, forceWalk bool) (TaskCrewMember, bool) {
	s := &e.snapshot.State
	wp, distM := e.routeToPoint(Point{X: w.X, Y: w.Y}, Point{X: stand.X, Y: stand.Y}, w.Vehicle == "APRON_VEHICLE" && !forceWalk)
	if len(wp) == 0 {
		return TaskCrewMember{}, false
	}
	speedKmH := s.WeatherSpeeds.PedestrianKmH * walkFactorOf(w, s.Regulation)
	vehType, vehLabel := "WALK", "Пешком"
	if w.Vehicle == "APRON_VEHICLE" && !forceWalk {
		speedKmH = s.WeatherSpeeds.VehicleKmH
		vehType = "APRON_VEHICLE"
		vehLabel = "Спецавтомобиль"
	}
	if speedKmH <= 0 {
		speedKmH = 5.0
	}
	etaMin := math.Round((distM/(speedKmH*1000.0/60.0))*10) / 10
	if etaMin < 0.2 {
		etaMin = 0.2
	}
	return TaskCrewMember{
		WorkerID:          w.ID,
		WorkerName:        w.Name,
		CategoryCode:      w.CategoryCode,
		StartLocationText: w.BaseID,
		DistanceMeters:    math.Round(distM),
		Vehicle:           vehType,
		VehicleLabel:      vehLabel,
		EtaMinutes:        etaMin,
		Waypoints:         startFromHere(w.X, w.Y, wp),
	}, true
}

// withdrawCandidateKey ports candidateKey() from src/core/dispatcher.ts:50.
func withdrawCandidateKey(reqCat, workerCat string, arrivalMin, slaLimit, distanceMeters float64, reg Regulation) float64 {
	const tierGap = 1000.0
	tier := 0.0
	if arrivalMin > slaLimit {
		tier = 2
	} else if reg.PreferExactCategory {
		if reqCat == workerCat {
			tier = 0
		} else {
			tier = 1
		}
	}
	metric := arrivalMin
	if reg.MinDistanceWithinSla && tier == 0 {
		metric = distanceMeters/1000*1.5 + arrivalMin*0.1
	}
	return tier*tierGap + metric
}

// workerCanServe is canServe() from src/core/qualification.ts for the category,
// rating and date checks the dispatcher needs.
func workerCanServe(w Worker, requiredCategory, aircraftType string) bool {
	if !workerCategoryAllows(requiredCategory, w.CategoryCode) {
		return false
	}
	if w.Ratings == nil || len(*w.Ratings) == 0 || aircraftType == "" {
		return true
	}
	want := normalizeAircraftType(aircraftType)
	for _, rating := range *w.Ratings {
		for _, typ := range rating.AircraftTypes {
			if normalizeAircraftType(typ) == want && rating.ValidUntil >= "2026-10-12" {
				return true
			}
		}
	}
	return false
}

func workerCategoryAllows(required, worker string) bool {
	return required == worker || (required == "A" && worker == "B1")
}

func normalizeAircraftType(aircraftType string) string {
	t := strings.TrimSpace(aircraftType)
	if i := strings.Index(t, "("); i >= 0 {
		t = strings.TrimSpace(t[:i])
	}
	lower := strings.ToLower(t)
	switch {
	case strings.Contains(lower, "superjet") || strings.Contains(lower, "ssj"):
		return "Superjet 100"
	case strings.HasPrefix(lower, "boeing 747") || strings.HasPrefix(lower, "boeing-747"):
		return "Boeing 747-400"
	case strings.HasPrefix(lower, "мс-21") || strings.HasPrefix(lower, "mc-21"):
		return "МС-21-300"
	case strings.HasPrefix(lower, "ми-8") || strings.HasPrefix(lower, "mi-8"):
		return "Ми-8АМТ"
	case strings.HasPrefix(lower, "ми-38") || strings.HasPrefix(lower, "mi-38"):
		return "Ми-38"
	case strings.HasPrefix(lower, "ансат") || strings.HasPrefix(lower, "ansat"):
		return "Ансат"
	case strings.HasPrefix(lower, "ка-32") || strings.HasPrefix(lower, "ka-32"):
		return "Ка-32"
	}
	return t
}

// workerShortName mirrors v1WorkerShortName/server worker naming: the last name
// plus initials of the first and middle names ("Паритетов И. С.").
func workerShortName(last, first, middle string) string {
	initial := func(s string) string {
		s = strings.Join(strings.Fields(s), " ")
		if s == "" {
			return ""
		}
		r := []rune(s)
		return strings.ToUpper(string(r[0])) + "."
	}
	parts := make([]string, 0, 2)
	last = strings.Join(strings.Fields(last), " ")
	if last != "" {
		parts = append(parts, last)
	}
	if initials := strings.TrimSpace(initial(first) + " " + initial(middle)); initials != "" {
		parts = append(parts, initials)
	}
	return strings.Join(parts, " ")
}

func (e *Engine) cascadeDecision(taskID, workerID string, approve bool) error {
	t := e.findTask(taskID)
	if t == nil || t.Status == "COMPLETED" {
		return CommandError("unknown_task")
	}
	t.CascadeProposal = nil
	if approve {
		t.CascadeApprovedWorkerID = workerID
	} else {
		t.CascadeDeclinedWorkerIds = append(t.CascadeDeclinedWorkerIds, workerID)
	}
	e.touch()
	return nil
}

func (e *Engine) updateWorker(workerID string, updates map[string]any) error {
	w := e.findWorker(workerID)
	if w == nil {
		return CommandError("unknown_worker")
	}
	// Node validates the whole updates object before applying it. Work on a
	// copy so a rejected field never leaves earlier fields partially applied.
	next := *w
	for k, v := range updates {
		switch k {
		case "name":
			s, ok := v.(string)
			if !ok {
				return CommandError("bad_worker_update")
			}
			next.Name = s
		case "fullName":
			s, ok := v.(string)
			if !ok {
				return CommandError("bad_worker_update")
			}
			next.FullName = s
		case "position":
			s, ok := v.(string)
			if !ok {
				return CommandError("bad_worker_update")
			}
			next.Position = s
		case "phone":
			s, ok := v.(string)
			if !ok {
				return CommandError("bad_worker_update")
			}
			next.Phone = s
		case "categoryCode":
			s, ok := v.(string)
			if !ok {
				return CommandError("bad_worker_update")
			}
			next.CategoryCode = s
		case "baseId":
			s, ok := v.(string)
			if !ok {
				return CommandError("bad_worker_update")
			}
			next.BaseID = s
		case "vehicle":
			s, ok := v.(string)
			if !ok {
				return CommandError("bad_worker_update")
			}
			next.Vehicle = s
		case "employeeNumber":
			s, ok := v.(string)
			if !ok {
				return CommandError("bad_worker_update")
			}
			next.EmployeeNumber = s
		case "externalAck":
			b, ok := v.(bool)
			if !ok {
				return CommandError("bad_worker_update")
			}
			value := b
			next.ExternalAck = &value
		case "ratings":
			raw, err := json.Marshal(v)
			if err != nil {
				return CommandError("bad_worker_update")
			}
			var ratings []AircraftRating
			if json.Unmarshal(raw, &ratings) != nil || !validAircraftRatings(ratings) {
				return CommandError("bad_worker_update")
			}
			next.Ratings = &ratings
		case "offShift":
			b, ok := v.(bool)
			if !ok {
				return CommandError("bad_worker_update")
			}
			next.OffShift = &b
		default:
			return CommandError("bad_worker_update")
		}
	}
	*w = next
	e.touch()
	return nil
}
