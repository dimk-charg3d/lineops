package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

func legacyCSVString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case bool:
		if x {
			return "true"
		}
		return "false"
	default:
		b, _ := json.Marshal(x)
		return string(b)
	}
}

// legacyShiftCSVEscape mirrors csvEscape() in server/app.mjs:822-827: every
// cell is quoted, and formula-leading strings get an apostrophe.
func legacyShiftCSVEscape(v any) string {
	s := legacyCSVString(v)
	if _, isString := v.(string); isString && len(s) > 0 {
		switch s[0] {
		case '=', '+', '-', '@', '\t', '\r':
			s = "'" + s
		}
	}
	return `"` + strings.ReplaceAll(s, `"`, `""`) + `"`
}

func legacyClock(sec any) string {
	f, ok := sec.(float64)
	if !ok {
		return ""
	}
	h := int(math.Floor(f/3600)) % 24
	if h < 0 {
		h += 24
	}
	m := int(math.Floor(math.Mod(f, 3600) / 60))
	s := int(math.Floor(math.Mod(f, 60)))
	return fmt.Sprintf("%02d:%02d:%02d", h, m, s)
}

func legacyNumOrNil(v any) (float64, bool) {
	f, ok := v.(float64)
	return f, ok
}

// legacyShiftCSV mirrors shiftCsvExport() in server/app.mjs:806-871.
func (d *deps) legacyShiftCSV(w http.ResponseWriter, r *http.Request, claims auth.Claims) {
	if r.URL.Query().Get("type") == "events" || r.URL.Query().Get("events") == "1" {
		d.legacyEventsCSV(w, r, claims)
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("code")))
	if code == "" {
		code = claims.Room
	}
	var room *store.Room
	var snap *store.Snapshot
	if d.Store != nil {
		if got, err := d.Store.GetRoom(code); err == nil {
			room = got
		}
		if room != nil {
			if got, err := d.Store.LatestSnapshot(room.Code); err == nil {
				snap = got
			}
		}
	}
	var tasks []map[string]any
	if snap != nil {
		tasks = legacyTaskRows(snap.Data)
	} else if live, ok := d.Rooms.Get(code); ok {
		tasks = legacyTaskRowsFromState(live.Host.State())
		if room == nil {
			now := d.Now().UnixMilli()
			room = &store.Room{Code: code, CreatedAt: now}
		}
	}
	if room == nil || !d.legacyCanSeeRoom(claims, *room) {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	header := []string{
		"№", "ID вызова", "Стоянка", "Неисправность", "Приоритет", "Статус",
		"Создан", "Прибытие", "Прибытие (мин)", "Норматив SLA (мин)", "В нормативе",
		"Завершён", "Отмена", "Причина отмены", "Бригада",
	}
	lines := make([]string, 0, len(tasks)+1)
	head := make([]string, len(header))
	for i, cell := range header {
		head[i] = legacyShiftCSVEscape(cell)
	}
	lines = append(lines, strings.Join(head, ";"))
	for i, t := range tasks {
		created, hasCreated := legacyNumOrNil(t["createdAtSimSec"])
		arrived, hasArrived := legacyNumOrNil(t["arrivedAtSimSec"])
		var arrMin any = ""
		withinSla := ""
		if hasArrived && hasCreated {
			v := math.Round(((arrived-created)/60)*10) / 10
			arrMin = v
			sla, _ := t["slaLimitMinutes"].(float64)
			if sla == 0 {
				sla = 15
			}
			if v <= sla {
				withinSla = "Да"
			} else {
				withinSla = "Нет"
			}
		}
		crew, _ := t["crew"].([]string)
		sla := t["slaLimitMinutes"]
		cancelReason := legacyCSVString(t["cancelReason"])
		cells := []any{
			i + 1, t["id"], t["stand"], t["defect"], t["priority"], t["status"],
			legacyClock(t["createdAtSimSec"]), legacyClock(t["arrivedAtSimSec"]),
			arrMin, sla, withinSla,
			legacyClock(t["completedAtSimSec"]), legacyClock(t["cancelledAtSimSec"]),
			cancelReason, strings.Join(crew, ", "),
		}
		parts := make([]string, len(cells))
		for j, cell := range cells {
			parts[j] = legacyShiftCSVEscape(cell)
		}
		lines = append(lines, strings.Join(parts, ";"))
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmtHeaderFilename(room.Code, "lineops-shift", "csv"))
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, "\uFEFF"+strings.Join(lines, "\r\n"))
}

// legacyEventsCSV mirrors shiftEventsCsvExport() in server/app.mjs:789-804.
func (d *deps) legacyEventsCSV(w http.ResponseWriter, r *http.Request, claims auth.Claims) {
	code := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("code")))
	if code == "" {
		code = claims.Room
	}
	var room *store.Room
	if d.Store != nil {
		if got, err := d.Store.GetRoom(code); err == nil {
			room = got
		}
	}
	if room == nil {
		if _, ok := d.Rooms.Get(code); ok {
			now := d.Now().UnixMilli()
			room = &store.Room{Code: code, CreatedAt: now}
		}
	}
	if room == nil || !d.legacyCanSeeRoom(claims, *room) {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	kinds := map[string]bool{"command": true, "decision": true, "event": true}
	rows := d.v1JournalMergeOpts(room.Code, 10000, 0, kinds, "", claims.Login == "chief")
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmtHeaderFilename(room.Code, "lineops-events", "csv"))
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, v1JournalCSV(rows))
}
