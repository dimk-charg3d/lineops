package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
)

// TestEveryInventoryRouteIsRegistered is the route-completeness gate: every
// method/path pair the Node oracle exposes (scripts/contract/route-inventory.json)
// must be explicitly registered on the Go router. A dummy request is enough to
// tell the two apart:
//
//   - a registered route either runs its handler (200/400/401/403/409/410/501/
//     502/503 …) or reports a resource-level 404 such as unknown_task;
//   - an unregistered path falls through to the explicit /api/ catch-all and
//     returns the generic {"error":"not_found"} 404;
//   - a path registered for another method returns 405.
//
// Both fallbacks are treated as a missing registration. There is deliberately
// no Go catch-all that could make this test pass by accident.
func TestEveryInventoryRouteIsRegistered(t *testing.T) {
	raw, err := os.ReadFile("../../../scripts/contract/route-inventory.json")
	if err != nil {
		t.Fatal(err)
	}
	var inv struct {
		API []string `json:"api"`
		V1  []string `json:"v1"`
		WS  []string `json:"ws"`
	}
	if err := json.Unmarshal(raw, &inv); err != nil {
		t.Fatal(err)
	}
	if len(inv.V1) != 94 {
		t.Fatalf("v1 inventory = %d entries, want 94", len(inv.V1))
	}

	handler := NewRouter(testDeps(t))
	param := regexp.MustCompile(`\{[^}]+\}`)

	// routeResult classifies one probe. fallback is true only for the two
	// responses that mean "no such route/method", never for a handler 404.
	probe := func(method, path string) (status int, errorCode string, fallback bool) {
		var body *strings.Reader
		if method == http.MethodPost || method == http.MethodPut || method == http.MethodPatch {
			body = strings.NewReader("{}")
		} else {
			body = strings.NewReader("")
		}
		req := httptest.NewRequest(method, path, body)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		status = rec.Code
		var envelope struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &envelope)
		errorCode = envelope.Error
		if status == http.StatusMethodNotAllowed {
			return status, errorCode, true
		}
		if status == http.StatusNotFound && (errorCode == "not_found" || errorCode == "") {
			return status, errorCode, true
		}
		return status, errorCode, false
	}

	check := func(entries []string, group string) []string {
		var missing []string
		for _, entry := range entries {
			parts := strings.SplitN(entry, " ", 2)
			if len(parts) != 2 {
				t.Errorf("%s: malformed inventory entry %q", group, entry)
				continue
			}
			path := param.ReplaceAllString(parts[1], "x")
			status, code, fallback := probe(parts[0], path)
			if fallback {
				missing = append(missing, fmt.Sprintf("%s (status=%d error=%q)", entry, status, code))
			}
		}
		return missing
	}

	missing := check(inv.API, "api")
	missing = append(missing, check(inv.V1, "v1")...)
	if len(inv.WS) > 0 {
		// All WS frames share the single /ws endpoint; a plain GET without an
		// Upgrade header is rejected by the upgrader (400), not by the router.
		if _, _, fallback := probe(http.MethodGet, "/ws"); fallback {
			missing = append(missing, "WS /ws")
		}
	}

	if len(missing) > 0 {
		for _, route := range missing {
			t.Errorf("inventory route is not registered: %s", route)
		}
		t.Fatalf("%d of %d inventory routes are missing", len(missing), len(inv.API)+len(inv.V1)+1)
	}
	t.Logf("route parity: %d api + %d v1 routes registered, /ws present", len(inv.API), len(inv.V1))
}
