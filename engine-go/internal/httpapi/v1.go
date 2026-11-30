package httpapi

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

type apiKeyRecord struct {
	ID        string   `json:"id"`
	Label     string   `json:"label"`
	Hash      string   `json:"hash"`
	Scopes    []string `json:"scopes"`
	CreatedAt int64    `json:"createdAt"`
}

type webhookRecord struct {
	ID        string   `json:"id"`
	URL       string   `json:"url"`
	Secret    string   `json:"secret"`
	Events    []string `json:"events"`
	CreatedAt int64    `json:"createdAt"`
}

func (d *deps) loadMetaJSON(key string, dst any) {
	if d.Store == nil {
		return
	}
	raw, err := d.Store.GetMeta(key)
	if err == nil && raw != "" {
		_ = json.Unmarshal([]byte(raw), dst)
	}
}

func (d *deps) saveMetaJSON(key string, src any) error {
	if d.Store == nil {
		return nil
	}
	b, err := json.Marshal(src)
	if err != nil {
		return err
	}
	return d.Store.SetMeta(key, string(b))
}

func (d *deps) v1Auth(w http.ResponseWriter, r *http.Request, allowAPIKey bool) (auth.Claims, bool) {
	tok := tokenFromRequest(r)
	if tok != "" && !strings.HasPrefix(tok, "lops_") {
		claims, err := auth.ParseAccessToken(tok, d.Secret)
		if err == nil && !d.isRevoked(claims.JTI, claims.SID) {
			return claims, true
		}
	}
	if allowAPIKey && strings.HasPrefix(tok, "lops_") {
		parts := strings.SplitN(strings.TrimPrefix(tok, "lops_"), ".", 2)
		if len(parts) == 2 {
			sum := sha256.Sum256([]byte(parts[1]))
			wantHash := hex.EncodeToString(sum[:])
			var keys []apiKeyRecord
			d.loadMetaJSON("integration_keys", &keys)
			for _, k := range keys {
				if k.ID == parts[0] && k.Hash == wantHash {
					room := strings.ToUpper(strings.TrimSpace(r.Header.Get("x-room")))
					return auth.Claims{Role: "INTEGRATION", Login: "key:" + k.ID, Room: room}, true
				}
			}
		}
	}
	writeError(w, r, http.StatusUnauthorized, "unauthorized")
	return auth.Claims{}, false
}

// POST /api/v1/track — strictly authenticated GPS batch endpoint; no silent
// SHIFT_LEAD room creation and no fake vehicle guessing.
func (d *deps) v1Track(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.v1Auth(w, r, true)
	if !ok {
		return
	}
	roomCode := claims.Room
	if roomCode == "" {
		roomCode = strings.ToUpper(strings.TrimSpace(r.Header.Get("x-room")))
	}
	room, ok := d.Rooms.Get(roomCode)
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 256*1024))
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "bad_json")
		return
	}
	var body struct {
		WorkerID string `json:"workerId"`
		Points   []struct {
			WorkerID  string   `json:"workerId"`
			X         *float64 `json:"x"`
			Y         *float64 `json:"y"`
			Lat       *float64 `json:"lat"`
			Lon       *float64 `json:"lon"`
			AccuracyM float64  `json:"accuracyM"`
			Relative  bool     `json:"relative"`
			AtMs      *int64   `json:"atMs"`
		} `json:"points"`
	}
	if json.Unmarshal(raw, &body) != nil {
		writeError(w, r, http.StatusBadRequest, "bad_json")
		return
	}

	applied := 0
	for _, pt := range body.Points {
		wid := pt.WorkerID
		if wid == "" {
			wid = body.WorkerID
		}
		if wid == "" {
			wid = claims.WorkerID
		}
		if wid == "" {
			continue
		}
		var x, y float64
		if pt.X != nil && pt.Y != nil {
			x, y = *pt.X, *pt.Y
		} else if pt.Lat != nil && pt.Lon != nil {
			mapped := engine.LatLonToVDNKHMap(*pt.Lat, *pt.Lon)
			x, y = mapped.X, mapped.Y
		} else {
			continue
		}
		cmdRaw, _ := json.Marshal(map[string]any{
			"type": engine.CmdGPSFix, "workerId": wid,
			"x": x, "y": y, "accuracyM": pt.AccuracyM,
			"relative": pt.Relative, "atMs": pt.AtMs,
		})
		if room.Host.DispatchJSON(cmdRaw) == nil {
			applied++
		}
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "applied": applied})
}

func (d *deps) v1Keys(w http.ResponseWriter, r *http.Request) {
	if _, ok := d.access(w, r); !ok {
		return
	}
	var keys []apiKeyRecord
	d.loadMetaJSON("integration_keys", &keys)
	if r.Method == http.MethodGet {
		items := make([]map[string]any, 0, len(keys))
		for _, k := range keys {
			items = append(items, map[string]any{"id": k.ID, "label": k.Label, "scopes": k.Scopes, "createdAt": k.CreatedAt})
		}
		writeJSON(w, r, http.StatusOK, map[string]any{"items": items})
		return
	}
	var in struct {
		Label  string   `json:"label"`
		Scopes []string `json:"scopes"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&in)
	id := hex.EncodeToString(randomBytes(6))
	secret := base64.RawURLEncoding.EncodeToString(randomBytes(24))
	sum := sha256.Sum256([]byte(secret))
	rec := apiKeyRecord{
		ID: id, Label: strings.TrimSpace(in.Label), Hash: hex.EncodeToString(sum[:]),
		Scopes: in.Scopes, CreatedAt: d.Now().UnixMilli(),
	}
	keys = append(keys, rec)
	if err := d.saveMetaJSON("integration_keys", keys); err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"id": rec.ID, "label": rec.Label, "scopes": rec.Scopes, "createdAt": rec.CreatedAt,
		"token": "lops_" + id + "." + secret,
	})
}

func (d *deps) v1KeyRotate(w http.ResponseWriter, r *http.Request) {
	if _, ok := d.access(w, r); !ok {
		return
	}
	id := r.PathValue("id")
	var keys []apiKeyRecord
	d.loadMetaJSON("integration_keys", &keys)
	for i := range keys {
		if keys[i].ID == id {
			secret := base64.RawURLEncoding.EncodeToString(randomBytes(24))
			sum := sha256.Sum256([]byte(secret))
			keys[i].Hash = hex.EncodeToString(sum[:])
			_ = d.saveMetaJSON("integration_keys", keys)
			writeJSON(w, r, http.StatusOK, map[string]any{"id": id, "token": "lops_" + id + "." + secret})
			return
		}
	}
	writeError(w, r, http.StatusNotFound, "not_found")
}

func (d *deps) v1KeyDelete(w http.ResponseWriter, r *http.Request) {
	if _, ok := d.access(w, r); !ok {
		return
	}
	id := r.PathValue("id")
	var keys []apiKeyRecord
	d.loadMetaJSON("integration_keys", &keys)
	kept := keys[:0]
	found := false
	for _, k := range keys {
		if k.ID == id {
			found = true
			continue
		}
		kept = append(kept, k)
	}
	if !found {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	_ = d.saveMetaJSON("integration_keys", kept)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

type webhookIPResolver interface {
	LookupIPAddr(context.Context, string) ([]net.IPAddr, error)
}

type webhookTarget struct {
	URL          *url.URL
	IPs          []net.IP
	allowPrivate bool
}

type webhookDialer interface {
	DialContext(context.Context, string, string) (net.Conn, error)
}

var nonPublicWebhookPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("127.0.0.0/8"),
	netip.MustParsePrefix("169.254.0.0/16"),
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("192.168.0.0/16"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("224.0.0.0/4"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("64:ff9b:1::/48"),
	netip.MustParsePrefix("100::/64"),
	netip.MustParsePrefix("2001:10::/28"),
	netip.MustParsePrefix("2001:20::/28"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

func isPublicWebhookIP(ip net.IP) bool {
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.IsPrivate() || addr.IsLoopback() || addr.IsLinkLocalUnicast() || addr.IsMulticast() || addr.IsUnspecified() {
		return false
	}
	if addr.Is6() && !netip.MustParsePrefix("2000::/3").Contains(addr) {
		return false
	}
	for _, prefix := range nonPublicWebhookPrefixes {
		if prefix.Contains(addr) {
			return false
		}
	}
	return true
}

func isAllowedWebhookIP(ip net.IP, allowPrivate bool) bool {
	if isPublicWebhookIP(ip) {
		return true
	}
	if !allowPrivate {
		return false
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	addr = addr.Unmap()
	return addr.IsPrivate() || addr.IsLoopback() || addr.IsLinkLocalUnicast()
}

func resolveWebhookTarget(ctx context.Context, raw string, resolver webhookIPResolver, allowPrivate bool) (webhookTarget, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return webhookTarget{}, fmt.Errorf("webhook URL must be http(s), have a host, and contain no credentials")
	}
	if port := u.Port(); port != "" {
		p, err := strconv.Atoi(port)
		if err != nil || p < 1 || p > 65535 {
			return webhookTarget{}, fmt.Errorf("webhook URL has an invalid port")
		}
	}

	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if !allowPrivate && (host == "localhost" || strings.HasSuffix(host, ".local")) {
		return webhookTarget{}, fmt.Errorf("webhook URL uses a local hostname")
	}
	var ips []net.IP
	if ip := net.ParseIP(host); ip != nil {
		ips = []net.IP{ip}
	} else {
		if resolver == nil {
			resolver = net.DefaultResolver
		}
		lookupCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		resolved, err := resolver.LookupIPAddr(lookupCtx, host)
		if err != nil {
			return webhookTarget{}, fmt.Errorf("resolve webhook host: %w", err)
		}
		for _, result := range resolved {
			if result.Zone != "" {
				return webhookTarget{}, fmt.Errorf("webhook host resolves to a scoped address")
			}
			ips = append(ips, result.IP)
		}
	}
	if len(ips) == 0 || len(ips) > 32 {
		return webhookTarget{}, fmt.Errorf("webhook host has no usable addresses")
	}
	for _, ip := range ips {
		if !isAllowedWebhookIP(ip, allowPrivate) {
			return webhookTarget{}, fmt.Errorf("webhook host resolves to a non-public address")
		}
	}
	return webhookTarget{URL: u, IPs: ips, allowPrivate: allowPrivate}, nil
}

func webhookHTTPClient(target webhookTarget, dialer webhookDialer) *http.Client {
	if dialer == nil {
		dialer = &net.Dialer{Timeout: 4 * time.Second, KeepAlive: 30 * time.Second}
	}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			_, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			var lastErr error
			for _, ip := range target.IPs {
				if !isAllowedWebhookIP(ip, target.allowPrivate) {
					return nil, fmt.Errorf("webhook target contains a disallowed address")
				}
				conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			if lastErr == nil {
				lastErr = fmt.Errorf("webhook target has no addresses")
			}
			return nil, lastErr
		},
	}
	return &http.Client{
		Transport: transport,
		Timeout:   5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func (d *deps) v1Webhooks(w http.ResponseWriter, r *http.Request) {
	if _, ok := d.access(w, r); !ok {
		return
	}
	var hooks []webhookRecord
	d.loadMetaJSON("integration_webhooks", &hooks)
	if r.Method == http.MethodGet {
		items := make([]map[string]any, 0, len(hooks))
		for _, h := range hooks {
			items = append(items, map[string]any{"id": h.ID, "url": h.URL, "events": h.Events, "createdAt": h.CreatedAt})
		}
		writeJSON(w, r, http.StatusOK, map[string]any{"items": items})
		return
	}
	var in struct {
		URL    string   `json:"url"`
		Events []string `json:"events"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&in) != nil {
		writeError(w, r, http.StatusBadRequest, "bad_webhook_url")
		return
	}
	allowPrivate := os.Getenv("LINEOPS_WEBHOOK_ALLOW_PRIVATE") == "1"
	if _, err := resolveWebhookTarget(r.Context(), in.URL, net.DefaultResolver, allowPrivate); err != nil {
		writeError(w, r, http.StatusBadRequest, "bad_webhook_url")
		return
	}
	rec := webhookRecord{
		ID:        hex.EncodeToString(randomBytes(6)),
		URL:       in.URL,
		Secret:    hex.EncodeToString(randomBytes(16)),
		Events:    in.Events,
		CreatedAt: d.Now().UnixMilli(),
	}
	hooks = append(hooks, rec)
	_ = d.saveMetaJSON("integration_webhooks", hooks)
	writeJSON(w, r, http.StatusOK, map[string]any{
		"id": rec.ID, "url": rec.URL, "events": rec.Events, "secret": rec.Secret, "createdAt": rec.CreatedAt,
	})
}

func (d *deps) v1WebhookTest(w http.ResponseWriter, r *http.Request) {
	if _, ok := d.access(w, r); !ok {
		return
	}
	id := r.PathValue("id")
	var hooks []webhookRecord
	d.loadMetaJSON("integration_webhooks", &hooks)
	for _, h := range hooks {
		if h.ID != id {
			continue
		}
		allowPrivate := os.Getenv("LINEOPS_WEBHOOK_ALLOW_PRIVATE") == "1"
		target, err := resolveWebhookTarget(r.Context(), h.URL, net.DefaultResolver, allowPrivate)
		if err != nil {
			writeError(w, r, http.StatusBadRequest, "bad_webhook_url")
			return
		}
		ts := strconv.FormatInt(d.Now().UnixMilli(), 10)
		body, _ := json.Marshal(map[string]any{"type": "webhook.test", "ts": d.Now().UnixMilli()})
		mac := hmac.New(sha256.New, []byte(h.Secret))
		mac.Write([]byte(ts + "." + string(body)))
		sig := "sha256=" + hex.EncodeToString(mac.Sum(nil))
		req, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, target.URL.String(), bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-LineOps-Signature", sig)
		req.Header.Set("X-LineOps-Timestamp", ts)
		client := webhookHTTPClient(target, nil)
		resp, err := client.Do(req)
		status := 0
		if resp != nil {
			status = resp.StatusCode
			resp.Body.Close()
		}
		client.CloseIdleConnections()
		writeJSON(w, r, http.StatusOK, map[string]any{"ok": err == nil && status >= 200 && status < 300, "status": status})
		return
	}
	writeError(w, r, http.StatusNotFound, "not_found")
}

func (d *deps) v1WebhookDelete(w http.ResponseWriter, r *http.Request) {
	if _, ok := d.access(w, r); !ok {
		return
	}
	id := r.PathValue("id")
	var hooks []webhookRecord
	d.loadMetaJSON("integration_webhooks", &hooks)
	kept := hooks[:0]
	found := false
	for _, h := range hooks {
		if h.ID == id {
			found = true
			continue
		}
		kept = append(kept, h)
	}
	if !found {
		writeError(w, r, http.StatusNotFound, "not_found")
		return
	}
	_ = d.saveMetaJSON("integration_webhooks", kept)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true})
}

func (d *deps) v1Events(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.v1Auth(w, r, true)
	if !ok {
		return
	}
	if d.Store == nil {
		writeJSON(w, r, http.StatusOK, map[string]any{"items": []any{}})
		return
	}
	limit := queryInt(r, "limit", 100, 1, 500)
	evs, err := d.Store.ListEvents(claims.Room, limit)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"items": evs})
}

func (d *deps) v1Access(w http.ResponseWriter, r *http.Request) {
	if _, ok := d.access(w, r); !ok {
		return
	}
	var state struct {
		OpenAccess bool `json:"openAccess"`
	}
	d.loadMetaJSON("integration_open_access", &state)
	if r.Method == http.MethodPost {
		var in struct {
			OpenAccess bool `json:"openAccess"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&in) != nil {
			writeError(w, r, http.StatusBadRequest, "bad_json")
			return
		}
		state.OpenAccess = in.OpenAccess
		_ = d.saveMetaJSON("integration_open_access", state)
	}
	var keys []apiKeyRecord
	d.loadMetaJSON("integration_keys", &keys)
	writeJSON(w, r, http.StatusOK, map[string]any{
		"openAccess": state.OpenAccess, "activeKeysCount": len(keys), "allowedScopes": []string{"read", "write", "track"},
	})
}

func queryInt(r *http.Request, name string, fallback, minV, maxV int) int {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return fallback
	}
	if v < minV {
		return minV
	}
	if v > maxV {
		return maxV
	}
	return v
}
