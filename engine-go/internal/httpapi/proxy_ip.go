package httpapi

import (
	"log"
	"net"
	"net/http"
	"strings"
)

// parseTrustedProxies turns configured CIDRs into networks whose
// X-Forwarded-For may be trusted. Bad entries are ignored with a warning.
func parseTrustedProxies(cidrs []string, logger *log.Logger) []*net.IPNet {
	var out []*net.IPNet
	for _, entry := range cidrs {
		_, network, err := net.ParseCIDR(strings.TrimSpace(entry))
		if err != nil {
			if logger != nil {
				logger.Printf("LINEOPS_TRUSTED_PROXIES: неверный CIDR %q: %v", entry, err)
			}
			continue
		}
		out = append(out, network)
	}
	return out
}

// clientIP derives the rate-limit key from the TCP peer. X-Forwarded-For is
// consulted only when that peer belongs to an explicitly configured proxy
// CIDR; a direct client cannot rotate the header to evade the limit.
func clientIP(r *http.Request, trusted []*net.IPNet) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		// RemoteAddr without a port can still be a bare IPv6 address.
		host = strings.Trim(r.RemoteAddr, "[]")
	}
	peer := net.ParseIP(host)
	if peer == nil {
		if host == "" {
			return "?"
		}
		return host
	}
	trustedPeer := false
	for _, network := range trusted {
		if network.Contains(peer) {
			trustedPeer = true
			break
		}
	}
	if !trustedPeer {
		return peer.String()
	}
	// The rightmost hop was appended by the trusted proxy and cannot be
	// forged by the original caller.
	chain := strings.Split(r.Header.Get("X-Forwarded-For"), ",")
	for i := len(chain) - 1; i >= 0; i-- {
		if ip := net.ParseIP(strings.TrimSpace(chain[i])); ip != nil {
			return ip.String()
		}
	}
	return peer.String()
}
