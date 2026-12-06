package httpapi

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
)

const shiftAccessMetaKey = "room_access"

var (
	shiftPinPattern = regexp.MustCompile(`^\d{4,8}$`)
	errBadShiftPin  = errors.New("shift pin must be 4 to 8 digits")
)

type shiftAccessEntry struct {
	Pin     string   `json:"pin"`
	Members []string `json:"members"`
}

func newShiftPin() string {
	n := binary.BigEndian.Uint32(randomBytes(4)) % 1_000_000
	return fmt.Sprintf("%06d", n)
}

func validShiftPin(pin string) bool {
	return shiftPinPattern.MatchString(pin)
}

func (d *deps) loadShiftAccess() (map[string]shiftAccessEntry, error) {
	access := map[string]shiftAccessEntry{}
	if d.Store == nil {
		return access, nil
	}
	raw, err := d.Store.GetMeta(shiftAccessMetaKey)
	if err != nil {
		return nil, err
	}
	if raw == "" {
		return access, nil
	}
	if err := json.Unmarshal([]byte(raw), &access); err != nil {
		return nil, fmt.Errorf("%s: %w", shiftAccessMetaKey, err)
	}
	return access, nil
}

func (d *deps) saveShiftAccess(access map[string]shiftAccessEntry) error {
	if d.Store == nil {
		return nil
	}
	out := make(map[string]shiftAccessEntry, len(access))
	for code, e := range access {
		out[code] = shiftAccessEntry{Pin: e.Pin, Members: uniqueMembers(e.Members)}
	}
	b, err := json.Marshal(out)
	if err != nil {
		return err
	}
	return d.Store.SetMeta(shiftAccessMetaKey, string(b))
}

func (d *deps) openShiftAccess(code, login, pin string) (shiftAccessEntry, error) {
	if pin != "" && !validShiftPin(pin) {
		return shiftAccessEntry{}, errBadShiftPin
	}
	d.accessMu.Lock()
	defer d.accessMu.Unlock()
	access, err := d.loadShiftAccess()
	if err != nil {
		return shiftAccessEntry{}, err
	}
	entry, ok := access[code]
	if !ok && pin == "" {
		entry.Pin = newShiftPin()
	}
	if pin != "" {
		entry.Pin = pin
	}
	entry.Members = withShiftMember(entry.Members, login)
	access[code] = entry
	if err := d.saveShiftAccess(access); err != nil {
		return shiftAccessEntry{}, err
	}
	return entry, nil
}

func (d *deps) isShiftMember(code, login string) bool {
	d.accessMu.Lock()
	defer d.accessMu.Unlock()
	access, err := d.loadShiftAccess()
	if err != nil {
		return false
	}
	for _, m := range access[code].Members {
		if m == login {
			return true
		}
	}
	return false
}

func (d *deps) grantShiftMember(code, login string) error {
	d.accessMu.Lock()
	defer d.accessMu.Unlock()
	access, err := d.loadShiftAccess()
	if err != nil {
		return err
	}
	entry, ok := access[code]
	if !ok {
		if login == "" {
			return nil
		}
		entry.Pin = newShiftPin()
	}
	entry.Members = withShiftMember(entry.Members, login)
	access[code] = entry
	return d.saveShiftAccess(access)
}

func withShiftMember(members []string, login string) []string {
	if login == "" {
		return members
	}
	for _, m := range members {
		if m == login {
			return members
		}
	}
	return append(members, login)
}

func uniqueMembers(members []string) []string {
	out := make([]string, 0, len(members))
	seen := make(map[string]bool, len(members))
	for _, m := range members {
		if !seen[m] {
			seen[m] = true
			out = append(out, m)
		}
	}
	return out
}
