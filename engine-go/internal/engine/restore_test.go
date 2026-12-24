package engine_test

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

type goldenFixture struct {
	Source   string          `json:"source"`
	Snapshot json.RawMessage `json:"snapshot"`
	State    json.RawMessage `json:"state"`
}

func loadGolden(t *testing.T) goldenFixture {
	t.Helper()
	raw, err := os.ReadFile("testdata/engine_state_golden.json")
	if err != nil {
		t.Fatalf("read golden fixture: %v", err)
	}
	var doc goldenFixture
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("decode golden fixture: %v", err)
	}
	return doc
}

// assertJSONEq has testify/assert.JSONEq semantics without adding a dependency:
// both documents are decoded into interface{} and compared structurally.
func assertJSONEq(t *testing.T, want, got []byte) {
	t.Helper()
	var wantValue, gotValue any
	if err := json.Unmarshal(want, &wantValue); err != nil {
		t.Fatalf("decode expected JSON: %v", err)
	}
	if err := json.Unmarshal(got, &gotValue); err != nil {
		t.Fatalf("decode actual JSON: %v", err)
	}
	if !reflect.DeepEqual(wantValue, gotValue) {
		t.Fatalf("JSON mismatch at %s", firstJSONDiff("$", wantValue, gotValue))
	}
}

func firstJSONDiff(path string, want, got any) string {
	switch w := want.(type) {
	case map[string]any:
		g, ok := got.(map[string]any)
		if !ok {
			return path + " (want object, got " + reflect.TypeOf(got).String() + ")"
		}
		for k, wv := range w {
			gv, exists := g[k]
			if !exists {
				return path + "." + k + " (missing in got)"
			}
			if d := firstJSONDiff(path+"."+k, wv, gv); d != "" {
				return d
			}
		}
		for k := range g {
			if _, exists := w[k]; !exists {
				return path + "." + k + " (extra in got)"
			}
		}
	case []any:
		g, ok := got.([]any)
		if !ok {
			return path + " (want array, got non-array)"
		}
		if len(w) != len(g) {
			return path + " (array len want != got)"
		}
		for i := range w {
			if d := firstJSONDiff(path+"["+string(rune('0'+i%10))+"]", w[i], g[i]); d != "" {
				return d
			}
		}
	default:
		if !reflect.DeepEqual(want, got) {
			wb, _ := json.Marshal(want)
			gb, _ := json.Marshal(got)
			return path + " (want=" + string(wb) + ", got=" + string(gb) + ")"
		}
	}
	return ""
}

func jsonObjectField(t *testing.T, raw json.RawMessage, name string) json.RawMessage {
	t.Helper()
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(raw, &obj); err != nil {
		t.Fatalf("decode JSON object: %v", err)
	}
	field, ok := obj[name]
	if !ok {
		t.Fatalf("field %q missing from %s", name, raw)
	}
	return field
}

func TestRestoreRoundTrip(t *testing.T) {
	golden := loadGolden(t)

	var snapshot engine.Snapshot
	if err := json.Unmarshal(golden.Snapshot, &snapshot); err != nil {
		t.Fatalf("decode snapshot into engine.Snapshot: %v", err)
	}
	if snapshot.V != 1 {
		t.Fatalf("snapshot version = %d, want 1", snapshot.V)
	}
	assertJSONEq(t, golden.State, mustMarshal(t, snapshot.State))

	restored, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	gotState := mustMarshal(t, restored.State())
	assertJSONEq(t, golden.State, gotState)

	for _, name := range []string{
		"regulation", "faultCatalog", "vehiclePool", "weatherSpeeds", "shiftOperators", "partsStock",
	} {
		assertJSONEq(t, jsonObjectField(t, golden.State, name), jsonObjectField(t, gotState, name))
	}
}

func TestRestoreTypedFields(t *testing.T) {
	golden := loadGolden(t)
	restored, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	state := restored.State()

	if state.Regulation.SlaMinutes != 15 || state.Regulation.ReplySec != 180 {
		t.Errorf("regulation = %+v, want slaMinutes=15 replySec=180", state.Regulation)
	}
	if state.WeatherSpeeds.PedestrianKmH != 5 || state.WeatherSpeeds.TunnelVehicleKmH != 40 {
		t.Errorf("weatherSpeeds = %+v, want 5/40", state.WeatherSpeeds)
	}
	if len(state.VehiclePool) != 2 || state.VehiclePool[0].ID != "PARKING_1" || state.VehiclePool[1].ID != "PARKING_2" {
		t.Errorf("vehiclePool = %+v, want two SVO parkings", state.VehiclePool)
	}
	if state.FaultCatalog.Overrides == nil || len(state.FaultCatalog.Custom) != 0 {
		t.Errorf("faultCatalog = %+v, want empty overrides and custom", state.FaultCatalog)
	}
	if state.PartsStock == nil {
		t.Error("partsStock is nil, want decoded stock")
	}
	if state.ShiftOperators == nil || *state.ShiftOperators != (engine.ShiftOperatorsState{}) {
		t.Errorf("shiftOperators = %+v, want empty operators", state.ShiftOperators)
	}
}

func TestRestoreDoesNotAliasInput(t *testing.T) {
	golden := loadGolden(t)
	input := append([]byte(nil), golden.Snapshot...)
	restored, err := engine.Restore(input)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	before := mustMarshal(t, restored.State())
	for i := range input {
		input[i] = ' '
	}
	assertJSONEq(t, before, mustMarshal(t, restored.State()))
}

func TestRestoreRejectsBadSnapshots(t *testing.T) {
	for _, tc := range []struct {
		name string
		raw  string
	}{
		{"version 2", `{"v":2,"state":{}}`},
		{"version 0", `{"v":0,"state":{}}`},
		{"missing version", `{"state":{}}`},
		{"invalid JSON", `{"v":`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := engine.Restore([]byte(tc.raw)); err == nil {
				t.Fatalf("Restore(%s) succeeded, want error", tc.raw)
			}
		})
	}
}

func TestCommandTypeConstants(t *testing.T) {
	all := []engine.CommandType{
		engine.CmdSetShiftOperator, engine.CmdCreateCall, engine.CmdGPSFix, engine.CmdGPSClear,
		engine.CmdSetLiveWorker, engine.CmdAddFaultType, engine.CmdSubmitRequest, engine.CmdRejectRequest,
		engine.CmdCancelCall, engine.CmdPromoteAOG, engine.CmdSetPriority, engine.CmdRespond,
		engine.CmdWithdraw, engine.CmdUnassign, engine.CmdManualAssign, engine.CmdApproveCrew,
		engine.CmdCascadeDecision, engine.CmdUpdateWorker, engine.CmdMoveWorker, engine.CmdToggleWorkerMovementPause,
		engine.CmdAdjustTaskTimer, engine.CmdVehicleGPSFix, engine.CmdAircraftGPSFix, engine.CmdConfigureShift,
		engine.CmdSetVehiclePark, engine.CmdAddWorker, engine.CmdRemoveWorker, engine.CmdPlacePhantom,
		engine.CmdRemovePhantom, engine.CmdSetRegulation, engine.CmdSetFaultCatalog, engine.CmdAddFault,
		engine.CmdRemoveFault, engine.CmdResetFaultCatalog, engine.CmdArrivedOnSite, engine.CmdFinishWork,
		engine.CmdApproveCompletion, engine.CmdRejectCompletion, engine.CmdSetPartsStock, engine.CmdSetTaskRequiredCrew,
		engine.CmdRunScenario, engine.CmdSetWeather, engine.CmdAddClosure, engine.CmdClearClosure,
		engine.CmdCloseOnRoute, engine.CmdDeclareEmergency, engine.CmdClearEmergency, engine.CmdEmergencyAck,
		engine.CmdMCCFinding, engine.CmdMCCDecision, engine.CmdSetSpeed, engine.CmdSetPaused,
		engine.CmdSetManualAck, engine.CmdSetAirfield,
	}
	seen := make(map[engine.CommandType]bool, len(all))
	for _, command := range all {
		if command == "" {
			t.Fatal("empty command type")
		}
		if seen[command] {
			t.Fatalf("duplicate command type %q", command)
		}
		seen[command] = true
	}
	if len(seen) != 54 {
		t.Fatalf("got %d unique command types, want 54", len(seen))
	}
	for command, value := range map[engine.CommandType]string{
		engine.CmdSetShiftOperator: "SET_SHIFT_OPERATOR",
		engine.CmdGPSFix:           "GPS_FIX",
		engine.CmdMCCDecision:      "MCC_DECISION",
		engine.CmdSetAirfield:      "SET_AIRFIELD",
	} {
		if string(command) != value {
			t.Errorf("command %q, want %q", command, value)
		}
	}
}

func mustMarshal(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal JSON: %v", err)
	}
	return raw
}
