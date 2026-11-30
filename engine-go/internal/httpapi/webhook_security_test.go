package httpapi

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"sync/atomic"
	"testing"
)

type fixedWebhookResolver []net.IPAddr

func (r fixedWebhookResolver) LookupIPAddr(context.Context, string) ([]net.IPAddr, error) {
	return r, nil
}

type fixedWebhookDialer struct {
	address string
	seen    chan string
}

func (d fixedWebhookDialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	d.seen <- address
	return (&net.Dialer{}).DialContext(ctx, network, d.address)
}

func TestIsPublicWebhookIPRejectsNonPublicRanges(t *testing.T) {
	for _, rawIP := range []string{
		"100.64.0.1",  // carrier-grade NAT
		"192.0.2.1",   // documentation range
		"198.18.0.1",  // benchmarking range
		"2001:db8::1", // IPv6 documentation range
		"3fff::1",     // IPv6 documentation range
	} {
		t.Run(rawIP, func(t *testing.T) {
			if isPublicWebhookIP(net.ParseIP(rawIP)) {
				t.Fatalf("isPublicWebhookIP(%q) = true, want false", rawIP)
			}
		})
	}
}

func TestPrivateWebhookOptInStillRejectsSpecialPurposeRanges(t *testing.T) {
	for _, rawIP := range []string{
		"100.64.0.1", // carrier-grade NAT
		"192.0.2.1",  // documentation range
		"3fff::1",    // IPv6 documentation range
	} {
		t.Run(rawIP, func(t *testing.T) {
			if isAllowedWebhookIP(net.ParseIP(rawIP), true) {
				t.Fatalf("private opt-in must not allow special-purpose IP %q", rawIP)
			}
		})
	}
}

func TestResolveWebhookTargetRejectsUserInfo(t *testing.T) {
	_, err := resolveWebhookTarget(context.Background(), "https://user:password@example.com/hook", nil, false)
	if err == nil {
		t.Fatal("webhook URL with credentials must be rejected")
	}
}

func TestResolveWebhookTargetRejectsAnyNonPublicDNSAnswer(t *testing.T) {
	resolver := fixedWebhookResolver{
		{IP: net.ParseIP("93.184.216.34")},
		{IP: net.ParseIP("127.0.0.1")},
	}
	if _, err := resolveWebhookTarget(context.Background(), "https://hooks.example/hook", resolver, false); err == nil {
		t.Fatal("mixed public and loopback DNS answers must be rejected")
	}
}

func TestResolveWebhookTargetAllowsPrivateAddressesWhenExplicitlyEnabled(t *testing.T) {
	resolver := fixedWebhookResolver{{IP: net.ParseIP("127.0.0.1")}}
	target, err := resolveWebhookTarget(context.Background(), "http://localhost/hook", resolver, true)
	if err != nil {
		t.Fatalf("explicit private-webhook opt-in rejected localhost: %v", err)
	}
	if len(target.IPs) != 1 || !target.IPs[0].Equal(net.ParseIP("127.0.0.1")) {
		t.Fatalf("target IPs = %v, want loopback", target.IPs)
	}
}

func TestResolveWebhookTargetPinsPublicDNSAnswers(t *testing.T) {
	resolver := fixedWebhookResolver{
		{IP: net.ParseIP("93.184.216.34")},
		{IP: net.ParseIP("1.1.1.1")},
	}
	target, err := resolveWebhookTarget(context.Background(), "https://hooks.example/hook", resolver, false)
	if err != nil {
		t.Fatalf("resolveWebhookTarget: %v", err)
	}
	if len(target.IPs) != 2 || !target.IPs[0].Equal(net.ParseIP("93.184.216.34")) || !target.IPs[1].Equal(net.ParseIP("1.1.1.1")) {
		t.Fatalf("resolved IPs = %v, want the two validated addresses", target.IPs)
	}
}

func TestWebhookHTTPClientDoesNotFollowRedirects(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.URL.Path == "/start" {
			_, port, err := net.SplitHostPort(r.Host)
			if err != nil {
				t.Errorf("split request host %q: %v", r.Host, err)
				return
			}
			http.Redirect(w, r, "http://redirected.example:"+port+"/second", http.StatusFound)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	port := strconv.Itoa(server.Listener.Addr().(*net.TCPAddr).Port)
	targetURL, err := url.Parse("http://webhook.example:" + port + "/start")
	if err != nil {
		t.Fatal(err)
	}
	seenAddress := make(chan string, 1)
	client := webhookHTTPClient(
		webhookTarget{IPs: []net.IP{net.ParseIP("93.184.216.34")}},
		fixedWebhookDialer{address: server.Listener.Addr().String(), seen: seenAddress},
	)
	defer client.CloseIdleConnections()

	req, err := http.NewRequest(http.MethodPost, targetURL.String(), nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("client.Do: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusFound {
		t.Fatalf("status = %d, want %d", resp.StatusCode, http.StatusFound)
	}
	if got := requests.Load(); got != 1 {
		t.Fatalf("server received %d requests, want only the initial request", got)
	}
	if got, want := <-seenAddress, net.JoinHostPort("93.184.216.34", port); got != want {
		t.Fatalf("dial target = %q, want pinned address %q", got, want)
	}
}
