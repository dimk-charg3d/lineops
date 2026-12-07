package httpapi

import (
	"crypto/subtle"
	"net/http"
	"sort"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

// enteredShift is what a desk login resolved to. Pin is set only when the shift
// was just created, so a leader can hand the code and PIN to the crew.
type enteredShift struct {
	Room    string
	Pin     string
	Resumed string
	From    string
}

// apiError is an HTTP error raised by enterShift: the handler only has to
// write the status and the stable machine code.
type apiError struct {
	Status int
	Code   string
}

func (e *apiError) Error() string { return e.Code }

// enterShift mirrors server/app.mjs:685-730. A closed server has no anonymous
// stand: a room+PIN joins an existing shift, the leader creates, and a desk
// that is already a member resumes its own live shift.
func (d *deps) enterShift(login, role string, body credentials) (enteredShift, *apiError) {
	if code := normalizeShiftCode(body.Room); code != "" {
		if _, ok := d.Rooms.Get(code); !ok {
			return enteredShift{}, &apiError{http.StatusGone, "room_closed"}
		}
		if !d.isShiftMember(code, login) {
			access, err := d.loadShiftAccess()
			if err != nil {
				d.shiftLogger().Printf("shift access %s: %v", code, err)
				return enteredShift{}, &apiError{http.StatusInternalServerError, "internal"}
			}
			entry := access[code]
			if !safePinEqual(body.Pin, entry.Pin) {
				d.addEvent(login, "login_failed", map[string]any{"reason": "shift_pin"}, code)
				return enteredShift{}, &apiError{http.StatusForbidden, "bad_shift_pin"}
			}
			if err := d.grantShiftMember(code, login); err != nil {
				d.shiftLogger().Printf("grant shift member %s/%s: %v", code, login, err)
				return enteredShift{}, &apiError{http.StatusInternalServerError, "internal"}
			}
		}
		return enteredShift{Room: code}, nil
	}
	if body.Create {
		return d.createShift(login, role, body.Pin)
	}
	// A resumed code from this desk's memory wins, but only for a member: a
	// stale code must not open someone else's archive.
	hint := normalizeShiftCode(body.Resume)
	if hint != "" && d.isShiftMember(hint, login) {
		if room, ok := d.Rooms.Get(hint); ok {
			return enteredShift{Room: room.Code, Resumed: "live", From: hint}, nil
		}
		// Reopening an archived shift needs its summary and snapshot; the Go
		// server does not persist those yet, so it falls through like Node does
		// when rooms.resumable() returns null.
	}
	for _, code := range d.memberShiftCodes(login) {
		if room, ok := d.Rooms.Get(code); ok {
			return enteredShift{Room: room.Code, Resumed: "live", From: room.Code}, nil
		}
	}
	if role == hub.RoleShiftLead {
		return d.createShift(login, role, body.Pin)
	}
	return enteredShift{}, &apiError{http.StatusConflict, "shift_required"}
}

func (d *deps) createShift(login, role, pin string) (enteredShift, *apiError) {
	if role != hub.RoleShiftLead {
		return enteredShift{}, &apiError{http.StatusForbidden, "lead_only"}
	}
	if pin != "" && !validShiftPin(pin) {
		return enteredShift{}, &apiError{http.StatusBadRequest, "bad_pin"}
	}
	code, err := d.freshRoom(login)
	if err != nil {
		d.shiftLogger().Printf("create room: %v", err)
		return enteredShift{}, &apiError{http.StatusServiceUnavailable, "no_free_rooms"}
	}
	entry, err := d.openShiftAccess(code, login, pin)
	if err != nil {
		d.shiftLogger().Printf("open shift access %s: %v", code, err)
		return enteredShift{}, &apiError{http.StatusInternalServerError, "internal"}
	}
	d.addEvent(login, "shift_created", map[string]any{"role": role}, code)
	return enteredShift{Room: code, Pin: entry.Pin}, nil
}

// shiftsOf is Node's shiftsOf: open shifts where the login is a member, with
// the lead flag taken from the stored room owner. The built-in lineops auditor
// sees every open shift. Newest desk activity first, then code for stability.
func (d *deps) shiftsOf(login string) []map[string]any {
	type shift struct {
		code string
		last int64
		lead bool
	}
	shifts := make([]shift, 0)
	for _, code := range d.Rooms.ListOpenCodes() {
		if login != "lineops" && !d.isShiftMember(code, login) {
			continue
		}
		var owner string
		var last int64
		if d.Store != nil {
			if room, err := d.Store.GetRoom(code); err == nil && room != nil {
				owner, last = room.Owner, room.LastDeskAt
			}
		}
		shifts = append(shifts, shift{code: code, last: last, lead: owner == login})
	}
	sort.Slice(shifts, func(i, j int) bool {
		if shifts[i].last != shifts[j].last {
			return shifts[i].last > shifts[j].last
		}
		return shifts[i].code < shifts[j].code
	})
	out := make([]map[string]any, 0, len(shifts))
	for _, s := range shifts {
		out = append(out, map[string]any{"code": s.code, "lead": s.lead})
	}
	return out
}

// memberShiftCodes lists the shifts shiftsOf resolved for login, in order.
// lineops keeps Node's auditor behaviour there: any open room is a candidate.
func (d *deps) memberShiftCodes(login string) []string {
	shifts := d.shiftsOf(login)
	codes := make([]string, 0, len(shifts))
	for _, s := range shifts {
		if code, ok := s["code"].(string); ok {
			codes = append(codes, code)
		}
	}
	return codes
}

func normalizeShiftCode(raw string) string {
	code := strings.ToUpper(strings.TrimSpace(raw))
	if len(code) > 8 {
		code = code[:8]
	}
	return code
}

func safePinEqual(given, stored string) bool {
	if stored == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(given), []byte(stored)) == 1
}
