package engine

import (
	"encoding/json"
	"testing"
)

func TestCustomDijkstraDetoursAroundClosedRoad(t *testing.T) {
	e := newEngine(Snapshot{State: State{AirfieldMode: "CUSTOM"}})
	elements := []AirportElement{
		{ID: "A", Kind: "DUTY_STATION", Label: "A", X: 10, Y: 50},
		{ID: "B", Kind: "STAND", Label: "B", X: 90, Y: 50},
		{ID: "C", Kind: "ROAD", Label: "C", X: 50, Y: 10},
	}
	closedTrue := true
	connections := []AirportConnection{
		{ID: "direct", From: "A", To: "B", Kind: "ROAD", Closed: &closedTrue},
		{ID: "detour1", From: "A", To: "C", Kind: "ROAD"},
		{ID: "detour2", From: "C", To: "B", Kind: "ROAD"},
	}
	e.setAirfield("CUSTOM", elements, connections)

	pts, distM := e.routeToPoint(Point{X: 10, Y: 50}, Point{X: 90, Y: 50}, true)
	if len(pts) < 3 {
		t.Fatalf("expected detour waypoints via C, got %v", pts)
	}
	foundC := false
	for _, p := range pts {
		if p.X == 50 && p.Y == 10 {
			foundC = true
			break
		}
	}
	if !foundC {
		t.Fatalf("expected path to pass through C(50,10), got %v", pts)
	}
	if distM <= 80.0/100.0*e.mapSpanM() {
		t.Fatalf("expected detour distance > direct distance, got %v", distM)
	}
}

func TestSVORouteUsesGraphWaypoints(t *testing.T) {
	e := newEngine(Snapshot{State: State{AirfieldMode: "SVO"}})
	st, ok := e.findStand("STAND_101")
	if !ok {
		st = BuiltinStands("SVO")[0]
	}
	pts, distM := e.routeToPoint(Point{X: 10, Y: 10}, Point{X: st.X, Y: st.Y}, true)
	if len(pts) < 3 {
		t.Fatalf("expected SVO graph route with >= 3 waypoints, got %d (%v)", len(pts), pts)
	}
	if distM <= 0 {
		t.Fatalf("expected positive distance, got %v", distM)
	}
}

func TestAutoDispatchAlgorithms(t *testing.T) {
	algorithms := []string{"GLOBAL", "GREEDY", "DIRECT", "ZONE", "FIFO"}
	for _, alg := range algorithms {
		t.Run(alg, func(t *testing.T) {
			e := newEngine(Snapshot{State: State{
				AirfieldMode: "SVO",
				Workers: []Worker{
					{ID: "W-1", Name: "Иванов", CategoryCode: "B1", Status: "FREE_STATIONARY", X: 20, Y: 20, BaseID: "FAC-1"},
					{ID: "W-2", Name: "Петров", CategoryCode: "B1", Status: "FREE_STATIONARY", X: 80, Y: 80, BaseID: "FAC-2"},
				},
			}})
			regPayload, _ := json.Marshal(map[string]any{
				"regulation": map[string]any{
					"dispatchMode": "AUTO",
					"algorithm":    alg,
				},
			})
			if err := e.Dispatch(Command{Type: CmdSetRegulation, Payload: regPayload}); err != nil {
				t.Fatalf("SET_REGULATION(%s): %v", alg, err)
			}
			callPayload, _ := json.Marshal(map[string]any{
				"task": map[string]any{
					"id":           "T-ALG-1",
					"standId":      "STAND_101",
					"standLabel":   "101",
					"categoryCode": "B1",
					"priority":     "URGENT",
				},
			})
			if err := e.Dispatch(Command{Type: CmdCreateCall, Payload: callPayload}); err != nil {
				t.Fatalf("CREATE_CALL(%s): %v", alg, err)
			}
			st := e.State()
			var task *OtoTask
			for i := range st.Tasks {
				if st.Tasks[i].ID == "T-ALG-1" {
					task = &st.Tasks[i]
					break
				}
			}
			if task == nil {
				t.Fatalf("task not found")
			}
			if task.Status != "DISPATCHED" || len(task.Crew) == 0 {
				t.Fatalf("algorithm %s: expected DISPATCHED with crew, got status=%s crew=%d", alg, task.Status, len(task.Crew))
			}
		})
	}
}

func TestAutoModeSkipsCloseApproval(t *testing.T) {
	e := newEngine(Snapshot{State: State{
		AirfieldMode: "SVO",
		Regulation: Regulation{
			DispatchMode:         "AUTO",
			RequireCloseApproval: true,
		},
		Tasks: []OtoTask{
			{ID: "T-AUTO-CLOSE", StandID: "STAND_101", StandLabel: "101", Status: "WORKING"},
		},
	}})
	payload, _ := json.Marshal(map[string]any{"taskId": "T-AUTO-CLOSE"})
	if err := e.Dispatch(Command{Type: CmdFinishWork, Payload: payload}); err != nil {
		t.Fatalf("CmdFinishWork: %v", err)
	}
	st := e.State()
	var found *OtoTask
	for i := range st.AllHistoricalTasks {
		if st.AllHistoricalTasks[i].ID == "T-AUTO-CLOSE" {
			found = &st.AllHistoricalTasks[i]
			break
		}
	}
	if found == nil || found.Status != "COMPLETED" {
		t.Fatalf("expected COMPLETED directly in AUTO mode, got %+v", found)
	}
}
