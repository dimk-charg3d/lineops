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
)

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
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
	dbPath := flag.String("db", envOr("LINEOPS_DB", "data/lineops.db"), "файл SQLite (:memory: для тестов)")
	// Deprecated: accounts live in the users table of -db. The flag is accepted
	// but ignored so existing launch scripts keep working; no users.json file
	// is read or written. scripts/go-smoke.sh is owned by a later task and may
	// still pass -users, which must not break this task's live smoke run.
	_ = flag.String("users", "", "deprecated: ignored, accounts are stored in SQLite")
	staticDir := flag.String("static", envOr("LINEOPS_STATIC", "dist"), "каталог собранного SPA")
	snapshotPath := flag.String("snapshot", os.Getenv("LINEOPS_SNAPSHOT"), "JSON ShiftEngine snapshot (по умолчанию минимальный v1)")
	prod := flag.Bool("prod", os.Getenv("NODE_ENV") == "production", "production-режим: случайные пароли при первом старте")
	trustedProxies := flag.String("trusted-proxies", os.Getenv("LINEOPS_TRUSTED_PROXIES"), "CIDR доверенных прокси (через запятую), которым можно доверять X-Forwarded-For")
	flag.Parse()

	if err := mkdirParent(*dbPath); err != nil {
		log.Fatalf("sqlite directory: %v", err)
	}
	st, err := store.OpenSQLite(*dbPath)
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

	rooms := hub.NewRoomManager()
	handler := httpapi.NewRouter(httpapi.Deps{
		Users:          st,
		Store:          st,
		Rooms:          rooms,
		Secret:         secret,
		Snapshot:       snapshot,
		StaticDir:      *staticDir,
		TrustedProxies: splitCIDRs(*trustedProxies),
		Logger:         log.Default(),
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
