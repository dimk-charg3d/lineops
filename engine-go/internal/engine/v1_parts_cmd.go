package engine

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
)

// Parts logistics port for the integration API. The TS engine keeps this in
// src/engine/partsDesk.ts; the Go engine previously only stored PartPlan read
// from a snapshot. This file owns planning, courier dispatch/lifecycle and the
// SET_PARTS_STOCK remainder semantics.

type partsStore struct {
	ID    string
	Label string
}

type partsStockCommandItem struct {
	StoreID  string  `json:"storeId"`
	PartName string  `json:"partName"`
	Qty      float64 `json:"qty"`
}

func (e *Engine) partsStores() []partsStore {
	s := &e.snapshot.State
	stores := make([]partsStore, 0)
	if s.AirfieldMode != "SVO" {
		for _, el := range s.CustomElements {
			if el.Kind == "STORE" {
				stores = append(stores, partsStore{ID: el.ID, Label: el.Label})
			}
		}
	}
	if len(stores) == 0 {
		stores = append(stores,
			partsStore{ID: "AK_4", Label: "АК-СЗ"},
			partsStore{ID: "AK_1", Label: "АК-СВ"},
		)
	}
	return stores
}

func (e *Engine) partsStorePoint(id string) (Point, bool) {
	for _, el := range e.snapshot.State.CustomElements {
		if el.Kind == "STORE" && el.ID == id {
			return Point{X: el.X, Y: el.Y}, true
		}
	}
	switch id {
	case "AK_4":
		return Point{X: 21.53, Y: 17.29}, true
	case "AK_1":
		return Point{X: 65.87, Y: 19.1}, true
	case "STORE_1":
		return Point{X: 53.1613, Y: 39.9172}, true
	case "STORE_2":
		return Point{X: 57.5794, Y: 38.3114}, true
	}
	return Point{}, false
}

// partsDefaultQty is defaultPartQty() from partsLogistics.ts: the main store
// for a position is chosen by a stable hash so every call sees the same stock.
func (e *Engine) partsDefaultQty(partName, storeID string, stores []partsStore) float64 {
	var h uint32
	for _, ch := range partName {
		h = h*31 + uint32(ch)
	}
	if len(stores) == 0 {
		return 0
	}
	main := stores[h%uint32(len(stores))].ID
	if storeID == main {
		return float64(2 + (h>>4)%3)
	}
	return float64((h >> 8) % 3)
}

func (e *Engine) partsHeld(storeID, partName string) float64 {
	stock := e.snapshot.State.PartsStock
	if stock == nil {
		return 0
	}
	held := stock.Issued[storeID][partName]
	for _, raw := range stock.Reserved {
		var r struct {
			StoreID  string `json:"storeId"`
			PartName string `json:"partName"`
		}
		if json.Unmarshal(raw, &r) == nil && r.StoreID == storeID && r.PartName == partName {
			held++
		}
	}
	return held
}

func (e *Engine) partsStockQty(storeID, partName string, stores []partsStore) float64 {
	stock := e.snapshot.State.PartsStock
	base := e.partsDefaultQty(partName, storeID, stores)
	if stock != nil {
		if qty, ok := stock.Overrides[storeID][partName]; ok {
			base = qty
		}
	}
	return math.Max(0, base-e.partsHeld(storeID, partName))
}

func (e *Engine) partsIncomingQty(storeID, partName string) float64 {
	stock := e.snapshot.State.PartsStock
	if stock == nil || len(stock.Incoming) == 0 {
		return 0
	}
	var list []struct {
		StoreID  string  `json:"storeId"`
		PartName string  `json:"partName"`
		Qty      float64 `json:"qty"`
		AtSimSec float64 `json:"atSimSec"`
	}
	if json.Unmarshal(stock.Incoming, &list) != nil {
		return 0
	}
	total := 0.0
	for _, item := range list {
		if item.StoreID == storeID && item.PartName == partName {
			total += item.Qty
		}
	}
	return total
}

func (e *Engine) ensurePartsStock() {
	s := &e.snapshot.State
	if s.PartsStock != nil {
		if s.PartsStock.Overrides == nil {
			s.PartsStock.Overrides = map[string]map[string]float64{}
		}
		if s.PartsStock.Issued == nil {
			s.PartsStock.Issued = map[string]map[string]float64{}
		}
		if s.PartsStock.Reserved == nil {
			s.PartsStock.Reserved = map[string]json.RawMessage{}
		}
		return
	}
	s.PartsStock = &PartsStock{
		Overrides: map[string]map[string]float64{},
		Issued:    map[string]map[string]float64{},
		Reserved:  map[string]json.RawMessage{},
	}
}

// applyPartsStock ports partsDesk.setStock(): the caller reports the free
// remainder, so issued/reserved positions are added back into the override.
func (e *Engine) applyPartsStock(items []partsStockCommandItem) error {
	e.ensurePartsStock()
	s := &e.snapshot.State
	for _, item := range items {
		if s.PartsStock.Overrides[item.StoreID] == nil {
			s.PartsStock.Overrides[item.StoreID] = map[string]float64{}
		}
		s.PartsStock.Overrides[item.StoreID][item.PartName] = item.Qty + e.partsHeld(item.StoreID, item.PartName)
	}
	e.partsRestock()
	e.partsUnblockOrders()
	e.partsReconsiderQueued()
	e.touch()
	return nil
}

func partsIsTool(name string) bool {
	for _, f := range builtinFaults {
		if f.Tool != nil && f.Tool.Name == name {
			return true
		}
	}
	return false
}

// partsRestock ports partsDesk.restock(): positions below their norm order the
// missing quantity, which /parts exposes as incoming.
func (e *Engine) partsRestock() {
	s := &e.snapshot.State
	if s.PartsStock == nil {
		return
	}
	stores := e.partsStores()
	touched := map[string]map[string]bool{}
	add := func(storeID, partName string) {
		if touched[storeID] == nil {
			touched[storeID] = map[string]bool{}
		}
		touched[storeID][partName] = true
	}
	for storeID, parts := range s.PartsStock.Issued {
		for name := range parts {
			add(storeID, name)
		}
	}
	for _, raw := range s.PartsStock.Reserved {
		var r struct {
			StoreID  string `json:"storeId"`
			PartName string `json:"partName"`
			Tool     bool   `json:"tool"`
		}
		if json.Unmarshal(raw, &r) == nil && !r.Tool {
			add(r.StoreID, r.PartName)
		}
	}
	for storeID, parts := range s.PartsStock.Overrides {
		for name := range parts {
			if !partsIsTool(name) {
				add(storeID, name)
			}
		}
	}
	orderMin := s.Regulation.PartOrderMin
	if orderMin <= 0 {
		orderMin = 60
	}
	var incoming []struct {
		StoreID  string  `json:"storeId"`
		PartName string  `json:"partName"`
		Qty      float64 `json:"qty"`
		AtSimSec float64 `json:"atSimSec"`
	}
	if len(s.PartsStock.Incoming) > 0 {
		_ = json.Unmarshal(s.PartsStock.Incoming, &incoming)
	}
	added := false
	for _, store := range stores {
		for name := range touched[store.ID] {
			norm := e.partsDefaultQty(name, store.ID, stores)
			lack := norm - e.partsStockQty(store.ID, name, stores) - e.partsIncomingQty(store.ID, name)
			if lack <= 0 {
				continue
			}
			incoming = append(incoming, struct {
				StoreID  string  `json:"storeId"`
				PartName string  `json:"partName"`
				Qty      float64 `json:"qty"`
				AtSimSec float64 `json:"atSimSec"`
			}{StoreID: store.ID, PartName: name, Qty: lack, AtSimSec: s.SimClockSec + orderMin*60})
			added = true
		}
	}
	if !added {
		return
	}
	raw, err := json.Marshal(incoming)
	if err != nil {
		return
	}
	s.PartsStock.Incoming = raw
}

func (e *Engine) ensureCouriers() {
	s := &e.snapshot.State
	if len(s.Couriers) > 0 {
		return
	}
	for i, store := range e.partsStores() {
		point, ok := e.partsStorePoint(store.ID)
		if !ok {
			continue
		}
		s.Couriers = append(s.Couriers, Courier{
			ID:      fmt.Sprintf("ZIP-%d", i+1),
			Label:   fmt.Sprintf("шаттл ЗИП-%d", i+1),
			StoreID: store.ID,
			X:       point.X,
			Y:       point.Y,
			Status:  "IDLE",
		})
	}
}

func partsStandName(label string) string {
	const prefix = "Стоянка"
	if len(label) >= len(prefix) && strings.EqualFold(label[:len(prefix)], prefix) {
		return strings.TrimLeft(label[len(prefix):], " \t")
	}
	return label
}

func (e *Engine) partsDriveMinutes(from, to Point) ([]Point, float64) {
	waypoints, meters := e.routeToPoint(from, to, true)
	kmh := e.snapshot.State.WeatherSpeeds.VehicleKmH
	if kmh <= 0 {
		kmh = e.snapshot.State.Regulation.VehicleKmH
	}
	if kmh <= 0 {
		kmh = 20
	}
	return waypoints, meters / 1000 / kmh * 60
}

func joinPartsRoute(first, second []Point) []Point {
	if len(first) == 0 {
		return second
	}
	if len(second) == 0 {
		return first
	}
	out := make([]Point, 0, len(first)+len(second)-1)
	out = append(out, first...)
	out = append(out, second[1:]...)
	return out
}

func (e *Engine) dispatchPartsCourier(c *Courier, task *OtoTask, plan *PartPlan, waypoints []Point, driveMinutes, pickup float64) {
	c.Status = "DELIVERING"
	c.TaskID = task.ID
	c.PathWaypoints = waypoints
	zero := 0
	c.CurrentSegmentIndex = &zero
	c.LoadSecRemaining = float64Ptr(pickup * 60)
	c.LoadTotalSec = float64Ptr(pickup * 60)
	loadAt := e.partsStoreIndexOnPath(waypoints, plan.StoreID)
	c.LoadAtIndex = &loadAt
	c.Cargo = &CourierCargo{PartName: plan.PartName, StandLabel: partsStandName(task.StandLabel)}
	if driveMinutes <= 0 {
		driveMinutes = 0.01
	}
	length := 0.0
	for i := 0; i < len(waypoints)-1; i++ {
		length += math.Hypot(waypoints[i+1].X-waypoints[i].X, waypoints[i+1].Y-waypoints[i].Y)
	}
	speed := length / (driveMinutes * 60)
	if speed <= 0 {
		speed = 0.05
	}
	c.SpeedPctPerSimSec = &speed
}

func float64Ptr(v float64) *float64 { return &v }

func (e *Engine) partsTaskItems(t *OtoTask) []string {
	items := make([]string, 0, 2)
	if t.Part != nil && t.Part.Name != "" {
		items = append(items, t.Part.Name)
	}
	if t.Tool != nil && t.Tool.Name != "" {
		items = append(items, t.Tool.Name)
	}
	return items
}

func (e *Engine) partsPlanKey(t *OtoTask) string {
	if t.Part != nil && t.Part.Name != "" {
		return t.Part.Name
	}
	if t.Tool != nil && t.Tool.Name != "" {
		return t.Tool.Name
	}
	return ""
}

// fillPartsFromCatalog ports partsDesk.withPart(): a call created without an
// explicit position gets the catalog part/tool for its fault.
func (e *Engine) fillPartsFromCatalog(t *OtoTask) {
	if t.Part != nil || t.Tool != nil || t.FaultID == "" {
		return
	}
	for _, f := range builtinFaults {
		if f.ID == t.FaultID {
			if f.Part != nil {
				t.Part = f.Part
			}
			if f.Tool != nil {
				t.Tool = f.Tool
			}
			return
		}
	}
}

// planPartsForTask plans a call when it is created or its crew is assigned.
// Existing plans (including ones supplied by the caller) are kept as-is.
func (e *Engine) planPartsForTask(taskID string) {
	t := e.findTask(taskID)
	if t == nil || t.PartPlan != nil {
		return
	}
	e.fillPartsFromCatalog(t)
	e.planPartTask(t, false)
}

func (e *Engine) planPartTask(t *OtoTask, replanned bool) {
	s := &e.snapshot.State
	if s.AirfieldMode != "SVO" {
		return
	}
	e.fillPartsFromCatalog(t)
	items := e.partsTaskItems(t)
	key := e.partsPlanKey(t)
	if key == "" {
		return
	}
	toolName := ""
	if t.Tool != nil {
		toolName = t.Tool.Name
	}
	stand, hasStand := e.findStand(t.StandID)
	if !hasStand {
		return
	}
	// Replanning must see the stock released by its previous plan.
	e.partsReleaseReservation(t.ID, false)
	stores := e.partsStores()
	stocked := make([]partsStore, 0, len(stores))
	for _, store := range stores {
		ok := true
		for _, item := range items {
			if e.partsStockQty(store.ID, item, stores) <= 0 {
				ok = false
				break
			}
		}
		if ok {
			stocked = append(stocked, store)
		}
	}
	crewEta := 0.0
	for _, m := range t.Crew {
		if m.EtaMinutes > crewEta {
			crewEta = m.EtaMinutes
		}
	}
	orderMin := s.Regulation.PartOrderMin
	if orderMin <= 0 {
		orderMin = 60
	}
	if len(stocked) == 0 {
		t.PartPlan = &PartPlan{
			Mode: "ORDER", PartName: key, ToolName: toolName,
			PartEtaMin: roundParts1(orderMin), CrewEtaMin: roundParts1(crewEta),
			ReadyEtaMin: roundParts1(math.Max(crewEta, orderMin)),
			Delivered:   false, PlannedAtSimSec: s.SimClockSec, PlannedAtValid: true,
			Explanation: "«" + key + "» нет на складах ЗИП: нужна поставка, ориентир " +
				fmt.Sprintf("%v", roundParts1(orderMin)) + " мин.",
		}
		e.markPlanReplanned(t, replanned)
		return
	}
	e.ensureCouriers()
	pickup := s.Regulation.PartPickupMin
	if pickup <= 0 {
		pickup = 0.5
	}
	standPoint := Point{X: stand.X, Y: stand.Y}
	var bestCourier *Courier
	var bestStore partsStore
	var bestRoute []Point
	bestMinutes := math.Inf(1)
	for i := range s.Couriers {
		c := &s.Couriers[i]
		if c.Status != "IDLE" && c.Status != "RETURNING" {
			continue
		}
		for _, store := range stocked {
			storePoint, ok := e.partsStorePoint(store.ID)
			if !ok {
				continue
			}
			first, minutes1 := e.partsDriveMinutes(Point{X: c.X, Y: c.Y}, storePoint)
			second, minutes2 := e.partsDriveMinutes(storePoint, standPoint)
			total := minutes1 + minutes2
			if total < bestMinutes {
				bestMinutes = total
				bestCourier = c
				bestStore = store
				bestRoute = joinPartsRoute(first, second)
			}
		}
	}
	if bestCourier != nil {
		partEta := roundParts1(bestMinutes + pickup)
		plan := &PartPlan{
			Mode: "COURIER", PartName: key, ToolName: toolName,
			StoreID: bestStore.ID, StoreLabel: bestStore.Label,
			CourierID: bestCourier.ID, CourierLabel: bestCourier.Label,
			PartEtaMin: partEta, CrewEtaMin: roundParts1(crewEta),
			ReadyEtaMin: roundParts1(math.Max(crewEta, partEta)),
			Delivered:   false, PlannedAtSimSec: s.SimClockSec, PlannedAtValid: true,
			Explanation: "«" + key + "» везёт " + bestCourier.Label + " со склада ЗИП " + bestStore.Label +
				": деталь у борта через " + fmt.Sprintf("%v", partEta) + " мин.",
		}
		e.dispatchPartsCourier(bestCourier, t, plan, bestRoute, bestMinutes, pickup)
		t.PartPlan = plan
		e.partsReserve(t, plan)
		e.markPlanReplanned(t, replanned)
		return
	}
	// No free shuttle: the call waits for the first one. The nearest store and
	// the direct drive time give the dispatcher a realistic estimate.
	nearest := stocked[0]
	nearestMinutes := math.Inf(1)
	for _, store := range stocked {
		storePoint, ok := e.partsStorePoint(store.ID)
		if !ok {
			continue
		}
		_, minutes := e.partsDriveMinutes(storePoint, standPoint)
		if minutes < nearestMinutes {
			nearestMinutes = minutes
			nearest = store
		}
	}
	if math.IsInf(nearestMinutes, 1) {
		nearestMinutes = 10
	}
	eta := roundParts1(nearestMinutes + pickup)
	t.PartPlan = &PartPlan{
		Mode: "QUEUED", PartName: key, ToolName: toolName,
		StoreID: nearest.ID, StoreLabel: nearest.Label,
		PartEtaMin: eta, CrewEtaMin: roundParts1(crewEta),
		ReadyEtaMin: roundParts1(math.Max(crewEta, eta)),
		Delivered:   false, PlannedAtSimSec: s.SimClockSec, PlannedAtValid: true,
		Explanation: "Шаттлы заняты: «" + key + "» привезёт первый освободившийся шаттл, ориентир " +
			fmt.Sprintf("%v", eta) + " мин.",
	}
	e.partsReserve(t, t.PartPlan)
	e.markPlanReplanned(t, replanned)
}

type partsReservation struct {
	StoreID  string `json:"storeId"`
	PartName string `json:"partName"`
	Tool     bool   `json:"tool,omitempty"`
}

func (e *Engine) partsStoreIndexOnPath(waypoints []Point, storeID string) int {
	storePoint, ok := e.partsStorePoint(storeID)
	if !ok {
		return 0
	}
	for i, point := range waypoints {
		if math.Hypot(point.X-storePoint.X, point.Y-storePoint.Y) < 0.01 {
			return i
		}
	}
	return 0
}

// partsReserve ports partsDesk.reserve(): a plan keeps the position it took
// from the store until the call is cancelled or completed.
func (e *Engine) partsReserve(t *OtoTask, plan *PartPlan) {
	if plan == nil || plan.StoreID == "" || plan.Mode == "ORDER" || plan.Mode == "NONE" {
		return
	}
	e.ensurePartsStock()
	stock := e.snapshot.State.PartsStock
	toolOnly := plan.ToolName != "" && plan.ToolName == plan.PartName
	primary, _ := json.Marshal(partsReservation{StoreID: plan.StoreID, PartName: plan.PartName, Tool: toolOnly})
	stock.Reserved[t.ID] = primary
	if plan.ToolName != "" && !toolOnly {
		tool, _ := json.Marshal(partsReservation{StoreID: plan.StoreID, PartName: plan.ToolName, Tool: true})
		stock.Reserved[t.ID+"#tool"] = tool
	}
}

// partsReleaseReservation removes a call's reservation. issue=true is the
// completion path: the part is written off to issued, while the tool comes back.
func (e *Engine) partsReleaseReservation(taskID string, issue bool) {
	stock := e.snapshot.State.PartsStock
	if stock == nil {
		return
	}
	for _, key := range []string{taskID, taskID + "#tool"} {
		raw, ok := stock.Reserved[key]
		if !ok {
			continue
		}
		delete(stock.Reserved, key)
		if !issue {
			continue
		}
		var r partsReservation
		if json.Unmarshal(raw, &r) != nil || r.Tool {
			continue
		}
		if stock.Issued[r.StoreID] == nil {
			stock.Issued[r.StoreID] = map[string]float64{}
		}
		stock.Issued[r.StoreID][r.PartName]++
	}
}

func (e *Engine) partsCompleteTask(taskID string) {
	e.partsReleaseReservation(taskID, true)
	e.partsRestock()
}

func (e *Engine) partsWaitForPart(t *OtoTask) bool {
	return t.PartPlan != nil && !t.PartPlan.Delivered && t.CancelledAtSimSec == nil && t.Status != "COMPLETED" &&
		(t.Status == "DISPATCHED" || t.Status == "WORKING" || (t.PartHold != nil && *t.PartHold))
}

func (e *Engine) partsPlanItems(plan *PartPlan) []string {
	if plan == nil {
		return nil
	}
	out := make([]string, 0, 2)
	if plan.PartName != "" {
		out = append(out, plan.PartName)
	}
	if plan.ToolName != "" && plan.ToolName != plan.PartName {
		out = append(out, plan.ToolName)
	}
	return out
}

func (e *Engine) partsAvailableStore(items []string) (partsStore, bool) {
	stores := e.partsStores()
	for _, store := range stores {
		ok := true
		for _, item := range items {
			if e.partsStockQty(store.ID, item, stores) <= 0 {
				ok = false
				break
			}
		}
		if ok {
			return store, true
		}
	}
	return partsStore{}, false
}

func (e *Engine) partsMarkDelivered(taskID string) {
	t := e.findTask(taskID)
	if t == nil || t.PartPlan == nil {
		return
	}
	if !t.PartPlan.Delivered {
		t.PartPlan.Delivered = true
		e.touch()
	}
}

// partsReceiveDeliveries ports partsDesk.receiveDeliveries(): due incoming
// orders become overrides on their store.
func (e *Engine) partsReceiveDeliveries() {
	s := &e.snapshot.State
	stock := s.PartsStock
	if stock == nil || len(stock.Incoming) == 0 {
		return
	}
	var list []struct {
		StoreID  string  `json:"storeId"`
		PartName string  `json:"partName"`
		Qty      float64 `json:"qty"`
		AtSimSec float64 `json:"atSimSec"`
	}
	if json.Unmarshal(stock.Incoming, &list) != nil {
		return
	}
	due := make([]struct {
		StoreID  string  `json:"storeId"`
		PartName string  `json:"partName"`
		Qty      float64 `json:"qty"`
		AtSimSec float64 `json:"atSimSec"`
	}, 0)
	pending := list[:0]
	for _, item := range list {
		if item.AtSimSec <= s.SimClockSec {
			due = append(due, item)
		} else {
			pending = append(pending, item)
		}
	}
	if len(due) == 0 {
		return
	}
	e.ensurePartsStock()
	stores := e.partsStores()
	for _, item := range due {
		if stock.Overrides[item.StoreID] == nil {
			stock.Overrides[item.StoreID] = map[string]float64{}
		}
		base, ok := stock.Overrides[item.StoreID][item.PartName]
		if !ok {
			base = e.partsDefaultQty(item.PartName, item.StoreID, stores)
		}
		stock.Overrides[item.StoreID][item.PartName] = base + item.Qty
	}
	if len(pending) == 0 {
		stock.Incoming = nil
	} else {
		raw, err := json.Marshal(pending)
		if err == nil {
			stock.Incoming = raw
		}
	}
	e.touch()
}

// partsUnblockOrders ports partsDesk.unblockOrders(): a stored position moves
// waiting ORDER calls to the shuttle queue; an overdue order is delivered manually.
func (e *Engine) partsUnblockOrders() {
	s := &e.snapshot.State
	for i := range s.Tasks {
		t := &s.Tasks[i]
		if t.PartPlan == nil || t.PartPlan.Mode != "ORDER" || !e.partsWaitForPart(t) {
			continue
		}
		plan := t.PartPlan
		if store, ok := e.partsAvailableStore(e.partsPlanItems(plan)); ok {
			next := *plan
			next.Mode = "QUEUED"
			next.StoreID = store.ID
			next.StoreLabel = store.Label
			next.PlannedAtSimSec = s.SimClockSec
			next.PlannedAtValid = true
			yes := true
			next.Replanned = &yes
			next.Explanation = "«" + plan.PartName + "» пришла на склад " + store.Label + ": её привезёт первый свободный шаттл."
			t.PartPlan = &next
			e.partsReserve(t, t.PartPlan)
			e.touch()
			continue
		}
		if plan.PlannedAtValid && s.SimClockSec-plan.PlannedAtSimSec >= plan.PartEtaMin*60 {
			e.partsMarkDelivered(t.ID)
		}
	}
}

func (e *Engine) partsHasFreeCourier() bool {
	for _, c := range e.snapshot.State.Couriers {
		if c.Status == "IDLE" || c.Status == "RETURNING" {
			return true
		}
	}
	return false
}

// partsReconsiderQueued ports the QUEUED half of reconsiderViaPlans(): only
// when a shuttle is free, so waiting plans keep their original deadline.
func (e *Engine) partsReconsiderQueued() {
	hasQueued := false
	for _, t := range e.snapshot.State.Tasks {
		if t.PartPlan != nil && t.PartPlan.Mode == "QUEUED" && !t.PartPlan.Delivered {
			hasQueued = true
			break
		}
	}
	if !hasQueued {
		return
	}
	e.ensureCouriers()
	if !e.partsHasFreeCourier() {
		return
	}
	s := &e.snapshot.State
	for i := range s.Tasks {
		t := &s.Tasks[i]
		if t.PartPlan == nil || t.PartPlan.Mode != "QUEUED" || !e.partsWaitForPart(t) {
			continue
		}
		old := *t.PartPlan
		e.partsReleaseReservation(t.ID, false)
		t.PartPlan = nil
		e.planPartTask(t, true)
		if t.PartPlan == nil {
			t.PartPlan = &old
			e.partsReserve(t, t.PartPlan)
		}
	}
}

// partsManualDeliveryFallback ports partsDesk.manualDeliveryFallback(): no call
// waits for a shuttle forever.
func (e *Engine) partsManualDeliveryFallback() {
	s := &e.snapshot.State
	orderMin := s.Regulation.PartOrderMin
	if orderMin <= 0 {
		orderMin = 60
	}
	for i := range s.Tasks {
		t := &s.Tasks[i]
		if t.PartPlan == nil || t.PartPlan.Mode != "QUEUED" || !e.partsWaitForPart(t) {
			continue
		}
		plan := t.PartPlan
		if !plan.PlannedAtValid {
			continue
		}
		if s.SimClockSec-plan.PlannedAtSimSec < plan.PartEtaMin*60+orderMin*60 {
			continue
		}
		for _, c := range s.Couriers {
			if c.TaskID == t.ID {
				goto nextTask
			}
		}
		e.partsMarkDelivered(t.ID)
	nextTask:
	}
}

func (e *Engine) partsTick() {
	e.partsReceiveDeliveries()
	e.partsUnblockOrders()
	e.partsReconsiderQueued()
	e.partsManualDeliveryFallback()
}

func (e *Engine) finishPartsCourierTrip(c *Courier) {
	if c.Status == "DELIVERING" {
		if t := e.findTask(c.TaskID); t != nil && t.PartPlan != nil {
			t.PartPlan.Delivered = true
		}
		e.sendPartsCourierHome(c)
		return
	}
	c.Status = "IDLE"
	c.TaskID = ""
	c.Cargo = nil
	c.PathWaypoints = nil
	c.CurrentSegmentIndex = nil
}

func (e *Engine) markPlanReplanned(t *OtoTask, replanned bool) {
	if replanned && t.PartPlan != nil {
		yes := true
		t.PartPlan.Replanned = &yes
	}
}

func roundParts1(v float64) float64 { return math.Round(v*10) / 10 }

// partsReleaseCourierOf ports partsDesk.releaseCourierOf(): a cancelled or
// closure-completed call sends its shuttle back to the store with no cargo.
func (e *Engine) partsReleaseCourierOf(taskID string) {
	s := &e.snapshot.State
	for i := range s.Couriers {
		c := &s.Couriers[i]
		if c.TaskID == taskID {
			e.sendPartsCourierHome(c)
		}
	}
}

// sendPartsCourierHome ports partsDesk.sendCourierHome(): cargo and task are
// cleared immediately, then the shuttle returns to its own store.
func (e *Engine) sendPartsCourierHome(c *Courier) {
	c.TaskID = ""
	c.Cargo = nil
	c.LoadAtIndex = nil
	c.LoadSecRemaining = nil
	c.LoadTotalSec = nil
	c.SpeedPctPerSimSec = nil
	c.CurrentSegmentIndex = nil
	c.PathWaypoints = nil
	storePoint, ok := e.partsStorePoint(c.StoreID)
	if ok {
		route, _ := e.routeToPoint(Point{X: c.X, Y: c.Y}, storePoint, true)
		if len(route) > 1 {
			zero := 0
			c.Status = "RETURNING"
			c.PathWaypoints = route
			c.CurrentSegmentIndex = &zero
			return
		}
	}
	c.Status = "IDLE"
}
