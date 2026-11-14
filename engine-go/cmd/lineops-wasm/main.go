//go:build js && wasm

package main

import (
	"encoding/json"
	"syscall/js"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

func main() {
	c := make(chan struct{}, 0)

	engineObj := js.Global().Get("Object").New()
	engineObj.Set("version", js.FuncOf(version))
	engineObj.Set("plan", js.FuncOf(plan))
	engineObj.Set("eta", js.FuncOf(eta))
	engineObj.Set("stands", js.FuncOf(stands))

	js.Global().Set("LineOpsEngineGo", engineObj)

	<-c
}

func version(_ js.Value, _ []js.Value) any {
	return "LineOps Engine Go (WebAssembly 1.0)"
}

func stands(_ js.Value, _ []js.Value) any {
	stands := core.SVO.StandIDs()
	out, err := json.Marshal(stands)
	if err != nil {
		return "[]"
	}
	return string(out)
}

func eta(_ js.Value, args []js.Value) any {
	if len(args) < 5 {
		return `{"error":"требуется 5 аргументов: x, y, standId, hasVehicle, weather"}`
	}
	x := args[0].Float()
	y := args[1].Float()
	standID := args[2].String()
	hasVehicle := args[3].Bool()
	weather := core.WeatherMode(args[4].String())

	w := &core.Worker{
		ID:         "WASM_WORKER",
		Position:   core.Point{X: x, Y: y},
		HasVehicle: hasVehicle,
	}
	res := core.SVO.WorkerETA(w, standID, weather)
	out, err := json.Marshal(res)
	if err != nil {
		return `{"error":"marshal"}`
	}
	return string(out)
}

func plan(_ js.Value, args []js.Value) any {
	if len(args) < 3 {
		return `{"error":"требуется 3 аргумента: tasksJSON, workersJSON, weather"}`
	}
	tasksJSON := args[0].String()
	workersJSON := args[1].String()
	weather := core.WeatherMode(args[2].String())

	var tasks []*core.OtoTask
	if err := json.Unmarshal([]byte(tasksJSON), &tasks); err != nil {
		return `{"error":"invalid tasks JSON"}`
	}

	var workers []*core.Worker
	if err := json.Unmarshal([]byte(workersJSON), &workers); err != nil {
		return `{"error":"invalid workers JSON"}`
	}

	p := core.ComputeDispatchPlan(tasks, workers, core.PlanOptions{
		Weather: weather,
	})

	out, err := json.Marshal(p)
	if err != nil {
		return `{"error":"marshal plan"}`
	}
	return string(out)
}
