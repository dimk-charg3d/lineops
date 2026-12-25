package engine

import (
	"encoding/json"
	"fmt"
)

// Restore decodes a TS EngineSnapshot (the frontend's ShiftEngine.snapshot())
// and validates its version. The caller's buffer is copied before decoding:
// json.RawMessage fields alias the input, so the engine must not share it.
func Restore(raw []byte) (*Engine, error) {
	input := append([]byte(nil), raw...)

	var snapshot Snapshot
	if err := json.Unmarshal(input, &snapshot); err != nil {
		return nil, fmt.Errorf("engine: decode snapshot: %w", err)
	}
	if snapshot.V != SnapshotVersion {
		return nil, fmt.Errorf("engine: unsupported snapshot version %d, want %d", snapshot.V, SnapshotVersion)
	}
	// Restore regulation like ShiftEngine.restore(): absent -> defaults,
	// present -> normalized partial with defaults for missing keys.
	var head struct {
		State struct {
			Regulation json.RawMessage `json:"regulation"`
		} `json:"state"`
	}
	if json.Unmarshal(input, &head) == nil {
		if len(head.State.Regulation) == 0 || string(head.State.Regulation) == "null" {
			snapshot.State.Regulation = defaultRegulation()
		} else {
			var src map[string]any
			if json.Unmarshal(head.State.Regulation, &src) == nil {
				snapshot.State.Regulation = normalizeRegulationMap(src)
			}
		}
	}
	return newEngine(snapshot), nil
}
