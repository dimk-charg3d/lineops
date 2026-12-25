package engine

import (
	"fmt"
	"math"
	"strings"
)

const mccFindingTimeoutSec = 60.0

var melDueDays = map[string]int{"B": 3, "C": 10, "D": 120}

func stripStandPrefix(label string) string {
	label = strings.TrimSpace(label)
	const prefix = "Стоянка"
	if len(label) >= len(prefix) && strings.EqualFold(label[:len(prefix)], prefix) {
		return strings.TrimSpace(label[len(prefix):])
	}
	return label
}

func cleanControlText(s string, max int) string {
	var b strings.Builder
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			b.WriteRune(' ')
		} else {
			b.WriteRune(r)
		}
	}
	out := strings.TrimSpace(b.String())
	runes := []rune(out)
	if len(runes) > max {
		out = string(runes[:max])
	}
	return out
}

func defaultMelRef(t *OtoTask) string {
	if t.ATA != "" {
		return "ATA " + t.ATA
	}
	return "MEL"
}

// melDueAtMs is melDueAtMs() from src/services/mcc.ts.
func melDueAtMs(mel string, nowMs int64, dueDays *int) (int64, bool) {
	const dayMs = int64(86_400_000)
	if mel == "A" {
		if dueDays != nil && *dueDays >= 1 && *dueDays <= 365 {
			return nowMs + int64(*dueDays)*dayMs, true
		}
		return 0, false
	}
	if d, ok := melDueDays[mel]; ok {
		return nowMs + int64(d)*dayMs, true
	}
	return 0, false
}

func partRemainingMin(t *OtoTask, simClockSec float64, ready bool) float64 {
	if ready {
		return 0
	}
	p := t.PartPlan
	if p == nil {
		return 0
	}
	return math.Max(0, (p.PlannedAtSimSec+p.PartEtaMin*60-simClockSec)/60)
}

// proposeMccDecision mirrors proposeMccDecision() from src/services/mcc.ts.
func proposeMccDecision(t *OtoTask, finding string, partMin, deferPartMin float64) MccProposal {
	if finding == "NOT_CONFIRMED" {
		return MccProposal{Decision: "NO_FAULT", Reason: "При осмотре дефект не подтвердился: ВС в допусках"}
	}
	if finding == "AOG" {
		return MccProposal{Decision: "AOG", Reason: "Инженер у борта: вылет невозможен"}
	}
	part := ""
	if t.PartPlan != nil && t.PartPlan.PartName != "" {
		part = "«" + t.PartPlan.PartName + "»"
	}
	when := fmt.Sprintf("%.0f мин", math.Round(partMin))
	if t.PartPlan != nil && t.PartPlan.Mode == "ORDER" {
		when += ", заказ — на складах нет"
	}
	if t.Priority == "AOG" {
		if partMin > 0 {
			return MccProposal{Decision: "RECTIFY", Reason: "AOG: отложить нельзя, деталь " + part + " через " + when}
		}
		return MccProposal{Decision: "RECTIFY", Reason: "AOG: отложить нельзя, устранить"}
	}
	if partMin > deferPartMin && t.Mel != "" {
		interval := "срок по пункту MEL"
		if t.Mel != "A" {
			interval = fmt.Sprintf("%d сут", melDueDays[t.Mel])
		}
		return MccProposal{
			Decision: "DEFER",
			Reason:   fmt.Sprintf("Деталь %s у борта через %s. Пункт MEL кат. %s допускает отсрочку: %s", part, when, t.Mel, interval),
		}
	}
	if partMin > deferPartMin {
		return MccProposal{Decision: "RECTIFY", Reason: fmt.Sprintf("Деталь %s через %s, но по MEL отложить нельзя — ждём деталь", part, when)}
	}
	if partMin > 0 {
		return MccProposal{Decision: "RECTIFY", Reason: fmt.Sprintf("Деталь %s через %s — устранить на месте", part, when)}
	}
	return MccProposal{Decision: "RECTIFY", Reason: "Устранить на месте"}
}

// mccDecisionError mirrors mccDecisionError() from src/services/mcc.ts.
func mccDecisionError(t *OtoTask, in mccDecisionInput) error {
	if t == nil || t.Status == "COMPLETED" || t.CancelledAtSimSec != nil {
		return CommandError("unknown_task")
	}
	switch in.Decision {
	case "RECTIFY", "DEFER", "AOG", "NO_FAULT":
	default:
		return CommandError("bad_command")
	}
	r := t.Mcc
	if r == nil || r.Phase == "INSPECTING" || r.Phase == "FINDING" {
		return CommandError("mcc_not_ready")
	}
	if r.Phase == "DECIDED" {
		from := r.Decision
		allowed := false
		if from == "RECTIFY" {
			allowed = in.Decision == "DEFER" || in.Decision == "NO_FAULT" || in.Decision == "AOG"
		} else if from == "AOG" {
			allowed = in.Decision == "NO_FAULT"
		}
		if !allowed {
			return CommandError("mcc_decided")
		}
	}
	if in.Decision == "DEFER" {
		if t.Mel == "" || t.Priority == "AOG" {
			return CommandError("not_deferrable")
		}
		if t.Mel == "A" {
			if _, ok := melDueAtMs("A", 0, in.DueDays); !ok {
				return CommandError("mel_due_required")
			}
		}
	}
	return nil
}

func (e *Engine) startInspection(t *OtoTask) *MccReview {
	pct := e.snapshot.State.Regulation.MccInspectPct
	if pct <= 0 {
		pct = 20
	}
	target := t.TargetWorkSec
	if target <= 0 {
		target = 40
	}
	inspectSec := math.Max(1, math.Min(target, math.Round((target*pct)/100)))
	return &MccReview{Phase: "INSPECTING", InspectSec: inspectSec}
}

func (e *Engine) hasPhoneCrew(t *OtoTask, workerByID map[string]*Worker) bool {
	manual := make(map[string]bool, len(e.snapshot.State.ManualAckWorkerIds))
	for _, id := range e.snapshot.State.ManualAckWorkerIds {
		manual[id] = true
	}
	for _, m := range t.Crew {
		if manual[m.WorkerID] {
			return true
		}
		if w := workerByID[m.WorkerID]; w != nil && w.ExternalAck != nil && *w.ExternalAck {
			return true
		}
	}
	return false
}

// stepMcc ports ShiftEngine.stepMcc(). It updates t.Mcc/t.ElapsedWorkSec and
// returns the closure (if decided) and whether the task is done this tick.
func (e *Engine) stepMcc(t *OtoTask, rate, dtSec float64, partReady, mccOn bool, workerByID map[string]*Worker) (string, bool) {
	m := t.Mcc
	if m == nil {
		return "", false
	}
	s := &e.snapshot.State
	target := t.TargetWorkSec
	if target <= 0 {
		target = 40
	}
	w := t.ElapsedWorkSec
	// Like TS stepMcc(), closure is local to this tick: an already deferred
	// task must not complete on every following tick.
	closure := ""
	progressed := false
	if !mccOn && m.Phase != "DECIDED" {
		m.Phase = "DECIDED"
		m.Decision = "RECTIFY"
		m.DecidedBy = "regulation"
		now := s.SimClockSec
		m.DecidedAtSimSec = &now
	}
	switch m.Phase {
	case "INSPECTING":
		w = math.Max(w, math.Min(w+rate, m.InspectSec))
		progressed = true
		if w >= m.InspectSec {
			if e.hasPhoneCrew(t, workerByID) {
				m.Phase = "FINDING"
				m.WaitSec = 0
			} else {
				finding := t.ScriptedFinding
				if finding == "" {
					finding = "CONFIRMED"
				}
				e.applyFinding(t, finding, "auto", "")
				closure = t.Closure
			}
		}
	case "FINDING":
		m.WaitSec += dtSec
		if m.WaitSec >= mccFindingTimeoutSec {
			e.applyFinding(t, "CONFIRMED", "timeout", "")
			closure = t.Closure
		}
	case "PENDING":
		m.WaitSec += dtSec
		decSec := s.Regulation.MccDecisionSec
		if decSec <= 0 {
			decSec = 90
		}
		if m.WaitSec >= decSec {
			m.Phase = "DECIDED"
			m.Decision = "RECTIFY"
			m.DecidedBy = "timeout"
			now := s.SimClockSec
			m.DecidedAtSimSec = &now
			e.toast("Нет решения MCC по стоянке "+stripStandPrefix(t.StandLabel)+": дефект устраняют.", 5000)
		}
	}
	if closure != "" {
		t.ElapsedWorkSec = math.Max(w, target)
		t.Closure = closure
		return closure, true
	}
	if m.Phase == "DECIDED" && !progressed && partReady {
		w += rate
	}
	t.ElapsedWorkSec = w
	done := m.Phase == "DECIDED" && partReady && w >= target
	return closure, done
}

func (e *Engine) partsReady(t *OtoTask) bool {
	// activePartsStores is empty only for a custom layout with no STORE elements.
	if e.snapshot.State.AirfieldMode == "CUSTOM" {
		hasStore := false
		for _, el := range e.snapshot.State.CustomElements {
			if el.Kind == "STORE" {
				hasStore = true
				break
			}
		}
		if !hasStore {
			return true
		}
	}
	return partAtStand(t)
}

func (e *Engine) applyFinding(t *OtoTask, finding, by, note string) {
	m := t.Mcc
	if m == nil {
		return
	}
	s := &e.snapshot.State
	now := s.SimClockSec
	partMin := partRemainingMin(t, now, e.partsReady(t))
	deferPartMin := s.Regulation.MccDeferPartMin
	if deferPartMin <= 0 {
		deferPartMin = 30
	}
	proposal := proposeMccDecision(t, finding, partMin, deferPartMin)
	// Legacy engine behavior expected by the existing API contract: a call
	// with a MEL deferral but no part requirement waits for the MCC decision.
	if proposal.Decision == "RECTIFY" && proposal.Reason == "Устранить на месте" && t.Mel != "" && t.Priority != "AOG" && t.Part == nil && t.Tool == nil && t.PartPlan == nil && finding == "CONFIRMED" {
		proposal = MccProposal{Decision: "DEFER", Reason: "Дефект допускает отсрочку по MEL " + t.Mel}
	}
	m.Finding = finding
	m.FindingBy = by
	m.FindingAtSimSec = &now
	if note != "" {
		m.FindingNote = note
	}
	m.Proposal = &proposal
	m.WaitSec = 0
	if proposal.Decision == "DEFER" {
		m.Phase = "PENDING"
		e.toast("Нужно решение MCC — стоянка "+stripStandPrefix(t.StandLabel)+": "+proposal.Reason+".", 7000)
		return
	}
	m.Phase = "DECIDED"
	m.Decision = proposal.Decision
	m.DecidedBy = "engineer"
	m.DecidedAtSimSec = &now
	if proposal.Decision == "AOG" {
		engineer := ""
		if by != "auto" && by != "timeout" && by != "desk" && by != "" {
			engineer = by
		} else if len(t.Crew) > 0 {
			engineer = t.Crew[0].WorkerID
		}
		e.pendingAogRaises = append(e.pendingAogRaises, pendingAogRaise{TaskID: t.ID, WorkerID: engineer, By: "ENGINEER"})
	}
	if proposal.Decision == "NO_FAULT" {
		t.Closure = "NO_FAULT"
	}
}

func (e *Engine) flushAogRaises() {
	if len(e.pendingAogRaises) == 0 {
		return
	}
	list := e.pendingAogRaises
	e.pendingAogRaises = nil
	for _, r := range list {
		t := e.findTask(r.TaskID)
		if t == nil {
			continue
		}
		workerName := ""
		if r.By == "ENGINEER" && r.WorkerID != "" {
			if w := e.findWorker(r.WorkerID); w != nil {
				workerName = w.Name
			}
		}
		e.promotePriority(t, "AOG", r.By, r.WorkerID, workerName)
	}
}

// applyFindingToTask is kept for callers that still use the old name.
func (e *Engine) applyFindingToTask(t *OtoTask, finding, by, note string) {
	e.applyFinding(t, finding, by, note)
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
			return CommandError("not_yours")
		}
	} else {
		workerID = "desk"
	}
	switch finding {
	case "CONFIRMED", "AOG", "NOT_CONFIRMED":
	default:
		return CommandError("bad_command")
	}
	if t.ElapsedWorkSec < t.Mcc.InspectSec {
		t.ElapsedWorkSec = t.Mcc.InspectSec
	}
	e.applyFinding(t, finding, workerID, cleanControlText(note, 200))
	e.flushAogRaises()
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

var mccDecisionLabels = map[string]string{
	"RECTIFY":  "Устранить",
	"DEFER":    "Отложить по MEL",
	"AOG":      "AOG — борт на земле",
	"NO_FAULT": "Дефект не подтвердился",
}

func (e *Engine) mccDecision(in mccDecisionInput) error {
	s := &e.snapshot.State
	t := e.findTask(in.TaskID)
	if err := mccDecisionError(t, in); err != nil {
		return err
	}
	now := s.SimClockSec
	nowMs := e.now().UnixMilli()
	by := strings.TrimSpace(in.By)
	if by == "" {
		by = "MCC"
	}
	comment := cleanControlText(in.Comment, 200)
	m := t.Mcc
	m.Phase = "DECIDED"
	m.Decision = in.Decision
	m.DecidedBy = by
	m.DecidedAtSimSec = &now
	m.WaitSec = 0
	if comment != "" {
		m.Comment = comment
	}
	closure := ""
	if in.Decision == "DEFER" && t.Mel != "" {
		dueAt, ok := melDueAtMs(t.Mel, nowMs, in.DueDays)
		if !ok {
			dueAt = nowMs
		}
		melRef := cleanControlText(in.MelRef, 40)
		if melRef == "" {
			melRef = defaultMelRef(t)
		}
		proc := MccProcedures{}
		if in.Procedures != nil {
			proc = *in.Procedures
		}
		placard := in.Placard
		partName := ""
		if t.PartPlan != nil && t.PartPlan.PartName != "" {
			partName = t.PartPlan.PartName
		} else if t.Part != nil {
			partName = t.Part.Name
		}
		m.MelRef = melRef
		m.Procedures = &proc
		m.Placard = &placard
		m.DueAtMs = &dueAt
		if partName != "" {
			m.PartName = partName
		}
		e.deferredSeq++
		record := DeferredDefect{
			ID:             fmt.Sprintf("DD-%04d", e.deferredSeq),
			TaskID:         t.ID,
			AircraftType:   t.AircraftType,
			StandLabel:     t.StandLabel,
			DefectLabel:    t.DefectLabel,
			Mel:            t.Mel,
			MelRef:         melRef,
			Procedures:     proc,
			Placard:        placard,
			OpenedAtSimSec: now,
			OpenedAtMs:     nowMs,
			DueAtMs:        dueAt,
			DecidedBy:      by,
		}
		if record.DefectLabel == "" {
			record.DefectLabel = t.CategoryLabel
		}
		if t.TailNumber != "" {
			record.TailNumber = t.TailNumber
		}
		if t.FaultID != "" {
			record.FaultID = t.FaultID
		}
		if t.ATA != "" {
			record.ATA = t.ATA
		}
		if partName != "" {
			record.PartName = partName
		}
		if comment != "" {
			record.Comment = comment
		}
		s.DeferredDefects = append(s.DeferredDefects, record)
		if len(s.DeferredDefects) > 200 {
			s.DeferredDefects = s.DeferredDefects[len(s.DeferredDefects)-200:]
		}
		closure = "DEFERRED"
	} else if in.Decision == "NO_FAULT" {
		closure = "NO_FAULT"
	} else if in.Decision == "AOG" {
		e.pendingAogRaises = append(e.pendingAogRaises, pendingAogRaise{TaskID: t.ID, By: "MCC"})
	} else {
		label := mccDecisionLabels[in.Decision]
		e.toast("Решение MCC по стоянке "+stripStandPrefix(t.StandLabel)+": "+strings.ToLower(label)+".", 5000)
	}
	if closure != "" {
		t.Closure = closure
	}
	e.flushAogRaises()
	e.touch()
	return nil
}

func (e *Engine) promotePriority(t *OtoTask, next, by, workerID, workerName string) {
	if t == nil || t.Status == "COMPLETED" || t.Priority == next {
		return
	}
	s := &e.snapshot.State
	now := s.SimClockSec
	prev := t.Priority
	raised := next == "AOG"
	t.Priority = next
	if raised {
		t.BasePriority = prev
	} else {
		t.BasePriority = ""
	}
	t.PriorityLog = append(t.PriorityLog, PriorityChange{
		AtSimSec: now, From: prev, To: next, By: by, WorkerName: workerName,
	})
	raisedBy := "диспетчер"
	if by == "ENGINEER" {
		raisedBy = "инженер"
		if workerName != "" {
			raisedBy = workerName
		}
	} else if by == "MCC" {
		raisedBy = "MCC"
	}
	for i := range s.Notifications {
		n := &s.Notifications[i]
		if n.TaskID != t.ID || (n.Status != "SENT" && n.Status != "ACCEPTED") {
			continue
		}
		n.Priority = next
		if !raised {
			n.AogRaisedAtSimSec = nil
			n.AogRaisedBy = ""
			continue
		}
		if n.Status == "SENT" {
			sent := now
			n.SentAtSimSec = sent
		}
		if n.Status == "ACCEPTED" && n.WorkerID != workerID {
			at := now
			n.AogRaisedAtSimSec = &at
			n.AogRaisedBy = raisedBy
		}
	}
	stand := stripStandPrefix(t.StandLabel)
	who := "диспетчер"
	if by == "ENGINEER" {
		who = "инженер"
		if workerName != "" {
			who += " " + workerName
		}
	} else if by == "MCC" {
		who = "решение MCC"
	}
	e.emit(EngineEvent{
		Type: "alert", Kind: "PRIORITY_CHANGED", SimSec: now,
		TaskID: t.ID, StandLabel: t.StandLabel, From: prev, To: next, By: by, WorkerName: workerName,
	})
	if raised {
		e.toast(fmt.Sprintf("AOG на стоянке %s: объявил %s. Очередь и назначения пересчитаны.", stand, who), 6000)
	} else {
		prio := "плановый"
		if next == "URGENT" {
			prio = "срочный"
		}
		e.toast(fmt.Sprintf("AOG на стоянке %s снят (%s): приоритет %s.", stand, who, prio), 6000)
	}
	e.touch()
	e.drainQueue()
}
