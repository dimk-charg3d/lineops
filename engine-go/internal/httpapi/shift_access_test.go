package httpapi

import (
	"bytes"
	"fmt"
	"log"
	"regexp"
	"strings"
	"sync"
	"testing"
)

func TestShiftAccessRoundTrip(t *testing.T) {
	d := &deps{Deps: testDeps(t)}
	got, err := d.openShiftAccess("K7Q2", "chief", "2468")
	if err != nil || got.Pin != "2468" || len(got.Members) != 1 {
		t.Fatalf("open = %+v, err=%v", got, err)
	}
	if !d.isShiftMember("K7Q2", "chief") {
		t.Fatal("chief must be a member")
	}
	generated, err := d.openShiftAccess("NEXT", "disp", "")
	if err != nil || !regexp.MustCompile(`^\d{6}$`).MatchString(generated.Pin) {
		t.Fatalf("generated = %+v, err=%v", generated, err)
	}
	if _, err := d.openShiftAccess("BAD", "disp", "12"); err == nil {
		t.Fatal("2-digit PIN must fail")
	}
}

func TestShiftAccessConcurrentGrantsKeepEveryMember(t *testing.T) {
	d := &deps{Deps: testDeps(t)}
	if _, err := d.openShiftAccess("RACE", "chief", "1234"); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(login string) {
			defer wg.Done()
			if err := d.grantShiftMember("RACE", login); err != nil {
				t.Error(err)
			}
		}(fmt.Sprintf("eng%02d", i))
	}
	wg.Wait()
	access, err := d.loadShiftAccess()
	if err != nil {
		t.Fatal(err)
	}
	entry := access["RACE"]
	if entry.Pin != "1234" || len(entry.Members) != 21 {
		t.Fatalf("entry = %+v, want pin 1234 and 21 members", entry)
	}
}

func TestIsShiftMemberFailsClosedAndLogsCorruptAccess(t *testing.T) {
	d := &deps{Deps: testDeps(t)}
	if _, err := d.openShiftAccess("CORR", "chief", "1234"); err != nil {
		t.Fatal(err)
	}
	if err := d.Store.SetMeta(shiftAccessMetaKey, "{not json"); err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	d.log = log.New(&buf, "", 0)
	if d.isShiftMember("CORR", "chief") {
		t.Fatal("corrupt room_access must fail closed")
	}
	if !strings.Contains(buf.String(), shiftAccessMetaKey) {
		t.Fatalf("log = %q, want it to name %s", buf.String(), shiftAccessMetaKey)
	}
}
