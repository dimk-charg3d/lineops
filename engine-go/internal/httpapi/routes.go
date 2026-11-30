package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// --- middleware -----------------------------------------------------------

type requestIDKey struct{}

func requestID(r *http.Request) string {
	if id, ok := r.Context().Value(requestIDKey{}).(string); ok {
		return id
	}
	return ""
}

func withRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get("X-Request-Id")
		if !requestIDOK.MatchString(id) {
			id = hex.EncodeToString(randomBytes(8))
		}
		w.Header().Set("X-Request-Id", id)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), requestIDKey{}, id)))
	})
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, PATCH, OPTIONS")
		h.Set("Access-Control-Allow-Headers", "Content-Type, Authorization, x-room, x-request-id")
		h.Set("Cache-Control", "no-store")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func withRecovery(logger *log.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				logger.Printf("http panic requestId=%s: %v", requestID(r), v)
				writeError(w, r, http.StatusInternalServerError, "internal")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func withMetrics(m *metrics, mux *http.ServeMux, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK, reqID: requestID(r)}
		next.ServeHTTP(rec, r)
		m.observe(r.Method, routeLabel(mux, r), rec.status)
	})
}

// routeLabel uses ServeMux's matched pattern, never the raw URL path: an
// attacker-controlled path must not create an unbounded metric series.
func routeLabel(mux *http.ServeMux, r *http.Request) string {
	_, pattern := mux.Handler(r)
	switch pattern {
	case "":
		return "unmatched"
	case "/":
		return "SPA"
	case "/api/":
		return "unmatched"
	default:
		return pattern
	}
}

// statusRecorder keeps the response status for metrics while preserving the
// interfaces gorilla/websocket needs to upgrade /ws through the middleware.
type statusRecorder struct {
	http.ResponseWriter
	status int
	reqID  string
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(p []byte) (int, error) {
	return s.ResponseWriter.Write(p)
}

func (s *statusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (s *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	h, ok := s.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, http.ErrNotSupported
	}
	conn, buf, err := h.Hijack()
	if err == nil {
		s.status = http.StatusSwitchingProtocols
		// gorilla writes the 101 handshake straight to the hijacked
		// connection, bypassing w.Header(). Inject the id into those raw
		// bytes so even the upgrade response carries X-Request-Id.
		return &handshakeIDConn{Conn: conn, id: s.reqID}, buf, nil
	}
	return conn, buf, err
}

type handshakeIDConn struct {
	net.Conn
	id    string
	first bool
}

func (c *handshakeIDConn) Write(p []byte) (int, error) {
	if !c.first {
		c.first = true
		if i := bytes.Index(p, []byte("\r\n\r\n")); i >= 0 {
			withID := make([]byte, 0, len(p)+64)
			// p[i:i+2] is the CRLF ending the previous header; p[i+2:]
			// keeps the original terminating blank line. Inserting before
			// p[i] would leave an extra CRLF that strict WS clients reject.
			withID = append(withID, p[:i+2]...)
			withID = append(withID, "X-Request-Id: "...)
			withID = append(withID, c.id...)
			withID = append(withID, "\r\n"...)
			withID = append(withID, p[i+2:]...)
			if _, err := c.Conn.Write(withID); err != nil {
				return 0, err
			}
			return len(p), nil
		}
	}
	return c.Conn.Write(p)
}

// --- static SPA fallback --------------------------------------------------

func (d *deps) static(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeError(w, r, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	index := filepath.Join(d.StaticDir, "index.html")
	if r.URL.Path == "/" || !strings.Contains(filepath.Base(r.URL.Path), ".") {
		serveFile(w, r, index)
		return
	}
	rel := strings.TrimPrefix(r.URL.Path, "/")
	clean := filepath.Clean(rel)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	path := filepath.Join(d.StaticDir, clean)
	if info, err := os.Stat(path); err == nil && !info.IsDir() {
		serveFile(w, r, path)
		return
	}
	serveFile(w, r, index)
}

func serveFile(w http.ResponseWriter, r *http.Request, path string) {
	if info, err := os.Stat(path); err != nil || info.IsDir() {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	http.ServeFile(w, r, path)
}

// --- metrics --------------------------------------------------------------

type metrics struct {
	mu       sync.Mutex
	started  time.Time
	now      func() time.Time
	requests map[string]int64
}

func newMetrics(now func() time.Time) *metrics {
	return &metrics{started: now(), now: now, requests: map[string]int64{}}
}

func (m *metrics) uptime() time.Duration { return m.now().Sub(m.started) }

func (m *metrics) observe(method, route string, status int) {
	key := fmt.Sprintf("%s\x00%s\x00%d", method, route, status)
	m.mu.Lock()
	m.requests[key]++
	m.mu.Unlock()
}

func (m *metrics) render() string {
	m.mu.Lock()
	counts := make(map[string]int64, len(m.requests))
	for k, v := range m.requests {
		counts[k] = v
	}
	m.mu.Unlock()
	keys := make([]string, 0, len(counts))
	for k := range counts {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	b.WriteString("# HELP lineops_http_requests_total HTTP-запросы\n")
	b.WriteString("# TYPE lineops_http_requests_total counter\n")
	for _, key := range keys {
		parts := strings.Split(key, "\x00")
		fmt.Fprintf(&b, "lineops_http_requests_total{method=%s,route=%s,status=%q} %d\n",
			strconv.Quote(parts[0]), strconv.Quote(parts[1]), parts[2], counts[key])
	}
	uptime := int64(m.uptime().Seconds())
	b.WriteString("# HELP lineops_uptime_seconds Время работы процесса\n")
	b.WriteString("# TYPE lineops_uptime_seconds gauge\n")
	fmt.Fprintf(&b, "lineops_uptime_seconds %d\n", uptime)
	return b.String()
}

func (d *deps) metricsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, d.metrics.render())
}

func randomBytes(n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return b
}
