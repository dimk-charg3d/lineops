package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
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
func (d *deps) enterShift(login, role string, body credentials, ip string) (enteredShift, *apiError) {
	if code := normalizeShiftCode(body.Room); code != "" {
		if _, ok := d.Rooms.Get(code); !ok {
			return enteredShift{}, &apiError{http.StatusGone, "room_closed"}
		}
		if !d.isShiftMember(code, login) {
			if d.pinMisses != nil && d.pinMisses.over(code) {
				return enteredShift{}, &apiError{http.StatusTooManyRequests, "too_many_attempts"}
			}
			access, err := d.loadShiftAccess()
			if err != nil {
				d.shiftLogger().Printf("shift access %s: %v", code, err)
				return enteredShift{}, &apiError{http.StatusInternalServerError, "internal"}
			}
			entry := access[code]
			if !safePinEqual(body.Pin, entry.Pin) {
				if d.pinMisses != nil {
					d.pinMisses.hit(code)
				}
				d.addEvent(login, "login_failed", map[string]any{"reason": "shift_pin", "ip": ip}, code)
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
		if d.isResumable(hint) {
			if room, ok := d.reopenClosedShift(hint); ok {
				return enteredShift{Room: room.Code, Resumed: "archive", From: hint}, nil
			}
		}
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

// openStandOwner is Node's ownerOf (server/app.mjs:584-587): the built-in desk
// accounts are shared, everyone else owns their own shifts.
func openStandOwner(login string) string {
	switch login {
	case "", "dispatcher", "chief", "lineops":
		return ""
	default:
		return login
	}
}

// openStandSharesLive is Node's sharesLive for the open-stand branch: only an
// owner reuses its live room; built-ins (empty owner) get a new room per entry.
func openStandSharesLive(owner string) bool { return owner != "" }

// openStandEnter resolves a desk login on an open stand (server/app.mjs:
// 1311-1316): an explicit room is joined without a PIN, otherwise pickRoomFor
// runs with the account's owner.
func (d *deps) openStandEnter(login string, body credentials) (enteredShift, *apiError) {
	if code := normalizeShiftCode(body.Room); code != "" {
		room, ok := d.Rooms.Get(code)
		if !ok {
			return enteredShift{}, &apiError{http.StatusGone, "room_closed"}
		}
		return enteredShift{Room: room.Code}, nil
	}
	return d.openStandPick(openStandOwner(login), normalizeShiftCode(body.Resume))
}

// openStandPick mirrors RoomManager.pickRoomFor (server/app.mjs:611-635):
// a live resume hint wins, the owner's live room is reused when sharesLive,
// otherwise a fresh room is created. Archived resume is owner-only and needs
// Task 6's restore work, so a closed hint falls through here.
func (d *deps) openStandPick(owner, hint string) (enteredShift, *apiError) {
	if hint != "" {
		if room, ok := d.Rooms.Get(hint); ok {
			return enteredShift{Room: room.Code, Resumed: "live", From: hint}, nil
		}
		// A closed shift may only be resumed by its owner.
		if d.isResumable(hint) {
			if src, err := d.Store.GetRoom(hint); err == nil && src != nil && normalizedRoomOwner(src.Owner) == owner {
				if room, ok := d.reopenClosedShift(hint); ok {
					return enteredShift{Room: room.Code, Resumed: "archive", From: hint}, nil
				}
				if room, err := d.createRoomFromArchive(hint, owner); err == nil {
					return enteredShift{Room: room.Code, Resumed: "archive", From: hint}, nil
				} else {
					d.shiftLogger().Printf("resume archived shift %s: %v", hint, err)
					return enteredShift{}, &apiError{http.StatusServiceUnavailable, "no_free_rooms"}
				}
			}
		}
	}
	if openStandSharesLive(owner) {
		code, err := d.ownedOpenRoom(owner)
		if err != nil {
			d.shiftLogger().Printf("open stand room lookup %s: %v", owner, err)
			return enteredShift{}, &apiError{http.StatusInternalServerError, "internal"}
		}
		if code != "" {
			return enteredShift{Room: code, Resumed: "live", From: code}, nil
		}
	}
	code, err := d.freshRoom(owner)
	if err != nil {
		d.shiftLogger().Printf("open stand room: %v", err)
		return enteredShift{}, &apiError{http.StatusServiceUnavailable, "no_free_rooms"}
	}
	return enteredShift{Room: code}, nil
}

// ownedOpenRoom is pickRoomFor's live-room search: the owner's newest open
// room. Ownership is read from the rooms table so it survives a restart.
func (d *deps) ownedOpenRoom(owner string) (string, error) {
	if d.Store == nil {
		return "", nil
	}
	newest, last := "", int64(0)
	for _, code := range d.Rooms.ListOpenCodes() {
		stored, err := d.Store.GetRoom(code)
		if err != nil {
			return "", err
		}
		if stored == nil || normalizedRoomOwner(stored.Owner) != owner {
			continue
		}
		if newest == "" || stored.LastDeskAt > last || (stored.LastDeskAt == last && code < newest) {
			newest, last = code, stored.LastDeskAt
		}
	}
	return newest, nil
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
	// Hash both sides first, like Node's safeEqual: comparing the raw strings
	// with subtle.ConstantTimeCompare still leaks their lengths.
	mac := hmac.New(sha256.New, []byte("cmp"))
	_, _ = mac.Write([]byte(given))
	givenSum := mac.Sum(nil)
	mac.Reset()
	_, _ = mac.Write([]byte(stored))
	return hmac.Equal(givenSum, mac.Sum(nil))
}

// shiftID is the external identity printed on a worker card or encoded in a
// Telegram deep link: the code carries the room, the rest names the worker.
type shiftID struct {
	Room     string
	WorkerID string
	Lead     bool
}

var (
	shiftLeadIDPattern   = regexp.MustCompile(`^([A-Z0-9А-ЯЁ]{4})[\s_-]*(LEAD|НАЧ|НАЧАЛЬНИК)$`)
	shiftWorkerIDPattern = regexp.MustCompile(`^([A-Z0-9А-ЯЁ]{4})[\s_-]+(B1|B2|A|В1|В2|А)[\s_-]*(\d{1,2})$`)
)

// parseShiftID mirrors server/ids.mjs:31-40. It accepts K7Q2-B1-07,
// k7q2 b1 7, K7Q2_B1-07 and K7Q2_LEAD; the returned worker ID always has the
// internal w-b1-07 shape.
func parseShiftID(raw string) (shiftID, bool) {
	s := strings.ToUpper(strings.TrimSpace(raw))
	if m := shiftLeadIDPattern.FindStringSubmatch(s); m != nil {
		return shiftID{Room: m[1], Lead: true}, true
	}
	m := shiftWorkerIDPattern.FindStringSubmatch(s)
	if m == nil {
		return shiftID{}, false
	}
	// Categories typed in the Russian layout: В1/В2/А mean B1/B2/A.
	cat := strings.ToLower(strings.NewReplacer("В", "B", "А", "A").Replace(m[2]))
	n, err := strconv.Atoi(m[3])
	if err != nil {
		return shiftID{}, false
	}
	return shiftID{Room: m[1], WorkerID: fmt.Sprintf("w-%s-%02d", cat, n)}, true
}

const engineerPinMetaKey = "engineer_pin"

// engineerPin is Node's startup PIN (server/index.mjs:119-127): an explicit
// environment value always wins; otherwise the PIN is generated once and kept
// in meta so it survives restarts. It is never logged.
func (d *deps) engineerPin() string {
	if pin := os.Getenv("LINEOPS_ENGINEER_PIN"); pin != "" {
		return pin
	}
	if d.Store == nil {
		return ""
	}
	d.accessMu.Lock()
	defer d.accessMu.Unlock()
	stored, err := d.Store.GetMeta(engineerPinMetaKey)
	if err != nil {
		if lg := d.shiftLogger(); lg != nil {
			lg.Printf("engineer pin: %v", err)
		}
		return ""
	}
	if stored != "" {
		return stored
	}
	pin := base64.RawURLEncoding.EncodeToString(randomBytes(9))
	if err := d.Store.SetMeta(engineerPinMetaKey, pin); err != nil {
		if lg := d.shiftLogger(); lg != nil {
			lg.Printf("store engineer pin: %v", err)
		}
		return ""
	}
	// Node prints a freshly generated PIN exactly once (server/index.mjs:126);
	// an env PIN and an already persisted PIN never reach this point.
	if d.log != nil {
		d.log.Printf("PIN инженеров сгенерирован: %s (задайте LINEOPS_ENGINEER_PIN, чтобы выбрать свой)", pin)
	}
	return pin
}

// engineerLogin mirrors the non-account branch of Node's /api/login
// (server/app.mjs:1337-1353): the login is either an external shift ID or a
// bare worker ID plus body.room, the room must know that worker, and the
// password is either LINEOPS_ENGINEER_PIN or the shift PIN.
func (d *deps) engineerLogin(body credentials, login, ip string) (auth.Claims, *apiError) {
	parsed, hasShiftID := parseShiftID(body.Login)
	workerID := strings.TrimSpace(body.Login)
	roomCode := normalizeShiftCode(body.Room)
	if hasShiftID {
		roomCode = parsed.Room
		workerID = parsed.WorkerID
	}
	room, roomOK := d.Rooms.Get(roomCode)
	if roomOK && d.pinMisses != nil && d.pinMisses.over(room.Code) {
		return auth.Claims{}, &apiError{http.StatusTooManyRequests, "too_many_attempts"}
	}
	ok := false
	if roomOK && workerID != "" && room.Host.HasWorker(workerID) {
		ok = safePinEqual(body.Password, d.engineerPin())
		if !ok {
			access, err := d.loadShiftAccess()
			if err != nil {
				if lg := d.shiftLogger(); lg != nil {
					lg.Printf("shift access %s: %v", roomCode, err)
				}
			} else if entry, found := access[roomCode]; found {
				ok = safePinEqual(body.Password, entry.Pin)
			}
		}
	}
	if !ok {
		// Unknown worker, unknown room and wrong PIN all take the same path
		// as an unknown account: a dummy password hash, then invalid_credentials.
		_ = auth.VerifyPassword(d.dummyHash, body.Password)
		if roomOK && d.pinMisses != nil {
			d.pinMisses.hit(room.Code)
		}
		reason := "room"
		if roomOK {
			reason = "worker_or_pin"
		}
		d.loginFailed(login, reason, ip)
		return auth.Claims{}, &apiError{http.StatusUnauthorized, "invalid_credentials"}
	}
	claims := auth.Claims{
		Role: hub.RoleEngineer, Login: workerID, WorkerID: workerID, Room: room.Code,
	}
	devFrom(&claims, body.Device.ID, body.Device.Label)
	return claims, nil
}
