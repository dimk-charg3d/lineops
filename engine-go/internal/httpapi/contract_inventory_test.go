package httpapi

import (
	"encoding/json"
	"os"
	"slices"
	"testing"
)

func TestRouteInventoryIncludesAllNodeRoutes(t *testing.T) {
	raw, err := os.ReadFile("../../../scripts/contract/route-inventory.json")
	if err != nil {
		t.Fatal(err)
	}
	var inv struct {
		API []string `json:"api"`
		V1  []string `json:"v1"`
		WS  []string `json:"ws"`
		WSX []string `json:"wsExcluded"`
	}
	if err := json.Unmarshal(raw, &inv); err != nil {
		t.Fatal(err)
	}
	if len(inv.V1) != 94 {
		t.Fatalf("v1 routes = %d, want 94", len(inv.V1))
	}
	for _, want := range []string{
		"GET /api/v1/calls",
		"POST /api/v1/calls",
		"POST /api/v1/road_block",
		"DELETE /api/v1/road-blocks/{id}",
		"GET /api/v1/workers/{id}",
	} {
		if !slices.Contains(inv.V1, want) {
			t.Errorf("missing %s", want)
		}
	}
	if len(inv.API) == 0 || len(inv.WS) == 0 {
		t.Fatal("api/ws inventory is empty")
	}
	for _, want := range []string{"WS /ws in:easter_egg", "WS /ws out:easter_egg"} {
		if !slices.Contains(inv.WSX, want) {
			t.Errorf("wsExcluded missing %s", want)
		}
		if slices.Contains(inv.WS, want) {
			t.Errorf("ws must not contain excluded %s", want)
		}
	}
}
