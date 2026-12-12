package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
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
	if tok == "" {
		// Node also accepts the key in X-API-Key (server/integration/api.mjs:323).
		tok = strings.TrimSpace(r.Header.Get("x-api-key"))
	}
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
			for _, k := range d.v1LoadKeys() {
				if k.ID != parts[0] || k.Hash != wantHash {
					continue
				}
				if k.Disabled || (k.ExpiresAt > 0 && d.Now().UnixMilli() >= k.ExpiresAt) {
					writeError(w, r, http.StatusUnauthorized, "key_expired")
					return auth.Claims{}, false
				}
				room := strings.ToUpper(strings.TrimSpace(k.Room))
				if room == "" {
					room = strings.ToUpper(strings.TrimSpace(r.Header.Get("x-room")))
				}
				return auth.Claims{Role: "INTEGRATION", Login: "key:" + k.ID, Room: room}, true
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
