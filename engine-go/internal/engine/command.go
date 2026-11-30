package engine

import (
	"encoding/json"
	"fmt"
	"math"
)

// Command is one EngineCommand wire envelope from src/engine/types.ts.
type Command struct {
	Type    CommandType     `json:"type"`
	Payload json.RawMessage `json:"-"`
}

// DecodeCommand parses an EngineCommand JSON object.
func DecodeCommand(raw []byte) (Command, error) {
	var head struct {
		Type CommandType `json:"type"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return Command{}, fmt.Errorf("bad_json")
	}
	if head.Type == "" {
		return Command{}, fmt.Errorf("unknown_command")
	}
	return Command{Type: head.Type, Payload: append([]byte(nil), raw...)}, nil
}

// Dispatch executes a single EngineCommand on the engine state.
func (e *Engine) Dispatch(cmd Command) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.dispatchLocked(cmd)
}

func (e *Engine) dispatchLocked(cmd Command) error {
	switch cmd.Type {
	case CmdSetSpeed:
		var p struct {
			Speed float64 `json:"speed"`
		}
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return fmt.Errorf("bad_json")
		}
		e.snapshot.State.SimSpeed = math.Max(0, math.Min(100, p.Speed))
		e.touch()
		return nil
	case CmdSetPaused:
		var p struct {
			Paused bool `json:"paused"`
		}
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return fmt.Errorf("bad_json")
		}
		e.snapshot.State.IsPaused = p.Paused
		e.touch()
		return nil
	default:
		return fmt.Errorf("unknown_command")
	}
}
