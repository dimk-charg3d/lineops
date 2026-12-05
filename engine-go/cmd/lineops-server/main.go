// lineops-server — живой HTTP/WS-сервер LineOps на Go. Первый вертикальный срез:
// health, login/register, rooms, rooms/close, metrics, /ws и SPA-фолбэк.
// Остановка по SIGTERM/SIGINT закрывает слушателя, смены и базу.
package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/httpapi"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
	"github.com/dimk-charg3d/lineops/engine-go/internal/telegram"
)

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// productionMode turns on the production bootstrap (random passwords instead
// of the public "demo" default). LINEOPS_PROD is the Go-native switch; NODE_ENV
// stays as a fallback for older launch scripts and local .env files.
func productionMode() bool {
	return os.Getenv("LINEOPS_PROD") == "1" || os.Getenv("NODE_ENV") == "production"
}

// splitCIDRs parses a comma-separated proxy CIDR list. Empty means that no
// X-Forwarded-For header is trusted.
func splitCIDRs(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if cidr := strings.TrimSpace(part); cidr != "" {
			out = append(out, cidr)
		}
	}
	return out
}

func mkdirParent(path string) error {
	if path == "" || path == ":memory:" {
		return nil
	}
	return os.MkdirAll(filepath.Dir(path), 0o755)
}

func main() {
	port := envOr("LINEOPS_PORT", "8787")
	if port[0] != ':' {
		port = ":" + port
	}
	addr := flag.String("addr", port, "адрес HTTP и WebSocket")
	dbTarget := envOr("DATABASE_URL", envOr("LINEOPS_DB", "data/lineops.db"))
	dbPath := flag.String("db", dbTarget, "файл SQLite (:memory:) или postgres:// DSN")
	// Deprecated compatibility flag: accounts live in the users table of -db.
	// The value is ignored (no users.json file is read or written), so older
	// launch commands that still pass -users keep working unchanged.
	_ = flag.String("users", "", "deprecated: ignored, accounts are stored in SQLite")
	staticDir := flag.String("static", envOr("LINEOPS_STATIC", "dist"), "каталог собранного SPA")
	snapshotPath := flag.String("snapshot", os.Getenv("LINEOPS_SNAPSHOT"), "JSON ShiftEngine snapshot (по умолчанию полный v1)")
	prod := flag.Bool("prod", productionMode(), "production-режим: случайные пароли при первом старте")
	trustedProxies := flag.String("trusted-proxies", os.Getenv("LINEOPS_TRUSTED_PROXIES"), "CIDR доверенных прокси (через запятую), которым можно доверять X-Forwarded-For")
	flag.Parse()

	if !strings.HasPrefix(*dbPath, "postgres://") && !strings.HasPrefix(*dbPath, "postgresql://") {
		if err := mkdirParent(*dbPath); err != nil {
			log.Fatalf("sqlite directory: %v", err)
		}
	}
	st, err := store.Open(*dbPath)
	if err != nil {
		log.Fatalf("store: %v", err)
	}
	if err := httpapi.BootstrapUsers(st, *prod, log.Default()); err != nil {
		_ = st.Close()
		log.Fatalf("bootstrap users: %v", err)
	}

	snapshot := []byte(httpapi.DefaultSnapshot)
	if *snapshotPath != "" {
		snapshot, err = os.ReadFile(*snapshotPath)
		if err != nil {
			_ = st.Close()
			log.Fatalf("snapshot: %v", err)
		}
	}
	secret := []byte(os.Getenv("LINEOPS_JWT_SECRET"))

	runtimeCfg := httpapi.RuntimeFromEnv()
	// LINEOPS_TEST_TICK: differential driver owns the clock and calls /api/test/tick.
	// TickEvery stays 100 ms so each explicit Tick() advances the same 0.1 s as Node.
	manualTick := os.Getenv("LINEOPS_TEST_TICK") == "1"
	rooms := hub.NewRoomManagerWith(hub.Options{MaxRooms: runtimeCfg.MaxRooms, NoClock: manualTick})
	// Node restores live shifts after a restart (server/rooms.mjs restoreAll).
	// A broken room is logged and skipped; the server still starts.
	if err := rooms.RestoreAll(st, snapshot); err != nil {
		log.Printf("restore rooms: %v", err)
	}
	handler := httpapi.NewRouter(httpapi.Deps{
		Users:          st,
		Store:          st,
		Rooms:          rooms,
		Secret:         secret,
		Snapshot:       snapshot,
		StaticDir:      *staticDir,
		TrustedProxies: splitCIDRs(*trustedProxies),
		Logger:         log.Default(),
		Runtime:        runtimeCfg,
		TestTick:       manualTick,
	})
	srv := &http.Server{
		Addr:              *addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		// No WriteTimeout: WebSocket connections are deliberately long-lived.
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	// Оба имени: LineOps.sh/Docker традиционно передают LINEOPS_TELEGRAM_TOKEN,
	// а сам Go-сервер читал TELEGRAM_BOT_TOKEN.
	telegramToken := os.Getenv("TELEGRAM_BOT_TOKEN")
	if telegramToken == "" {
		telegramToken = os.Getenv("LINEOPS_TELEGRAM_TOKEN")
	}
	_ = telegram.Start(ctx, telegram.Config{
		Token:  telegramToken,
		Logger: log.Default(),
	})
	errCh := make(chan error, 1)
	go func() {
		log.Printf("LineOps Copilot server listening on %s (db=%s, static=%s)", *addr, *dbPath, *staticDir)
		errCh <- srv.ListenAndServe()
	}()

	select {
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			rooms.CloseAll()
			_ = st.Close()
			log.Fatalf("listen: %v", err)
		}
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("graceful shutdown: %v", err)
			_ = srv.Close()
		}
		rooms.CloseAll()
		if err := st.Close(); err != nil {
			log.Printf("store close: %v", err)
		}
		log.Println("остановлено")
	}
}
