package engine

import (
	"fmt"
	"strings"
)

const mccFindingTimeoutSec = 30.0

func (e *Engine) startInspection(t *OtoTask) *MccReview {
	pct := e.snapshot.State.Regulation.MccInspectPct
	if pct <= 0 {
		pct = 20
	}
	target := t.TargetWorkSec
	if target <= 0 {
		target = 40
	}
	inspectSec := target * (pct / 100.0)
	if inspectSec < 5 {
		inspectSec = 5
	}
	return &MccReview{
		Phase:      "INSPECTING",
		InspectSec: inspectSec,
	}
}

func (e *Engine) stepMcc(t *OtoTask, rate, dtSec float64, partReady, mccOn bool, workerByID map[string]*Worker) bool {
	m := t.Mcc
	if m == nil {
		return false
	}
	switch m.Phase {
	case "INSPECTING":
		t.ElapsedWorkSec += rate
		if t.ElapsedWorkSec >= m.InspectSec {
			hasLive := false
			for _, c := range t.Crew {
				if w := workerByID[c.WorkerID]; w != nil && w.IsLiveSession != nil && *w.IsLiveSession {
					hasLive = true
					break
				}
			}
			if !hasLive {
				finding := t.ScriptedFinding
				if finding == "" {
					finding = "CONFIRMED"
				}
				e.applyFindingToTask(t, finding, "auto", "")
				return t.Closure != ""
			}
			m.Phase = "FINDING"
			m.WaitSec = 0
		}
	case "FINDING":
		m.WaitSec += dtSec * e.snapshot.State.SimSpeed
		if m.WaitSec >= mccFindingTimeoutSec {
			finding := t.ScriptedFinding
			if finding == "" {
				finding = "CONFIRMED"
			}
			e.applyFindingToTask(t, finding, "timeout", "")
			return t.Closure != ""
		}
	case "PENDING":
		m.WaitSec += dtSec * e.snapshot.State.SimSpeed
		decSec := e.snapshot.State.Regulation.MccDecisionSec
		if decSec <= 0 {
			decSec = 90
		}
		if m.WaitSec >= decSec {
			m.Phase = "DECIDED"
			m.Decision = "RECTIFY"
			m.DecidedBy = "timeout"
			nowSim := e.snapshot.State.SimClockSec
			m.DecidedAtSimSec = &nowSim
			m.WaitSec = 0
		}
	case "DECIDED":
		if t.Closure != "" {
			return true
		}
		if !partReady {
			return false
		}
		t.ElapsedWorkSec += rate
		target := t.TargetWorkSec
		if target <= 0 {
			target = 40
		}
		return t.ElapsedWorkSec >= target
	}
	_ = mccOn
	return false
}

func (e *Engine) applyFindingToTask(t *OtoTask, finding, by, note string) {
	m := t.Mcc
	if m == nil {
		return
	}
	nowSim := e.snapshot.State.SimClockSec
	m.Finding = finding
	m.FindingBy = by
	m.FindingNote = note
	m.FindingAtSimSec = &nowSim
	m.WaitSec = 0

	switch finding {
	case "NOT_CONFIRMED":
		m.Phase = "DECIDED"
		m.Decision = "NO_FAULT"
		m.DecidedBy = by
		m.DecidedAtSimSec = &nowSim
		t.Closure = "NO_FAULT"
	case "AOG":
		m.Phase = "DECIDED"
		m.Decision = "AOG"
		m.DecidedBy = by
		m.DecidedAtSimSec = &nowSim
		e.promotePriority(t, "AOG", "ENGINEER", by)
	default:
		if t.Mel != "" {
			m.Phase = "PENDING"
			m.Proposal = &MccProposal{Decision: "DEFER", Reason: "Дефект допускает отсрочку по MEL " + t.Mel}
		} else {
			m.Phase = "DECIDED"
			m.Decision = "RECTIFY"
			m.DecidedBy = by
			m.DecidedAtSimSec = &nowSim
		}
	}
}

func (e *Engine) mccFinding(taskID, finding, workerID, note string) error {
	t := e.findTask(taskID)
	if t == nil {
		return CommandError("unknown_task")
	}
	if t.Status != "WORKING" || t.Mcc == nil || (t.Mcc.Phase != "INSPECTING" && t.Mcc.Phase != "FINDING") {
		return CommandError("not_inspecting")
	}
	if workerID != "" {
		found := false
		for _, c := range t.Crew {
			if c.WorkerID == workerID {
				found = true
				break
			}
		}
		if !found {
			// Node checkMccFinding() returns not_yours for a worker outside the
			// crew (src/engine/ShiftEngine.ts:398-399).
			return CommandError("not_yours")
		}
	} else {
		workerID = "desk"
	}
	if t.ElapsedWorkSec < t.Mcc.InspectSec {
		t.ElapsedWorkSec = t.Mcc.InspectSec
	}
	e.applyFindingToTask(t, finding, workerID, strings.TrimSpace(note))
	e.touch()
	return nil
}

type mccDecisionInput struct {
	TaskID     string         `json:"taskId"`
	Decision   string         `json:"decision"`
	By         string         `json:"by,omitempty"`
	Comment    string         `json:"comment,omitempty"`
	MelRef     string         `json:"melRef,omitempty"`
	DueDays    *int           `json:"dueDays,omitempty"`
	Procedures *MccProcedures `json:"procedures,omitempty"`
	Placard    bool           `json:"placard,omitempty"`
}

func (e *Engine) mccDecision(in mccDecisionInput) error {
	t := e.findTask(in.TaskID)
	if t == nil {
		return CommandError("unknown_task")
	}
	if t.Mcc == nil {
		return CommandError("mcc_not_ready")
	}
	if t.Mcc.Phase == "DECIDED" {
		return CommandError("mcc_decided")
	}
	if in.Decision != "RECTIFY" && in.Decision != "DEFER" && in.Decision != "AOG" && in.Decision != "NO_FAULT" {
		return CommandError("bad_mcc")
	}
	if in.Decision == "DEFER" && t.Mel == "" {
		return CommandError("not_deferrable")
	}
	nowSim := e.snapshot.State.SimClockSec
	nowMs := e.now().UnixMilli()
	by := strings.TrimSpace(in.By)
	if by == "" {
		by = "MCC"
	}
	t.Mcc.Phase = "DECIDED"
	t.Mcc.Decision = in.Decision
	t.Mcc.DecidedBy = by
	t.Mcc.DecidedAtSimSec = &nowSim
	t.Mcc.WaitSec = 0
	t.Mcc.Comment = strings.TrimSpace(in.Comment)

	switch in.Decision {
	case "DEFER":
		days := 3
		switch t.Mel {
		case "C":
			days = 10
		case "D":
			days = 120
		case "A":
			days = 1
		}
		if in.DueDays != nil && *in.DueDays > 0 {
			days = *in.DueDays
		}
		dueAtMs := nowMs + int64(days)*24*60*60*1000
		melRef := strings.TrimSpace(in.MelRef)
		if melRef == "" {
			melRef = "MEL-" + t.ATA + "-" + t.Mel
		}
		proc := MccProcedures{}
		if in.Procedures != nil {
			proc = *in.Procedures
		}
		t.Mcc.MelRef = melRef
		t.Mcc.Procedures = &proc
		p := in.Placard
		t.Mcc.Placard = &p
		t.Mcc.DueAtMs = &dueAtMs
		t.Closure = "DEFERRED"
		e.deferredSeq++
		defLabel := t.DefectLabel
		if defLabel == "" {
			defLabel = t.CategoryLabel
		}
		dd := DeferredDefect{
			ID:             fmt.Sprintf("DD-%04d", e.deferredSeq),
			TaskID:         t.ID,
			TailNumber:     t.TailNumber,
			AircraftType:   t.AircraftType,
			StandLabel:     t.StandLabel,
			FaultID:        t.FaultID,
			ATA:            t.ATA,
			DefectLabel:    defLabel,
			Mel:            t.Mel,
			MelRef:         melRef,
			Procedures:     proc,
			Placard:        in.Placard,
			Comment:        t.Mcc.Comment,
			OpenedAtSimSec: nowSim,
			OpenedAtMs:     nowMs,
			DueAtMs:        dueAtMs,
			DecidedBy:      by,
		}
		e.snapshot.State.DeferredDefects = append(e.snapshot.State.DeferredDefects, dd)
	case "NO_FAULT":
		t.Closure = "NO_FAULT"
	case "AOG":
		e.promotePriority(t, "AOG", "MCC", by)
	}
	e.touch()
	return nil
}

func (e *Engine) promotePriority(t *OtoTask, next, by, workerName string) {
	if t.Priority == next {
		return
	}
	prev := t.Priority
	if t.BasePriority == "" {
		t.BasePriority = prev
	}
	t.Priority = next
	t.PriorityLog = append(t.PriorityLog, PriorityChange{
		AtSimSec:   e.snapshot.State.SimClockSec,
		From:       prev,
		To:         next,
		By:         by,
		WorkerName: workerName,
	})
	e.emit(EngineEvent{
		Type:       "alert",
		Kind:       "PRIORITY_CHANGED",
		SimSec:     e.snapshot.State.SimClockSec,
		TaskID:     t.ID,
		StandLabel: t.StandLabel,
		From:       prev,
		To:         next,
		By:         by,
		WorkerName: workerName,
	})
}
