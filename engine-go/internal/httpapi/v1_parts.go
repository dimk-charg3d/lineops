package httpapi

import (
	"encoding/json"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

// registerV1Parts mounts the parts/stock/shuttle group from
// server/integration/api.mjs:1740-1860.
func (d *deps) registerV1Parts(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/parts", d.v1PartsOverview)
	mux.HandleFunc("GET /api/v1/parts/stores", d.v1PartsStores)
	mux.HandleFunc("GET /api/v1/parts/items", d.v1PartsItems)
	mux.HandleFunc("GET /api/v1/parts/items/{part}", d.v1PartsItemGet)
	mux.HandleFunc("PATCH /api/v1/parts/items/{part}", d.v1PartsItemPatch)
	mux.HandleFunc("GET /api/v1/parts/deliveries", d.v1PartsDeliveries)
	mux.HandleFunc("GET /api/v1/shuttles", d.v1ShuttlesList)
	mux.HandleFunc("GET /api/v1/shuttles/{id}", d.v1ShuttleGet)
	mux.HandleFunc("PUT /api/v1/parts/stock", d.v1PartsStockPut)
	mux.HandleFunc("POST /api/v1/parts/stock/movements", d.v1PartsStockMovements)
}

// v1PartsErrorText covers the parts codes that the shared v1NodeErrorText map
// does not yet carry; every other code falls back to that helper.
var v1PartsErrorText = map[string]string{
	"bad_stock":         "items: непустой список до 500 позиций",
	"bad_movements":     "items: непустой список до 500 движений",
	"unknown_shuttle":   "Такого шаттла нет",
	"unknown_part":      "Такой детали нет в номенклатуре смены",
	"bad_part_number":   "Каталожный номер: 1–40 знаков, латиница, цифры, точка, дефис, косая черта",
	"part_number_taken": "Этот каталожный номер уже закреплён за другой деталью",
}

func (d *deps) v1PartsError(w http.ResponseWriter, r *http.Request, status int, code string, detail any) {
	message := v1PartsErrorText[code]
	if message == "" {
		message = v1ErrorText(code)
	}
	body := map[string]any{
		"error":     code,
		"message":   message,
		"requestId": requestID(r),
	}
	if detail != nil {
		body["detail"] = detail
	}
	d.v1JSON(w, status, body)
}

type v1PartStoreQty struct {
	ID       string  `json:"id"`
	Label    string  `json:"label"`
	Qty      float64 `json:"qty"`
	Incoming float64 `json:"incoming"`
}

type v1PartFault struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type v1PartItemView struct {
	Name         string           `json:"name"`
	PartNumber   string           `json:"partNumber,omitempty"`
	Total        float64          `json:"total"`
	Stores       []v1PartStoreQty `json:"stores"`
	Faults       []v1PartFault    `json:"faults"`
	WaitingCalls []string         `json:"waitingCalls"`
}

type v1PartStockRow struct {
	PartName string
	Qty      map[string]float64
	Incoming map[string]float64
}

// v1PartIncomingQty is incomingQty() from src/services/partsLogistics.ts:218.
func v1PartIncomingQty(stock *engine.PartsStock, storeID, partName string) float64 {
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

// v1PartStockNames ports the name set in ShiftEngine.partsOverview(): catalog
// parts and tool kits, stock overrides and live calls. Custom layouts expose no
// catalog names, exactly like the TS engine.
func v1PartStockNames(st engine.State) []string {
	names := map[string]bool{}
	custom := st.AirfieldMode == "CUSTOM" || st.AirfieldMode == "VDNKH"
	if !custom {
		for _, f := range v1FaultCatalog(st) {
			if f.Part != nil && f.Part.Name != "" {
				names[f.Part.Name] = true
			}
			if f.Tool != nil && f.Tool.Name != "" {
				names[f.Tool.Name] = true
			}
		}
		if st.PartsStock != nil {
			for _, byPart := range st.PartsStock.Overrides {
				for name := range byPart {
					names[name] = true
				}
			}
		}
		for _, t := range st.Tasks {
			if t.Part != nil && t.Part.Name != "" {
				names[t.Part.Name] = true
			}
		}
	}
	out := make([]string, 0, len(names))
	for name := range names {
		out = append(out, name)
	}
	sort.Strings(out)
	return out
}

func v1PartStockRows(st engine.State) []v1PartStockRow {
	stores := v1PartsStores(st)
	names := v1PartStockNames(st)
	rows := make([]v1PartStockRow, 0, len(names))
	for _, name := range names {
		qty := make(map[string]float64, len(stores))
		incoming := make(map[string]float64, len(stores))
		for _, store := range stores {
			qty[store.ID] = float64(v1StockQty(st, store.ID, name, stores))
			incoming[store.ID] = v1PartIncomingQty(st.PartsStock, store.ID, name)
		}
		rows = append(rows, v1PartStockRow{PartName: name, Qty: qty, Incoming: incoming})
	}
	return rows
}

// v1PartNumberOf mirrors numberOfPart(): first catalog number assigned to the
// name. Go maps lose insertion order, so keys are sorted for determinism.
func v1PartNumberOf(numbers map[string]string, name string) string {
	keys := make([]string, 0, len(numbers))
	for number, mapped := range numbers {
		if mapped == name {
			keys = append(keys, number)
		}
	}
	sort.Strings(keys)
	if len(keys) == 0 {
		return ""
	}
	return keys[0]
}

func (d *deps) v1PartOwner(code string) string {
	if d.Store == nil {
		return ""
	}
	room, err := d.Store.GetRoom(code)
	if err != nil || room == nil {
		return ""
	}
	return room.Owner
}

func (d *deps) v1PartNumbersKey(code string, st engine.State) string {
	return d.v1PartOwner(code) + "|" + v1Airport(st)
}

func (d *deps) v1PartNumberBook() map[string]map[string]string {
	book := map[string]map[string]string{}
	d.loadMetaJSON("integration_part_numbers", &book)
	if book == nil {
		book = map[string]map[string]string{}
	}
	return book
}

func (d *deps) v1PartNumbersFor(room *hub.Room) map[string]string {
	book := d.v1PartNumberBook()
	return book[d.v1PartNumbersKey(room.Code, room.Host.State())]
}

func (d *deps) v1PartItems(room *hub.Room) []v1PartItemView {
	st := room.Host.State()
	stores := v1PartsStores(st)
	numbers := d.v1PartNumbersFor(room)

	faults := map[string][]v1PartFault{}
	for _, f := range v1FaultCatalog(st) {
		if f.Part == nil || f.Part.Name == "" {
			continue
		}
		faults[f.Part.Name] = append(faults[f.Part.Name], v1PartFault{ID: f.ID, Name: f.Name})
	}
	waiting := map[string][]string{}
	for _, t := range st.Tasks {
		if t.PartPlan == nil || t.PartPlan.Delivered {
			continue
		}
		waiting[t.PartPlan.PartName] = append(waiting[t.PartPlan.PartName], t.ID)
	}

	rows := v1PartStockRows(st)
	items := make([]v1PartItemView, 0, len(rows))
	for _, row := range rows {
		storesOut := make([]v1PartStoreQty, 0, len(stores))
		total := 0.0
		for _, store := range stores {
			qty := row.Qty[store.ID]
			total += qty
			storesOut = append(storesOut, v1PartStoreQty{
				ID: store.ID, Label: store.Label, Qty: qty, Incoming: row.Incoming[store.ID],
			})
		}
		item := v1PartItemView{
			Name:         row.PartName,
			PartNumber:   v1PartNumberOf(numbers, row.PartName),
			Total:        total,
			Stores:       storesOut,
			Faults:       faults[row.PartName],
			WaitingCalls: waiting[row.PartName],
		}
		if item.Faults == nil {
			item.Faults = []v1PartFault{}
		}
		if item.WaitingCalls == nil {
			item.WaitingCalls = []string{}
		}
		items = append(items, item)
	}
	return items
}

func (d *deps) v1PartItemByKey(room *hub.Room, key string) *v1PartItemView {
	items := d.v1PartItems(room)
	for i := range items {
		if items[i].Name == key || (items[i].PartNumber != "" && items[i].PartNumber == key) {
			return &items[i]
		}
	}
	return nil
}

// v1CourierPhase ports courierPhase(). The Go courier has no loadAtIndex, so a
// loaded, non-idle shuttle is reported as heading to the store (the loading
// stop cannot be reconstructed without that field).
func v1CourierPhase(c engine.Courier) string {
	if c.Status == "IDLE" || c.Status == "RETURNING" {
		return c.Status
	}
	if c.LoadSecRemaining != nil && *c.LoadSecRemaining > 0 {
		return "TO_STORE"
	}
	return "TO_STAND"
}

func (d *deps) v1ShuttleViews(st engine.State) []map[string]any {
	stores := v1PartsStores(st)
	labels := map[string]string{}
	for _, s := range stores {
		labels[s.ID] = s.Label
	}
	tasks := map[string]engine.OtoTask{}
	for _, t := range st.Tasks {
		tasks[t.ID] = t
	}
	out := make([]map[string]any, 0, len(st.Couriers))
	for _, c := range st.Couriers {
		home := labels[c.StoreID]
		if home == "" {
			home = c.StoreID
		}
		var callID any
		if c.TaskID != "" {
			callID = c.TaskID
		}
		row := map[string]any{
			"id": c.ID, "label": c.Label, "state": v1CourierPhase(c),
			"homeStore": home, "callId": callID,
		}
		if t, ok := tasks[c.TaskID]; ok && t.PartPlan != nil {
			row["cargo"] = map[string]any{
				"part":  t.PartPlan.PartName,
				"stand": shortStandLabel(t.StandLabel),
			}
		}
		if geo := v1MapToGeo(st, c.X, c.Y); geo != nil {
			for k, v := range geo {
				row[k] = v
			}
		}
		out = append(out, row)
	}
	return out
}

func (d *deps) v1DeliveryView(st engine.State, t engine.OtoTask, clock v1Clock, numbers map[string]string) map[string]any {
	p := t.PartPlan
	out := map[string]any{
		"callId":      t.ID,
		"stand":       shortStandLabel(t.StandLabel),
		"priority":    t.Priority,
		"part":        p.PartName,
		"delivery":    p.Mode,
		"delivered":   p.Delivered,
		"etaMin":      p.PartEtaMin,
		"explanation": p.Explanation,
	}
	if t.ExternalRef != "" {
		out["externalRef"] = t.ExternalRef
	}
	if number := v1PartNumberOf(numbers, p.PartName); number != "" {
		out["partNumber"] = number
	}
	if p.StoreLabel != "" {
		out["store"] = p.StoreLabel
	}
	if p.CourierID != "" {
		out["shuttle"] = p.CourierID
	}
	if p.CarrierWorkerID != "" {
		out["carriedBy"] = p.CarrierWorkerID
	}
	if !p.Delivered {
		out["etaAt"] = clock.iso(p.PlannedAtSimSec + p.PartEtaMin*60)
	}
	if p.AlternativeEtaMin != nil {
		out["alternativeEtaMin"] = *p.AlternativeEtaMin
	}
	return out
}

// v1PartDeliveriesFor applies the three Node filters: the overview shows every
// undelivered plan, state=open also hides cancelled/completed calls, state=all
// keeps everything with a plan.
func (d *deps) v1PartDeliveriesFor(tasks []engine.OtoTask, mode string) []engine.OtoTask {
	out := make([]engine.OtoTask, 0)
	for _, t := range tasks {
		if t.PartPlan == nil || t.PartPlan.Mode == "NONE" {
			continue
		}
		if mode == "overview" {
			if !t.PartPlan.Delivered {
				out = append(out, t)
			}
			continue
		}
		if mode == "open" && (t.PartPlan.Delivered || t.CancelledAtSimSec != nil || t.Status == "COMPLETED") {
			continue
		}
		out = append(out, t)
	}
	return out
}

// GET /api/v1/parts — stores, all items, shuttles and open deliveries at once.
func (d *deps) v1PartsOverview(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	clock := v1NewClock(st, d.Now().UnixMilli())
	numbers := d.v1PartNumbersFor(room)

	deliveries := make([]map[string]any, 0)
	for _, t := range d.v1PartDeliveriesFor(st.Tasks, "overview") {
		deliveries = append(deliveries, d.v1DeliveryView(st, t, clock, numbers))
	}

	d.v1JSON(w, http.StatusOK, map[string]any{
		"stores":     v1PartsStores(st),
		"items":      d.v1PartItems(room),
		"shuttles":   d.v1ShuttleViews(st),
		"deliveries": deliveries,
	})
}

// GET /api/v1/parts/stores — positions, units and shuttles per store.
func (d *deps) v1PartsStores(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	items := d.v1PartItems(room)
	shuttles := d.v1ShuttleViews(st)
	stores := v1PartsStores(st)
	out := make([]map[string]any, 0, len(stores))
	for _, store := range stores {
		positions := 0
		units := 0.0
		for _, item := range items {
			for _, s := range item.Stores {
				if s.ID == store.ID && s.Qty > 0 {
					positions++
				}
			}
		}
		for _, item := range items {
			for _, s := range item.Stores {
				if s.ID == store.ID {
					units += s.Qty
				}
			}
		}
		ids := make([]string, 0)
		for _, c := range shuttles {
			if c["homeStore"] == store.Label {
				ids = append(ids, v1Str(c["id"]))
			}
		}
		out = append(out, map[string]any{
			"id": store.ID, "label": store.Label,
			"positions": positions, "units": units, "shuttles": ids,
		})
	}
	d.v1JSON(w, http.StatusOK, v1List(out))
}

// GET /api/v1/parts/items — catalog stock with q/store/inStock filters and
// the shared {items,total,nextCursor} envelope.
func (d *deps) v1PartsItems(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	q := r.URL.Query()
	text := strings.ToLower(v1CleanText(q.Get("q"), 200))
	store := q.Get("store")
	inStock := q.Get("inStock")
	if inStock != "" && inStock != "true" && inStock != "false" {
		d.v1PartsError(w, r, http.StatusBadRequest, "bad_query", "inStock")
		return
	}
	items := d.v1PartItems(room)
	rows := make([]v1PartItemView, 0, len(items))
	for _, item := range items {
		if text != "" && !strings.Contains(strings.ToLower(item.Name), text) &&
			!strings.Contains(strings.ToLower(item.PartNumber), text) {
			continue
		}
		if store != "" {
			found := false
			for _, s := range item.Stores {
				if (s.ID == store || s.Label == store) && s.Qty > 0 {
					found = true
					break
				}
			}
			if !found {
				continue
			}
		}
		if inStock != "" && (item.Total > 0) != (inStock == "true") {
			continue
		}
		rows = append(rows, item)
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
	var next any
	if end < len(rows) {
		next = strconv.Itoa(end)
	}
	d.v1JSON(w, http.StatusOK, map[string]any{
		"items": rows[offset:end], "total": len(rows), "nextCursor": next,
	})
}

// GET /api/v1/parts/items/{part} — by name or catalog number.
func (d *deps) v1PartsItemGet(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	item := d.v1PartItemByKey(room, r.PathValue("part"))
	if item == nil {
		d.v1PartsError(w, r, http.StatusNotFound, "unknown_part", nil)
		return
	}
	d.v1JSON(w, http.StatusOK, item)
}

var v1PartNumberPattern = regexp.MustCompile(`^[\w./-]{1,40}$`)

// Guards integration_part_numbers: several HTTP handlers may patch it at once.
var v1PartNumbersMu sync.Mutex

// PATCH /api/v1/parts/items/{part} — bind a catalog number to the position.
func (d *deps) v1PartsItemPatch(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "parts:write") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	item := d.v1PartItemByKey(room, r.PathValue("part"))
	if item == nil {
		d.v1PartsError(w, r, http.StatusNotFound, "unknown_part", nil)
		return
	}
	rawNumber, hasNumber := body["partNumber"]
	if !hasNumber {
		d.v1PartsError(w, r, http.StatusBadRequest, "bad_part_number", nil)
		return
	}
	var number string
	if rawNumber != nil {
		text, isString := rawNumber.(string)
		if !isString || !v1PartNumberPattern.MatchString(text) {
			d.v1PartsError(w, r, http.StatusBadRequest, "bad_part_number", nil)
			return
		}
		number = text
	}

	st := room.Host.State()
	key := d.v1PartNumbersKey(room.Code, st)

	v1PartNumbersMu.Lock()
	book := d.v1PartNumberBook()
	numbers := book[key]
	if numbers == nil {
		numbers = map[string]string{}
	}
	if number != "" {
		if existing := numbers[number]; existing != "" && existing != item.Name {
			v1PartNumbersMu.Unlock()
			d.v1PartsError(w, r, http.StatusConflict, "part_number_taken", nil)
			return
		}
	}
	if item.PartNumber != "" {
		delete(numbers, item.PartNumber)
	}
	if number != "" {
		numbers[number] = item.Name
	}
	book[key] = numbers
	err := d.saveMetaJSON("integration_part_numbers", book)
	v1PartNumbersMu.Unlock()
	if err != nil {
		d.v1PartsError(w, r, http.StatusInternalServerError, "internal", nil)
		return
	}
	updated := d.v1PartItemByKey(room, item.Name)
	if updated == nil {
		d.v1PartsError(w, r, http.StatusInternalServerError, "internal", nil)
		return
	}
	d.v1JSON(w, http.StatusOK, updated)
}

// GET /api/v1/parts/deliveries — open plans by default, all with state=all.
func (d *deps) v1PartsDeliveries(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	q := r.URL.Query()
	state := q.Get("state")
	if state == "" {
		state = "open"
	}
	if state != "open" && state != "all" {
		d.v1PartsError(w, r, http.StatusBadRequest, "bad_query", "state")
		return
	}
	st := room.Host.State()
	clock := v1NewClock(st, d.Now().UnixMilli())
	numbers := d.v1PartNumbersFor(room)
	list := d.v1PartDeliveriesFor(v1AllCalls(st), state)
	callID := q.Get("callId")
	if callID != "" {
		filtered := make([]engine.OtoTask, 0, len(list))
		for _, t := range list {
			if t.ID == callID {
				filtered = append(filtered, t)
			}
		}
		list = filtered
	}
	limit, ok := d.v1QueryInt(w, r, "limit", 200, 1, 1000)
	if !ok {
		return
	}
	offset, ok := d.v1QueryInt(w, r, "cursor", 0, 0, math.MaxInt32)
	if !ok {
		return
	}
	if offset > len(list) {
		offset = len(list)
	}
	end := offset + limit
	if end > len(list) {
		end = len(list)
	}
	items := make([]map[string]any, 0, end-offset)
	for _, t := range list[offset:end] {
		items = append(items, d.v1DeliveryView(st, t, clock, numbers))
	}
	var next any
	if end < len(list) {
		next = strconv.Itoa(end)
	}
	d.v1JSON(w, http.StatusOK, map[string]any{
		"items": items, "total": len(list), "nextCursor": next,
	})
}

// GET /api/v1/shuttles — every ZIF shuttle with its current phase.
func (d *deps) v1ShuttlesList(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	d.v1JSON(w, http.StatusOK, v1List(d.v1ShuttleViews(room.Host.State())))
}

// GET /api/v1/shuttles/{id}
func (d *deps) v1ShuttleGet(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	id := r.PathValue("id")
	for _, view := range d.v1ShuttleViews(room.Host.State()) {
		if v1Str(view["id"]) == id {
			d.v1JSON(w, http.StatusOK, view)
			return
		}
	}
	d.v1PartsError(w, r, http.StatusNotFound, "unknown_shuttle", nil)
}

// v1PartRowMap treats a non-object batch row as an empty object, matching the
// optional chaining in the TS route.
func v1PartRowMap(raw any) map[string]any {
	if row, ok := raw.(map[string]any); ok {
		return row
	}
	return map[string]any{}
}

func v1PartInt(v any) (int64, bool) {
	f, ok := v.(float64)
	if !ok || math.IsNaN(f) || math.IsInf(f, 0) || f != math.Trunc(f) {
		return 0, false
	}
	return int64(f), true
}

func (d *deps) v1PartStoreOf(stores []v1PartsStore, raw any) (v1PartsStore, bool) {
	text, ok := raw.(string)
	if !ok {
		return v1PartsStore{}, false
	}
	for _, store := range stores {
		if store.ID == text || store.Label == text {
			return store, true
		}
	}
	return v1PartsStore{}, false
}

func (d *deps) v1PartNameOf(numbers map[string]string, row map[string]any) (string, bool) {
	if raw, ok := row["partNumber"].(string); ok {
		name := numbers[raw]
		return name, name != ""
	}
	name := v1CleanText(v1Str(row["partName"]), 200)
	return name, name != ""
}

func (d *deps) v1PartHasStringPartNumber(row map[string]any) bool {
	_, ok := row["partNumber"].(string)
	return ok
}

func v1PartItemsArray(body map[string]any) ([]any, bool) {
	items, ok := body["items"].([]any)
	if !ok || len(items) == 0 || len(items) > 500 {
		return nil, false
	}
	return items, true
}

// PUT /api/v1/parts/stock — set absolute free remainder per store/position.
func (d *deps) v1PartsStockPut(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "parts:write") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	items, ok := v1PartItemsArray(body)
	if !ok {
		d.v1PartsError(w, r, http.StatusBadRequest, "bad_stock", nil)
		return
	}
	st := room.Host.State()
	stores := v1PartsStores(st)
	known := map[string]bool{}
	for _, row := range v1PartStockRows(st) {
		known[row.PartName] = true
	}
	numbers := d.v1PartNumbersFor(room)

	applied := make([]map[string]any, 0, len(items))
	rejected := make([]map[string]any, 0)
	notInCatalog := make([]string, 0)
	notInCatalogSeen := map[string]bool{}
	for index, raw := range items {
		row := v1PartRowMap(raw)
		store, storeOK := d.v1PartStoreOf(stores, row["store"])
		partName, partOK := d.v1PartNameOf(numbers, row)
		switch {
		case !storeOK:
			rejected = append(rejected, map[string]any{"index": index, "error": "unknown_store"})
		case !partOK:
			code := "bad_part"
			if d.v1PartHasStringPartNumber(row) {
				code = "unknown_part"
			}
			rejected = append(rejected, map[string]any{"index": index, "error": code})
		default:
			qty, qtyOK := v1PartInt(row["qty"])
			if !qtyOK || qty < 0 || qty > 100000 {
				rejected = append(rejected, map[string]any{"index": index, "error": "bad_qty"})
				continue
			}
			applied = append(applied, map[string]any{
				"storeId": store.ID, "partName": partName, "qty": qty,
			})
			if !known[partName] && !notInCatalogSeen[partName] {
				notInCatalogSeen[partName] = true
				notInCatalog = append(notInCatalog, partName)
			}
		}
	}
	if len(applied) > 0 {
		cmd, _ := json.Marshal(map[string]any{"type": string(engine.CmdSetPartsStock), "items": applied})
		actor, role := d.v1ActorRole(claims, false)
		rejectedCode, err := room.Host.ExecuteExternal(actor, role, cmd)
		if rejectedCode != "" {
			d.v1PartsError(w, r, v1CommandStatus(rejectedCode), rejectedCode, nil)
			return
		}
		if err != nil {
			d.v1PartsError(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return
		}
	}
	d.v1JSON(w, http.StatusOK, map[string]any{
		"applied": len(applied), "rejected": rejected, "notInCatalog": notInCatalog,
	})
}

type v1PartMovement struct {
	StoreID   string
	StoreName string
	PartName  string
	Qty       float64
}

// POST /api/v1/parts/stock/movements — receipts and issues relative to the
// current remainder. Idempotency-Key makes retries safe.
func (d *deps) v1PartsStockMovements(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "parts:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		items, ok := v1PartItemsArray(body)
		if !ok {
			d.v1PartsError(w, r, http.StatusBadRequest, "bad_movements", nil)
			return 0, nil, false
		}
		st := room.Host.State()
		stores := v1PartsStores(st)
		stockByPart := map[string]map[string]float64{}
		for _, row := range v1PartStockRows(st) {
			stockByPart[row.PartName] = row.Qty
		}
		numbers := d.v1PartNumbersFor(room)

		order := make([]string, 0)
		values := map[string]v1PartMovement{}
		rejected := make([]map[string]any, 0)
		for index, raw := range items {
			row := v1PartRowMap(raw)
			store, storeOK := d.v1PartStoreOf(stores, row["store"])
			if !storeOK {
				rejected = append(rejected, map[string]any{"index": index, "error": "unknown_store"})
				continue
			}
			partName, partOK := d.v1PartNameOf(numbers, row)
			if !partOK {
				code := "bad_part"
				if d.v1PartHasStringPartNumber(row) {
					code = "unknown_part"
				}
				rejected = append(rejected, map[string]any{"index": index, "error": code})
				continue
			}
			delta, deltaOK := v1PartInt(row["delta"])
			if !deltaOK || delta == 0 || delta > 100000 || delta < -100000 {
				rejected = append(rejected, map[string]any{"index": index, "error": "bad_delta"})
				continue
			}
			key := store.ID + "|" + partName
			qty, seen := values[key]
			if !seen {
				qty = v1PartMovement{
					StoreID: store.ID, StoreName: store.Label, PartName: partName,
					Qty: stockByPart[partName][store.ID],
				}
			}
			next := qty.Qty + float64(delta)
			if next < 0 {
				rejected = append(rejected, map[string]any{"index": index, "error": "insufficient_stock"})
				continue
			}
			if next > 100000 {
				rejected = append(rejected, map[string]any{"index": index, "error": "bad_qty"})
				continue
			}
			if !seen {
				order = append(order, key)
			}
			qty.Qty = next
			values[key] = qty
		}
		cmdItems := make([]map[string]any, 0, len(order))
		responseStock := make([]map[string]any, 0, len(order))
		for _, key := range order {
			item := values[key]
			cmdItems = append(cmdItems, map[string]any{
				"storeId": item.StoreID, "partName": item.PartName, "qty": item.Qty,
			})
			responseStock = append(responseStock, map[string]any{
				"store": item.StoreName, "partName": item.PartName, "qty": item.Qty,
			})
		}
		if len(cmdItems) > 0 {
			cmd, _ := json.Marshal(map[string]any{"type": string(engine.CmdSetPartsStock), "items": cmdItems})
			actor, role := d.v1ActorRole(claims, false)
			rejectedCode, err := room.Host.ExecuteExternal(actor, role, cmd)
			if rejectedCode != "" {
				d.v1PartsError(w, r, v1CommandStatus(rejectedCode), rejectedCode, nil)
				return 0, nil, false
			}
			if err != nil {
				d.v1PartsError(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
				return 0, nil, false
			}
		}
		return http.StatusOK, map[string]any{
			"applied": len(items) - len(rejected), "rejected": rejected, "stock": responseStock,
		}, true
	})
}
