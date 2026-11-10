// Package main — нативный рабочий стол диспетчера LineOps на базе Wails (Go + OS Webview).
// Объединяет высокопроизводительное Go-ядро, потоковый журнал телеметрии и собранный React интерфейс.
package main

import (
	"context"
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

// App контекст десктопного приложения Wails
type App struct {
	ctx    context.Context
	eng    *engine.ShiftEngine
	server *server.Server
}

// NewApp инициализирует приложение
func NewApp() *App {
	g := core.SVO
	msk := time.FixedZone("MSK", 3*3600)
	now := time.Now().In(msk)
	eng := engine.New(g, time.Date(now.Year(), now.Month(), now.Day(), 6, 0, 0, 0, msk))
	srv := server.New(eng, "*")
	return &App{eng: eng, server: srv}
}

// Startup вызывается Wails при старте окна
func (a *App) Startup(ctx context.Context) {
	a.ctx = ctx
	go func() {
		addr := "127.0.0.1:8090"
		if env := os.Getenv("LINEOPS_PORT"); env != "" {
			addr = "127.0.0.1:" + env
		}
		if err := a.server.Run(ctx, addr); err != nil {
			log.Printf("LineOps embedded server завершился: %v", err)
		}
	}()
}

func main() {
	app := NewApp()
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	app.Startup(ctx)
	fmt.Println("LineOps Go Desktop Runtime инициализирован (Wails compatibility layer).")
	<-ctx.Done()
}
