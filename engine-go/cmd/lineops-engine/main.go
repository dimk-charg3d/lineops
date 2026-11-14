// lineops-engine — ядро LineOps на Go: смена ОТО на графе Шереметьево из OpenStreetMap,
// глобальное назначение бригад венгерским алгоритмом, HTTP API и WebSocket.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
	"github.com/dimk-charg3d/lineops/engine-go/pkg/engine"
	"github.com/dimk-charg3d/lineops/engine-go/pkg/server"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8092", "адрес HTTP и WebSocket")
	speed := flag.Float64("speed", 5, "ускорение времени смены")
	b1 := flag.Int("b1", 22, "механиков B1 на смене")
	b2 := flag.Int("b2", 12, "авиоников B2 на смене")
	catA := flag.Int("a", 6, "техников A на смене")
	vehicles := flag.Int("vehicles", 20, "сколько сотрудников со служебной машиной")
	cors := flag.String("cors", "", "Access-Control-Allow-Origin для браузерных клиентов (пусто — без CORS)")
	layout := flag.String("layout", "", "путь к JSON-файлу графа аэродрома (пусто — встроенный UUEE Шереметьево)")
	version := flag.Bool("version", false, "показать версию и выйти")
	flag.Parse()
	if *version {
		fmt.Println(server.Version)
		return
	}

	g := core.SVO
	if *layout != "" {
		loaded, err := core.LoadGraphFromFile(*layout)
		if err != nil {
			log.Fatalf("ошибка загрузки аэродрома из %s: %v", *layout, err)
		}
		g = loaded
	}

	// Смена с 06:00 по Москве, как у TS-ядра
	msk := time.FixedZone("MSK", 3*3600)
	now := time.Now().In(msk)
	eng := engine.New(g, time.Date(now.Year(), now.Month(), now.Day(), 6, 0, 0, 0, msk))
	if err := eng.SetSpeed(*speed); err != nil {
		log.Fatalf("-speed: %v", err)
	}
	for _, w := range DemoShift(g, *b1, *b2, *catA, *vehicles) {
		if err := eng.AddWorker(w); err != nil {
			log.Fatal(err)
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := server.New(eng, *cors).Run(ctx, *addr); err != nil {
		log.Fatal(err)
	}
	log.Println("остановлено")
}

// DemoShift сотрудники по базам смены (ПТО, автопарки, ангары) по кругу;
// vehicles машин распределены равномерно по всей смене
func DemoShift(g *core.AirfieldGraph, b1, b2, catA, vehicles int) []core.Worker {
	bases := g.Data.Facilities
	total := b1 + b2 + catA
	var out []core.Worker
	add := func(cat core.CategoryCode, n int, name string) {
		for i := 0; i < n; i++ {
			b := bases[len(out)%len(bases)]
			k := len(out)
			out = append(out, core.Worker{
				ID:           fmt.Sprintf("%s-%02d", cat, i+1),
				Name:         fmt.Sprintf("%s %d", name, i+1),
				CategoryCode: cat,
				Status:       core.StatusAvailable,
				Position:     core.Point{X: b.X, Y: b.Y},
				BaseID:       b.ID,
				HasVehicle:   total > 0 && (k+1)*vehicles/total > k*vehicles/total,
			})
		}
	}
	add(core.CatB1, b1, "Механик")
	add(core.CatB2, b2, "Авионик")
	add(core.CatA, catA, "Техник")
	return out
}
