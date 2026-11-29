package engine

import (
	"encoding/json"
	"fmt"
)

// Engine holds a restored TS-compatible shift state.
type Engine struct {
	snapshot Snapshot
}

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
	return &Engine{snapshot: snapshot}, nil
}

// State returns the restored EngineState (ShiftEngine.getState()).
func (e *Engine) State() State {
	return e.snapshot.State
}
