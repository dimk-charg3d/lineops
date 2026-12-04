package engine_test

import (
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

type commandParityDoc struct {
	Cases []struct {
		Name            string          `json:"name"`
		StartClockMs    int64           `json:"startClockMs"`
		InitialSnapshot json.RawMessage `json:"initialSnapshot"`
		Steps           []struct {
			Cmd            json.RawMessage `json:"cmd"`
			AdvanceSec     float64         `json:"advanceSec"`
			AdvanceClockMs int64           `json:"advanceClockMs"`
		} `json:"steps"`
		Expected struct {
			AirfieldMode  string  `json:"airfieldMode"`
			SimClockSec   float64 `json:"simClockSec"`
			IsPaused      bool    `json:"isPaused"`
			PhantomsCount int     `json:"phantomsCount"`
			Tasks         []struct {
				ID       string `json:"id"`
				Status   string `json:"status"`
				Priority string `json:"priority"`
				Closure  string `json:"closure"`
			} `json:"tasks"`
			DeferredMel []string `json:"deferredMel"`
			Workers     []struct {
				ID     string `json:"id"`
				Status string `json:"status"`
			} `json:"workers"`
		} `json:"expected"`
	} `json:"cases"`
}

func TestCommandParityWithTS(t *testing.T) {
	raw, err := os.ReadFile("testdata/command_parity.json")
	if err != nil {
		t.Fatalf("read command_parity.json: %v", err)
	}
	var doc commandParityDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("decode command_parity.json: %v", err)
	}
	if len(doc.Cases) == 0 {
		t.Fatal("command_parity.json has no cases")
	}

	for _, tc := range doc.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			eng, err := engine.Restore(tc.InitialSnapshot)
			if err != nil {
				t.Fatalf("Restore: %v", err)
			}
			clockMs := tc.StartClockMs
			_ = eng.SetOptions(engine.Options{
				Now: func() time.Time { return time.UnixMilli(clockMs) },
			})
			for i, step := range tc.Steps {
				clockMs += step.AdvanceClockMs
				if len(step.Cmd) > 0 && string(step.Cmd) != "null" {
					cmd, err := engine.DecodeCommand(step.Cmd)
					if err != nil {
						t.Fatalf("step %d DecodeCommand: %v", i, err)
					}
					if err := eng.Dispatch(cmd); err != nil {
						t.Fatalf("step %d Dispatch(%s): %v", i, cmd.Type, err)
					}
				}
				if step.AdvanceSec > 0 {
					eng.Advance(step.AdvanceSec)
				}
			}

			got := eng.State()
			if got.AirfieldMode != tc.Expected.AirfieldMode {
				t.Fatalf("airfieldMode = %q, want %q", got.AirfieldMode, tc.Expected.AirfieldMode)
			}
			if got.SimClockSec != tc.Expected.SimClockSec {
				t.Fatalf("simClockSec = %v, want %v", got.SimClockSec, tc.Expected.SimClockSec)
			}
			if got.IsPaused != tc.Expected.IsPaused {
				t.Fatalf("isPaused = %v, want %v", got.IsPaused, tc.Expected.IsPaused)
			}
			if len(got.Phantoms) != tc.Expected.PhantomsCount {
				t.Fatalf("phantoms = %d, want %d", len(got.Phantoms), tc.Expected.PhantomsCount)
			}
			if len(got.Tasks) != len(tc.Expected.Tasks) {
				t.Fatalf("tasks len = %d, want %d", len(got.Tasks), len(tc.Expected.Tasks))
			}
			for i, wantTask := range tc.Expected.Tasks {
				gt := got.Tasks[i]
				if gt.ID != wantTask.ID || gt.Status != wantTask.Status || gt.Priority != wantTask.Priority || gt.Closure != wantTask.Closure {
					t.Fatalf("task[%d] = (%s,%s,%s,%s), want (%s,%s,%s,%s)", i, gt.ID, gt.Status, gt.Priority, gt.Closure, wantTask.ID, wantTask.Status, wantTask.Priority, wantTask.Closure)
				}
			}
			for _, wantW := range tc.Expected.Workers {
				found := false
				for _, gw := range got.Workers {
					if gw.ID == wantW.ID {
						found = true
						if gw.Status != wantW.Status {
							t.Fatalf("worker %s status = %q, want %q", gw.ID, gw.Status, wantW.Status)
						}
					}
				}
				if !found {
					t.Fatalf("worker %s missing", wantW.ID)
				}
			}
		})
	}
}
